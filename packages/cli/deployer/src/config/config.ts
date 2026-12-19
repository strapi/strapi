import { ConfigError } from '../errors';

/**
 * A lazy value: a function that computes the value the first time a host reads it.
 * It can be async, for example to run a command on the host.
 * It runs in the context of the host that reads it, and the result is stored on that host.
 */
export type LazyValue<T = unknown> = () => T | Promise<T>;

const VARIABLE = /\{\{\s*([\w/.-]+)\s*\}\}/g;

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Wraps a value that is a function, so `get()` returns the function instead of calling it.
 */
export class Raw<T> {
  readonly value: T;

  constructor(value: T) {
    this.value = value;
  }
}

/**
 * Layered configuration, as in Deployer: a host config falls back to the global config.
 *
 * - `set()` stores a value on this layer.
 * - `get()` reads it from this layer or a parent, runs lazy values once and parses `{{name}}`.
 * - `add()` merges arrays and objects with the inherited value.
 */
export class Config {
  private readonly values = new Map<string, unknown>();

  private readonly pending = new Map<string, Promise<unknown>>();

  private readonly parent?: Config;

  constructor(parent?: Config) {
    this.parent = parent;
  }

  getParent() {
    return this.parent;
  }

  set(key: string, value: unknown) {
    this.values.set(key, value);
    this.pending.delete(key);
    return this;
  }

  has(key: string): boolean {
    return this.values.has(key) || (this.parent?.has(key) ?? false);
  }

  hasOwn(key: string): boolean {
    return this.values.has(key);
  }

  delete(key: string) {
    this.values.delete(key);
    this.pending.delete(key);
  }

  /**
   * Merges an array or object into the inherited value. A lazy inherited value is resolved first.
   */
  async add(key: string, value: unknown[] | Record<string, unknown>) {
    const current = this.has(key) ? await this.get(key) : undefined;

    if (current === undefined || current === null) {
      this.set(key, value);
      return this;
    }

    if (Array.isArray(current) && Array.isArray(value)) {
      this.set(key, [...current, ...value]);
      return this;
    }

    if (isPlainObject(current) && isPlainObject(value)) {
      this.set(key, { ...current, ...value });
      return this;
    }

    throw new ConfigError(
      `Config option "${key}" can not be merged: add() needs an array or an object.`
    );
  }

  /**
   * Like `add()`, but only for values that are not lazy, so it can run outside a task.
   */
  addSync(key: string, value: unknown[] | Record<string, unknown>) {
    const current = this.getRaw(key);

    if (typeof current === 'function') {
      // Merge when the lazy value is read.
      this.set(key, async () => {
        const resolved = await (current as LazyValue)();
        if (Array.isArray(resolved) && Array.isArray(value)) return [...resolved, ...value];
        if (isPlainObject(resolved) && isPlainObject(value)) return { ...resolved, ...value };
        return value;
      });
      return this;
    }

    if (current === undefined || current === null) {
      this.set(key, value);
    } else if (Array.isArray(current) && Array.isArray(value)) {
      this.set(key, [...current, ...value]);
    } else if (isPlainObject(current) && isPlainObject(value)) {
      this.set(key, { ...current, ...value });
    } else {
      throw new ConfigError(
        `Config option "${key}" can not be merged: add() needs an array or an object.`
      );
    }

    return this;
  }

  /**
   * Returns the stored value without running lazy values or parsing.
   */
  getRaw(key: string): unknown {
    if (this.values.has(key)) {
      return this.values.get(key);
    }

    return this.parent?.getRaw(key);
  }

  /**
   * Like `get()`, but returns `defaultValue` when the option does not exist.
   */
  async getOr<T>(key: string, defaultValue: T): Promise<T> {
    return this.has(key) ? this.get<T>(key) : defaultValue;
  }

  async get<T = unknown>(key: string, ...rest: [defaultValue?: T]): Promise<T> {
    if (!this.has(key)) {
      if (rest.length > 0) {
        return rest[0] as T;
      }

      throw new ConfigError(`Config option "${key}" does not exist.`);
    }

    const raw = this.getRaw(key);

    if (raw instanceof Raw) {
      return raw.value as T;
    }

    if (typeof raw === 'function') {
      return this.parseValue(await this.resolveLazy(key, raw as LazyValue)) as Promise<T>;
    }

    return this.parseValue(raw) as Promise<T>;
  }

  /**
   * Replaces each `{{name}}` with the value of the config option `name`.
   */
  async parse(text: string): Promise<string> {
    if (!text.includes('{{')) {
      return text;
    }

    const names = new Set<string>();
    for (const match of text.matchAll(VARIABLE)) {
      names.add(match[1]);
    }

    const values = new Map<string, string>();
    for (const name of names) {
      const value = await this.get(name);
      values.set(name, Array.isArray(value) ? value.join(' ') : String(value));
    }

    return text.replace(VARIABLE, (_match, name: string) => values.get(name) ?? '');
  }

  /**
   * All keys visible from this layer.
   */
  keys(): string[] {
    const keys = new Set<string>(this.parent?.keys() ?? []);

    for (const key of this.values.keys()) {
      keys.add(key);
    }

    return [...keys].sort((a, b) => a.localeCompare(b));
  }

  private async resolveLazy(key: string, lazy: LazyValue): Promise<unknown> {
    const pending = this.pending.get(key);
    if (pending) {
      return pending;
    }

    const promise = Promise.resolve()
      .then(() => lazy())
      .then(
        (value) => {
          // Store the result on this layer, so a host computes a lazy value once.
          if (this.pending.get(key) === promise) {
            this.values.set(key, value instanceof Function ? new Raw(value) : value);
            this.pending.delete(key);
          }
          return value;
        },
        (error) => {
          if (this.pending.get(key) === promise) {
            this.pending.delete(key);
          }
          throw error;
        }
      );

    this.pending.set(key, promise);

    return promise;
  }

  private async parseValue(value: unknown): Promise<unknown> {
    if (typeof value === 'string') {
      return this.parse(value);
    }

    if (Array.isArray(value)) {
      return Promise.all(value.map((item) => (typeof item === 'string' ? this.parse(item) : item)));
    }

    return value;
  }
}
