import * as yup from 'yup';
import * as z from 'zod/v4';

import { contentTypeForm } from '../../components/FormModal/contentType/contentTypeForm';
import { forms } from '../../components/FormModal/forms/forms';
import { formsAPI } from '../formAPI';

describe('formsAPI', () => {
  describe('makeValidator', () => {
    it('verifies the validity of a schema', () => {
      // Arrange
      const initShape = yup.object();
      const types = {
        types: {
          contentType: {
            validators: [() => ({ i18n: yup.string().required(), other: yup.number().required() })],
          },
        },
      };
      const target = ['contentType'];

      // Act
      const schema = formsAPI.makeValidator.bind(types)(target, initShape, [
        'api::country.country',
      ]);

      // Assert
      expect(() =>
        schema.validateSync({
          pluginOptions: {},
        })
      ).toThrow('pluginOptions.other is a required field');

      expect(() =>
        schema.validateSync({
          pluginOptions: {
            other: 'string, not number',
          },
        })
      ).toThrow(
        'pluginOptions.other must be a `number` type, but the final value was: `NaN` (cast from the value `"string, not number"`).'
      );

      expect(() =>
        schema.validateSync({
          pluginOptions: {
            other: 1,
            i18n: 'valid',
          },
        })
      ).not.toThrow();
    });

    it('supports Zod schemas alongside Yup schemas in plugin validators', () => {
      const initShape = yup.object();
      const types = {
        types: {
          contentType: {
            validators: [
              () => ({
                i18n: z.object({ localized: z.boolean() }),
                other: yup.number().required(),
              }),
            ],
          },
        },
      };

      const schema = formsAPI.makeValidator.bind(types)(['contentType'], initShape, [
        'api::country.country',
      ]);

      expect(() =>
        schema.validateSync({
          pluginOptions: {
            i18n: { localized: 'not-a-boolean' },
            other: 1,
          },
        })
      ).toThrow();

      expect(() =>
        schema.validateSync({
          pluginOptions: {
            i18n: { localized: true },
            other: 1,
          },
        })
      ).not.toThrow();
    });
  });

  describe('mutateContentTypeSchema', () => {
    it('should call the mutation with the correct arguments', () => {
      const mutation = jest.fn((data) => data);
      formsAPI.addContentTypeSchemaMutation(mutation);

      expect(formsAPI.contentTypeSchemaMutations).toHaveLength(1);

      const returnedData = formsAPI.mutateContentTypeSchema({ ok: true }, { ok: false });

      expect(mutation).toHaveBeenCalledWith({ ok: true }, { ok: false });
      expect(returnedData).toEqual({ ok: true });
    });
  });

  describe('extendContentType with the Basic settings tab', () => {
    const demoItem = {
      name: 'pluginOptions.demo.mode',
      type: 'text',
      intlLabel: { id: 'demo.mode', defaultMessage: 'Content availability' },
    };

    // A fresh forms API for each test: it is a module singleton
    const loadFormsAPI = () => {
      let api: typeof formsAPI;
      jest.isolateModules(() => {
        // eslint-disable-next-line @typescript-eslint/no-var-requires -- isolateModules needs a fresh CommonJS load of the singleton
        api = require('../formAPI').formsAPI;
      });

      return api!;
    };

    it('adds a plugin item after the core ones, on create and on edit', () => {
      const api = loadFormsAPI();
      api.extendContentType({ form: { base: () => [demoItem] } });

      for (const actionType of ['create', 'edit']) {
        const { sections } = forms.contentType.form.base({ actionType, extensions: api });

        expect(sections).toHaveLength(1);
        expect(sections[0].items.at(0)).toMatchObject({ name: 'displayName' });
        expect(sections[0].items.at(-1)).toBe(demoItem);
      }
    });

    it('shows the items of several plugins in the order they were registered', () => {
      const api = loadFormsAPI();
      const teamsItem = { name: 'pluginOptions.teams.owner', type: 'text' };
      api.extendContentType({ form: { base: () => [demoItem] } });
      api.extendContentType({ form: { base: () => [teamsItem] } });

      const { sections } = forms.contentType.form.base({ actionType: 'create', extensions: api });

      expect(sections[0].items.slice(-2)).toEqual([demoItem, teamsItem]);
    });

    it('lets a plugin extend only one of the two tabs', () => {
      const api = loadFormsAPI();
      api.extendContentType({ form: { base: () => [demoItem] } });
      api.extendContentType({
        form: { advanced: () => [{ name: 'pluginOptions.i18n.localized' }] },
      });

      expect(api.getBaseForm(['contentType'])).toEqual([demoItem]);
      expect(api.getAdvancedForm(['contentType'])).toEqual([
        { name: 'pluginOptions.i18n.localized' },
      ]);
    });

    const fieldAdvancedForm = (api: typeof formsAPI) =>
      forms.attribute.form.advanced({
        data: {},
        type: 'text',
        step: '0',
        extensions: api,
        forTarget: 'contentType',
        attributes: [],
      });

    it('lets a plugin extend only the Basic settings of a field, and its Advanced tab still opens', () => {
      const api = loadFormsAPI();
      api.extendFields(['text'], { form: { base: () => [] } });

      // The modal swallows a crash into an empty form, so check the core items are there
      expect(fieldAdvancedForm(api).sections.length).toBeGreaterThan(0);
    });

    it('skips a form handler that is not a function, with one error per call, and keeps booting', () => {
      const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
      const api = loadFormsAPI();

      expect(() => {
        api.extendContentType({ form: { base: [demoItem] as never } });
        api.extendFields(['text', 'string'], { form: { advanced: 'items' as never } });
        api.extendContentType({ form: { base: null as never } });
        api.extendContentType({ validator: () => ({}) });
      }).not.toThrow();

      expect(consoleError).toHaveBeenCalledWith(
        'formsAPI: extendContentType form.base is not a function and was ignored'
      );
      expect(consoleError).toHaveBeenCalledWith(
        'formsAPI: extendFields form.advanced is not a function and was ignored'
      );
      expect(consoleError).toHaveBeenCalledTimes(2);
      expect(api.getBaseForm(['contentType'])).toEqual([]);
      expect(fieldAdvancedForm(api).sections.length).toBeGreaterThan(0);

      consoleError.mockRestore();
    });

    it('skips a base handler that throws or returns no list, reports each once, and keeps the other plugins items', () => {
      const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
      const api = loadFormsAPI();
      // A string is iterable: spread, it would add one item per letter
      api.extendContentType({ form: { base: (() => 'items') as never } });
      api.extendContentType({
        form: {
          base: () => {
            throw new Error('plugin bug');
          },
        },
      });
      api.extendContentType({ form: { base: () => [demoItem] } });

      // The modal builds its form on every render
      expect(api.getBaseForm(['contentType'])).toEqual([demoItem]);
      expect(api.getBaseForm(['contentType'])).toEqual([demoItem]);
      expect(consoleError).toHaveBeenCalledWith(
        'formsAPI: a form.base handler did not return a list of items and was ignored'
      );
      expect(consoleError).toHaveBeenCalledWith(
        'formsAPI: a form.base handler threw and was ignored',
        expect.any(Error)
      );
      expect(consoleError).toHaveBeenCalledTimes(2);

      consoleError.mockRestore();
    });

    it('keeps only the items with a name, and reports the handler once', () => {
      const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
      const api = loadFormsAPI();
      // Sections, as `advanced` handlers of fields return, or items without a name
      api.extendContentType({
        form: {
          base: (() => [{ sectionTitle: null, items: [demoItem] }, demoItem, null, 'x']) as never,
        },
      });

      expect(api.getBaseForm(['contentType'])).toEqual([demoItem]);
      expect(api.getBaseForm(['contentType'])).toEqual([demoItem]);
      expect(consoleError).toHaveBeenCalledTimes(1);
      expect(consoleError).toHaveBeenCalledWith(
        'formsAPI: a form.base handler returned items without a name, which were ignored'
      );

      consoleError.mockRestore();
    });

    it('does not swallow its own report when the console throws, as it does in tests', () => {
      const api = loadFormsAPI();
      api.extendContentType({ form: { base: (() => undefined) as never } });

      // The test setup makes console.error throw, so a broken handler fails a test that renders it
      expect(() => api.getBaseForm(['contentType'])).toThrow(
        /^formsAPI: a form\.base handler did not return a list of items/
      );
    });

    it('leaves the Basic settings tab as it is without a plugin item', () => {
      const api = loadFormsAPI();
      api.extendContentType({ form: { advanced: () => [] } });

      expect(forms.contentType.form.base({ actionType: 'create', extensions: api })).toEqual(
        contentTypeForm.base.create()
      );
      expect(forms.contentType.form.base({ actionType: 'edit', extensions: api })).toEqual(
        contentTypeForm.base.edit()
      );
    });
  });

  /**
   * extendFields advanced callbacks receive `customField` in args (built-in: falsy; custom field modal: metadata).
   * @see https://github.com/strapi/strapi/pull/22521
   */
  describe('extendFields and customField in getAdvancedForm args', () => {
    it('passes falsy customField for built-in attribute forms', () => {
      const advanced = jest.fn((_args: Record<string, unknown>) => []);

      jest.isolateModules(() => {
        // eslint-disable-next-line @typescript-eslint/no-var-requires -- isolateModules needs a fresh CommonJS load of the singleton
        const { formsAPI: api } = require('../formAPI');
        api.extendFields(['text'], {
          form: { advanced },
        });

        forms.attribute.form.advanced({
          data: {},
          type: 'text',
          step: '0',
          extensions: api,
          forTarget: 'contentType',
          attributes: [],
        });
      });

      expect(advanced).toHaveBeenCalled();
      const args = advanced.mock.calls[0]?.[0];
      expect(args).toBeDefined();
      expect(args).toMatchObject({
        data: {},
        type: 'text',
        step: '0',
        forTarget: 'contentType',
      });
      expect(args!.customField == null).toBe(true);
    });

    it('passes customField metadata for custom field modals', () => {
      const advanced = jest.fn((_args: Record<string, unknown>) => []);

      jest.isolateModules(() => {
        // eslint-disable-next-line @typescript-eslint/no-var-requires -- isolateModules needs a fresh CommonJS load of the singleton
        const { formsAPI: api } = require('../formAPI');
        const mockCustomField = {
          type: 'json' as const,
          intlLabel: { id: 'test.cf', defaultMessage: 'Test' },
          options: { base: [], advanced: [] },
        };

        api.extendFields(['json'], {
          form: { advanced },
        });

        forms.customField.form.advanced({
          data: {},
          step: '0',
          customField: mockCustomField,
          extensions: api,
        });
      });

      expect(advanced).toHaveBeenCalled();
      const args = advanced.mock.calls[0]?.[0];
      expect(args).toBeDefined();
      expect(args!.customField).toMatchObject({
        type: 'json',
        intlLabel: { id: 'test.cf', defaultMessage: 'Test' },
      });
    });
  });
});
