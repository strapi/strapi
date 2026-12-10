import type { Core, UID } from '../../src';
import type { DevelopService, Equal, Expect } from './helpers';

// Without strict types, `Core.IsStrict` is `false` and a service factory may return any service, as
// on develop, for registered, inferred and unregistered UIDs.
type ServiceFactoryChecks = [
  Expect<Equal<Core.IsStrict, false>>,
  Expect<Equal<Core.ServiceFactoryUID, UID.Service>>,
  Expect<Equal<ReturnType<Core.ServiceFactory<'plugin::legacy.example'>>, DevelopService>>,
  Expect<Equal<ReturnType<Core.ServiceFactory<'api::unregistered.example'>>, DevelopService>>,
  Expect<Equal<ReturnType<Core.ServiceFactory<'api::legacy.inferred'>>, DevelopService>>,
];
declare const serviceFactoryChecks: ServiceFactoryChecks;
serviceFactoryChecks satisfies unknown;
(() => ({ count: () => 'any' })) satisfies Core.ServiceFactory<'plugin::legacy.example'>;
(() => ({ anything: true })) satisfies Core.ServiceFactory<'api::unregistered.example'>;

// Without strict types, a controller factory may return any object, for registered, inferred and
// unregistered UIDs. Develop has no public controller factory type, and `Core.Controller` rejects a
// core controller: the returned type has no index signature.
type ControllerFactoryChecks = [
  Expect<Equal<Core.ControllerFactoryUID, UID.Controller>>,
  Expect<Equal<ReturnType<Core.ControllerFactory<'plugin::legacy.example'>>, object>>,
  Expect<Equal<ReturnType<Core.ControllerFactory<'api::unregistered.example'>>, object>>,
  Expect<Equal<ReturnType<Core.ControllerFactory<'api::legacy.inferred'>>, object>>,
];
declare const controllerFactoryChecks: ControllerFactoryChecks;
controllerFactoryChecks satisfies unknown;
(() => ({ list: () => 'any' })) satisfies Core.ControllerFactory<'plugin::legacy.example'>;
(() => ({ anything: true })) satisfies Core.ControllerFactory<'api::unregistered.example'>;
declare const coreController: (params: {
  strapi: Core.Strapi;
}) => Core.CoreAPI.Controller.ContentType<'api::legacy.example'> & {
  titles: Core.ControllerHandler;
};
coreController satisfies Core.ControllerFactory<'api::legacy.example'>;
// @ts-expect-error `Core.Controller` needs an index signature that a core controller does not have.
coreController satisfies (params: { strapi: Core.Strapi }) => Core.Controller;

// Without strict types, a core controller's `sanitizeInput` resolves to `unknown`, as on develop,
// whatever the type of its data.
declare const baseController: Core.CoreAPI.Controller.Base;
type SanitizeInputChecks = [
  Expect<
    Equal<ReturnType<typeof baseController.sanitizeInput<{ title: string }>>, Promise<unknown>>
  >,
];
declare const sanitizeInputChecks: SanitizeInputChecks;
sanitizeInputChecks satisfies unknown;
