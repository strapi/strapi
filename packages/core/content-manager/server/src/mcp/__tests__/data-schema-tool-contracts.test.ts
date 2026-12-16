import { z } from '@strapi/utils';

import {
  deriveDisplayedContentTypeMcpToolDefinitions,
  buildDataSchema,
} from '../derive-content-type-mcp-tools';
import { getRequiredOnCreateFields } from '../schemas';
import { describeTool } from '../utils';
import {
  mockStrapi,
  mockContext,
  baseModel,
  makeModel,
  makeDpModel,
  makeFieldRestrictedAbility,
  type TestAttrs,
} from './mcp-fixtures.test.utils';

// ---------------------------------------------------------------------------
// `data` input-schema derivation — the contract advertised to MCP clients.
//
// What the derived tools actually expose: which fields land in the JSON Schema
// `required` array under each operation/draftAndPublish combination, and the
// required / wholesale-replace hints carried in descriptions. The schema
// construction behind these lives in the sibling `data-schema-*.test.ts` files.
// ---------------------------------------------------------------------------

describe('buildDataSchema | advertised tool contract and hints', () => {
  it('per-ct create tool uses derived data schema (non-D&P: required scalar gated)', () => {
    const model = baseModel({
      attributes: {
        title: { type: 'string', required: true },
        age: { type: 'integer' },
      } as TestAttrs,
    });
    const tools = deriveDisplayedContentTypeMcpToolDefinitions(mockStrapi, [model]);
    const createTool = tools.find((t) => t.name === 'create_article')!;

    const inputSchema = createTool.resolveInputSchema(mockContext);
    expect(inputSchema.safeParse({ data: { title: 'Hi' } }).success).toBe(true);
    expect(inputSchema.safeParse({ data: {} }).success).toBe(false); // title required
    expect(inputSchema.safeParse({ data: { title: 'Hi', age: 'old' } }).success).toBe(false); // age must be int
  });

  it('Layer B: D&P create tool accepts empty data (draft leniency)', () => {
    const model = baseModel({
      options: { draftAndPublish: true },
      attributes: {
        title: { type: 'string', required: true },
        author: {
          type: 'relation',
          relation: 'manyToOne',
          target: 'api::author.author',
          required: true,
        },
      } as TestAttrs,
    });
    const tools = deriveDisplayedContentTypeMcpToolDefinitions(mockStrapi, [model]);
    const createTool = tools.find((t) => t.name === 'create_article')!;
    const inputSchema = createTool.resolveInputSchema(mockContext);
    expect(inputSchema.safeParse({ data: {} }).success).toBe(true);
  });

  it('Layer B: update tool accepts empty/partial data for D&P and non-D&P models', () => {
    for (const dp of [true, false]) {
      const model = baseModel({
        options: { draftAndPublish: dp },
        attributes: { title: { type: 'string', required: true } } as TestAttrs,
      });
      const tools = deriveDisplayedContentTypeMcpToolDefinitions(mockStrapi, [model]);
      const updateTool = tools.find((t) => t.name === 'update_article')!;
      const inputSchema = updateTool.resolveInputSchema(mockContext);
      expect(inputSchema.safeParse({ documentId: 'abc', data: {} }).success).toBe(true);
      expect(inputSchema.safeParse({ documentId: 'abc', data: { title: 'Hi' } }).success).toBe(
        true
      );
    }
  });

  it('D&P create and update tools accept null for draft-relaxed required fields', () => {
    const model = baseModel({
      options: { draftAndPublish: true },
      attributes: {
        title: { type: 'string', required: true },
        seo: {
          type: 'component',
          component: 'shared.seo',
          required: true,
        },
      } as TestAttrs,
    });
    const tools = deriveDisplayedContentTypeMcpToolDefinitions(mockStrapi, [model]);
    const createTool = tools.find((t) => t.name === 'create_article')!;
    const updateTool = tools.find((t) => t.name === 'update_article')!;

    expect(
      createTool.resolveInputSchema(mockContext).safeParse({
        data: { title: null, seo: null },
      }).success
    ).toBe(true);
    expect(
      updateTool.resolveInputSchema(mockContext).safeParse({
        documentId: 'abc',
        data: { title: null, seo: null },
      }).success
    ).toBe(true);
  });

  it('non-D&P partial update keeps required fields non-nullable', () => {
    const model = baseModel({
      options: { draftAndPublish: false },
      attributes: {
        title: { type: 'string', required: true },
        seo: {
          type: 'component',
          component: 'shared.seo',
          required: true,
        },
      } as TestAttrs,
    });
    const tools = deriveDisplayedContentTypeMcpToolDefinitions(mockStrapi, [model]);
    const updateTool = tools.find((t) => t.name === 'update_article')!;
    const inputSchema = updateTool.resolveInputSchema(mockContext);

    expect(inputSchema.safeParse({ documentId: 'abc', data: {} }).success).toBe(true);
    expect(inputSchema.safeParse({ documentId: 'abc', data: { title: null } }).success).toBe(false);
    expect(inputSchema.safeParse({ documentId: 'abc', data: { seo: null } }).success).toBe(false);
  });

  it('Layer B: single-type write tool accepts empty/partial data', () => {
    const uid = 'api::global.global';
    const model = baseModel({
      kind: 'singleType',
      uid,
      apiID: 'global',
      options: { draftAndPublish: true },
      attributes: { title: { type: 'string', required: true } } as TestAttrs,
    });
    const tools = deriveDisplayedContentTypeMcpToolDefinitions(mockStrapi, [model]);
    const writeTool = tools.find((t) => t.name === 'write_global')!;
    const inputSchema = writeTool.resolveInputSchema(mockContext);
    expect(inputSchema.safeParse({ data: {} }).success).toBe(true);
  });

  // The collection update handler creates a new locale (and the single-type write upserts)
  // when no version exists. On a non-D&P model that create is published, so a required field
  // is enforced late — by the entity validator, not at this Zod boundary. The input schema is
  // resolved per-tool before the request, so it cannot tell an update from a locale-create /
  // first-write; it stays partial and the server remains the source of truth for the create
  // path. These tests pin that intentional late-validation contract.
  it('Layer B: non-D&P update tool accepts empty data (locale-create validated late server-side)', () => {
    const model = baseModel({
      options: { draftAndPublish: false },
      attributes: { title: { type: 'string', required: true } } as TestAttrs,
    });
    const tools = deriveDisplayedContentTypeMcpToolDefinitions(mockStrapi, [model]);
    const updateTool = tools.find((t) => t.name === 'update_article')!;
    const inputSchema = updateTool.resolveInputSchema(mockContext);
    // Passes Zod; the published locale-create path enforces `title` in the entity validator.
    expect(inputSchema.safeParse({ documentId: 'abc', data: {} }).success).toBe(true);
    // Required field still advertised via the (lifecycle-neutral) hint, not the required array.
    const jsonSchema = z.toJSONSchema(inputSchema) as {
      properties?: {
        data?: { required?: string[]; properties?: Record<string, { description?: string }> };
      };
    };
    const data = jsonSchema.properties?.data;
    expect(data?.required ?? []).not.toContain('title');
    expect(data?.properties?.title?.description).toContain(
      'when the entry already exists, omitting it keeps the current value'
    );
  });

  it('Layer B: non-D&P single-type write accepts empty data (first-write validated late server-side)', () => {
    const model = baseModel({
      kind: 'singleType',
      uid: 'api::global.global',
      apiID: 'global',
      options: { draftAndPublish: false },
      attributes: { title: { type: 'string', required: true } } as TestAttrs,
    });
    const tools = deriveDisplayedContentTypeMcpToolDefinitions(mockStrapi, [model]);
    const writeTool = tools.find((t) => t.name === 'write_global')!;
    const inputSchema = writeTool.resolveInputSchema(mockContext);
    // Passes Zod; the published first-write (upsert create) enforces `title` server-side.
    expect(inputSchema.safeParse({ data: {} }).success).toBe(true);
    const jsonSchema = z.toJSONSchema(inputSchema) as {
      properties?: {
        data?: { required?: string[]; properties?: Record<string, { description?: string }> };
      };
    };
    const data = jsonSchema.properties?.data;
    expect(data?.required ?? []).not.toContain('title');
    expect(data?.properties?.title?.description).toContain(
      'when the entry already exists, omitting it keeps the current value'
    );
  });

  it('D&P create: relaxed fields drop out of the JSON Schema required array + hint present', () => {
    const attrs = {
      title: { type: 'string', required: true },
      subtitle: { type: 'string', required: false },
    } as TestAttrs;
    const schema = buildDataSchema(mockStrapi, makeDpModel(attrs), attrs);
    const jsonSchema = z.toJSONSchema(schema) as {
      required?: string[];
      properties?: Record<string, { description?: string }>;
    };
    // title is no longer advertised as required to the agent
    expect(jsonSchema.required ?? []).not.toContain('title');
    // required-hint text is emitted for the required attribute
    expect(jsonSchema.properties?.title?.description).toContain('before publishing');
  });

  it('non-D&P create: required scalar still listed in JSON Schema required array (guard)', () => {
    const attrs = { title: { type: 'string', required: true } } as TestAttrs;
    const schema = buildDataSchema(mockStrapi, makeModel(attrs), attrs);
    const jsonSchema = z.toJSONSchema(schema) as { required?: string[] };
    expect(jsonSchema.required ?? []).toContain('title');
  });

  it('partial update: required scalar is optional but keeps the required hint (D&P + non-D&P)', () => {
    // The hint wording is mode-aware: a D&P update targets a draft (publish step), a non-D&P
    // update is partial, so an omitted required field keeps its current value.
    const cases = [
      { make: makeDpModel, hint: 'before publishing' },
      {
        make: makeModel,
        hint: 'when the entry already exists, omitting it keeps the current value',
      },
    ] as const;
    for (const { make, hint } of cases) {
      const attrs = {
        title: { type: 'string', required: true },
        subtitle: { type: 'string', required: false },
      } as TestAttrs;
      const schema = buildDataSchema(mockStrapi, make(attrs), attrs, null, {
        operation: 'update',
      });
      const jsonSchema = z.toJSONSchema(schema) as {
        required?: string[];
        properties?: Record<string, { description?: string }>;
      };
      // Nothing is hard-gated on a partial update
      expect(jsonSchema.required ?? []).toEqual([]);
      // ...but the required field is still distinguishable via the mode-aware hint
      expect(jsonSchema.properties?.title?.description).toContain(hint);
      // and the optional field carries no hint
      expect(jsonSchema.properties?.subtitle?.description ?? '').not.toContain('Marked required');
    }
  });

  it('update_* / write_* tools advertise required fields via the hint, not the required array', () => {
    const collection = baseModel({
      options: { draftAndPublish: true },
      attributes: { title: { type: 'string', required: true } } as TestAttrs,
    });
    const single = baseModel({
      kind: 'singleType',
      uid: 'api::global.global',
      apiID: 'global',
      options: { draftAndPublish: true },
      attributes: { title: { type: 'string', required: true } } as TestAttrs,
    });
    const tools = deriveDisplayedContentTypeMcpToolDefinitions(mockStrapi, [collection, single]);

    for (const name of ['update_article', 'write_global']) {
      const tool = tools.find((t) => t.name === name)!;
      const inputSchema = tool.resolveInputSchema(mockContext);
      const jsonSchema = z.toJSONSchema(inputSchema) as {
        properties?: {
          data?: { required?: string[]; properties?: Record<string, { description?: string }> };
        };
      };
      const data = jsonSchema.properties?.data;
      expect(data?.required ?? []).not.toContain('title');
      expect(data?.properties?.title?.description).toContain('before publishing');
    }
  });

  it('required Blocks field composes its own description with the hint (no clobber)', () => {
    const attrs = { body: { type: 'blocks', required: true } } as TestAttrs;
    // D&P create relaxes the required Blocks field to optional-with-hint
    const dpSchema = buildDataSchema(mockStrapi, makeDpModel(attrs), attrs);
    const dpJson = z.toJSONSchema(dpSchema) as {
      properties?: Record<string, { description?: string }>;
    };
    const dpDescription = dpJson.properties?.body?.description ?? '';
    // Blocks' own description is preserved...
    expect(dpDescription).toContain('structured rich text content');
    // ...alongside the required hint
    expect(dpDescription).toContain('before publishing');

    // Same on a partial update — here on a non-D&P model, so the hint uses neutral wording
    const partialSchema = buildDataSchema(mockStrapi, makeModel(attrs), attrs, null, {
      operation: 'update',
    });
    const partialJson = z.toJSONSchema(partialSchema) as {
      properties?: Record<string, { description?: string }>;
    };
    const partialDescription = partialJson.properties?.body?.description ?? '';
    expect(partialDescription).toContain('structured rich text content');
    expect(partialDescription).toContain(
      'when the entry already exists, omitting it keeps the current value'
    );
  });

  it('update: repeatable component and dynamic zone arrays carry the wholesale-replace hint', () => {
    // The Document Service replaces these lists wholesale on update — existing rows not
    // resent are deleted. The schema cannot enforce this, so the description must warn.
    const attrs = {
      links: { type: 'component', component: 'shared.seo', repeatable: true },
      sections: { type: 'dynamiczone', components: ['shared.seo'] },
    } as TestAttrs;
    const schema = buildDataSchema(mockStrapi, makeModel(attrs), attrs, null, {
      operation: 'update',
    });
    const jsonSchema = z.toJSONSchema(schema) as {
      properties?: Record<string, { description?: string }>;
    };
    for (const key of ['links', 'sections']) {
      const description = jsonSchema.properties?.[key]?.description ?? '';
      expect(description).toContain('permanently deleted');
      expect(description).toContain('Omit this field entirely');
      expect(description).toContain('(with its "__component" in a dynamic zone)');
    }
    // What the hint says keeps an entry: the zone schema rejects an `id` without `__component`.
    expect(schema.safeParse({ links: [{ id: 1 }] }).success).toBe(true);
    expect(schema.safeParse({ sections: [{ id: 1, __component: 'shared.seo' }] }).success).toBe(
      true
    );
    expect(schema.safeParse({ sections: [{ id: 1 }] }).success).toBe(false);
  });

  it('create: repeatable component and dynamic zone arrays carry no wholesale-replace hint', () => {
    // On create there is no existing list to truncate — the warning would be noise.
    const attrs = {
      links: { type: 'component', component: 'shared.seo', repeatable: true },
      sections: { type: 'dynamiczone', components: ['shared.seo'] },
    } as TestAttrs;
    const schema = buildDataSchema(mockStrapi, makeModel(attrs), attrs);
    const jsonSchema = z.toJSONSchema(schema) as {
      properties?: Record<string, { description?: string }>;
    };
    for (const key of ['links', 'sections']) {
      expect(jsonSchema.properties?.[key]?.description ?? '').not.toContain('permanently deleted');
    }
  });

  it('update: non-repeatable component carries no wholesale-replace hint', () => {
    // A single component is not a list — nothing to truncate.
    const attrs = { seo: { type: 'component', component: 'shared.seo' } } as TestAttrs;
    const schema = buildDataSchema(mockStrapi, makeModel(attrs), attrs, null, {
      operation: 'update',
    });
    const jsonSchema = z.toJSONSchema(schema) as {
      properties?: Record<string, { description?: string }>;
    };
    expect(jsonSchema.properties?.seo?.description ?? '').not.toContain('permanently deleted');
  });

  it('update: required repeatable component composes wholesale hint with the required hint', () => {
    const attrs = {
      links: { type: 'component', component: 'shared.seo', repeatable: true, required: true },
    } as TestAttrs;
    // Non-D&P update: required is relaxed (partial) with neutral wording; both hints compose.
    const schema = buildDataSchema(mockStrapi, makeModel(attrs), attrs, null, {
      operation: 'update',
    });
    const jsonSchema = z.toJSONSchema(schema) as {
      properties?: Record<string, { description?: string }>;
    };
    const description = jsonSchema.properties?.links?.description ?? '';
    expect(description).toContain('permanently deleted');
    expect(description).toContain(
      'when the entry already exists, omitting it keeps the current value'
    );
  });
});

