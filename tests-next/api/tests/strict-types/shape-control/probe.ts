/**
 * The control of the shape comparison: values that JSON would change, a date (a string after JSON)
 * and a key set to `undefined` (gone after JSON). Run in the server like the other probes
 * (`../utils/probe-script.ts`), they must keep their runtime shape.
 */

/** The names of the results, as `probeShapeControl` returns them. */
export const resultNames = ['date', 'undefinedKey'] as const;

export const probeShapeControl = async () => {
  const date: Date = new Date();
  const undefinedKey: { key: string | undefined } = { key: undefined };

  return { date, undefinedKey } satisfies Record<(typeof resultNames)[number], unknown>;
};
