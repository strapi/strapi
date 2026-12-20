import type { Host } from './host';

/**
 * Host selectors, as in Deployer v7:
 *
 * - `stage=prod` matches hosts with the label `stage: prod`.
 * - `stage!=prod` matches hosts without it.
 * - `role=web&stage=prod` matches hosts with both labels (AND).
 * - Several selectors match hosts that match any of them (OR).
 * - `all` matches every host.
 * - A word without `=` matches a host alias: `prod.example.com`.
 */
type Condition =
  | { kind: 'all' }
  | { kind: 'equals'; key: string; value: string }
  | { kind: 'notEquals'; key: string; value: string };

const parseCondition = (text: string): Condition => {
  const trimmed = text.trim();

  if (trimmed === 'all') {
    return { kind: 'all' };
  }

  const notEquals = trimmed.indexOf('!=');
  if (notEquals > 0) {
    return {
      kind: 'notEquals',
      key: trimmed.slice(0, notEquals).trim(),
      value: trimmed.slice(notEquals + 2).trim(),
    };
  }

  const equals = trimmed.indexOf('=');
  if (equals > 0) {
    return {
      kind: 'equals',
      key: trimmed.slice(0, equals).trim(),
      value: trimmed.slice(equals + 1).trim(),
    };
  }

  return { kind: 'equals', key: 'alias', value: trimmed };
};

export const parseSelector = (selector: string | string[]): Condition[][] => {
  const parts = (Array.isArray(selector) ? selector : [selector])
    // Spaces around `&`, `=` and `!=` belong to the condition, not between two selectors.
    .map((part) => part.replace(/\s*&\s*/g, '&').replace(/\s*(!?=)\s*/g, '$1'))
    .flatMap((part) => part.split(/[\s,]+/))
    .map((part) => part.trim())
    .filter(Boolean);

  return parts.map((part) => {
    const conditions = part.split('&');
    // An empty condition would match every host.
    if (conditions.some((condition) => condition.trim() === '')) {
      throw new Error(`The host selector "${part}" has an empty condition.`);
    }
    return conditions.map(parseCondition);
  });
};

const matchesCondition = (host: Host, condition: Condition): boolean => {
  if (condition.kind === 'all') {
    return true;
  }

  const labels = host.getLabels();
  const value = labels[condition.key];

  if (condition.kind === 'equals') {
    return value !== undefined && String(value) === condition.value;
  }

  return value === undefined || String(value) !== condition.value;
};

export const matchesSelector = (host: Host, selector: string | string[]): boolean => {
  const groups = parseSelector(selector);

  if (groups.length === 0) {
    return false;
  }

  return groups.some((conditions) => conditions.every((c) => matchesCondition(host, c)));
};

export const selectHosts = (hosts: Host[], selector: string | string[]): Host[] =>
  hosts.filter((host) => matchesSelector(host, selector));
