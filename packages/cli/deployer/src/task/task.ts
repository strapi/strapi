export type TaskBody = () => void | Promise<void>;

/**
 * A named step. A task has a body, or a list of other tasks (a group task), as in Deployer.
 */
export class Task {
  body?: TaskBody;

  group?: string[];

  description = '';

  isOnce = false;

  isOncePerNode = false;

  isHidden = false;

  isVerbose = false;

  limitValue?: number;

  selector?: string;

  before: string[] = [];

  after: string[] = [];

  /**
   * File the task was defined in, for `strapi dep list`.
   */
  source?: string;

  readonly name: string;

  constructor(name: string) {
    this.name = name;
  }

  get isGroup() {
    return this.group !== undefined;
  }

  setBody(body: TaskBody) {
    this.body = body;
    this.group = undefined;
    return this;
  }

  setGroup(group: string[]) {
    this.group = [...group];
    this.body = undefined;
    return this;
  }

  desc(description: string) {
    this.description = description;
    return this;
  }

  /**
   * Runs the task on the first selected host only.
   */
  once(once = true) {
    this.isOnce = once;
    return this;
  }

  /**
   * Runs the task once per distinct hostname, for hosts that share a server.
   */
  oncePerNode(once = true) {
    this.isOncePerNode = once;
    return this;
  }

  /**
   * Hides the task from the command list.
   */
  hidden(hidden = true) {
    this.isHidden = hidden;
    return this;
  }

  /**
   * Prints the output of the task's commands as they run, at any verbosity.
   */
  verbose(verbose = true) {
    this.isVerbose = verbose;
    return this;
  }

  /**
   * Runs the task on at most `limit` hosts at the same time.
   */
  limit(limit: number) {
    this.limitValue = limit;
    return this;
  }

  /**
   * Runs the task only on hosts that match this selector.
   */
  select(selector: string) {
    this.selector = selector;
    return this;
  }

  addBefore(...tasks: string[]) {
    for (const task of tasks) {
      if (!this.before.includes(task)) {
        this.before.push(task);
      }
    }
    return this;
  }

  addAfter(...tasks: string[]) {
    for (const task of tasks) {
      if (!this.after.includes(task)) {
        this.after.push(task);
      }
    }
    return this;
  }
}
