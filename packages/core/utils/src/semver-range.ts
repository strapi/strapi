/**
 * semver 7.8 rejects an X-range followed by more parts, such as `18.x.0`, `v18.x.0` or
 * `18.x.0-beta.1`, which earlier versions read as `18.x`. Rewriting each such comparator as `18.x`
 * restores the old reading without accepting anything else that is not a range.
 *
 * The range is split on `||` and whitespace first so that every pattern is anchored and runs in
 * linear time.
 */
const X_RANGE_COMPARATOR =
  /^([<>=~^]*)v?(\d+\.)?[xX*]((?:\.(?:\d+|[xX*]))*)(?:[-+][0-9A-Za-z.+-]*)?$/;

const normalizeXRangeComparator = (comparator: string) => {
  const match = X_RANGE_COMPARATOR.exec(comparator);

  if (!match) {
    return comparator;
  }

  const [, operator, major = '', rest] = match;
  const extraParts = rest.split('.').length - 1;
  // `x.1.0` may carry a minor and a patch after the X, `18.x.0` only a patch
  const maxExtraParts = major ? 1 : 2;

  if (extraParts > maxExtraParts) {
    return comparator;
  }

  return `${operator}${major}x`;
};

/**
 * Rewrites X-ranges that semver 7.8 rejects (`18.x.0`) into the form it accepts (`18.x`), so that
 * ranges declared for earlier semver versions keep their meaning. Other comparators are unchanged.
 */
export const normalizeXRanges = (range: string): string =>
  range
    .split('||')
    .map((set) => set.trim().split(/\s+/).map(normalizeXRangeComparator).join(' '))
    .join(' || ');
