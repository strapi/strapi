/** The browser and system of a user agent, in the words a person uses: `Firefox on Windows` */
const BROWSERS: Array<[RegExp, string]> = [
  [/SamsungBrowser\/[\d.]+/, 'Samsung Internet'],
  [/(?:Edg|EdgA|EdgiOS)\/[\d.]+/, 'Edge'],
  [/(?:OPR|Opera)\/[\d.]+/, 'Opera'],
  [/(?:Firefox|FxiOS)\/[\d.]+/, 'Firefox'],
  [/(?:Chrome|CriOS)\/[\d.]+/, 'Chrome'],
  [/Safari\/[\d.]+/, 'Safari'],
];

const SYSTEMS: Array<[RegExp, string]> = [
  [/iPhone/, 'iPhone'],
  [/iPad/, 'iPad'],
  [/Android/, 'Android'],
  [/CrOS/, 'ChromeOS'],
  [/Windows/, 'Windows'],
  [/Mac OS X|Macintosh/, 'macOS'],
  [/Ubuntu/, 'Ubuntu'],
  [/Linux/, 'Linux'],
];

/**
 * A short name for a session's device. A user agent that is none of the usual browsers is shown as
 * it came, since a made-up name would say more than the server knows.
 */
const describeUserAgent = (userAgent: string | null): string | null => {
  if (!userAgent) {
    return null;
  }

  const browser = BROWSERS.find(([pattern]) => pattern.test(userAgent))?.[1];
  const system = SYSTEMS.find(([pattern]) => pattern.test(userAgent))?.[1];

  if (!browser) {
    return userAgent;
  }

  return system ? `${browser} on ${system}` : browser;
};

export { describeUserAgent };
