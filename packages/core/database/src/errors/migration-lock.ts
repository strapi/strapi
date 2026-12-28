import DatabaseError from './database';

export const formatMigrationLockErrorMessage = (error: unknown): string => {
  if (error instanceof Error) {
    const sqlMessage =
      'sqlMessage' in error && typeof (error as { sqlMessage?: unknown }).sqlMessage === 'string'
        ? (error as { sqlMessage: string }).sqlMessage
        : '';
    if (sqlMessage && !error.message.includes(sqlMessage)) {
      return `${error.message} (${sqlMessage})`;
    }
    return error.message;
  }

  return String(error);
};

export class MigrationLockTimeoutError extends DatabaseError {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message);
    this.name = 'MigrationLockTimeoutError';
    if (options?.cause !== undefined) {
      this.cause = options.cause;
    }
  }
}

export class MigrationLockLostError extends DatabaseError {
  constructor(lockName: string, cause?: unknown) {
    super(
      cause !== undefined
        ? `Lost migration lock "${lockName}" while running migrations: ${formatMigrationLockErrorMessage(
            cause
          )}`
        : `Lost migration lock "${lockName}" while running migrations`,
      { lockName }
    );
    this.name = 'MigrationLockLostError';
    if (cause !== undefined) {
      this.cause = cause;
    }
  }
}

export class MigrationLockUnsupportedError extends DatabaseError {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message);
    this.name = 'MigrationLockUnsupportedError';
    if (options?.cause !== undefined) {
      this.cause = options.cause;
    }
  }
}

/**
 * Raised by a dialect `acquire` when the lock connection fails after this instance
 * has started waiting for another holder. This instance holds nothing at that point,
 * so it is safe to open a new connection and keep waiting. The original error is kept
 * in `cause`.
 */
export class MigrationLockConnectionLostError extends DatabaseError {
  constructor(lockName: string, cause: unknown) {
    super(
      `Lost the connection while waiting for migration lock "${lockName}": ${formatMigrationLockErrorMessage(
        cause
      )}`,
      { lockName }
    );
    this.name = 'MigrationLockConnectionLostError';
    this.cause = cause;
  }
}
