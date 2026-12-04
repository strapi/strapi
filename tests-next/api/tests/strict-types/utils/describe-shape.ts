/**
 * The runtime shape of a value, described where the value is: in the server, before JSON turns its
 * dates into strings and drops its `undefined` keys. `probe-script.ts` copies this module into the
 * server script of a probe, so it imports nothing.
 */
export type ShapeKind =
  'null' | 'undefined' | 'string' | 'number' | 'boolean' | 'date' | 'function' | 'array' | 'object';

/** The runtime shape of a value: its kind, its first element, its properties. */
export type Shape = { kind: ShapeKind; element?: Shape; props?: Record<string, Shape> };

export const describeShape = (value: unknown, depth = 4): Shape => {
  if (value === null) return { kind: 'null' };
  if (value === undefined) return { kind: 'undefined' };
  if (value instanceof Date) return { kind: 'date' };
  if (Array.isArray(value)) {
    if (value.length === 0 || depth === 0) return { kind: 'array' };
    return { kind: 'array', element: describeShape(value[0], depth - 1) };
  }
  switch (typeof value) {
    case 'string':
      return { kind: 'string' };
    case 'number':
    case 'bigint':
      return { kind: 'number' };
    case 'boolean':
      return { kind: 'boolean' };
    case 'function':
      return { kind: 'function' };
    default:
      break;
  }
  const props: Record<string, Shape> = {};
  if (depth > 0 && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      props[key] = describeShape(item, depth - 1);
    }
  }
  return { kind: 'object', props };
};
