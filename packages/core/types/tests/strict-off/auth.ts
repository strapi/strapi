import type { Modules } from '../../src';
import type { Equal, Expect } from './helpers';

// Without strict types, auth `verify` resolves to `any`, and a strategy's `verify` returns
// `unknown`, as on develop.
type AuthVerifyChecks = [
  Expect<Equal<Awaited<ReturnType<Modules.Auth.AuthenticationService['verify']>>, any>>,
  Expect<Equal<ReturnType<NonNullable<Modules.Auth.Strategy['verify']>>, unknown>>,
];
declare const authVerifyChecks: AuthVerifyChecks;
authVerifyChecks satisfies unknown;