/** The `data` field description of a tool's input schema, as `tools/list` shows it to a token. */
const dataDescription = (
  tool: { resolveInputSchema: (context: typeof mockContext) => z.ZodTypeAny },
  context: typeof mockContext = mockContext
): string => {
  const json = z.toJSONSchema(tool.resolveInputSchema(context)) as {
    properties?: { data?: { description?: string } };
  };
  return json.properties?.data?.description ?? '';
};

describe('update_* / write_* descriptions for a write that creates', () => {
  const attrs = {
    title: { type: 'string', required: true },
    seo: { type: 'component', component: 'shared.seo', required: true },
    items: { type: 'component', component: 'shared.seo', repeatable: true, required: true },
    blocks: { type: 'dynamiczone', components: ['shared.hero'], required: true },
    optionalItems: { type: 'component', component: 'shared.seo', repeatable: true },
    author: { type: 'relation', relation: 'manyToOne', target: 'api::a.a', required: true },
    cover: { type: 'media', required: true },
  } as TestAttrs;

  it('lists every required field on a non-D&P model, and only aggregates on a D&P one', () => {
    // A published create enforces every required field; relations and media depend on
    // `api.documents.strictRelations`, so they are left out.
    expect(getRequiredOnCreateFields(mockStrapi, makeModel(attrs), attrs)).toEqual({
      fields: ['title', 'seo', 'items', 'blocks'],
      nested: [],
    });
    // A draft create skips required scalars and single components, but the entity validator
    // still requires repeatable components and dynamic zones on every create.
    expect(getRequiredOnCreateFields(mockStrapi, makeDpModel(attrs), attrs)).toEqual({
      fields: ['items', 'blocks'],
      nested: [],
    });
  });

  it('on a D&P model, lists the required aggregates nested in components, wherever they sit', () => {
    // The update schema lets a draft replacement omit them (on an existing version the server
    // keeps update semantics), but a create validates every component sent as a creation, and
    // there they are required: `seo.links must be defined`.
    const nestedAttrs = {
      title: { type: 'string', required: true },
      seo: { type: 'component', component: 'shared.withlists' },
      rows: { type: 'component', component: 'shared.withlists', repeatable: true },
      sections: { type: 'dynamiczone', components: ['shared.hero', 'shared.withlists'] },
    } as TestAttrs;

    expect(getRequiredOnCreateFields(mockStrapi, makeDpModel(nestedAttrs), nestedAttrs)).toEqual({
      fields: [],
      nested: [
        'seo.links',
        'seo.blocks',
        'rows[].links',
        'rows[].blocks',
        'sections[shared.withlists].links',
        'sections[shared.withlists].blocks',
      ],
    });

    // Without D&P the id-less replacement already carries them in the schema.
    expect(
      getRequiredOnCreateFields(mockStrapi, makeModel(nestedAttrs), nestedAttrs).nested
    ).toEqual([]);

    const write = deriveDisplayedContentTypeMcpToolDefinitions(mockStrapi, [
      { ...makeDpModel(nestedAttrs), kind: 'singleType' },
    ]).find((tool) => tool.name.startsWith('write_'))!;
    const description = dataDescription(write);
    expect(description).toContain(
      ': inside a component you send, seo.links, seo.blocks, rows[].links'
    );
    expect(description).toContain('"[uid]" a dynamic-zone entry of that component');
  });

  it('never names a private or non-writable nested aggregate', () => {
    // `shared.guarded` holds required lists the write schema never offers: one private, one
    // not writable. Naming them would leak a private field and ask for one the agent cannot send.
    const guardedAttrs = {
      seo: { type: 'component', component: 'shared.guarded' },
    } as TestAttrs;

    expect(getRequiredOnCreateFields(mockStrapi, makeDpModel(guardedAttrs), guardedAttrs)).toEqual({
      fields: [],
      nested: ['seo.links'],
    });

    const write = deriveDisplayedContentTypeMcpToolDefinitions(mockStrapi, [
      { ...makeDpModel(guardedAttrs), kind: 'singleType' },
    ]).find((tool) => tool.name.startsWith('write_'))!;
    const json = JSON.stringify(z.toJSONSchema(write.resolveInputSchema(mockContext)));
    expect(json).toContain('seo.links');
    expect(json).not.toContain('secretLinks');
    expect(json).not.toContain('computedLinks');
    expect(write.description).not.toContain('secretLinks');
  });

  it('names only the fields a restricted token may write, in neither place for the others', () => {
    // The tool description is the same for every token, so it names no field; the `data`
    // description is resolved per token and filters the list by its permitted fields.
    const restrictedAttrs = {
      title: { type: 'string', required: true },
      secretTitle: { type: 'string', required: true },
      seo: { type: 'component', component: 'shared.withlists' },
      hiddenSeo: { type: 'component', component: 'shared.withlists' },
    } as TestAttrs;
    const model = { ...makeModel(restrictedAttrs), kind: 'singleType' as const };
    const dpModel = { ...makeDpModel(restrictedAttrs), kind: 'singleType' as const };
    const context = {
      ...mockContext,
      userAbility: makeFieldRestrictedAbility(['title', 'seo.label'], model.uid),
    };

    const writeOf = (candidate: typeof model) =>
      deriveDisplayedContentTypeMcpToolDefinitions(mockStrapi, [candidate]).find((tool) =>
        tool.name.startsWith('write_')
      )!;
    const write = writeOf(model);
    const dpWrite = writeOf(dpModel);

    expect(dataDescription(write, context)).toContain('optional: title.');
    expect(dataDescription(dpWrite, context)).toContain(
      ': inside a component you send, seo.links, seo.blocks'
    );

    for (const tool of [write, dpWrite]) {
      const json = JSON.stringify(z.toJSONSchema(tool.resolveInputSchema(context)));
      expect(json).not.toContain('secretTitle');
      expect(json).not.toContain('hiddenSeo');
      expect(tool.description).not.toContain('secretTitle');
      expect(tool.description).not.toContain('hiddenSeo');
      expect(tool.description).not.toContain('seo.links');
      expect(tool.description).toContain(
        'the "data" field description names any that you can write'
      );
    }

    // A token with every field sees them all.
    expect(dataDescription(write)).toContain('optional: title, secretTitle.');
  });

  it('leaves excluded (shared) attributes out of the fields, but keeps the paths under them', () => {
    // A new locale fills a shared key from the existing locale, but a shared list that is sent
    // non-empty is kept as sent, and its entries are validated as a creation: their nested
    // required lists are still needed.
    const localizedAttrs = {
      name: { type: 'string', required: true },
      code: { type: 'string', required: true },
      seo: { type: 'component', component: 'shared.withlists' },
      rows: { type: 'component', component: 'shared.withlists', repeatable: true, required: true },
    } as TestAttrs;
    const exclude = ['code', 'seo', 'rows'];

    expect(
      getRequiredOnCreateFields(mockStrapi, makeModel(localizedAttrs), localizedAttrs, { exclude })
    ).toEqual({ fields: ['name'], nested: [] });
    expect(
      getRequiredOnCreateFields(mockStrapi, makeDpModel(localizedAttrs), localizedAttrs, {
        exclude,
      })
    ).toEqual({
      fields: [],
      nested: ['seo.links', 'seo.blocks', 'rows[].links', 'rows[].blocks'],
    });
  });

  it('names the fields on write, whatever the D&P setting, and not on a non-localized update', () => {
    const toolsFor = (model: ReturnType<typeof makeModel>, kind: 'collectionType' | 'singleType') =>
      deriveDisplayedContentTypeMcpToolDefinitions(mockStrapi, [{ ...model, kind }]);

    // A non-localized collection type never creates on update: the document already has its
    // version. A note there would invite empty lists, which delete every stored item.
    for (const make of [makeModel, makeDpModel]) {
      const update = toolsFor(make(attrs), 'collectionType').find((tool) =>
        tool.name.startsWith('update_')
      )!;
      expect(update.description).toBe('Content-manager update for api::test.test.');
      expect(dataDescription(update)).toBe('Document field values to write.');
    }

    const dpWrite = toolsFor(makeDpModel(attrs), 'singleType').find((tool) =>
      tool.name.startsWith('write_')
    )!;
    expect(dataDescription(dpWrite)).toContain('The first write of this single type saves a draft');
    expect(dataDescription(dpWrite)).toContain(': items, blocks.');

    const write = toolsFor(makeModel(attrs), 'singleType').find((tool) =>
      tool.name.startsWith('write_')
    )!;
    expect(dataDescription(write)).toContain('published immediately');
    expect(dataDescription(write)).toContain(': title, seo, items, blocks.');

    // The tool description is static: it points to `data` and names no field.
    for (const tool of [dpWrite, write]) {
      expect(tool.description).toContain(
        'the "data" field description names any that you can write'
      );
      expect(tool.description).not.toContain('although this schema marks them optional');
      expect(tool.description).not.toContain('items');
    }

    // Create tools advertise required fields in the schema itself, so they get no note.
    const create = toolsFor(makeDpModel(attrs), 'collectionType').find((tool) =>
      tool.name.startsWith('create_')
    )!;
    expect(create.description).not.toContain('although this schema marks them optional');
    expect(dataDescription(create)).toBe('Document field values to write.');
  });

  it('adds no note when the create only requires fields a draft skips', () => {
    // A draft create skips required scalars, so with D&P on and only a required scalar there is
    // nothing to list, even though `write_*` can create.
    const plain = { title: { type: 'string', required: true } } as TestAttrs;
    const dpWrite = deriveDisplayedContentTypeMcpToolDefinitions(mockStrapi, [
      { ...makeDpModel(plain), kind: 'singleType' },
    ]).find((tool) => tool.name.startsWith('write_'))!;
    expect(dataDescription(dpWrite)).toBe('Document field values to write.');

    // Without D&P the same field is required on that create, so the note is there.
    const write = deriveDisplayedContentTypeMcpToolDefinitions(mockStrapi, [
      { ...makeModel(plain), kind: 'singleType' },
    ]).find((tool) => tool.name.startsWith('write_'))!;
    expect(dataDescription(write)).toContain('optional: title.');
  });

  it('tells localized update and write about the new-locale fill and component ids', () => {
    for (const operation of ['update', 'write']) {
      const { description } = describeTool({
        apiID: 'article',
        uid: 'api::article.article',
        operation,
        draftAndPublish: true,
        localized: true,
      });
      expect(description).toContain('may be taken from an existing locale of the same document');
      expect(description).toContain('send components without "id" when creating one');
    }

    const { description: notLocalized } = describeTool({
      apiID: 'article',
      uid: 'api::article.article',
      operation: 'write',
      draftAndPublish: true,
      localized: false,
    });
    expect(notLocalized).not.toContain('may be taken from an existing locale of the same document');
  });

  describe('on a localized model', () => {
    // `code` and `shared` are non-localized: a new locale copies them from an existing one
    // before the entity validator runs, so they are never missing on that create.
    const localizedAttrs = {
      name: { type: 'string', required: true },
      code: { type: 'string', required: true },
      items: { type: 'component', component: 'shared.seo', repeatable: true, required: true },
      shared: { type: 'component', component: 'shared.seo', repeatable: true, required: true },
    } as TestAttrs;

    const toolFor = (
      model: ReturnType<typeof makeModel>,
      kind: 'collectionType' | 'singleType',
      prefix: string
    ) => {
      const localizedModel = { ...model, kind };
      const strapi = {
        ...mockStrapi,
        contentTypes: { [localizedModel.uid]: localizedModel },
        localization: {
          isLocalizedContentType: () => true,
          getNonLocalizedAttributes: () => ['code', 'shared'],
        },
      } as unknown as typeof mockStrapi;
      const tool = deriveDisplayedContentTypeMcpToolDefinitions(strapi, [localizedModel]).find(
        (candidate) => candidate.name.startsWith(prefix)
      );
      expect(tool).toBeDefined();
      return { description: tool!.description, data: dataDescription(tool!) };
    };

    it('update lists only the localized fields a new locale needs', () => {
      const noDp = toolFor(makeModel(localizedAttrs), 'collectionType', 'update_');
      expect(noDp.data).toContain(
        'so a write that creates a new locale is published immediately: the server requires' +
          ' these fields on that create, although this schema marks them optional: name, items.'
      );
      expect(noDp.data).not.toContain('code');
      expect(noDp.description).not.toContain('name, items');
      expect(noDp.description).toContain(
        'a shared value you send is written to every locale; read the result back with get_*'
      );
      expect(noDp.description).toContain(
        'If the server still requires a missing field, the call fails with a validation error.'
      );

      const dp = toolFor(makeDpModel(localizedAttrs), 'collectionType', 'update_');
      // A D&P new locale is a draft, which skips required scalars, so the note must not promise
      // that a missing field fails the call, or that the field is named.
      expect(dp.description).toContain(
        'If the server still requires a missing field, the call fails with a validation error.'
      );
      expect(dp.description).not.toContain('names it');
      expect(dp.data).toContain('A write that creates a new locale saves a draft');
      expect(dp.data).toContain('although this schema marks them optional: items.');
      expect(dp.data).not.toContain('shared,');
    });

    it('write lists every field for the first write, and the localized ones for a new locale', () => {
      const noDp = toolFor(makeModel(localizedAttrs), 'singleType', 'write_').data;
      expect(noDp).toContain(
        'so the first write of this single type is published immediately: the server requires' +
          ' these fields on that create, although this schema marks them optional: name, code,' +
          ' items, shared. A write that creates a new locale may fill shared fields from an' +
          ' existing locale, and otherwise needs: name, items.'
      );

      const onlyShared = {
        code: { type: 'string', required: true },
      } as TestAttrs;
      expect(toolFor(makeModel(onlyShared), 'singleType', 'write_').data).toContain(
        'optional: code. A write that creates a new locale may fill shared fields from an existing' +
          ' locale instead.'
      );
    });

    it('keeps the nested paths under a shared list for a new locale (D&P)', () => {
      const attrs = {
        rows: {
          type: 'component',
          component: 'shared.withlists',
          repeatable: true,
          required: true,
        },
      } as TestAttrs;
      const strapi = {
        ...mockStrapi,
        localization: {
          isLocalizedContentType: () => true,
          getNonLocalizedAttributes: () => ['rows'],
        },
      };

      const write = (() => {
        const model = { ...makeDpModel(attrs), kind: 'singleType' as const };
        const localizedStrapi = {
          ...strapi,
          contentTypes: { [model.uid]: model },
        } as unknown as typeof mockStrapi;
        return dataDescription(
          deriveDisplayedContentTypeMcpToolDefinitions(localizedStrapi, [model]).find((tool) =>
            tool.name.startsWith('write_')
          )!
        );
      })();

      // `rows` itself is filled from the existing locale, so it is not named for a new locale,
      // but a `rows` entry that is sent still needs its required nested lists.
      expect(write).toContain(
        'A write that creates a new locale may fill shared fields from an existing locale, and' +
          ' otherwise needs: inside a component you send, rows[].links, rows[].blocks'
      );
    });
  });
});
