import type { ConnectionHandle, ExecuteOptions, Executor, Query, QueryResult } from './types';

let savepointCounter = 0;

/**
 * A database transaction on a connection held out of the pool. A savepoint is a `Transaction`
 * too: it shares its parent's connection and ends with `RELEASE` or `ROLLBACK TO`.
 *
 * Statements are run with `execute`, or through `drizzle`, the Drizzle database bound to the
 * held connection.
 */
export class Transaction implements Executor {
  readonly parent?: Transaction;

  readonly savepointName?: string;

  private completed = false;

  private readonly handle: ConnectionHandle;

  /** Settles when the last savepoint opened on this transaction ends. */
  private lastSavepoint: Promise<void> = Promise.resolve();

  /** Lets the next sibling savepoint start, once this savepoint ends. */
  private readonly onEnd?: () => void;

  constructor(
    handle: ConnectionHandle,
    parent?: Transaction,
    savepointName?: string,
    onEnd?: () => void
  ) {
    this.handle = handle;
    this.parent = parent;
    this.savepointName = savepointName;
    this.onEnd = onEnd;
  }

  /** Begins a transaction on a held connection. The connection is released if BEGIN fails. */
  static async begin(handle: ConnectionHandle): Promise<Transaction> {
    try {
      await handle.execute('BEGIN');
    } catch (error) {
      await handle.release(error);
      throw error;
    }

    return new Transaction(handle);
  }

  get drizzle() {
    return this.handle.drizzle;
  }

  get isSavepoint() {
    return this.parent !== undefined;
  }

  isCompleted(): boolean {
    return this.completed || (this.parent?.isCompleted() ?? false);
  }

  execute<TRow = Record<string, any>>(
    query: Query,
    options?: ExecuteOptions
  ): Promise<QueryResult<TRow>> {
    if (this.isCompleted()) {
      return Promise.reject(
        new Error(
          'Transaction query already complete: the transaction was committed or rolled back'
        )
      );
    }

    return this.handle.execute<TRow>(query, options);
  }

  /**
   * Opens a savepoint inside this transaction. Savepoints of one transaction run one after the
   * other, as knex's nested transactions did: the statements of two savepoints opened
   * concurrently (e.g. in a `Promise.all`) would otherwise interleave on the one connection, and
   * releasing one would release the other.
   */
  async savepoint(): Promise<Transaction> {
    const previous = this.lastSavepoint;
    let end!: () => void;
    const ended = new Promise<void>((resolve) => {
      end = resolve;
    });
    this.lastSavepoint = ended;

    await previous;

    savepointCounter += 1;
    const name = `strapi_sp_${savepointCounter}`;
    try {
      await this.execute(`SAVEPOINT ${name}`);
    } catch (error) {
      end();
      throw error;
    }
    return new Transaction(this.handle, this, name, end);
  }

  async commit(): Promise<void> {
    if (this.completed) {
      return;
    }

    if (this.savepointName) {
      // the savepoint is done whether or not RELEASE succeeds
      this.completed = true;
      try {
        await this.handle.execute(`RELEASE SAVEPOINT ${this.savepointName}`);
      } finally {
        this.onEnd?.();
      }
      return;
    }

    this.completed = true;
    try {
      await this.handle.execute('COMMIT');
    } catch (error) {
      // A failed COMMIT leaves the transaction in an unknown state: never reuse the connection
      await this.handle.execute('ROLLBACK').catch(() => undefined);
      await this.handle.release(error);
      throw error;
    }
    await this.handle.release();
  }

  async rollback(): Promise<void> {
    if (this.completed) {
      return;
    }

    this.completed = true;

    if (this.savepointName) {
      try {
        await this.handle.execute(`ROLLBACK TO SAVEPOINT ${this.savepointName}`);
      } finally {
        this.onEnd?.();
      }
      return;
    }

    try {
      await this.handle.execute('ROLLBACK');
    } catch (error) {
      await this.handle.release(error);
      // The database rolls back a transaction whose connection is lost or that it aborted
      // itself (e.g. a MySQL deadlock): there is nothing left to undo.
      return;
    }
    await this.handle.release();
  }
}
