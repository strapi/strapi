import { isIP } from 'node:net';
import { errors } from '@strapi/utils';
import type { Core } from '@strapi/types';
import { warnOnce } from '../mfa/settings';

const { ValidationError } = errors;

/**
 * The WebAuthn relying party the passkey ceremonies run against, resolved from the admin config.
 * Apart from the ceremonies in `mfa-passkeys` because it depends on nothing of theirs.
 */

export const PASSKEY_RP_NOT_CONFIGURED =
  'Passkeys are not configured for this deployment. Set admin.auth.mfa.webauthn.rpId.';

export interface WebauthnRp {
  rpId: string;
  origins: string[];
}

/**
 * An approximation of the public suffix list, erring in one direction on purpose: a missing suffix
 * is caught by the browser's own `SecurityError`, while refusing a host that is NOT a public
 * suffix locks a legitimate deployment out with no override. Matching on shape rather than
 * membership is what makes that mistake, to real domains like `co.io`.
 */
const KNOWN_PUBLIC_SUFFIXES = new Set([
  'co.uk',
  'org.uk',
  'ac.uk',
  'gov.uk',
  'me.uk',
  'net.uk',
  'sch.uk',
  'co.jp',
  'ne.jp',
  'or.jp',
  'ac.jp',
  'go.jp',
  'co.kr',
  'or.kr',
  'ne.kr',
  'go.kr',
  'co.nz',
  'net.nz',
  'org.nz',
  'ac.nz',
  'govt.nz',
  'co.za',
  'org.za',
  'net.za',
  'ac.za',
  'gov.za',
  'co.in',
  'net.in',
  'org.in',
  'gov.in',
  'ac.in',
  'com.au',
  'net.au',
  'org.au',
  'edu.au',
  'gov.au',
  'com.br',
  'net.br',
  'org.br',
  'gov.br',
  'edu.br',
  'com.mx',
  'org.mx',
  'gob.mx',
  'com.cn',
  'net.cn',
  'org.cn',
  'gov.cn',
  'edu.cn',
  'ac.cn',
  'com.tr',
  'net.tr',
  'org.tr',
  'gov.tr',
  'edu.tr',
  'co.il',
  'org.il',
  'net.il',
  'ac.il',
  'gov.il',
  'com.sg',
  'edu.sg',
  'gov.sg',
  'net.sg',
  'org.sg',
  'com.hk',
  'edu.hk',
  'gov.hk',
  'net.hk',
  'org.hk',
  'com.tw',
  'net.tw',
  'org.tw',
  'gov.tw',
  'edu.tw',
  'com.ar',
  'net.ar',
  'org.ar',
  'gov.ar',
  'edu.ar',
  'com.pl',
  'net.pl',
  'org.pl',
  'gov.pl',
  'edu.pl',
  'com.my',
  'net.my',
  'org.my',
  'gov.my',
  'edu.my',
  'com.vn',
  'net.vn',
  'org.vn',
  'gov.vn',
  'edu.vn',
  'com.ua',
  'net.ua',
  'org.ua',
  'gov.ua',
  'co.id',
  'or.id',
  'ac.id',
  'go.id',
  'net.id',
  'web.id',
  'co.th',
  'ac.th',
  'go.th',
  'or.th',
  'net.th',
  'com.ph',
  'net.ph',
  'org.ph',
  'gov.ph',
  'com.pk',
  'com.bd',
  'com.sa',
  'com.eg',
  'com.ng',
  'com.pe',
  'com.ec',
  'com.uy',
  'com.ve',
  'com.do',
  'com.gt',
  'com.py',
  'com.bo',
  'co.ke',
  'co.tz',
  'co.ug',
  'co.zw',
  'co.bw',
]);

const stripBrackets = (host: string): string => host.replace(/^\[/, '').replace(/\]$/, '');

/** The normalised value is what is RETURNED, not merely what is checked: a trailing root dot is
 * not a relying-party id any browser accepts. */
const normalizeHost = (host: string): string => {
  // A loop, not `/\.+$/`: that pattern backtracks quadratically on a long run of dots that is
  // not at the end, and this runs on configuration, so on every passkey request.
  let normalized = host.toLowerCase();
  while (normalized.endsWith('.')) {
    normalized = normalized.slice(0, -1);
  }
  return normalized;
};

const isPublicSuffix = (rpId: string): boolean => {
  if (rpId === 'localhost') {
    return false;
  }
  if (!rpId.includes('.')) {
    return true;
  }
  return KNOWN_PUBLIC_SUFFIXES.has(rpId);
};

const isSecureOrigin = (url: URL): boolean =>
  url.protocol === 'https:' ||
  (url.protocol === 'http:' && stripBrackets(url.hostname) === 'localhost');

