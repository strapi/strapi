import { describe, expect, it } from 'vitest';

import { ScriptManager } from '../script-manager';
import { Task } from '../task';

const setup = () => {
  const tasks = new Map<string, Task>();
  const define = (name: string, group?: string[]) => {
    const task = new Task(name);
    if (group) {
      task.setGroup(group);
    } else {
      task.setBody(async () => {});
    }
    tasks.set(name, task);
    return task;
  };
  const manager = new ScriptManager((name) => {
    const task = tasks.get(name);
    if (!task) throw new Error(`Task "${name}" is not defined.`);
    return task;
  });
  return { define, manager };
};

const names = (tasks: Task[]) => tasks.map((task) => task.name);

describe('ScriptManager', () => {
  it('expands groups in order', () => {
    const { define, manager } = setup();
    define('a');
    define('b');
    define('c');
    define('prepare', ['a', 'b']);
    define('deploy', ['prepare', 'c']);

    expect(names(manager.getTasks('deploy'))).toEqual(['a', 'b', 'c']);
  });

  it('runs before hooks before a task and after hooks after it', () => {
    const { define, manager } = setup();
    define('a');
    define('b').addBefore('first').addAfter('last');
    define('first');
    define('last');
    define('deploy', ['a', 'b']);

    expect(names(manager.getTasks('deploy'))).toEqual(['a', 'first', 'b', 'last']);
  });

  it('runs hooks of a group around all of its members', () => {
    const { define, manager } = setup();
    define('a');
    define('hook');
    define('deploy', ['a']).addAfter('hook');

    expect(names(manager.getTasks('deploy'))).toEqual(['a', 'hook']);
  });

  it('keeps a task once, at its first position', () => {
    const { define, manager } = setup();
    define('unlock');
    define('symlink').addAfter('unlock');
    define('deploy', ['symlink', 'unlock']);

    expect(names(manager.getTasks('deploy'))).toEqual(['symlink', 'unlock']);
  });

  it('reports a cycle', () => {
    const { define, manager } = setup();
    define('a', ['b']);
    define('b', ['a']);

    expect(() => manager.getTasks('a')).toThrow('depends on itself: a -> b -> a');
  });

  it('builds a tree with hook labels', () => {
    const { define, manager } = setup();
    define('a');
    define('hook');
    define('deploy', ['a']).addAfter('hook');

    expect(manager.getTree('deploy')).toEqual({
      name: 'deploy',
      hook: undefined,
      children: [
        { name: 'a', hook: undefined, children: [] },
        { name: 'hook', hook: 'after deploy', children: [] },
      ],
    });
  });
});
