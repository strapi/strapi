import * as z from 'zod/v4';
import {
  maxGreaterThanMin,
  maxLengthGreaterThanMinLength,
  validateUpdateSchema,
  verifyDraftAndPublishReservedAttributes,
} from '../schema';

describe('Schema', () => {
  let ctx: z.RefinementCtx & { addIssue: jest.Mock };
  let expectAddIssue: (shouldAddIssue: boolean) => void;

  beforeEach(() => {
    ctx = {
      addIssue: jest.fn(),
    } as unknown as z.RefinementCtx & { addIssue: jest.Mock };

    expectAddIssue = (shouldAddIssue: boolean) => {
      if (shouldAddIssue) {
        expect(ctx.addIssue).toHaveBeenCalled();
      } else {
        expect(ctx.addIssue).not.toHaveBeenCalled();
      }

      // so it can be ran many time inside the same test
      ctx.addIssue.mockClear();
    };
  });

  describe('validateUpdateSchema', () => {
    const schemaWithOptionalDefaults = (includeUndefined: boolean) => ({
      data: {
        components: [
          {
            action: 'create',
            uid: 'shared.hero',
            displayName: 'Hero',
            category: 'shared',
            attributes: [],
            ...(includeUndefined ? { config: undefined } : {}),
          },
        ],
        contentTypes: [
          {
            action: 'create',
            uid: 'api::article.article',
            displayName: 'Article',
            draftAndPublish: true,
            singularName: 'article',
            pluralName: 'articles',
            kind: 'singleType',
            attributes: [],
            ...(includeUndefined ? { options: undefined, pluginOptions: undefined } : {}),
          },
        ],
      },
    });

    const schemaWithSearchable = (searchable?: boolean | null) => ({
      data: {
        contentTypes: [
          {
            action: 'create',
            uid: 'api::article.article',
            displayName: 'Article',
            draftAndPublish: false,
            singularName: 'article',
            pluralName: 'articles',
            kind: 'collectionType',
            attributes: [
              {
                action: 'create',
                name: 'secret',
                properties: {
                  type: 'text',
                  private: true,
                  ...(searchable === undefined ? {} : { searchable }),
                },
              },
            ],
          },
        ],
      },
    });

    test('reports a missing schema', () => {
      expect(() => validateUpdateSchema(undefined)).toThrow('Schema is required');
    });

    test('reports a schema with the wrong type', () => {
      expect(() => validateUpdateSchema('invalid')).toThrow(
        'Invalid schema, expected an object with a data property'
      );
    });

    test('applies collection defaults when keys are absent or undefined', () => {
      expect(validateUpdateSchema({ data: {} })).toEqual({
        data: { components: [], contentTypes: [] },
      });
      expect(
        validateUpdateSchema({ data: { components: undefined, contentTypes: undefined } })
      ).toEqual({
        data: { components: [], contentTypes: [] },
      });
    });

    test.each([
      ['absent', false],
      ['present with undefined', true],
    ])('applies nested object defaults when keys are %s', (_label, includeUndefined) => {
      expect(validateUpdateSchema(schemaWithOptionalDefaults(includeUndefined))).toMatchObject({
        data: {
          components: [{ config: {} }],
          contentTypes: [{ options: {}, pluginOptions: {} }],
        },
      });
    });

    test('retains searchable when a private attribute explicitly disables search', () => {
      expect(validateUpdateSchema(schemaWithSearchable(false))).toMatchObject({
        data: {
          contentTypes: [
            {
              attributes: [
                {
                  properties: { type: 'text', private: true, searchable: false },
                },
              ],
            },
          ],
        },
      });
    });

    test('retains searchable when a private attribute explicitly enables search', () => {
      expect(validateUpdateSchema(schemaWithSearchable(true))).toMatchObject({
        data: {
          contentTypes: [
            {
              attributes: [
                {
                  properties: { type: 'text', private: true, searchable: true },
                },
              ],
            },
          ],
        },
      });
    });

    test('accepts an absent searchable property', () => {
      const schema = validateUpdateSchema(schemaWithSearchable());

      expect(schema).toMatchObject({
        data: {
          contentTypes: [
            {
              attributes: [
                {
                  properties: { type: 'text', private: true },
                },
              ],
            },
          ],
        },
      });
      expect(schema).not.toHaveProperty('data.contentTypes.0.attributes.0.properties.searchable');
    });

    test('rejects a null searchable property', () => {
      expect(() => validateUpdateSchema(schemaWithSearchable(null))).toThrow();
    });

    describe('renames', () => {
      const schemaWithRenames = (renames: unknown) => ({
        data: {
          contentTypes: [
            {
              action: 'update',
              uid: 'api::article.article',
              displayName: 'Article',
              draftAndPublish: false,
              kind: 'collectionType',
              renames,
              attributes: [{ action: 'update', name: 'heading', properties: { type: 'string' } }],
            },
          ],
        },
      });

      test('accepts valid rename hops', () => {
        expect(
          validateUpdateSchema(schemaWithRenames([{ oldName: 'title', newName: 'heading' }]))
        ).toMatchObject({
          data: { contentTypes: [{ renames: [{ oldName: 'title', newName: 'heading' }] }] },
        });
      });

      test('accepts a draft-and-publish-only reserved name as the old name of a hop', () => {
        // `status` is a legal attribute while draft and publish is off; renaming it away
        // is how a type becomes eligible to enable draft and publish.
        expect(
          validateUpdateSchema(schemaWithRenames([{ oldName: 'status', newName: 'state' }]))
        ).toMatchObject({
          data: { contentTypes: [{ renames: [{ oldName: 'status', newName: 'state' }] }] },
        });
      });

      test.each([
        ['a newline in the new name', { oldName: 'title', newName: 'heading\nprocess.exit(1)' }],
        ['a line separator in the new name', { oldName: 'title', newName: 'heading\u2028x' }],
        [
          'a name that does not match the attribute name rules',
          { oldName: 'title', newName: '1x' },
        ],
        ['an empty name', { oldName: '', newName: 'heading' }],
        ['a name longer than 64 characters', { oldName: 'title', newName: 'a'.repeat(65) }],
        ['a reserved name', { oldName: 'title', newName: 'id' }],
        ['a reserved old name', { oldName: 'documentId', newName: 'heading' }],
        ['a hop that does not change the name', { oldName: 'title', newName: 'title' }],
      ])('rejects %s', (_label, hop) => {
        expect(() => validateUpdateSchema(schemaWithRenames([hop]))).toThrow();
      });

      test('rejects more than 200 hops', () => {
        const hops = Array.from({ length: 201 }, (_value, index) => ({
          oldName: `field${index}`,
          newName: `field${index + 1}`,
        }));

        expect(() => validateUpdateSchema(schemaWithRenames(hops))).toThrow();
      });
    });

    describe('uid targetField', () => {
      let customFieldLookup: jest.Mock;

      beforeEach(() => {
        customFieldLookup = jest.fn();
        global.strapi = {
          contentTypes: {},
          get: jest.fn((name: string) =>
            name === 'custom-fields' ? { get: customFieldLookup } : {}
          ),
        } as any;
      });

      const schemaWithUid = ({
        action,
        targetField,
        target,
      }: {
        action: 'create' | 'update';
        targetField: string;
        target?: Record<string, unknown>;
      }) => ({
        data: {
          contentTypes: [
            {
              action,
              uid: 'api::article.article',
              displayName: 'Article',
              draftAndPublish: false,
              kind: 'collectionType',
              ...(action === 'create' ? { singularName: 'article', pluralName: 'articles' } : {}),
              attributes: [
                ...(target ? [{ action, name: 'heading', properties: target }] : []),
                { action, name: 'slug', properties: { type: 'uid', targetField } },
              ],
            },
          ],
        },
      });

      const colorPicker = { type: 'customField', customField: 'plugin::color-picker.color' };

      describe.each(['create', 'update'] as const)('on %s', (action) => {
        test('accepts a string target', () => {
          expect(() =>
            validateUpdateSchema(
              schemaWithUid({ action, targetField: 'heading', target: { type: 'string' } })
            )
          ).not.toThrow();
        });

        test('accepts a custom field stored as a string', () => {
          customFieldLookup.mockReturnValue({ type: 'string' });

          expect(() =>
            validateUpdateSchema(
              schemaWithUid({ action, targetField: 'heading', target: colorPicker })
            )
          ).not.toThrow();
          expect(customFieldLookup).toHaveBeenCalledWith('plugin::color-picker.color');
        });

        test('rejects a custom field stored as an integer', () => {
          customFieldLookup.mockReturnValue({ type: 'integer' });

          expect(() =>
            validateUpdateSchema(
              schemaWithUid({ action, targetField: 'heading', target: colorPicker })
            )
          ).toThrow('Invalid target type');
        });

        test('rejects an unknown custom field', () => {
          customFieldLookup.mockImplementation(() => {
            throw new Error('Could not find Custom Field: plugin::color-picker.color');
          });

          expect(() =>
            validateUpdateSchema(
              schemaWithUid({ action, targetField: 'heading', target: colorPicker })
            )
          ).toThrow('Invalid target type');
        });

        test('rejects an integer target', () => {
          expect(() =>
            validateUpdateSchema(
              schemaWithUid({ action, targetField: 'heading', target: { type: 'integer' } })
            )
          ).toThrow('Invalid target type');
        });
      });

      test('rejects a missing target on create', () => {
        expect(() =>
          validateUpdateSchema(schemaWithUid({ action: 'create', targetField: 'title' }))
        ).toThrow('Target does not exist');
      });

      test('accepts a missing target on update', () => {
        expect(() =>
          validateUpdateSchema(schemaWithUid({ action: 'update', targetField: 'title' }))
        ).not.toThrow();
      });

      test('ignores a deleted attribute with the target name on update', () => {
        expect(() =>
          validateUpdateSchema({
            data: {
              contentTypes: [
                {
                  action: 'update',
                  uid: 'api::article.article',
                  displayName: 'Article',
                  draftAndPublish: false,
                  kind: 'collectionType',
                  renames: [{ oldName: 'heading', newName: 'title' }],
                  attributes: [
                    { action: 'delete', name: 'heading' },
                    { action: 'update', name: 'title', properties: { type: 'string' } },
                    {
                      action: 'update',
                      name: 'slug',
                      properties: { type: 'uid', targetField: 'heading' },
                    },
                  ],
                },
              ],
            },
          })
        ).not.toThrow();
      });

      test('accepts a uid whose target is deleted in the same update', () => {
        expect(() =>
          validateUpdateSchema({
            data: {
              contentTypes: [
                {
                  action: 'update',
                  uid: 'api::article.article',
                  displayName: 'Article',
                  draftAndPublish: false,
                  kind: 'collectionType',
                  attributes: [
                    { action: 'delete', name: 'heading' },
                    {
                      action: 'update',
                      name: 'slug',
                      properties: { type: 'uid', targetField: 'heading' },
                    },
                  ],
                },
              ],
            },
          })
        ).not.toThrow();
      });
    });
  });

  describe('maxLengthGreaterThanMinLength', () => {
    let expectError: (value: Record<string, unknown>, shouldError: boolean) => void;

    beforeEach(() => {
      expectError = (value: Record<string, unknown>, shouldError: boolean) => {
        maxLengthGreaterThanMinLength(value, ctx);
        expectAddIssue(shouldError);
      };
    });

    test('should not add error if maxLength is strictly greater than min', () => {
      expectError({ minLength: 1, maxLength: 2 }, false);
      expectError({ minLength: 0, maxLength: 1 }, false);
      expectError({ minLength: -1, maxLength: 0 }, false);
    });

    test('should not add error if maxLength is equals to minLength', () => {
      expectError({ minLength: 1, maxLength: 1 }, false);
      expectError({ minLength: 0, maxLength: 0 }, false);
      expectError({ minLength: -1, maxLength: -1 }, false);
    });

    test('should add error if maxLength is strictly less than minLength', () => {
      expectError({ minLength: 2, maxLength: 1 }, true);
      expectError({ minLength: 1, maxLength: 0 }, true);
      expectError({ minLength: 0, maxLength: -1 }, true);
    });
  });

  describe('maxGreaterThanMin', () => {
    let expectError: (value: Record<string, unknown>, shouldError: boolean) => void;

    beforeEach(() => {
      expectError = (value: Record<string, unknown>, shouldError: boolean) => {
        maxGreaterThanMin(value, ctx);
        expectAddIssue(shouldError);
      };
    });

    test('should not add error if max is strictly greater than min', () => {
      expectError({ min: 1, max: 2 }, false);
      expectError({ min: 0, max: 1 }, false);
      expectError({ min: -1, max: 0 }, false);
    });

    test('should not add error if max is equals to min', () => {
      expectError({ min: 1, max: 1 }, false);
      expectError({ min: 0, max: 0 }, false);
      expectError({ min: -1, max: -1 }, false);
    });

    test('should add error if max is strictly less than min', () => {
      expectError({ min: 2, max: 1 }, true);
      expectError({ min: 1, max: 0 }, true);
      expectError({ min: 0, max: -1 }, true);
    });

    test('should not add error if either max or min are not numbers', () => {
      // missing
      expectError({ max: 1 }, false);
      expectError({ min: 1 }, false);

      // undefined
      expectError({ max: 1, min: undefined }, false);
      expectError({ max: undefined, min: 1 }, false);

      // not a number
      expectError({ max: 1, min: 'hello' }, false);
      expectError({ max: 'hello', min: 1 }, false);
    });
  });

  describe('verifyDraftAndPublishReservedAttributes', () => {
    let expectError: (
      value: Parameters<typeof verifyDraftAndPublishReservedAttributes>[0],
      shouldError: boolean
    ) => void;

    beforeEach(() => {
      global.strapi = {
        contentTypes: {
          'api::reservation.reservation': {
            attributes: {
              title: { type: 'string' },
              status: { type: 'enumeration', enum: ['confirmed', 'canceled'] },
            },
          },
        },
      } as any;

      expectError = (value, shouldError) => {
        verifyDraftAndPublishReservedAttributes(value, ctx);
        expectAddIssue(shouldError);
      };
    });

    test('blocks enabling draft and publish when a status attribute exists', () => {
      expectError(
        {
          action: 'update',
          uid: 'api::reservation.reservation',
          draftAndPublish: true,
          attributes: [
            {
              action: 'update',
              name: 'status',
            },
          ],
        },
        true
      );
    });

    test('allows enabling draft and publish when status is removed in the same update', () => {
      expectError(
        {
          action: 'update',
          uid: 'api::reservation.reservation',
          draftAndPublish: true,
          attributes: [{ action: 'delete', name: 'status' }],
        },
        false
      );
    });

    test('allows enabling draft and publish when status is renamed away in the same update', () => {
      expectError(
        {
          action: 'update',
          uid: 'api::reservation.reservation',
          draftAndPublish: true,
          renames: [{ oldName: 'status', newName: 'state' }],
          attributes: [{ action: 'update', name: 'state' }],
        },
        false
      );
    });

    test('allows enabling draft and publish when status is renamed away without rename hops', () => {
      expectError(
        {
          action: 'update',
          uid: 'api::reservation.reservation',
          draftAndPublish: true,
          attributes: [
            { action: 'update', name: 'title' },
            { action: 'update', name: 'state' },
          ],
        },
        false
      );
    });

    test('blocks enabling draft and publish when a rename hop drops status but the payload keeps it', () => {
      expectError(
        {
          action: 'update',
          uid: 'api::reservation.reservation',
          draftAndPublish: true,
          renames: [{ oldName: 'status', newName: 'state' }],
          attributes: [
            { action: 'update', name: 'title' },
            { action: 'update', name: 'status' },
          ],
        },
        true
      );
    });

    test('blocks enabling draft and publish when a non-configurable status is left out of the payload', () => {
      global.strapi.contentTypes['api::reservation.reservation'].attributes.status = {
        type: 'enumeration',
        enum: ['confirmed', 'canceled'],
        configurable: false,
      };

      expectError(
        {
          action: 'update',
          uid: 'api::reservation.reservation',
          draftAndPublish: true,
          attributes: [{ action: 'update', name: 'title' }],
        },
        true
      );

      expectError(
        {
          action: 'update',
          uid: 'api::reservation.reservation',
          draftAndPublish: true,
          attributes: [
            { action: 'update', name: 'title' },
            { action: 'delete', name: 'status' },
          ],
        },
        true
      );
    });

    test('blocks enabling draft and publish when a later hop renames another field onto status', () => {
      expectError(
        {
          action: 'update',
          uid: 'api::reservation.reservation',
          draftAndPublish: true,
          renames: [
            { oldName: 'status', newName: 'state' },
            { oldName: 'title', newName: 'status' },
          ],
          attributes: [
            { action: 'update', name: 'state' },
            { action: 'update', name: 'status' },
          ],
        },
        true
      );
    });

    test('accepts a full update that renames status away while enabling draft and publish', () => {
      expect(
        validateUpdateSchema({
          data: {
            contentTypes: [
              {
                action: 'update',
                uid: 'api::reservation.reservation',
                displayName: 'Reservation',
                draftAndPublish: true,
                kind: 'collectionType',
                renames: [{ oldName: 'status', newName: 'state' }],
                attributes: [
                  { action: 'update', name: 'title', properties: { type: 'string' } },
                  {
                    action: 'update',
                    name: 'state',
                    properties: { type: 'enumeration', enum: ['confirmed', 'canceled'] },
                  },
                ],
              },
            ],
          },
        })
      ).toMatchObject({
        data: {
          contentTypes: [
            { draftAndPublish: true, renames: [{ oldName: 'status', newName: 'state' }] },
          ],
        },
      });
    });

    test('allows draft and publish when no reserved attributes are present', () => {
      expectError(
        {
          action: 'create',
          draftAndPublish: true,
          attributes: [{ action: 'create', name: 'title' }],
        },
        false
      );
    });
  });
  describe('status attribute with draftAndPublish', () => {
    const createContentTypePayload = (draftAndPublish: boolean) => ({
      data: {
        contentTypes: [
          {
            action: 'create',
            uid: 'api::blog.blog',
            displayName: 'Blog',
            singularName: 'blog',
            pluralName: 'blogs',
            kind: 'collectionType',
            draftAndPublish,
            attributes: [
              {
                action: 'create',
                name: 'status',
                properties: {
                  type: 'enumeration',
                  enum: ['draft', 'published'],
                },
              },
            ],
          },
        ],
      },
    });
    let previousStrapi: unknown;

    beforeEach(() => {
      previousStrapi = (global as any).strapi;
      (global as any).strapi = {
        plugins: {},
        contentTypes: {
          'api::blog.blog': {
            uid: 'api::blog.blog',
            options: { draftAndPublish: false },
            attributes: {
              title: { type: 'string' },
            },
          },
          'api::tag.tag': {
            uid: 'api::tag.tag',
            options: { draftAndPublish: true },
            attributes: {
              name: { type: 'string' },
            },
          },
        },
        components: {
          'default.hero': {
            uid: 'default.hero',
            attributes: {
              title: { type: 'string' },
            },
          },
        },
      };
    });

    afterEach(() => {
      if (previousStrapi === undefined) {
        delete (global as any).strapi;
      } else {
        (global as any).strapi = previousStrapi;
      }
    });

    test('allows creating a status attribute when draftAndPublish is false', () => {
      expect(() => validateUpdateSchema(createContentTypePayload(false))).not.toThrow();
    });

    test('rejects creating a status attribute when draftAndPublish is true with reserved-name error', () => {
      expect(() => validateUpdateSchema(createContentTypePayload(true))).toThrow(
        /Attribute name is reserved/
      );
    });

    test('rejects adding a status attribute to an existing draftAndPublish type with reserved-name error', () => {
      expect(() =>
        validateUpdateSchema({
          data: {
            contentTypes: [
              {
                action: 'update',
                uid: 'api::tag.tag',
                displayName: 'Tag',
                kind: 'collectionType',
                draftAndPublish: true,
                attributes: [
                  {
                    action: 'create',
                    name: 'status',
                    properties: { type: 'string' },
                  },
                ],
              },
            ],
          },
        })
      ).toThrow(/Attribute name is reserved/);
    });

    const renameAttributePayload = (draftAndPublish: boolean, uid = 'api::blog.blog') => ({
      data: {
        contentTypes: [
          {
            action: 'update',
            uid,
            displayName: uid === 'api::tag.tag' ? 'Tag' : 'Blog',
            kind: 'collectionType',
            draftAndPublish,
            renames: [{ oldName: 'title', newName: 'status' }],
            attributes: [
              {
                action: 'update',
                name: 'status',
                properties: {
                  type: 'string',
                },
              },
            ],
          },
        ],
      },
    });

    test('allows renaming an attribute to status when draftAndPublish is false', () => {
      expect(() => validateUpdateSchema(renameAttributePayload(false))).not.toThrow();
    });

    test('rejects renaming an attribute to status when draftAndPublish is true', () => {
      expect(() => validateUpdateSchema(renameAttributePayload(true))).toThrow(
        /Attribute name is reserved/
      );
    });

    test('rejects renaming an attribute to status on an existing draftAndPublish type with reserved-name error', () => {
      expect(() => validateUpdateSchema(renameAttributePayload(true, 'api::tag.tag'))).toThrow(
        /Attribute name is reserved/
      );
    });

    test('still rejects creating or renaming a component attribute to status', () => {
      expect(() =>
        validateUpdateSchema({
          data: {
            components: [
              {
                action: 'create',
                uid: 'default.card',
                category: 'default',
                displayName: 'Card',
                attributes: [
                  {
                    action: 'create',
                    name: 'status',
                    properties: { type: 'string' },
                  },
                ],
              },
            ],
          },
        })
      ).toThrow(/Attribute name is reserved/);

      expect(() =>
        validateUpdateSchema({
          data: {
            components: [
              {
                action: 'update',
                uid: 'default.hero',
                category: 'default',
                displayName: 'Hero',
                renames: [{ oldName: 'title', newName: 'status' }],
                attributes: [
                  {
                    action: 'update',
                    name: 'status',
                    properties: { type: 'string' },
                  },
                ],
              },
            ],
          },
        })
      ).toThrow(/Attribute name is reserved/);
    });
  });
});
