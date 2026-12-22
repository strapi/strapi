import type { Host } from '../host/host';
import type { Task } from '../task/task';
import { hostsForTask } from './master';

const table = (header: string[], rows: string[][]): string => {
  const widths = header.map((cell, column) =>
    Math.max(cell.length, ...rows.map((row) => (row[column] ?? '').length))
  );
  const border = `+${widths.map((width) => '-'.repeat(width + 2)).join('+')}+`;
  const line = (cells: string[]) =>
    `| ${cells.map((cell, column) => cell.padEnd(widths[column])).join(' | ')} |`;

  return [border, line(header), border, ...rows.map(line), border].join('\n');
};

/**
 * The `--plan` table: one column per host, one row per task, `-` where a host skips the task.
 */
export const renderPlan = async (plan: Task[], hosts: Host[]): Promise<string> => {
  const rows: string[][] = [];

  for (const task of plan) {
    if (!task.body) {
      continue;
    }
    const targets = new Set(await hostsForTask(task, hosts));
    rows.push(hosts.map((host) => (targets.has(host) ? task.name : '-')));
  }

  return table(
    hosts.map((host) => host.alias),
    rows
  );
};

export { table as renderTable };