/**
 * The relying-party identity every ceremony runs against: `admin.absoluteUrl`'s hostname and
 * origin (computed at boot in `packages/core/core/src/configuration`, so the admin
 * server reads it with no import from `@strapi/core`), overridable by
 * `admin.auth.mfa.webauthn.rpId` and `admin.auth.mfa.webauthn.origins`.
 *
 * Deliberately *not* the request's `Origin` header, though that would need no configuration and
 * survive any proxy: the fixed relying-party identity is the check WebAuthn's phishing resistance
 * rests on, and taking it from the request makes it attacker-influenceable, so a credential could
 * end up bound to a hostname the deployment never meant to serve.
 *
 * Derivation is not "works with no configuration at all". `getAbsoluteAdminUrl`
 * (`packages/core/core/src/configuration/urls.ts`) only rewrites the host to `localhost`
 * when `config.environment === 'development'`; in production, with the default `server.url` of ''
 * and the `HOST=0.0.0.0` every `create-strapi-app` template writes, `admin.absoluteUrl` is
 * `http://0.0.0.0:1337/admin`. So every refusal below names the config key that fixes it, and the
 * cause is logged (once per process, through the one `warnOnce` surface) at error level, because
 * the operator has an action. The thrown message is the same for all of them: on the two
 * unauthenticated login routes the caller holds only a challenge token and deployment
 * information is not theirs to learn.
 */
export const resolveWebauthnRp = (strapi: Core.Strapi): WebauthnRp => {
  // `[admin.auth.mfa]`, not the helper's `[security-settings]` default: an operator greps for the
  // config key, not the store.
  // An IP literal is the default production shape (see above), so it is every deployment that has
  // not set up passkeys, most of which never will: a warning, not an error, there.
  const refuse = (cause: string, level: 'warn' | 'error' = 'error'): never => {
    warnOnce(strapi, 'webauthn.rp', cause, level, '[admin.auth.mfa]');
    throw new ValidationError(PASSKEY_RP_NOT_CONFIGURED);
  };

  const configuredRpId = strapi.config.get<string | undefined>('admin.auth.mfa.webauthn.rpId');
  const configuredOrigins = strapi.config.get<string[] | undefined>(
    'admin.auth.mfa.webauthn.origins'
  );
  const adminUrl = strapi.config.get<string | undefined>('admin.absoluteUrl');

  let derived: URL | null = null;
  if (typeof adminUrl === 'string' && adminUrl.length > 0) {
    try {
      derived = new URL(adminUrl);
    } catch {
      derived = null;
    }
  }

  let rpId: string;
  if (typeof configuredRpId === 'string' && configuredRpId.length > 0) {
    rpId = normalizeHost(configuredRpId);
  } else if (derived) {
    rpId = normalizeHost(stripBrackets(derived.hostname));
  } else {
    rpId = '';
  }

  if (!rpId) {
    return refuse(
      `admin.absoluteUrl (${JSON.stringify(adminUrl ?? null)}) is not a URL a relying-party id can be derived from. Set admin.auth.mfa.webauthn.rpId.`
    );
  }

  if (rpId.startsWith('.')) {
    return refuse(
      `rpId "${rpId}" starts with "." which is not a valid host. Set admin.auth.mfa.webauthn.rpId.`
    );
  }

  if (isIP(stripBrackets(rpId)) !== 0) {
    return refuse(
      `rpId "${rpId}" is an IP literal, which no browser accepts as a relying-party id -- only "localhost" works without a domain. Set admin.auth.mfa.webauthn.rpId.`,
      'warn'
    );
  }

  if (isPublicSuffix(rpId)) {
    return refuse(
      `rpId "${rpId}" is a public suffix (or a bare label), which browsers reject. Set admin.auth.mfa.webauthn.rpId to the registrable domain the admin panel is served from.`
    );
  }

  if (configuredOrigins !== undefined && !Array.isArray(configuredOrigins)) {
    return refuse(
      `admin.auth.mfa.webauthn.origins (${JSON.stringify(configuredOrigins)}) must be an array of origin strings, not a ${typeof configuredOrigins}. Set admin.auth.mfa.webauthn.origins.`
    );
  }

  let candidates: string[];
  if (Array.isArray(configuredOrigins) && configuredOrigins.length > 0) {
    candidates = configuredOrigins;
  } else if (derived) {
    candidates = [derived.origin];
  } else {
    candidates = [];
  }

  if (candidates.length === 0) {
    return refuse(
      'no expected origin could be derived from admin.absoluteUrl. Set admin.auth.mfa.webauthn.origins.'
    );
  }

  const origins: string[] = [];
  for (const candidate of candidates) {
    let url: URL;
    try {
      url = new URL(String(candidate));
    } catch {
      return refuse(
        `origin ${JSON.stringify(candidate)} is not a URL. Set admin.auth.mfa.webauthn.origins.`
      );
    }

    if (!isSecureOrigin(url)) {
      return refuse(
        `origin "${url.origin}" is not a secure context: every expected origin must be https:, or http://localhost[:port]. Set admin.auth.mfa.webauthn.origins.`
      );
    }

    // The leading dot is load-bearing: `host.endsWith(rpId)` accepts "evil-example.com" for
    // "example.com". Run for every origin, since the dangerous case is `origins` configured against a
    // derived rpId, where nothing else relates the two.
    const host = stripBrackets(url.hostname);
    if (host !== rpId && !host.endsWith(`.${rpId}`)) {
      return refuse(
        `origin "${url.origin}" is neither the relying party "${rpId}" nor a subdomain of it. Set admin.auth.mfa.webauthn.rpId and admin.auth.mfa.webauthn.origins so they agree.`
      );
    }

    origins.push(url.origin);
  }

  return { rpId, origins };
};
