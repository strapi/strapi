interface FormatDateTimeOptions {
  /** The locale of the month's name; the admin's own */
  locale?: string;
  /** Defaults to the viewer's own time zone */
  timeZone?: string;
}

/**
 * The zone's short name: `CET` rather than `GMT+1` where a name exists. A locale spells a zone out
 * only when its readers know it, so the second locale is tried when the first one gives an offset.
 */
const zoneName = (date: Date, locale: string, timeZone?: string) => {
  const read = (name: string) =>
    new Intl.DateTimeFormat(name, { timeZone, timeZoneName: 'short' })
      .formatToParts(date)
      .find((part) => part.type === 'timeZoneName')?.value ?? '';
  const first = read(locale);

  return /^(GMT|UTC)(?![A-Za-z])/.test(first) && first.length > 3 ? read('en-GB') || first : first;
};

/**
 * A moment as the Security panel writes it everywhere, in the viewer's time zone:
 * `December 10, 2026 - 18:30 CET`.
 */
const formatDateTime = (
  value: string | number | Date,
  { locale = 'en', timeZone }: FormatDateTimeOptions = {}
): string => {
  const date = new Date(value);

  if (Number.isNaN(date.getTime())) {
    return '';
  }

  const day = new Intl.DateTimeFormat(locale, {
    timeZone,
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  }).format(date);

  const time = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(date);

  const zone = zoneName(date, locale, timeZone);

  return `${day} - ${time}${zone ? ` ${zone}` : ''}`;
};

export { formatDateTime };
export type { FormatDateTimeOptions };
