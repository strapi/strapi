// @program settings.d.ts
// A core service whose UID has a registered contract: the methods of the config take their
// parameter types from the contract, as `Core.ServiceImplementation` does for package services. A
// method that the contract does not declare keeps the types of the config.
import { expectTypeOf } from 'expect-type';
import { factories, type Core, type Schema, type Struct } from '@strapi/strapi';

// Operands wrapped in a tuple: TypeScript's error type (an unresolved type, printed as `any`)
// would otherwise make the comparison true for any other operand.
type Equal<T, U> =
  (<V>() => V extends [T] ? 1 : 2) extends <V>() => V extends [U] ? 1 : 2 ? true : false;

interface WidgetSchema extends Struct.CollectionTypeSchema {
  collectionName: 'widgets';
  info: { singularName: 'widget'; pluralName: 'widgets'; displayName: 'Widget' };
  options: { draftAndPublish: false };
  attributes: {
    name: Schema.Attribute.String;
  };
}

type WidgetContract = Core.CoreAPI.Service.ContentType<'api::widget.widget'> & {
  total(input: { boxId: string; factor: number }): Promise<number>;
  label(prefix?: string): string;
};

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Strapi {
    // eslint-disable-next-line @typescript-eslint/no-namespace
    namespace Registries {
      interface AppContentTypeSchemas {
        'api::widget.widget': WidgetSchema;
        'api::widget-free.widget-free': WidgetSchema;
      }
      // As type generation registers the `ServiceContract` of `src/api/widget/services/widget.ts`.
      interface AppServices {
        'api::widget.widget': WidgetContract;
      }
    }
  }
}

export const widgetService = factories.createCoreService('api::widget.widget', ({ strapi }) => ({
  async total({ boxId, factor }) {
    expectTypeOf<typeof boxId>().branded.toEqualTypeOf<string>();
    expectTypeOf<typeof factor>().branded.toEqualTypeOf<number>();
    // @ts-expect-error `factor` is a number: the contract types the parameters of the method.
    factor.thisMethodDoesNotExist(boxId);
    const widgets = await strapi.documents('api::widget.widget').findMany();
    return widgets.length * factor;
  },
  label(prefix) {
    expectTypeOf<typeof prefix>().branded.toEqualTypeOf<string | undefined>();
    return `${prefix ?? ''}${this.total.name}`;
  },
  // A method whose returned value reads `this`: the contract members of `this` keep their types.
  async doubled() {
    const total = await this.total({ boxId: 'a', factor: 2 });
    expectTypeOf<typeof total>().branded.toEqualTypeOf<number>();
    return total * 2;
  },
  // Not in the contract: the config types it.
  helper(value: number) {
    return value * 2;
  },
})) satisfies Core.ServiceFactory<'api::widget.widget'>;

// A parameter type that does not accept the contract's is an error.
// @ts-expect-error `boxId` is a string in the contract.
factories.createCoreService('api::widget.widget', () => ({
  async total(input: { boxId: number; factor: number }) {
    return input.factor;
  },
  label: () => '',
}));

// A config that misses a member of the contract is an error.
// @ts-expect-error `total` is missing.
factories.createCoreService('api::widget.widget', () => ({
  label: () => '',
}));

// A UID without a contract keeps the config types: its members are not checked.
factories.createCoreService('api::widget-free.widget-free', () => ({
  helper(value) {
    return value;
  },
}));

// The caller side is unchanged.
declare const strapi: Core.Strapi;
void strapi.service('api::widget.widget').total({ boxId: 'a', factor: 2 });
// @ts-expect-error `factor` is a number.
void strapi.service('api::widget.widget').total({ boxId: 'a', factor: 'two' });
