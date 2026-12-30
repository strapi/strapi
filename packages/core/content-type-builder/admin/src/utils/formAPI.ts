import cloneDeep from 'lodash/cloneDeep';
import get from 'lodash/get';
import * as yup from 'yup';

import type * as z from 'zod/v4';

type YupObjectShape = Parameters<ReturnType<typeof yup.object>['shape']>[0];
type YupObjectSchema = ReturnType<typeof yup.object>;
type PluginValidatorShape = Record<string, yup.AnySchema | z.ZodType>;
type FormSection = unknown;
type FormExtensionHandler = (props?: unknown) => FormSection[];
type FormValidator = (args: unknown[]) => PluginValidatorShape;
type ContentTypeSchemaMutation = (
  data: Record<string, unknown>,
  initialData: Record<string, unknown>
) => Record<string, unknown>;

type ExtensionForm = {
  advanced: FormExtensionHandler[];
  base: FormExtensionHandler[];
};

type ExtensionDefinition = {
  validators: FormValidator[];
  form: ExtensionForm;
};

type ExtensionInput = {
  validator?: FormValidator;
  /** Items added to the Basic settings tab (`base`) and the Advanced settings tab (`advanced`) */
  form?: {
    advanced?: FormExtensionHandler;
    base?: FormExtensionHandler;
  };
};

/**
 * A plugin may extend only one tab. A handler that is not a function is skipped with an error in
 * the console rather than refused: plugins written for the older API must keep booting. It is an
 * error, not a warning: the plugin's validator still runs and can refuse a save for an item that
 * never shows.
 */
const getFormHandler = (handler: unknown, label: string): FormExtensionHandler | undefined => {
  if (handler === undefined || handler === null) {
    return undefined;
  }

  if (typeof handler !== 'function') {
    console.error(`formsAPI: ${label} is not a function and was ignored`);

    return undefined;
  }

  return handler as FormExtensionHandler;
};

// The modal builds its form on every render: each broken handler is reported once
const reportedBrokenHandlers = new WeakSet<FormExtensionHandler>();

const reportBrokenHandlerOnce = (handler: FormExtensionHandler, ...message: unknown[]) => {
  if (reportedBrokenHandlers.has(handler)) {
    return;
  }

  reportedBrokenHandlers.add(handler);
  console.error(...message);
};

const isZodSchema = (schema: unknown): schema is z.ZodType =>
  typeof schema === 'object' &&
  schema !== null &&
  '_zod' in schema &&
  typeof (schema as z.ZodType).safeParse === 'function';

const toYupShape = (shape: PluginValidatorShape): YupObjectShape => {
  const result: YupObjectShape = {};

  for (const [key, schema] of Object.entries(shape)) {
    if (isZodSchema(schema)) {
      result[key] = yup.mixed().test('zod', function (value) {
        const parsed = schema.safeParse(value);
        if (parsed.success) {
          return true;
        }
        const issue = parsed.error.issues[0];
        const subPath = issue.path.length ? `${this.path}.${issue.path.join('.')}` : this.path;
        return this.createError({ path: subPath, message: issue.message });
      });
    } else {
      result[key] = schema;
    }
  }

  return result;
};

// The modal reads `name` on every item, to show its value and errors
const isFormItem = (item: unknown): item is { name: string } =>
  typeof item === 'object' &&
  item !== null &&
  typeof (item as { name?: unknown }).name === 'string';

export type FormAPI = {
  components: {
    inputs: Record<string, unknown>;
    add: ({ id, component }: { id: string; component: unknown }) => void;
  };
  types: {
    attribute: {
      [key: string]: ExtensionDefinition;
    };
    contentType: ExtensionDefinition;
    component: ExtensionDefinition;
  };
  contentTypeSchemaMutations: ContentTypeSchemaMutation[];
  addContentTypeSchemaMutation: (cb: ContentTypeSchemaMutation) => void;
  extendContentType: (data: ExtensionInput) => void;
  extendFields: (fields: string[], data: ExtensionInput) => void;
  getAdvancedForm: (target: string[], props?: unknown) => FormSection[];
  getBaseForm: (target: string[], props?: unknown) => FormSection[];
  makeCustomFieldValidator: (
    attributeShape: YupObjectSchema,
    validator: FormValidator | undefined,
    ...validatorArgs: unknown[]
  ) => YupObjectSchema;
  makeValidator: (
    target: string[],
    initShape: YupObjectSchema,
    ...args: unknown[]
  ) => YupObjectSchema;
  mutateContentTypeSchema: (
    data: Record<string, unknown>,
    initialData: Record<string, unknown>
  ) => Record<string, unknown>;
};

