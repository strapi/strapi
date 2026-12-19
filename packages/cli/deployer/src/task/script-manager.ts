import type { Task } from './task';

export interface TaskTreeNode {
  name: string;
  /**
   * Why the task is in the tree: `before deploy`, `after deploy:failed`, or empty for a group member.
   */
  hook?: string;
  children: TaskTreeNode[];
}

/**
 * Turns a task name into the ordered list of tasks to run: `before` hooks, the task or the members
 * of a group, then `after` hooks, recursively. A task appears once, at its first position.
 */
export class ScriptManager {
  private readonly getTask: (name: string) => Task;

  constructor(getTask: (name: string) => Task) {
    this.getTask = getTask;
  }

  getTasks(name: string): Task[] {
    const result: Task[] = [];
    const added = new Set<string>();

    const visit = (taskName: string, stack: string[]) => {
      if (stack.includes(taskName)) {
        throw new Error(
          `Task "${taskName}" depends on itself: ${[...stack, taskName].join(' -> ')}.`
        );
      }

      const task = this.getTask(taskName);
      const nextStack = [...stack, taskName];

      for (const before of task.before) {
        visit(before, nextStack);
      }

      if (task.group) {
        for (const member of task.group) {
          visit(member, nextStack);
        }
      } else if (!added.has(task.name)) {
        added.add(task.name);
        result.push(task);
      }

      for (const after of task.after) {
        visit(after, nextStack);
      }
    };

    visit(name, []);

    return result;
  }

  getTree(name: string): TaskTreeNode {
    const build = (taskName: string, stack: string[], hook?: string): TaskTreeNode => {
      if (stack.includes(taskName)) {
        throw new Error(
          `Task "${taskName}" depends on itself: ${[...stack, taskName].join(' -> ')}.`
        );
      }

      const task = this.getTask(taskName);
      const nextStack = [...stack, taskName];
      const children: TaskTreeNode[] = [
        ...task.before.map((before) => build(before, nextStack, `before ${taskName}`)),
        ...(task.group ?? []).map((member) => build(member, nextStack)),
        ...task.after.map((after) => build(after, nextStack, `after ${taskName}`)),
      ];

      return { name: taskName, hook, children };
    };

    return build(name, []);
  }
}
