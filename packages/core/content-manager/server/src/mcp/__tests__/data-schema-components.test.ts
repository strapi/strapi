import { z } from '@strapi/utils';

import { buildDataSchema } from '../derive-content-type-mcp-tools';
import { mockStrapi, makeModel, makeDpModel, type TestAttrs } from './mcp-fixtures.test.utils';

// ---------------------------------------------------------------------------
// `data` input-schema derivation — components and dynamic zones.
//
// The id-patch / id-less-create union that mirrors the server's
// `updateOrCreateComponent` dispatch, the `__component`-discriminated dynamic-zone
// union, component id validation, and recursion/cycle fallbacks. The hints and
// JSON Schema these produce at tool level live in
// `data-schema-tool-contracts.test.ts`; scalars in `data-schema-scalars.test.ts`;
// relations and media in `data-schema-relations.test.ts`.
// ---------------------------------------------------------------------------

describe('buildDataSchema | components and dynamic zones', () => {
  it('maps component attribute to a structured object schema', () => {
    const attrs = { seo: { type: 'component', component: 'shared.seo' } } as TestAttrs;
    const schema = buildDataSchema(mockStrapi, makeModel(attrs), attrs);
    // Valid shape: all fields from shared.seo
    expect(
      schema.safeParse({ seo: { title: 'My title', description: 'desc', url: '/foo' } }).success
    ).toBe(true);
    // Unknown key on the component object is rejected (strict mode)
    expect(schema.safeParse({ seo: { title: 'x', unknownKey: 'bad' } }).success).toBe(false);
    // Wrong type rejected
    expect(schema.safeParse({ seo: 'not-an-object' }).success).toBe(false);
  });

  it('component schema produces non-empty JSON Schema properties (regression)', () => {
    const attrs = { seo: { type: 'component', component: 'shared.seo' } } as TestAttrs;
    const schema = buildDataSchema(mockStrapi, makeModel(attrs), attrs);
    const jsonSchema = z.toJSONSchema(schema) as {
      properties?: {
        seo?: {
          anyOf?: {
            type?: string;
            properties?: { title?: { type?: string | string[] } };
          }[];
        };
      };
    };
    // Optional attributes are nullable (the server accepts a clear on any non-required field):
    // the component is an `anyOf` of its object shape and `null`, and a scalar leaf is
    // `type: [<type>, 'null']`. The object branch must still carry the component's attributes —
    // the regression guarded here is an *empty* properties map, which the nullable wrapper must
    // not reintroduce.
    const seo = jsonSchema.properties?.seo;
    expect(seo?.anyOf).toContainEqual({ type: 'null' });
    const objectBranch = seo?.anyOf?.find((b) => b.properties !== undefined);
    expect(objectBranch?.properties?.title?.type).toEqual(['string', 'null']);
  });

  it('repeatable component maps to array of structured objects', () => {
    const attrs = {
      tags: { type: 'component', component: 'shared.seo', repeatable: true },
    } as TestAttrs;
    const schema = buildDataSchema(mockStrapi, makeModel(attrs), attrs);
    expect(schema.safeParse({ tags: [{ title: 'a' }, { title: 'b' }] }).success).toBe(true);
    expect(schema.safeParse({ tags: { title: 'a' } }).success).toBe(false); // must be array
    expect(schema.safeParse({ tags: [{ title: 'a', unknownKey: 'x' }] }).success).toBe(false);
  });

  it('nested component attributes recurse', () => {
    const attrs = { nested: { type: 'component', component: 'shared.nested' } } as TestAttrs;
    const schema = buildDataSchema(mockStrapi, makeModel(attrs), attrs);
    // valid nested shape
    expect(
      schema.safeParse({
        nested: { label: 'hi', inner: { title: 't', description: 'd', url: '/u' } },
      }).success
    ).toBe(true);
    // wrong type on nested sub-component
    expect(schema.safeParse({ nested: { label: 'hi', inner: 'not-an-object' } }).success).toBe(
      false
    );
  });

  it('D&P create: required scalar inside a component is relaxed (mode propagates)', () => {
    const attrs = { seo: { type: 'component', component: 'shared.reqseo' } } as TestAttrs;
    const schema = buildDataSchema(mockStrapi, makeDpModel(attrs), attrs);
    // Passing the component but omitting its required scalar — accepted post-fix.
    expect(schema.safeParse({ seo: {} }).success).toBe(true);
    // Required nested relation is also relaxed (divergence coverage, not propagation proof).
    expect(schema.safeParse({ seo: { title: 't' } }).success).toBe(true);
  });

  it('partial update: required scalar inside a component is relaxed on the id patch branch', () => {
    const attrs = { seo: { type: 'component', component: 'shared.reqseo' } } as TestAttrs;
    const schema = buildDataSchema(mockStrapi, makeModel(attrs), attrs, null, {
      operation: 'update',
    });
    // With an id the server UPDATEs that row, so omitting the required scalar is a no-op edit.
    expect(schema.safeParse({ seo: { id: 42 } }).success).toBe(true);
    expect(schema.safeParse({ seo: { id: 42, title: 't' } }).success).toBe(true);
    // String ids (documentId-style keys / numeric strings from JSON clients) are accepted too.
    expect(schema.safeParse({ seo: { id: '42' } }).success).toBe(true);
  });

  it('partial update: id-less component is validated as a create (replacement, not a patch)', () => {
    // Regression: an id-less component makes the server DELETE the old row and CREATE a new
    // one, so blanket update-optionality would let `{ seo: {} }` persist a replacement missing
    // required nested fields. The create branch must gate it.
    const attrs = { seo: { type: 'component', component: 'shared.reqseo' } } as TestAttrs;
    const schema = buildDataSchema(mockStrapi, makeModel(attrs), attrs, null, {
      operation: 'update',
    });
    expect(schema.safeParse({ seo: {} }).success).toBe(false);
    // Supplying the required scalar satisfies the create branch (the required nested relation
    // is never hard-gated — flag-dependent, lenient by default).
    expect(schema.safeParse({ seo: { title: 't' } }).success).toBe(true);
  });

  it('D&P partial update: id-less component replacement stays lenient (draft target)', () => {
    // A D&P update edits the draft, and drafts skip required validation — so the create
    // branch is relaxed here too, matching admin draft behaviour.
    const attrs = { seo: { type: 'component', component: 'shared.reqseo' } } as TestAttrs;
    const schema = buildDataSchema(mockStrapi, makeDpModel(attrs), attrs, null, {
      operation: 'update',
    });
    expect(schema.safeParse({ seo: {} }).success).toBe(true);
    expect(schema.safeParse({ seo: { id: 42 } }).success).toBe(true);
  });

  it('a failed component union names the failing field of the branch chosen by "id"', () => {
    const attrs = { seo: { type: 'component', component: 'shared.reqseo' } } as TestAttrs;
    const schema = buildDataSchema(mockStrapi, makeModel(attrs), attrs, null, {
      operation: 'update',
    });

    // A plain union reported only `Invalid input` at `seo`, which an agent cannot act on.
    const replacement = schema.safeParse({ seo: {} });
    expect(replacement.success).toBe(false);
    const [replacementIssue] = replacement.error!.issues;
    expect(replacementIssue.path).toEqual(['seo']);
    expect(replacementIssue.message).toContain('component without "id"');
    expect(replacementIssue.message).toContain('title:');

    // With an `id` the patch branch is the one reported, not the replacement's required fields.
    const patch = schema.safeParse({ seo: { id: 0 } });
    expect(patch.success).toBe(false);
    const message = patch.error!.issues.map((issue) => issue.message).join(' ');
    expect(message).not.toContain('title:');
  });

  it('a non-object component value reports "expected a component object"', () => {
    const attrs = { seo: { type: 'component', component: 'shared.reqseo' } } as TestAttrs;
    const schema = buildDataSchema(mockStrapi, makeModel(attrs), attrs, null, {
      operation: 'update',
    });

    // Neither branch fits a string or an array, so the replacement branch's issues would only
    // confuse: the union names what it expected instead.
    for (const value of ['not-an-object', ['x'], 42]) {
      const result = schema.safeParse({ seo: value });
      expect(result.success).toBe(false);
      const [issue] = result.error!.issues;
      expect(issue.path).toEqual(['seo']);
      expect(issue.message).toBe('expected a component object');
    }
  });

  it.each([
    ['create', makeModel, {}],
    ['update', makeModel, { operation: 'update' as const }],
    ['D&P update', makeDpModel, { operation: 'update' as const }],
  ])(
    '%s: private, non-writable and hidden component fields are not offered',
    (_label, make, options) => {
      const attrs = {
        seo: { type: 'component', component: 'shared.guarded' },
        rows: { type: 'component', component: 'shared.guarded', repeatable: true },
      } as TestAttrs;
      const schema = buildDataSchema(mockStrapi, make(attrs), attrs, null, options);

      const json = JSON.stringify(z.toJSONSchema(schema));
      for (const key of ['secret', 'computed', 'internal', 'secretLinks', 'computedLinks']) {
        expect(json).not.toContain(`"${key}"`);
      }
      expect(json).toContain('"label"');

      // Strict objects reject them like any unknown key.
      for (const key of ['secret', 'computed', 'internal']) {
        expect(schema.safeParse({ seo: { label: 'a', links: [], [key]: 'x' } }).success).toBe(
          false
        );
        expect(schema.safeParse({ rows: [{ label: 'a', links: [], [key]: 'x' }] }).success).toBe(
          false
        );
      }
      expect(schema.safeParse({ seo: { label: 'a', links: [] } }).success).toBe(true);
    }
  );

  it.each([
    ['update', makeModel],
    ['D&P update', makeDpModel],
  ])('%s: the "id" patch branch rejects guarded component fields', (_label, make) => {
    const attrs = {
      seo: { type: 'component', component: 'shared.guarded' },
      rows: { type: 'component', component: 'shared.guarded', repeatable: true },
    } as TestAttrs;
    const schema = buildDataSchema(mockStrapi, make(attrs), attrs, null, { operation: 'update' });

    // The same patches parse without the guarded key, so the key is what gets them rejected.
    expect(schema.safeParse({ seo: { id: 1, label: 'a' } }).success).toBe(true);
    expect(schema.safeParse({ rows: [{ id: 1, label: 'a' }] }).success).toBe(true);
    for (const key of ['secret', 'computed', 'internal']) {
      expect(schema.safeParse({ seo: { id: 1, label: 'a', [key]: 'x' } }).success).toBe(false);
      expect(schema.safeParse({ rows: [{ id: 1, label: 'a', [key]: 'x' }] }).success).toBe(false);
    }
  });

  it('advertises a component id pattern that rejects what the parser rejects', () => {
    const attrs = { seo: { type: 'component', component: 'shared.seo' } } as TestAttrs;
    const schema = buildDataSchema(mockStrapi, makeModel(attrs), attrs, null, {
      operation: 'update',
    });

    const json = JSON.stringify(z.toJSONSchema(schema, { io: 'input' }));
    expect(json).toContain(JSON.stringify('^[1-9]\\d*$'));
    expect(schema.safeParse({ seo: { id: '10' } }).success).toBe(true);
    for (const id of ['0', '00', '-1']) {
      expect(schema.safeParse({ seo: { id } }).success).toBe(false);
    }
  });

  it('component union description follows the draft leniency of the replacement', () => {
    const attrs = { seo: { type: 'component', component: 'shared.reqseo' } } as TestAttrs;
    const describe = (make: typeof makeModel) => {
      const json = z.toJSONSchema(
        buildDataSchema(mockStrapi, make(attrs), attrs, null, { operation: 'update' })
      ) as { properties?: Record<string, { description?: string }> };
      return json.properties?.seo?.description ?? '';
    };

    // Non-D&P: the replacement is validated as a creation.
    expect(describe(makeModel)).toContain('must include the required fields');
    // D&P: `{ seo: {} }` parses, so the description must not promise required fields; it says
    // what happens to them instead.
    expect(describe(makeDpModel)).not.toContain('must include the required fields');
    expect(describe(makeDpModel)).toContain(
      'omitted fields are not kept from the component it replaces'
    );
    // Both say that an `id` does not apply when the call creates the locale.
    for (const make of [makeModel, makeDpModel]) {
      expect(describe(make)).toContain('only applies to a locale that already exists');
    }
  });

  it('component, repeatable item and dynamic-zone entry descriptions make no shared-fill claim', () => {
    // What i18n fills on a new locale depends on the attribute type and on the other locale, so
    // the schema says nothing about it: the tool description points to `get_*` instead.
    const attrs = {
      seo: { type: 'component', component: 'shared.reqseo' },
      rows: { type: 'component', component: 'shared.reqseo', repeatable: true },
      sections: { type: 'dynamiczone', components: ['shared.hero', 'shared.seo'] },
    } as TestAttrs;

    for (const make of [makeModel, makeDpModel]) {
      const json = JSON.stringify(
        z.toJSONSchema(
          buildDataSchema(mockStrapi, make(attrs), attrs, null, { operation: 'update' })
        )
      );
      expect(json).toContain('not kept from the component it replaces');
      expect(json).not.toMatch(/existing locale|left empty/);
    }
  });

  it('D&P update: an id-less replacement may omit its nested required aggregates', () => {
    // On a draft the entity validator keeps update semantics for an id-less component
    // (`getComponentCreateOrUpdate` only switches non-draft writes to creation), so nested
    // required repeatable components and dynamic zones may be absent.
    const attrs = { box: { type: 'component', component: 'shared.withlists' } } as TestAttrs;
    const dpUpdate = buildDataSchema(mockStrapi, makeDpModel(attrs), attrs, null, {
      operation: 'update',
    });
    expect(dpUpdate.safeParse({ box: { label: 'x' } }).success).toBe(true);

    // Without D&P the replacement is a creation, which requires them.
    const update = buildDataSchema(mockStrapi, makeModel(attrs), attrs, null, {
      operation: 'update',
    });
    expect(update.safeParse({ box: { label: 'x' } }).success).toBe(false);
    expect(update.safeParse({ box: { label: 'x', links: [], blocks: [] } }).success).toBe(true);

    // A D&P *create* still requires them: the entity validator requires aggregates on create.
    const dpCreate = buildDataSchema(mockStrapi, makeDpModel(attrs), attrs);
    expect(dpCreate.safeParse({ box: { label: 'x' } }).success).toBe(false);
  });

  it('partial update: repeatable component mixes id patches and id-less creates per item', () => {
    const attrs = {
      seos: { type: 'component', component: 'shared.reqseo', repeatable: true },
    } as TestAttrs;
    const schema = buildDataSchema(mockStrapi, makeModel(attrs), attrs, null, {
      operation: 'update',
    });
    // Keep one row by id, add a fully-specified new one.
    expect(schema.safeParse({ seos: [{ id: 7 }, { title: 'new' }] }).success).toBe(true);
    // An id-less item missing its required scalar is rejected — it would be created empty.
    expect(schema.safeParse({ seos: [{ id: 7 }, {}] }).success).toBe(false);
  });

  it('update: component union rejects unknown keys on both branches', () => {
    const attrs = { seo: { type: 'component', component: 'shared.reqseo' } } as TestAttrs;
    const schema = buildDataSchema(mockStrapi, makeModel(attrs), attrs, null, {
      operation: 'update',
    });
    expect(schema.safeParse({ seo: { id: 42, nope: 'x' } }).success).toBe(false);
    expect(schema.safeParse({ seo: { title: 't', nope: 'x' } }).success).toBe(false);
  });

  it('update: component union produces valid JSON Schema with both branches', () => {
    const attrs = { seo: { type: 'component', component: 'shared.reqseo' } } as TestAttrs;
    const schema = buildDataSchema(mockStrapi, makeModel(attrs), attrs, null, {
      operation: 'update',
    });
    const jsonSchema = z.toJSONSchema(schema, { io: 'input' }) as {
      properties?: Record<
        string,
        {
          description?: string;
          anyOf?: { type?: string; required?: string[]; anyOf?: { required?: string[] }[] }[];
        }
      >;
    };
    const seo = jsonSchema.properties?.seo;
    // Nullability nests rather than flattens: the property is `[<patch|create union>, null]`,
    // with the patch/create union preserved intact as the first branch. The `null` branch comes
    // from this component not being required — the server accepts a clear on any such field.
    expect(seo?.anyOf).toHaveLength(2);
    expect(seo?.anyOf?.[1]).toEqual({ type: 'null' });
    const union = seo?.anyOf?.[0]?.anyOf;
    expect(union).toHaveLength(2);
    // Patch branch requires id; create branch requires the component's required scalar.
    expect(union?.[0]?.required).toContain('id');
    expect(union?.[1]?.required).toContain('title');
    // The agent-facing explanation of the two branches survives the nullable wrapper.
    expect(seo?.description).toContain('Include "id" to update an existing component in place');
    expect(seo?.description).toContain('Omit "id" to replace it');
  });

  it('create: component has no id branch (only the object and null shapes)', () => {
    const attrs = { seo: { type: 'component', component: 'shared.reqseo' } } as TestAttrs;
    const schema = buildDataSchema(mockStrapi, makeModel(attrs), attrs);
    const jsonSchema = z.toJSONSchema(schema, { io: 'input' }) as {
      properties?: Record<
        string,
        { anyOf?: { type?: string; required?: string[] }[]; properties?: Record<string, unknown> }
      >;
    };
    // Create has no patch/create split — just the object shape and the `null` clear, so there
    // is no `id`-bearing branch.
    const branches = jsonSchema.properties?.seo?.anyOf;
    expect(branches).toHaveLength(2);
    expect(branches?.[1]).toEqual({ type: 'null' });
    expect(branches?.[0]?.required).toContain('title');
    // No id is accepted on create — the row does not exist yet.
    expect(schema.safeParse({ seo: { id: 42, title: 't' } }).success).toBe(false);
  });

  it('draft writes accept an explicit null on a required non-repeatable component', () => {
    // Non-repeatable components follow the scalar projection: `createComponentValidator`'s
    // non-repeatable branch passes `required: !isDraft && attr.required`, which collapses to
    // `false` on a draft, so `addRequiredValidation` takes its `.nullable()` else-branch and
    // `{ seo: null }` is accepted server-side. `.optional()` alone would reject it, and on an
    // update `null` is the only way to clear the component — omission keeps the current row.
    const attrs = {
      seo: { type: 'component', component: 'shared.reqseo', required: true },
    } as TestAttrs;

    for (const operation of ['create', 'update'] as const) {
      const schema = buildDataSchema(mockStrapi, makeDpModel(attrs), attrs, null, { operation });
      expect(schema.safeParse({ seo: null }).success).toBe(true);
      // Omission still works, and a real object is still validated as before.
      expect(schema.safeParse({}).success).toBe(true);
      expect(schema.safeParse({ seo: { title: 't' } }).success).toBe(true);
      expect(schema.safeParse({ seo: 'not-an-object' }).success).toBe(false);
    }
  });

  it('non-required non-repeatable components accept null in every mode', () => {
    const attrs = { seo: { type: 'component', component: 'shared.seo' } } as TestAttrs;

    for (const model of [makeModel(attrs), makeDpModel(attrs)]) {
      for (const operation of ['create', 'update'] as const) {
        const schema = buildDataSchema(mockStrapi, model, attrs, null, { operation });
        expect(schema.safeParse({ seo: null }).success).toBe(true);
      }
    }
  });

  it('published writes reject an explicit null on a required non-repeatable component', () => {
    // A non-D&P write is published, so `addRequiredValidation` keeps the real `required: true`
    // and the object schema is never made nullable — the server rejects `{ seo: null }` with
    // "seo must be an `object` type". The update relaxation covers omission only.
    const attrs = {
      seo: { type: 'component', component: 'shared.reqseo', required: true },
    } as TestAttrs;

    const create = buildDataSchema(mockStrapi, makeModel(attrs), attrs);
    expect(create.safeParse({ seo: null }).success).toBe(false);

    const update = buildDataSchema(mockStrapi, makeModel(attrs), attrs, null, {
      operation: 'update',
    });
    expect(update.safeParse({}).success).toBe(true);
    expect(update.safeParse({ seo: null }).success).toBe(false);
  });

  it('non-D&P create: required scalar inside a component stays hard-gated (guard)', () => {
    const attrs = { seo: { type: 'component', component: 'shared.reqseo' } } as TestAttrs;
    const schema = buildDataSchema(mockStrapi, makeModel(attrs), attrs);
    // Component supplied but required scalar omitted → rejected.
    expect(schema.safeParse({ seo: {} }).success).toBe(false);
    expect(schema.safeParse({ seo: { title: 't' } }).success).toBe(true);
  });

  it('component id rejects malformed identities (not bare coercion)', () => {
    // `z.coerce.number()` turned null/false/'' into 0 and true into 1, so a malformed id
    // silently became "patch some row" instead of failing. A row id is a positive integer.
    const attrs = { seo: { type: 'component', component: 'shared.reqseo' } } as TestAttrs;
    const schema = buildDataSchema(mockStrapi, makeModel(attrs), attrs, null, {
      operation: 'update',
    });
    const patch = (id: unknown) => schema.safeParse({ seo: { id } }).success;

    // Accepted: positive integers, and digit strings from JSON clients.
    expect(patch(42)).toBe(true);
    expect(patch('42')).toBe(true);

    // Rejected: each of these previously coerced to a usable number. They fall through to
    // the create branch, which then rejects them for missing the required `title`.
    expect(patch(null)).toBe(false);
    expect(patch(false)).toBe(false);
    expect(patch(true)).toBe(false);
    expect(patch('')).toBe(false);
    expect(patch(0)).toBe(false);
    expect(patch(-1)).toBe(false);
    expect(patch(1.5)).toBe(false);
    expect(patch('1.5')).toBe(false);
    expect(patch('abc')).toBe(false);
  });

  it('dynamic zone entries are discriminated on __component', () => {
    const attrs = {
      sections: { type: 'dynamiczone', components: ['shared.hero', 'shared.seo'] },
    } as TestAttrs;
    const schema = buildDataSchema(mockStrapi, makeModel(attrs), attrs);

    // A known component with its required leaf supplied.
    expect(
      schema.safeParse({ sections: [{ __component: 'shared.hero', title: 'Hi' }] }).success
    ).toBe(true);

    // `z.any()` accepted all of these; the discriminated union must not.
    expect(schema.safeParse({ sections: [{ title: 'Hi' }] }).success).toBe(false);
    expect(
      schema.safeParse({ sections: [{ __component: 'shared.notinzone', title: 'Hi' }] }).success
    ).toBe(false);
    // Fields belonging to the *other* branch are rejected on this one (strict per branch). The
    // required `title` is supplied, so `url` is the only reason left to fail.
    expect(
      schema.safeParse({ sections: [{ __component: 'shared.hero', title: 'Hi', url: '/foo' }] })
        .success
    ).toBe(false);
  });

  it('dynamic zone entries are strict on the update id branch too', () => {
    const attrs = {
      sections: { type: 'dynamiczone', components: ['shared.hero', 'shared.seo'] },
    } as TestAttrs;
    const schema = buildDataSchema(mockStrapi, makeModel(attrs), attrs, null, {
      operation: 'update',
    });

    // The patch branch accepts its own fields, all optional...
    expect(
      schema.safeParse({ sections: [{ __component: 'shared.hero', id: 7, subtitle: 'Sub' }] })
        .success
    ).toBe(true);
    // ...but not a field of another component.
    const strict = schema.safeParse({
      sections: [{ __component: 'shared.hero', id: 7, url: '/foo' }],
    });
    expect(strict.success).toBe(false);
    expect(strict.error!.issues[0].message).toContain('url');
  });

  it('create: dynamic-zone entries and their nested components accept and drop an id', () => {
    // A zone copied from `get_*` into `create_*` carries row ids. The entries used to be
    // `z.any()`, and the server drops ids when it creates components, so they are accepted and
    // stripped from the parsed output.
    const attrs = {
      sections: { type: 'dynamiczone', components: ['shared.nested', 'shared.hero'] },
      single: { type: 'component', component: 'shared.nested' },
    } as TestAttrs;

    for (const make of [makeModel, makeDpModel]) {
      const schema = buildDataSchema(mockStrapi, make(attrs), attrs);
      const parsed = schema.safeParse({
        sections: [
          { __component: 'shared.nested', id: 7, label: 'L', inner: { id: 8, title: 'T' } },
          { __component: 'shared.hero', id: '9', title: 'Hero' },
        ],
      });
      expect(parsed.success).toBe(true);
      expect((parsed.data as { sections: unknown[] }).sections).toEqual([
        { __component: 'shared.nested', label: 'L', inner: { title: 'T' } },
        { __component: 'shared.hero', title: 'Hero' },
      ]);

      // The id must still look like a row id, and the entries stay strict otherwise.
      expect(
        schema.safeParse({ sections: [{ __component: 'shared.hero', id: 'x', title: 'Hi' }] })
          .success
      ).toBe(false);
      expect(
        schema.safeParse({
          sections: [{ __component: 'shared.hero', id: 1, title: 'Hi', url: '/' }],
        }).success
      ).toBe(false);
      // Outside a dynamic zone a create still refuses a component id, as on develop.
      expect(schema.safeParse({ single: { id: 1, label: 'L' } }).success).toBe(false);

      // The advertised input schema shows the optional id, and both sides convert.
      const input = JSON.stringify(z.toJSONSchema(schema, { io: 'input' }));
      expect(input).toContain('an \\"id\\" copied from get_* is dropped');
      expect(() => z.toJSONSchema(schema, { io: 'output' })).not.toThrow();
    }
  });

  it('an admin::user relation in a dynamic-zone entry keeps the strict documentId shapes', () => {
    // `get_*` returns admin users unshaped, and how an admin::user relation should be read and
    // written is not settled, so a zone accepts no more for them than the rest of the schema.
    const strapi = {
      ...mockStrapi,
      components: {
        ...mockStrapi.components,
        'shared.owned': {
          attributes: {
            reviewer: { type: 'relation', relation: 'oneToOne', target: 'admin::user' },
            reviewers: { type: 'relation', relation: 'oneToMany', target: 'admin::user' },
          },
        },
      },
    } as unknown as typeof mockStrapi;
    const attrs = { sections: { type: 'dynamiczone', components: ['shared.owned'] } } as TestAttrs;
    const user = { id: 3, documentId: 'u1', firstname: 'Ada', email: 'ada@example.com' };

    for (const operation of ['create', 'update'] as const) {
      const schema = buildDataSchema(strapi, makeDpModel(attrs), attrs, null, { operation });
      const parseEntry = (fields: Record<string, unknown>) =>
        schema.safeParse({ sections: [{ __component: 'shared.owned', ...fields }] });

      for (const fields of [
        { reviewer: user },
        { reviewer: { id: 3 } },
        { reviewers: [user] },
        { reviewers: { connect: [{ id: 3 }] } },
      ]) {
        expect(parseEntry(fields).success).toBe(false);
      }
      expect(parseEntry({ reviewer: { documentId: 'u1' }, reviewers: ['u1'] }).success).toBe(true);
    }
  });

  it('a to-many relation in a dynamic-zone entry also accepts the array get_* returns', () => {
    // `get_*` returns a to-many relation as `[{ documentId }]`, and the server stores that array
    // as `{ set }`. The entries used to be `z.any()`, so a zone must still round-trip.
    const components = {
      'shared.related': {
        attributes: {
          label: { type: 'string' },
          tags: { type: 'relation', relation: 'oneToMany', target: 'api::tag.tag' },
          inner: { type: 'component', component: 'shared.relatedinner' },
        },
      },
      'shared.relatedinner': {
        attributes: {
          tags: { type: 'relation', relation: 'oneToMany', target: 'api::tag.tag' },
        },
      },
    };
    const strapi = {
      ...mockStrapi,
      components: { ...mockStrapi.components, ...components },
    } as unknown as typeof mockStrapi;
    const attrs = {
      sections: { type: 'dynamiczone', components: ['shared.related'] },
      single: { type: 'component', component: 'shared.related' },
    } as TestAttrs;

    for (const operation of ['create', 'update'] as const) {
      const schema = buildDataSchema(strapi, makeDpModel(attrs), attrs, null, { operation });
      const entry = {
        __component: 'shared.related',
        tags: [{ documentId: 'a' }, 'b'],
        inner: { tags: [{ documentId: 'c', locale: 'en' }] },
      };

      expect(schema.safeParse({ sections: [entry] }).success).toBe(true);
      // The object forms still work there.
      expect(
        schema.safeParse({
          sections: [{ __component: 'shared.related', tags: { connect: ['a'] } }],
        }).success
      ).toBe(true);
      // Array entries are still checked.
      expect(
        schema.safeParse({ sections: [{ __component: 'shared.related', tags: [{ id: 1 }] }] })
          .success
      ).toBe(false);
      // Outside a dynamic zone the relation stays a single object, as on develop.
      expect(schema.safeParse({ single: { tags: [{ documentId: 'a' }] } }).success).toBe(false);
    }
  });

  it('a relation in a dynamic-zone entry accepts a populated entry and keeps its identity', () => {
    // A read that populates a relation returns the related entry's fields next to its
    // `documentId`. The server links by `documentId`, so the schema drops the rest.
    const strapi = {
      ...mockStrapi,
      components: {
        ...mockStrapi.components,
        'shared.linked': {
          attributes: {
            author: { type: 'relation', relation: 'manyToOne', target: 'api::author.author' },
            tags: { type: 'relation', relation: 'oneToMany', target: 'api::tag.tag' },
          },
        },
      },
    } as unknown as typeof mockStrapi;
    const attrs = {
      sections: { type: 'dynamiczone', components: ['shared.linked'] },
      single: { type: 'component', component: 'shared.linked' },
    } as TestAttrs;
    const populated = { id: 3, documentId: 'a', locale: 'en', name: 'Ada', avatar: { id: 1 } };
    const identity = { documentId: 'a', locale: 'en' };

    for (const operation of ['create', 'update'] as const) {
      const schema = buildDataSchema(strapi, makeDpModel(attrs), attrs, null, { operation });
      const parseEntry = (fields: Record<string, unknown>) =>
        schema.safeParse({ sections: [{ __component: 'shared.linked', ...fields }] });

      const parsed = parseEntry({ author: populated, tags: [populated] });
      expect(parsed.success).toBe(true);
      const [entry] = (parsed.data as { sections: Array<Record<string, unknown>> }).sections;
      expect(entry).toEqual({ __component: 'shared.linked', author: identity, tags: [identity] });

      // A non-localized entry may carry `locale: null`, which the server treats as absent.
      expect(parseEntry({ author: { ...populated, locale: null } }).success).toBe(true);
      // A related type without draft & publish can have its own `status` field.
      for (const status of ['paid', 'modified', true, null]) {
        expect(parseEntry({ author: { ...populated, status } }).success).toBe(true);
        expect(parseEntry({ tags: [{ ...populated, status }] }).success).toBe(true);
      }

      // An entry still needs a documentId.
      expect(parseEntry({ author: { id: 3, name: 'Ada' } }).success).toBe(false);
      // `get_*` never returns connect, disconnect or set, so those entries stay strict.
      for (const key of ['connect', 'disconnect', 'set']) {
        expect(parseEntry({ tags: { [key]: [populated] } }).success).toBe(false);
      }
      // Outside a dynamic zone nothing changes.
      expect(schema.safeParse({ single: { author: populated } }).success).toBe(false);
    }
  });

  it('a morphMany relation is a list, as get_* returns it, in and out of a dynamic zone', () => {
    // The input side counts lists with the same rule as the output shaping
    // (`isManyRelationForMcp`), which a bare `endsWith('ToMany')` did not: `morphMany` was
    // taken for a single value.
    const strapi = {
      ...mockStrapi,
      components: {
        ...mockStrapi.components,
        'shared.listed': {
          attributes: {
            owned: { type: 'relation', relation: 'morphMany', target: 'api::tag.tag' },
          },
        },
      },
    } as unknown as typeof mockStrapi;
    const attrs = {
      sections: { type: 'dynamiczone', components: ['shared.listed'] },
      owned: { type: 'relation', relation: 'morphMany', target: 'api::tag.tag' },
    } as TestAttrs;

    for (const operation of ['create', 'update'] as const) {
      const schema = buildDataSchema(strapi, makeDpModel(attrs), attrs, null, { operation });
      const entry = (owned: unknown) => ({ sections: [{ __component: 'shared.listed', owned }] });

      expect(schema.safeParse(entry([{ documentId: 'a' }, 'b'])).success).toBe(true);
      expect(schema.safeParse(entry({ connect: ['a'], disconnect: ['b'] })).success).toBe(true);
      expect(schema.safeParse(entry({ set: ['a'] })).success).toBe(true);
      expect(schema.safeParse({ owned: { connect: ['a'] } }).success).toBe(true);

      // A single value is not a list.
      expect(schema.safeParse(entry('a')).success).toBe(false);
      expect(schema.safeParse({ owned: 'a' }).success).toBe(false);
    }
  });

  it('morphTo relation entries name a content type in "__type"', () => {
    // A morphTo relation has no fixed target, so the server resolves each entry by its `__type`.
    const strapi = {
      ...mockStrapi,
      contentTypes: {
        'api::article.article': { attributes: {} },
        'admin::user': { attributes: {} },
      },
      components: {
        ...mockStrapi.components,
        'shared.morph': {
          attributes: {
            subject: { type: 'relation', relation: 'morphToOne' },
            subjects: { type: 'relation', relation: 'morphToMany' },
          },
        },
      },
    } as unknown as typeof mockStrapi;
    const attrs = {
      sections: { type: 'dynamiczone', components: ['shared.morph'] },
      subjects: { type: 'relation', relation: 'morphToMany' },
    } as TestAttrs;
    const article = { documentId: 'a', __type: 'api::article.article' };

    for (const operation of ['create', 'update'] as const) {
      const schema = buildDataSchema(strapi, makeDpModel(attrs), attrs, null, { operation });
      const parseEntry = (fields: Record<string, unknown>) =>
        schema.safeParse({ sections: [{ __component: 'shared.morph', ...fields }] });

      // `connect`, `disconnect` and `set` take `__type`, at the top level and in a zone.
      for (const key of ['connect', 'disconnect', 'set']) {
        expect(schema.safeParse({ subjects: { [key]: [article] } }).success).toBe(true);
        expect(parseEntry({ subjects: { [key]: [article] } }).success).toBe(true);
      }

      // A populated entry keeps its `__type`, which the server needs, and drops the rest.
      const parsed = parseEntry({
        subject: { ...article, id: 1, title: 'T' },
        subjects: [{ ...article, id: 1, title: 'T' }],
      });
      expect(parsed.success).toBe(true);
      const [entry] = (parsed.data as { sections: Array<Record<string, unknown>> }).sections;
      expect(entry.subject).toEqual(article);
      expect(entry.subjects).toEqual([article]);

      // Without `__type` the server cannot resolve the target, so the shorthand is refused too.
      for (const value of [{ documentId: 'a' }, 'a']) {
        expect(parseEntry({ subject: value }).success).toBe(false);
        expect(schema.safeParse({ subjects: { connect: [value] } }).success).toBe(false);
      }
      // `__type` must be a registered content type outside the admin.
      for (const __type of ['admin::user', 'api::missing.missing', 'constructor']) {
        expect(parseEntry({ subject: { documentId: 'a', __type } }).success).toBe(false);
        expect(schema.safeParse({ subjects: { set: [{ documentId: 'a', __type }] } }).success).toBe(
          false
        );
      }
    }
  });

  it('a failed dynamic-zone entry names the allowed components or the failing field', () => {
    const attrs = {
      sections: { type: 'dynamiczone', components: ['shared.hero', 'shared.seo'] },
    } as TestAttrs;
    const schema = buildDataSchema(mockStrapi, makeModel(attrs), attrs, null, {
      operation: 'update',
    });

    const unknown = schema.safeParse({ sections: [{ __component: 'shared.nope' }] });
    expect(unknown.success).toBe(false);
    expect(unknown.error!.issues[0].path).toEqual(['sections', 0]);
    expect(unknown.error!.issues[0].message).toBe(
      '__component: expected one of "shared.hero", "shared.seo"'
    );

    // A known component reports its own field error, not a bare `Invalid input`.
    const missing = schema.safeParse({ sections: [{ __component: 'shared.hero', subtitle: 'x' }] });
    expect(missing.success).toBe(false);
    const message = missing.error!.issues[0].message;
    expect(message).toContain('shared.hero');
    expect(message).toContain('title:');
  });

  it('non-D&P create: dynamic-zone entry cannot omit its required leaf', () => {
    // The published-create hazard: an entry missing `title` used to pass as `z.any()`, then
    // persist a live component with `title = null`.
    const attrs = {
      sections: { type: 'dynamiczone', components: ['shared.hero'] },
    } as TestAttrs;
    const schema = buildDataSchema(mockStrapi, makeModel(attrs), attrs);

    expect(
      schema.safeParse({ sections: [{ __component: 'shared.hero', subtitle: 'new' }] }).success
    ).toBe(false);
    expect(
      schema.safeParse({ sections: [{ __component: 'shared.hero', title: 'Hi', subtitle: 'new' }] })
        .success
    ).toBe(true);
  });

  it('update: id-less dynamic-zone entry is validated as a create, id-bearing one as a patch', () => {
    // Same dispatch as ordinary components: `id` patches the row, no `id` creates a
    // replacement and deletes the old one — so only the id-less branch enforces required.
    const attrs = {
      sections: { type: 'dynamiczone', components: ['shared.hero'] },
    } as TestAttrs;
    const schema = buildDataSchema(mockStrapi, makeModel(attrs), attrs, null, {
      operation: 'update',
    });

    // Patch: `title` may be omitted, the existing row keeps it.
    expect(schema.safeParse({ sections: [{ __component: 'shared.hero', id: 7 }] }).success).toBe(
      true
    );
    // Replacement: the new row is created from these fields alone, so `title` is required.
    expect(
      schema.safeParse({ sections: [{ __component: 'shared.hero', subtitle: 'new' }] }).success
    ).toBe(false);
    expect(
      schema.safeParse({ sections: [{ __component: 'shared.hero', title: 'Hi' }] }).success
    ).toBe(true);
    // A single array can mix both branches.
    expect(
      schema.safeParse({
        sections: [
          { __component: 'shared.hero', id: 7 },
          { __component: 'shared.hero', title: 'Hi' },
        ],
      }).success
    ).toBe(true);
  });

  it('D&P update: id-less dynamic-zone replacement stays lenient (draft target)', () => {
    const attrs = {
      sections: { type: 'dynamiczone', components: ['shared.hero'] },
    } as TestAttrs;
    const schema = buildDataSchema(mockStrapi, makeDpModel(attrs), attrs, null, {
      operation: 'update',
    });
    // Drafts skip required validation, so the create branch relaxes here too — but the
    // discriminator is still mandatory.
    expect(
      schema.safeParse({ sections: [{ __component: 'shared.hero', subtitle: 'new' }] }).success
    ).toBe(true);
    expect(schema.safeParse({ sections: [{ subtitle: 'new' }] }).success).toBe(false);
  });

  it('dynamic zone with no declared components stays permissive', () => {
    // Nothing to discriminate on — fall back rather than rejecting every entry.
    const attrs = { sections: { type: 'dynamiczone', components: [] } } as TestAttrs;
    const schema = buildDataSchema(mockStrapi, makeModel(attrs), attrs);
    expect(schema.safeParse({ sections: [] }).success).toBe(true);
    expect(schema.safeParse({ sections: [{ anything: 'goes' }] }).success).toBe(true);
  });

  it('circular component reference falls back to z.record() — no infinite loop', () => {
    const attrs = { circular: { type: 'component', component: 'shared.circular' } } as TestAttrs;
    // Should not throw and should produce a parseable schema
    const schema = buildDataSchema(mockStrapi, makeModel(attrs), attrs);
    expect(schema.safeParse({ circular: { name: 'root' } }).success).toBe(true);
  });

  it('a dynamic-zone entry of an unknown component uid accepts any object with that uid', () => {
    // A zone may list a component that is not registered. There is nothing to type it with, so
    // the entry is any object naming that component; the server rejects what it cannot resolve.
    const attrs = {
      sections: { type: 'dynamiczone', components: ['shared.hero', 'shared.missing'] },
    } as TestAttrs;

    for (const options of [{}, { operation: 'update' as const }]) {
      const schema = buildDataSchema(mockStrapi, makeModel(attrs), attrs, null, options);
      expect(
        schema.safeParse({ sections: [{ __component: 'shared.missing', anything: 'goes' }] })
          .success
      ).toBe(true);
      // The other component stays typed, and `__component` still selects the branch.
      expect(
        schema.safeParse({ sections: [{ __component: 'shared.hero', anything: 'x' }] }).success
      ).toBe(false);
      expect(schema.safeParse({ sections: [{ anything: 'goes' }] }).success).toBe(false);
    }
  });

  it('unknown component UID falls back to z.record()', () => {
    const attrs = { mystery: { type: 'component', component: 'unknown.uid' } } as TestAttrs;
    const schema = buildDataSchema(mockStrapi, makeModel(attrs), attrs);
    // z.record(z.string(), z.unknown()) accepts any object
    expect(schema.safeParse({ mystery: { anything: 'goes' } }).success).toBe(true);
  });

  it('maps blocks attribute to a structured blocks array schema', () => {
    const attrs = { content: { type: 'blocks' } } as TestAttrs;
    const schema = buildDataSchema(mockStrapi, makeModel(attrs), attrs);

    // Valid paragraph block
    expect(
      schema.safeParse({
        content: [{ type: 'paragraph', children: [{ type: 'text', text: 'Hello' }] }],
      }).success
    ).toBe(true);

    // z.any() would accept this; the structured schema must reject it
    expect(schema.safeParse({ content: 'not-an-array' }).success).toBe(false);

    // Unknown block type rejected
    expect(schema.safeParse({ content: [{ type: 'unknown-block', children: [] }] }).success).toBe(
      false
    );
  });
});
