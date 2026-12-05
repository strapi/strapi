// The largest id an integer column holds on Postgres: a larger one fails the query
const MAX_INTEGER_ID = 2147483647;

const isRouteId = (id: number) => Number.isSafeInteger(id) && id >= 0 && id <= MAX_INTEGER_ID;

/**
 * The entity id of a form route, as a number. Anything but plain decimal digits answers `null`,
 * so the route responds 404: some databases still match ids such as `7e0` or `0x0A`, and core and
 * plugins must agree on the row. So do ids too large for an integer column.
 */
export const parseRouteId = (value: unknown): number | null => {
  if (typeof value === 'number') {
    return isRouteId(value) ? value : null;
  }

  if (typeof value !== 'string' || !/^[0-9]+$/.test(value)) {
    return null;
  }

  const id = Number(value);

  return isRouteId(id) ? id : null;
};