export const formsAPI: FormAPI = {
  components: {
    inputs: {},
    add({ id, component }) {
      if (this.inputs[id] === undefined) {
        this.inputs[id] = component;
      }
    },
  },
  types: {
    attribute: {
      // test: {
      //   validators: [],
      //   form: {
      //     advanced: [
      //       /* cb */
      //     ],
      //     base: [
      //       /* cb */
      //     ],
      //   },
      // },
    },
    contentType: {
      validators: [],
      form: {
        advanced: [],
        base: [],
      },
    },
    component: {
      validators: [],
      form: {
        advanced: [],
        base: [],
      },
    },
  },
  contentTypeSchemaMutations: [],
  addContentTypeSchemaMutation(cb) {
    this.contentTypeSchemaMutations.push(cb);
  },
  extendContentType({ validator, form = {} }) {
    const { contentType } = this.types;
    const advanced = getFormHandler(form.advanced, 'extendContentType form.advanced');
    const base = getFormHandler(form.base, 'extendContentType form.base');

    if (validator !== undefined) {
      contentType.validators.push(validator);
    }
    if (advanced) {
      contentType.form.advanced.push(advanced);
    }
    if (base) {
      contentType.form.base.push(base);
    }
  },
  extendFields(fields, { validator, form = {} }) {
    const formType = this.types.attribute;
    const advanced = getFormHandler(form.advanced, 'extendFields form.advanced');
    const base = getFormHandler(form.base, 'extendFields form.base');

    fields.forEach((field) => {
      if (!formType[field]) {
        formType[field] = {
          validators: [],
          form: {
            advanced: [/* cb */],
            base: [/* cb */],
          },
        };
      }

      if (validator !== undefined) {
        formType[field].validators.push(validator);
      }
      if (advanced) {
        formType[field].form.advanced.push(advanced);
      }
      if (base) {
        formType[field].form.base.push(base);
      }
    });
  },

  getAdvancedForm(target, props = null) {
    const advancedForms = get(
      this.types,
      [...target, 'form', 'advanced'],
      []
    ) as FormExtensionHandler[];
    const sectionsToAdd = advancedForms.reduce<FormSection[]>((acc, current) => {
      const sections = current(props);

      return [...acc, ...sections];
    }, []);

    return sectionsToAdd;
  },

  getBaseForm(target, props = null) {
    const baseForms = get(this.types, [...target, 'form', 'base'], []) as FormExtensionHandler[];

    // These handlers were never called before: one that throws or returns no list is skipped, so a
    // plugin written for the older API cannot break the modal. The modal builds its form on every
    // render, so each handler is reported once.
    return baseForms.reduce<FormSection[]>((acc, current) => {
      let items: unknown;

      try {
        items = current(props);
      } catch (error) {
        reportBrokenHandlerOnce(
          current,
          'formsAPI: a form.base handler threw and was ignored',
          error
        );

        return acc;
      }

      // Reports run outside the try: one that throws, as console.error does in tests, is not
      // swallowed
      if (!Array.isArray(items)) {
        reportBrokenHandlerOnce(
          current,
          'formsAPI: a form.base handler did not return a list of items and was ignored'
        );

        return acc;
      }

      // Sections, or items without a name, would crash the modal
      const formItems = items.filter(isFormItem);

      if (formItems.length < items.length) {
        reportBrokenHandlerOnce(
          current,
          'formsAPI: a form.base handler returned items without a name, which were ignored'
        );
      }

      return [...acc, ...formItems];
    }, []);
  },

  makeCustomFieldValidator(attributeShape, validator, ...validatorArgs) {
    // When no validator, return the attribute shape
    if (validator === undefined) {
      return attributeShape;
    }

    // Otherwise extend the shape with the provided validator
    return attributeShape.shape({
      options: yup.object().shape(toYupShape(validator(validatorArgs))),
    });
  },

  makeValidator(target, initShape, ...args) {
    const validators = get(this.types, [...target, 'validators'], []) as FormValidator[];

    const pluginOptionsShape = validators.reduce<YupObjectShape>((acc, current) => {
      const pluginOptionShape = toYupShape(current(args));

      return { ...acc, ...pluginOptionShape };
    }, {});

    return initShape.shape({ pluginOptions: yup.object().shape(pluginOptionsShape) });
  },
  mutateContentTypeSchema(data: Record<string, unknown>, initialData: Record<string, unknown>) {
    let enhancedData = cloneDeep(data);

    const refData = cloneDeep(initialData);

    this.contentTypeSchemaMutations.forEach((cb) => {
      enhancedData = cb(enhancedData, refData);
    });

    return enhancedData;
  },
};
