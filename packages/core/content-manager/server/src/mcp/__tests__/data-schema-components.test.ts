import { z } from '@strapi/utils';

import { buildDataSchema } from '../derive-content-type-mcp-tools';
import { mockStrapi, makeModel, makeDpModel, type TestAttrs } from './mcp-fixtures.test.utils';

// ---------------------------------------------------------------------------
// `data` input-schema derivation — components and dynamic zones.
//
// The id-patch / id-less-create union that mirrors the server's
// `updateOrCreateComponent` dispatch, the untyped dynamic-zone entries,
// component id validation, and recursion/cycle fallbacks. The hints and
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

      // Strict objects reject them like any unknown key, with or without an "id".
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

  it('component and repeatable item descriptions make no shared-fill claim', () => {
    // What i18n fills on a new locale depends on the attribute type and on the other locale, so
    // the schema says nothing about it: the tool description points to `get_*` instead.
    const attrs = {
      seo: { type: 'component', component: 'shared.reqseo' },
      rows: { type: 'component', component: 'shared.reqseo', repeatable: true },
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

  it('dynamic-zone entries stay untyped, as on develop; the array keeps its bounds', () => {
    // The entity validator checks each entry (component, required fields on a create).
    const attrs = {
      sections: { type: 'dynamiczone', components: ['shared.hero'], max: 1 },
      empty: { type: 'dynamiczone', components: [] },
    } as TestAttrs;

    for (const operation of ['create', 'update'] as const) {
      const schema = buildDataSchema(mockStrapi, makeModel(attrs), attrs, null, { operation });
      expect(schema.safeParse({ sections: [{ anything: 'goes' }] }).success).toBe(true);
      expect(schema.safeParse({ empty: [{ __component: 'x', id: 1 }] }).success).toBe(true);
      expect(schema.safeParse({ sections: [{}, {}] }).success).toBe(false);
    }
  });

  it('circular component reference falls back to z.record() — no infinite loop', () => {
    const attrs = { circular: { type: 'component', component: 'shared.circular' } } as TestAttrs;
    // Should not throw and should produce a parseable schema
    const schema = buildDataSchema(mockStrapi, makeModel(attrs), attrs);
    expect(schema.safeParse({ circular: { name: 'root' } }).success).toBe(true);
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
