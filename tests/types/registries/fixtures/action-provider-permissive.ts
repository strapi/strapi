// @program
import { expectTypeOf } from 'expect-type';
import type {} from '@strapi/strapi';
import type {} from '@strapi/admin/strapi-server';
import type {} from '@strapi/content-manager/strapi-server';

// Operands wrapped in a tuple: TypeScript's error type (an unresolved type, printed as `any`)
// would otherwise make the comparison true for any other operand.
type Equal<T, U> =
  (<V>() => V extends [T] ? 1 : 2) extends <V>() => V extends [U] ? 1 : 2 ? true : false;
type Expect<T extends true> = T;

type ActionProvider = Strapi.Registries.PackageServices['admin::permission']['actionProvider'];
declare const actionProvider: ActionProvider;

// Without strict types, the action provider keeps develop's signatures: any ID is accepted.
declare const signatures: [
  Expect<Equal<Parameters<ActionProvider['get']>, [key: string]>>,
  Expect<Equal<Parameters<ActionProvider['has']>, [key: string]>>,
  Expect<
    Equal<
      Parameters<ActionProvider['unstable_aliases']>,
      [actionId: string, subject?: string | null]
    >
  >,
];
signatures satisfies unknown;
actionProvider.get('plugin::example.raed');
actionProvider.appliesToProperty('locales', 'plugin::example.raed', null);
actionProvider.register({
  section: 'plugins',
  displayName: 'Read',
  category: 'Example',
  uid: 'raed',
  pluginName: 'example',
});
actionProvider.registerMany([
  { section: 'plugins', displayName: 'Read', category: 'Example', uid: 'raed' },
]);

// Both `hasPermissions` configs accept any action ID.
const adminConfig: Strapi.Registries.PackagePolicies['admin::hasPermissions'] = {
  actions: ['admin::users.raed', ['plugin::example.raed', 'api::a.a'], { action: 'raed' }],
};
const contentManagerConfig: Strapi.Registries.PackagePolicies['plugin::content-manager.hasPermissions'] =
  { actions: ['plugin::content-manager.explorer.raed'] };
// Read back, the actions are strings.
// Loose on purpose: without strict types the admin config keeps its permission checks; the fixture checks the forms it reads.
expectTypeOf(adminConfig.actions).not.toBeAny();
expectTypeOf(adminConfig.actions).toExtend<Array<string | string[] | { action: string }>>();
// Branded: an item is `RegisteredPermissionAction | (string & Record<never, never>)`, assignable to and from `string`, not identical to it.
expectTypeOf(contentManagerConfig.actions).branded.toEqualTypeOf<string[] | undefined>();

// Without strict types, the action provider hooks accept any handler.
actionProvider.hooks.appliesPropertyToSubject.register((context: { actionId: number }) => context);
actionProvider.hooks.willRegister.register((context: { action: string }) => context);

// Without strict types, the condition provider hooks accept any handler.
declare const conditionProvider: Strapi.Registries.PackageServices['admin::permission']['conditionProvider'];
conditionProvider.hooks.willRegister.register((context: { condition: number }) => context);
