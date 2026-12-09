import type { Core } from '../../src';
import type { Equal, Expect } from './helpers';

// Without strict types, the admin auth configs keep develop's algorithm: `string` in
// `admin.auth.sessions.options`, and the index signature's `unknown` in `admin.auth.options`.
type AuthOptions = NonNullable<Core.Config.Admin['auth']['options']>;
type AuthSessionsOptions = NonNullable<
  NonNullable<Core.Config.Admin['auth']['sessions']>['options']
>;
declare const adminAlgorithmChecks: [
  Expect<Equal<AuthOptions, { expiresIn?: string | number; [key: string]: unknown }>>,
  Expect<Equal<AuthSessionsOptions, { algorithm?: string; [key: string]: unknown }>>,
];
adminAlgorithmChecks satisfies unknown;
