import { contentTypes, z } from '@strapi/utils';
import type { Core, Schema, Struct } from '@strapi/types';

import { buildBlocksInputSchema } from './blocks-schema';
import { getComponentSchema } from '../component-registry';
import { isPlainObject } from '../is-plain-object';
import { isManyRelationForMcp } from '../sanitizers/shape-relations';
import type { ContentManagerModelForMcp } from '../types';

type CustomFieldAttribute = {
  type: 'customField';
  customField: string;
  [key: string]: unknown;
};

const isCustomFieldAttribute = (attr: unknown): attr is CustomFieldAttribute =>
  typeof attr === 'object' &&
  attr !== null &&
  (attr as Record<string, unknown>).type === 'customField' &&
  typeof (attr as Record<string, unknown>).customField === 'string';

/**
 * Describes the write the emitted schema will validate. Two orthogonal facts fully
 * determine how the required/min constraints are projected, so both are modelled
 * explicitly rather than as a set of overlapping booleans:
 *
 * - `operation` — `create` or `update`. Updates are partial (REST/admin parity): the
 *   entity validator never treats an omitted field as missing, so every attribute becomes
 *   optional regardless of the model.
 * - `draftAndPublish` — whether the target model has draft & publish enabled. An MCP
 *   create always resolves to a draft, and an MCP update edits the draft version, so on a
 *   D&P model the write *targets a draft*. Draft writes skip required and `min`/`minLength`
 *   validation (both server-side in the entity validator and admin-side), so hard-gating
 *   them here would make MCP stricter than the admin panel.
 *
 * Derived rules (see `applyRequired` / `applyAggregateRequired` / `applyMin`):
 * - `targetsDraft`  = `draftAndPublish` — a draft is written on D&P models in either operation.
 * - relax required  = `targetsDraft || operation === 'update'`, for scalars and non-repeatable
 *   components. Aggregates (repeatable components, dynamic zones) relax only on `update`,
 *   because the entity validator requires their key on create even for drafts.
 * - relax min       = `targetsDraft` — only draft writes skip `min`/`minLength`.
 * - nullable        = `targetsDraft`, for scalars and non-repeatable components. Draft writes
 *   accept an explicit `null` (the clear), which `.optional()` alone rejects; published writes
 *   keep `notNull()`. Aggregates are excluded — see `applyAggregateRequired`.
 * - hint wording     — publish-oriented on D&P models, lifecycle-neutral otherwise (see
 *   `requiredHint`), because non-D&P writes have no publish step.
 *
 * The mode propagates recursively through components and the custom-field redispatch so
 * required scalars *inside* components follow the same rule as top-level ones.
 *
 * Relations and media are never hard-gated regardless of the mode — their enforcement
 * is flag-dependent (`api.documents.strictRelations`) and lenient by default, so a hard
 * Zod gate would diverge from real behavior on the default config.
 */
export type InputSchemaMode = {
  operation: 'create' | 'update';
  draftAndPublish: boolean;
  /**
   * Set on the id-less branch of a component on update: the object replaces the current
   * component with a new row. On a non-draft write the entity validator checks that object as
   * a creation (`getComponentCreateOrUpdate`). On a draft it keeps update semantics, so the
   * nested required aggregates the create projection would demand may be omitted (see
   * `applyAggregateRequired`).
   */
  replacement?: boolean;
  /**
   * Set inside a dynamic-zone entry, at any depth. There a to-many relation also accepts the
   * array `get_*` returns (see the `relation` case of `attributeToInputSchema`).
   */
  inDynamicZone?: boolean;
};

/** Default mode for callers that don't specify one: a published (non-D&P) create — the strictest. */
const DEFAULT_MODE: InputSchemaMode = { operation: 'create', draftAndPublish: false };

/** A D&P model writes a draft in both create and update; non-D&P writes are published. */
const targetsDraft = (mode: InputSchemaMode): boolean => mode.draftAndPublish === true;

/** Required is relaxed when the write targets a draft, or when it is a partial update. */
const relaxesRequired = (mode: InputSchemaMode): boolean =>
  targetsDraft(mode) === true || mode.operation === 'update';

/** `min`/`minLength` is relaxed only when the write targets a draft (drafts skip it). */
const relaxesMin = (mode: InputSchemaMode): boolean => targetsDraft(mode) === true;

/**
 * Hint appended to required attributes when their hard gate is dropped. Wording is
 * mode-aware, because the two cases have different contracts:
 *
 * - On a D&P model the gate is dropped because the write targets a draft, which is checked
 *   when it is published.
 * - On a non-D&P model the gate is dropped only on a partial update. The entity validator
 *   applies `notNull()` there, so an omitted field keeps its current value and is not checked
 *   at all — promising save-time enforcement would be false. That only holds when the entry
 *   already exists, so the hint says so: an update that creates (a new locale, or a single
 *   type's first write) has no current value, and its check is named in the `update_*` /
 *   `write_*` tool description (`describeTool`).
 */
const requiredHint = (mode: InputSchemaMode): string =>
  mode.draftAndPublish === true
    ? 'Marked required in the content-type schema — fill it in before publishing.'
    : 'Marked required in the content-type schema — when the entry already exists, omitting it keeps the current value.';

/**
 * Appends the required hint to a schema's description without clobbering an existing one.
 * Zod's `.describe()` replaces the description outright, so a required Blocks field would
 * otherwise lose its own "structured rich text content" description. Compose instead.
 *
 * Nullable-wrapped schemas are handled by `asNullable`, which lifts the inner description onto
 * the wrapper before this runs — so a required nullable Blocks field still composes correctly.
 */
const withRequiredHint = (s: z.ZodTypeAny, mode: InputSchemaMode): z.ZodTypeAny => {
  const hint = requiredHint(mode);
  const existing = s.description;
  return existing !== undefined && existing !== ''
    ? s.describe(`${existing} ${hint}`)
    : s.describe(hint);
};

/**
 * Hint appended to required relation/media attributes. Deliberately distinct from
 * `requiredHint`: enforcement for relations and media depends on
 * `api.documents.strictRelations`, which is disabled by default, so promising that the
 * server enforces the field on save would be false for most configurations. The wording
 * states the schema fact and stays neutral about when (or whether) it is enforced.
 */
const relationalRequiredHint = (mode: InputSchemaMode): string =>
  mode.draftAndPublish === true
    ? 'Marked required in the content-type schema — populate it before publishing.'
    : 'Marked required in the content-type schema — populate it to keep the entry complete.';

/** Appends the relation/media required hint, composing with any existing description. */
const withRelationalRequiredHint = (s: z.ZodTypeAny, mode: InputSchemaMode): z.ZodTypeAny => {
  const hint = relationalRequiredHint(mode);
  const existing = s.description;
  return existing !== undefined && existing !== ''
    ? s.describe(`${existing} ${hint}`)
    : s.describe(hint);
};

/**
 * Hint appended to repeatable-component and dynamic-zone arrays on update. The Document
 * Service replaces these lists wholesale (`document-service/components.ts` deletes any
 * existing row not present in the incoming array), and the schema cannot enforce
 * "include every item you keep" — it depends on document state, and a shorter array is
 * also the legitimate way to delete items. The description must carry the semantics.
 *
 * A repeatable component entry accepts `{ "id": N }` to keep a row as-is (see
 * `buildComponentInputSchema`), and so does a dynamic-zone entry that also names its
 * `__component` (see `buildDynamicZoneItemSchema`), so the wording points at that first and
 * keeps "or its full contents" for entries being created.
 */
const WHOLESALE_REPLACE_HINT =
  'Replaces the entire list: include every item you want to keep — either its "id" (with its ' +
  '"__component" in a dynamic zone) to ' +
  'leave it untouched, or its full contents — because any existing item not included is ' +
  'permanently deleted. Omit this field entirely to leave the list unchanged.';

/** Appends the wholesale-replace hint on update, composing with any existing description. */
const withWholesaleReplaceHint = (s: z.ZodTypeAny, mode: InputSchemaMode): z.ZodTypeAny => {
  if (mode.operation !== 'update') {
    return s;
  }
  const existing = s.description;
  return existing !== undefined && existing !== ''
    ? s.describe(`${existing} ${WHOLESALE_REPLACE_HINT}`)
    : s.describe(WHOLESALE_REPLACE_HINT);
};

/**
 * Wraps a schema in `.nullable()`, carrying any description onto the wrapper.
 *
 * `.optional()` only permits *omission*; it rejects an explicit `null`. Those are different
 * writes on an update: omitting a key preserves the current value, while `null` clears it. So
 * optional-without-nullable leaves an agent no way at all to clear a field.
 *
 * A `.nullable()` wrapper emits `anyOf: [<inner>, { type: 'null' }]` and does not expose the
 * description of what it wraps, so the description is re-attached to the wrapper. Otherwise the
 * component update union and Blocks — both of which carry agent-facing wording — would lose it,
 * or bury it inside the first `anyOf` branch where a client reading
 * `properties.<field>.description` no longer sees it.
 */
const asNullable = (s: z.ZodTypeAny): z.ZodTypeAny => {
  const existing = s.description;
  const nullable = s.nullable();
  return existing !== undefined && existing !== '' ? nullable.describe(existing) : nullable;
};

/**
 * Nullable only when the write targets a draft, for attributes that are declared required.
 *
 * Draft writes accept the clear server-side. `createScalarAttributeValidator` and the
 * non-repeatable branch of `createComponentValidator` pass `required: !isDraft && attr.required`
 * to `addRequiredValidation`, which collapses to `false` on a draft and takes its
 * `.nullable()` else-branch (`entity-validator/index.ts`) — pinned by "Does not throws on
 * required not respected" in the entity-validator suite, which persists `{ title: null }` on a
 * draft create. Gating `null` here would therefore reject a write the server accepts, and the
 * MCP SDK validates the input schema before the handler runs, so nothing downstream can
 * recover it.
 *
 * Non-draft writes stay non-nullable. A published (non-D&P) update runs
 * `addRequiredValidation` with the real `required: true`, which applies `notNull()` and rejects
 * an explicit `null` — so accepting it here would advertise a write the server 400s on.
 */
const nullableForMode = (s: z.ZodTypeAny, mode: InputSchemaMode): z.ZodTypeAny =>
  targetsDraft(mode) === true ? asNullable(s) : s;

/**
 * Applies the required constraint to a leaf attribute schema according to `mode`.
 *
 * Required fields keep the explanatory hint whenever the gate is dropped, so agents can
 * still tell required attributes apart from optional ones on updates and drafts (all
 * fields are optional, but only the required ones carry the hint).
 *
 * - required + draft gate dropped → optional and nullable, with the required hint, so the
 *   field can be explicitly cleared.
 * - required + update gate dropped (non-D&P) → optional, with the required hint. Not nullable:
 *   a published update keeps `notNull()`.
 * - required + gate kept (non-D&P create) → returned as-is (hard-gated).
 * - not required → optional *and* nullable in every mode. `addRequiredValidation` applies its
 *   `.nullable()` else-branch whenever `required` is falsy, unconditionally on `isDraft` and
 *   `createOrUpdate`, so the server accepts a clear on an optional field even for a published
 *   non-D&P write. Gating that on `targetsDraft` would leave an agent no way to clear it.
 */
const applyRequired = (s: z.ZodTypeAny, required: boolean, mode: InputSchemaMode): z.ZodTypeAny => {
  if (required === true) {
    if (relaxesRequired(mode) === true) {
      // Wrap before describing, so the hint lands on the outer schema rather than inside the
      // nullable `anyOf` where clients reading `properties.<field>.description` would miss it.
      return withRequiredHint(nullableForMode(s, mode), mode).optional();
    }
    return s;
  }
  return asNullable(s).optional();
};

/**
 * Applies a `min`/`minLength` lower bound unless the write targets a draft. Admin
 * validation (`admin/src/utils/validation.ts`) and the entity validator
 * (`entity-validator/validators.ts`) both skip minimum checks on drafts, so gating them
 * at Zod would make MCP stricter than the admin panel for draft writes. `max`/`maxLength`
 * is always kept — it maps to a real column limit and applies to drafts too.
 *
 * The same draft projection is applied inline to repeatable-component and dynamic-zone
 * array minima (see the `component` / `dynamiczone` cases), which are aggregate counts
 * rather than scalar bounds and so cannot share this helper's signature.
 */
const applyMin = <T extends z.ZodString | z.ZodNumber>(
  s: T,
  min: number,
  mode: InputSchemaMode
): T => (relaxesMin(mode) === true ? s : (s.min(min) as T));

/**
 * Applies `min`/`max` to a repeatable component or dynamic zone the way the entity validator's
 * `addMinMax` does.
 *
 * - `max` always applies.
 * - `min` is skipped on drafts (`relaxesMin`).
 * - Otherwise `min` applies to a required aggregate, but to a non-required one only when the
 *   list is not empty: `addMinMax` checks `min` when the attribute is required or the value is
 *   a non-empty array. A plain `.min()` would reject `[]`, which is how a non-required list is
 *   cleared. That case is a refinement, so the advertised JSON Schema has no `minItems` there
 *   and the bound is stated in the description instead.
 */
const applyAggregateBounds = (
  s: z.ZodArray<z.ZodTypeAny>,
  attr: { required?: boolean; min?: number; max?: number },
  mode: InputSchemaMode
): z.ZodTypeAny => {
  let bounded: z.ZodArray<z.ZodTypeAny> = attr.max !== undefined ? s.max(attr.max) : s;
  const { min } = attr;

  if (min === undefined || relaxesMin(mode) === true) {
    return bounded;
  }

  if (attr.required === true) {
    bounded = bounded.min(min);
    return bounded;
  }

  return bounded
    .refine((items) => items.length === 0 || items.length >= min, {
      message: `Too small: expected an empty list or at least ${min} items`,
    })
    .describe(`Holds at least ${min} items when not empty.`);
};

/**
 * Applies the required constraint to *aggregate* attributes — repeatable components and
 * dynamic zones — which do not follow the scalar draft projection.
 *
 * Scalar `required` is genuinely draft-lenient: the entity validator passes
 * `required: !isDraft && attr.required` for scalars and non-repeatable components, so a
 * draft may omit them. Aggregates are not. `createComponentValidator` (repeatable branch)
 * and `createDzValidator` both pass a hard-coded `required: true` to
 * `addRequiredValidation`, ignoring `isDraft` entirely, and `addDefault` only substitutes
 * `[]` for aggregates that are *not* required. So on creation a required aggregate is
 * `notNil()` with no default, and omitting the key throws `"<field> must be defined"` —
 * draft or not.
 *
 * Relaxing the key here would therefore advertise a contract the server rejects: the agent
 * would send `{}` and get a 400 back. The key stays required on create, and is relaxed only
 * on update, where `addRequiredValidation` uses `notNull()` and an absent key is genuinely
 * accepted.
 *
 * This is deliberately stricter than the scalar projection, and should be revisited if the
 * entity validator ever starts honouring `isDraft` for aggregates.
 *
 * The id-less branch of a component on a draft update (`mode.replacement`) is the exception:
 * it is built with the create projection, but when the update edits a version that already
 * exists, the entity validator keeps update semantics for it on a draft
 * (`getComponentCreateOrUpdate` only switches non-draft writes to creation), so its nested
 * aggregates may be omitted too. That only holds for an existing version. When `update_*` or
 * `write_*` creates one (a new locale, or a single type's first write), the whole payload is
 * validated as a creation and those nested aggregates are required again. The schema cannot
 * tell the two calls apart, so it stays lenient, and the tool description lists the nested
 * paths (`getRequiredOnCreateFields`).
 *
 * Aggregates are also excluded from the draft nullability of `nullableForMode`, and use a bare
 * `.optional()`. Because `required: true` is hard-coded, `addRequiredValidation` keeps
 * `notNull()` on update even for a draft, so an explicit `null` is rejected server-side —
 * pinned by "Accepts omitted required repeatable component and dynamic zone on update, but
 * rejects explicit null" in the entity-validator suite. Clearing an aggregate is spelled `[]`,
 * not `null`.
 */
const applyAggregateRequired = (
  s: z.ZodTypeAny,
  required: boolean,
  mode: InputSchemaMode
): z.ZodTypeAny => {
  if (required === true) {
    // Only update semantics let the key be absent: a partial update, or a draft replacement.
    if (mode.operation === 'update' || (mode.replacement === true && targetsDraft(mode))) {
      return withRequiredHint(s, mode).optional();
    }
    return s;
  }
  return s.optional();
};

/**
 * Applies the required constraint to relation/media schemas, which are never hard-gated.
 * Required entries always get the hint (relations/media are optional in every mode), using
 * the configuration-neutral relational wording rather than the scalar guarantee.
 */
const applyRelationalRequired = (
  s: z.ZodTypeAny,
  required: boolean,
  mode: InputSchemaMode
): z.ZodTypeAny => {
  if (required === true) {
    return withRelationalRequiredHint(s, mode).optional();
  }
  return s.optional();
};

/**
 * Identity of an existing component row, used by the `id` patch branch.
 *
 * A row id is always a positive integer, so anything else is a malformed identity rather
 * than a value worth coercing. Bare `z.coerce.number()` is too permissive here: it turns
 * `null`, `false` and `""` into `0`, `true` into `1`, and lets fractional and negative
 * values through — each of which silently becomes "patch some row" instead of failing. The
 * association guard blocks rows belonging to another field or entity, but it cannot stop a
 * bogus id from selecting the wrong sibling already attached to this field, so the schema
 * has to reject those shapes up front.
 *
 * Numeric strings stay accepted (JSON clients routinely stringify ids, and the server
 * stringifies ids to compare them), but only when they are digits — validated explicitly
 * rather than by coercion, so `""` and `"1.5"` fail instead of collapsing to a number. The
 * pattern excludes a leading zero, so the advertised JSON Schema rejects `"0"` like the parser.
 *
 * This does advertise a two-member `anyOf` (`integer` / digit-`pattern` string) instead of
 * the plain `number` the previous `z.coerce.number()` emitted. That is the cost of stating
 * the real contract: coercion advertised `number` while silently accepting `null` and
 * `false`, so the simpler JSON Schema was simply inaccurate.
 */
const componentIdSchema = z.union([
  z.number().int().positive(),
  z
    .string()
    .regex(/^[1-9]\d*$/)
    .transform((value) => Number(value))
    .pipe(z.number().int().positive()),
]);

/**
 * Whether a component object may carry an `id` that is then dropped: on `create_*`, inside a
 * dynamic-zone entry, at any depth. Those entries used to be `z.any()`, so a zone copied from
 * `get_*` (ids included) into `create_*` was accepted, and the Document Service drops the ids
 * when it creates the rows (`createComponent` omits `id`). The id-less replacement branch of an
 * update is excluded (`replacement`): there an `id` selects the patch branch instead. A create
 * reached through `update_*` / `write_*` uses the update schema, where the handlers keep
 * refusing ids (`assertNoComponentIdsOnCreate`).
 */
const acceptsIgnoredId = (mode: InputSchemaMode): boolean =>
  mode.operation === 'create' && mode.inDynamicZone === true && mode.replacement !== true;

const ignoredIdSchema = componentIdSchema
  .optional()
  .describe('Ignored: a create makes new component rows, so an "id" copied from get_* is dropped.');

/** Drops the ignored `id` from a parsed component object (see `acceptsIgnoredId`). */
const omitId = (value: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'id'));

/**
 * Wraps a create object so its ignored `id` is dropped, when the mode accepts one.
 *
 * The advertised input schema is the object with the optional `id`. The transform is piped into
 * a plain record, so the JSON Schema output side stays representable (a bare `.transform()` has
 * none) without validating the object again: piping into the same object without `id`
 * re-validated its nested components, and the ones nested in those, so a zone nested `d` levels
 * deep was validated about `2^d` times.
 */
const stripIgnoredId = (schema: z.ZodObject<z.ZodRawShape>, mode: InputSchemaMode): z.ZodTypeAny =>
  acceptsIgnoredId(mode)
    ? schema
        .transform((value) => omitId(value as Record<string, unknown>))
        .pipe(z.record(z.string(), z.unknown()))
    : schema;

/** A union of `options`, or the option itself when there is only one. */
const unionOf = (options: z.ZodTypeAny[]): z.ZodTypeAny =>
  options.length === 1
    ? options[0]
    : z.union(options as unknown as [z.ZodTypeAny, z.ZodTypeAny, ...z.ZodTypeAny[]]);

/**
 * Whether `uid` may be the `__type` of a morphTo relation entry: a registered content type,
 * outside the admin. An unknown or admin uid would otherwise reach the server's id lookup.
 */
const isMorphTargetUid = (strapi: Core.Strapi, uid: string): boolean => {
  const contentTypes = strapi.contentTypes as unknown as Record<string, unknown> | undefined;
  return (
    contentTypes !== undefined &&
    contentTypes !== null &&
    Object.hasOwn(contentTypes, uid) &&
    !uid.startsWith('admin::')
  );
};

const formatIssue = (issue: z.core.$ZodIssue): string =>
  issue.path.length > 0 ? `${issue.path.join('.')}: ${issue.message}` : issue.message;

/**
 * A union that reports the failure of the branch the input was meant for.
 *
 * A plain `z.union` reports only `Invalid input` at the union's own path when no branch
 * matches, and the MCP SDK prints exactly that (`data.seo: Invalid input`), which gives an
 * agent nothing to fix. The branches here are told apart by the input itself (an `id` on a
 * component, `__component` on a dynamic-zone entry), so `pick` chooses the intended branch and
 * the error lists that branch's issues with their field paths, for example
 * `data.seo: component without "id" (created from scratch): label: Invalid input: expected
 * string, received undefined`.
 *
 * It stays a `z.union`, so the advertised JSON Schema is the same `anyOf` as before.
 */
const dispatchUnion = (
  options: z.ZodTypeAny[],
  pick: (input: unknown) => number | undefined,
  describeBranch: (index: number) => string,
  noBranch: (input: unknown) => string
): z.ZodTypeAny =>
  z.union(options as [z.ZodTypeAny, z.ZodTypeAny, ...z.ZodTypeAny[]], {
    error(issue) {
      if (issue.code !== 'invalid_union' || !Array.isArray(issue.errors)) {
        return undefined;
      }
      const index = pick(issue.input);
      if (index === undefined) {
        return noBranch(issue.input);
      }
      const details = (issue.errors[index] ?? []).map(formatIssue).join('; ');
      return `${describeBranch(index)}: ${details}`;
    },
  });

/**
 * Agent-facing description of the component patch/create union.
 *
 * What happens to omitted fields of an id-less object differs by mode. Without draft & publish
 * the replacement is validated as a creation (`getComponentCreateOrUpdate`), so it must carry
 * the required fields. On a draft it is not, so any subset parses — but the old row is still
 * deleted and replaced, so omitted fields are not kept from it.
 *
 * The text only says that omitted fields are not kept from the replaced row, which is always
 * true. It does not say they end up empty: when the call creates a locale, i18n may fill some of
 * them from an existing locale (`fillNonLocalizedAttributes`), and the union cannot tell where
 * it sits, so it makes no claim either way.
 */
const componentUnionDescription = (mode: InputSchemaMode): string => {
  const replace = targetsDraft(mode)
    ? 'Omit "id" to replace it with a new component built from the fields you send: ' +
      'omitted fields are not kept from the component it replaces.'
    : 'Omit "id" to replace it: the replacement is created from scratch, so it must include ' +
      'the required fields, and omitted fields are not kept from the component it replaces.';

  return (
    'Include "id" to update an existing component in place — other fields are optional and ' +
    `anything omitted keeps its current value. ${replace} An "id" only applies to a locale ` +
    'that already exists: when the call creates the locale (or the first version of a single ' +
    'type), send components without "id".'
  );
};

/** The `id` patch branch and the id-less replacement branch of a component on update. */
const COMPONENT_BRANCH_NAMES = [
  'component with "id" (updated in place)',
  'component without "id" (created from scratch)',
];

/**
 * Joins the patch and replacement branches into the union `updateOrCreateComponent` mirrors.
 * The branch is chosen by the presence of `id`, so a failure names the fields of that branch.
 */
const joinComponentBranches = (
  patchBranch: z.ZodTypeAny,
  createBranch: z.ZodTypeAny,
  mode: InputSchemaMode
): z.ZodTypeAny =>
  dispatchUnion(
    [patchBranch, createBranch],
    (input) => {
      if (!isPlainObject(input)) {
        return undefined;
      }
      return input.id !== undefined ? 0 : 1;
    },
    (index) => COMPONENT_BRANCH_NAMES[index],
    () => 'expected a component object'
  ).describe(componentUnionDescription(mode));

type ComponentObjectSchemas = {
  /** Present on update only: `{ id, ...fields }`, contents optional. */
  patch?: z.ZodObject<z.ZodRawShape>;
  /** The create shape on create; the id-less replacement on update. */
  create: z.ZodObject<z.ZodRawShape>;
};

/**
 * Whether a component attribute belongs in a write schema: writable, not private, and visible.
 *
 * `buildDataSchema` only checks the first two on content-type attributes. It needs no visibility
 * check because the RBAC field tree leaves out `visible: false` attributes, so they are not in
 * the token's `permittedFields`. The tree leaves them out inside components too, but the
 * per-token field permissions of nested component fields are not applied here yet (the schema is
 * built per component, not per permitted path, which is a known follow-up), so hidden ones are
 * filtered explicitly.
 */
const isWritableComponentAttribute = (component: Struct.ComponentSchema, key: string): boolean =>
  contentTypes.isWritableAttribute(component, key) === true &&
  contentTypes.isPrivateAttribute(component, key) !== true &&
  contentTypes.isVisibleAttribute(component, key) === true;

/**
 * Builds the object schemas of a component under `mode`, or `null` when the component cannot
 * be modelled (unknown uid, or a cycle back to a component being built).
 */
const buildComponentObjects = (
  strapi: Core.Strapi,
  componentUid: string,
  visited: Set<string>,
  mode: InputSchemaMode
): ComponentObjectSchemas | null => {
  if (visited.has(componentUid) === true) {
    return null;
  }

  const component = getComponentSchema(strapi, componentUid);
  if (component === undefined) {
    return null;
  }

  visited.add(componentUid);

  /** Builds the attribute shape under a given mode (`id` is added by the caller). */
  const shapeFor = (contentsMode: InputSchemaMode): Record<string, z.ZodTypeAny> => {
    const shape: Record<string, z.ZodTypeAny> = {};
    for (const [key, attr] of Object.entries(component.attributes)) {
      if (key === 'id' || !isWritableComponentAttribute(component, key)) {
        continue;
      }
      shape[key] = attributeToInputSchema(strapi, attr, visited, contentsMode);
    }
    return shape;
  };

  // On create there is no existing row to patch — a single create-semantics object.
  if (mode.operation !== 'update') {
    const shape = shapeFor(mode);
    if (acceptsIgnoredId(mode)) {
      shape.id = ignoredIdSchema;
    }
    const create = z.object(shape).strict();
    visited.delete(componentUid);
    return { create };
  }

  // On update the server branches on `id` (`document-service/components.ts`
  // `updateOrCreateComponent`): with an `id` it runs a real partial UPDATE on that row;
  // without one it CREATEs a fresh row (and strips any `id`), replacing the old one. Mirror
  // both branches so an id-less object — a genuine create — is validated with create
  // semantics instead of inheriting the update's blanket optionality.
  const patch = z
    .object({
      id: componentIdSchema.describe('ID of the existing component row to update in place.'),
      ...shapeFor(mode),
    })
    .strict();

  const create = z.object(shapeFor({ ...mode, operation: 'create', replacement: true })).strict();

  visited.delete(componentUid);

  return { patch, create };
};

/**
 * Builds a structured Zod schema for a Strapi component UID.
 * Declared as a regular function so it is hoisted above `attributeToInputSchema`
 * — the two functions are mutually recursive (component attrs recurse into
 * attributeToInputSchema; attributeToInputSchema calls this for 'component' cases).
 *
 * On create this is a single object. On update it is a union of a patch branch (requires
 * `id`, contents optional) and a replacement branch (no `id`), matching how
 * `updateOrCreateComponent` dispatches server-side.
 *
 * The replacement branch uses the create projection. On a non-draft write that is what the
 * entity validator does too: `getComponentCreateOrUpdate` validates an id-less component on
 * update as a creation, so a replacement missing a required field is rejected either way; the
 * schema only rejects it earlier, with the field named. On a draft the create projection is
 * already lenient (required and `min` are relaxed, and `mode.replacement` relaxes nested
 * aggregates), which matches the draft update semantics the entity validator keeps.
 *
 * @param strapi - Strapi instance (components registry available post-load).
 * @param componentUid - e.g. "common.seo".
 * @param visited - cycle-guard; prevents infinite recursion on self-referencing components.
 * @param mode - required-projection mode; propagated so component contents follow the caller's rule.
 */
export function buildComponentInputSchema(
  strapi: Core.Strapi,
  componentUid: string,
  visited: Set<string> = new Set(),
  mode: InputSchemaMode = DEFAULT_MODE
): z.ZodTypeAny {
  const objects = buildComponentObjects(strapi, componentUid, visited, mode);

  if (objects === null) {
    // Unknown component or circular reference — permissive but non-empty JSON Schema.
    return z.record(z.string(), z.unknown());
  }

  return objects.patch === undefined
    ? stripIgnoredId(objects.create, mode)
    : joinComponentBranches(objects.patch, objects.create, mode);
}

/**
 * Builds the item schema for a dynamic zone: a union over the components the zone allows,
 * selected by `__component`.
 *
 * Dynamic-zone entries reach `updateOrCreateComponent` through the same dispatch as ordinary
 * components, so they inherit the same split: an entry carrying `id` patches that row, while
 * an id-less entry CREATEs a replacement and deletes the old row. Each allowed component gets
 * the patch / replacement branches of `buildComponentObjects`, with `__component` fixed to its
 * uid on every branch.
 *
 * The union is chosen by `__component` (`dispatchUnion`): an unknown or missing value fails with
 * the list of allowed components, and an entry of a known component fails with that
 * component's own field errors instead of a bare `Invalid input`. A `z.discriminatedUnion`
 * cannot do this here, because on update each option is itself a patch / replacement union.
 *
 * A zone declaring no components keeps the previous permissive item schema — there is nothing
 * to discriminate on, so rejecting every entry would be worse than accepting any. A component
 * uid that does not resolve accepts any object carrying its `__component`, the pre-existing
 * behaviour for unknown components.
 *
 * Entries are built with `inDynamicZone`, so relations inside them also accept the shapes
 * `get_*` returns and the server accepts: a to-many relation as a plain array of entries, and a
 * relation to `admin::user` as the user object, linked by its `id`. The entries used to be
 * `z.any()`, so a zone read with `get_*` must still be writable back as is. On `create_*`, an
 * entry and the components nested in it may also carry the `id` `get_*` returns: it is accepted
 * and dropped (`acceptsIgnoredId`). On update an `id` patches that row, as before.
 */
const buildDynamicZoneItemSchema = (
  strapi: Core.Strapi,
  componentUids: string[],
  visited: Set<string>,
  mode: InputSchemaMode
): z.ZodTypeAny => {
  if (componentUids.length === 0) {
    return z.any();
  }

  const entryMode: InputSchemaMode = { ...mode, inDynamicZone: true };

  const branches = componentUids.map((uid) => {
    // `__component` selects which component the entry is, so it is required on every entry
    // regardless of mode — without it the server cannot resolve a model at all.
    const discriminator = { __component: z.literal(uid) };
    const objects = buildComponentObjects(strapi, uid, new Set(visited), entryMode);

    if (objects === null) {
      return z.object(discriminator).catchall(z.unknown());
    }

    const create = objects.create.extend(discriminator).strict();

    return objects.patch === undefined
      ? stripIgnoredId(create, entryMode)
      : joinComponentBranches(objects.patch.extend(discriminator).strict(), create, entryMode);
  });

  if (branches.length === 1) {
    return branches[0];
  }

  const allowed = componentUids.map((uid) => `"${uid}"`).join(', ');

  return dispatchUnion(
    branches,
    (input) => {
      const index = isPlainObject(input) ? componentUids.indexOf(input.__component as string) : -1;
      return index === -1 ? undefined : index;
    },
    (index) => componentUids[index],
    () => `__component: expected one of ${allowed}`
  );
};

/**
 * Maps a single Strapi attribute to a Zod input schema, carrying constraints
 * (min, max, minLength, maxLength, required, enum values, etc.).
 *
 * Mirrors the `mapAttributeToInputSchema` logic from
 * `packages/core/core/src/core-api/routes/validation/mappers.ts` — kept inline
 * here to avoid a cross-package import from @strapi/content-manager into
 * @strapi/core (which is not a listed dependency).
 *
 */
export const attributeToInputSchema = (
  strapi: Core.Strapi,
  attr: Schema.Attribute.AnyAttribute,
  visited: Set<string> = new Set(),
  mode: InputSchemaMode = DEFAULT_MODE
): z.ZodTypeAny => {
  switch (attr.type) {
    case 'string':
    case 'text':
    case 'richtext':
    case 'password': {
      const { required, minLength, maxLength } = attr as Schema.Attribute.String;
      let s: z.ZodString = z.string();
      if (minLength !== undefined) s = applyMin(s, minLength, mode);
      if (maxLength !== undefined) s = s.max(maxLength);
      return applyRequired(s, required === true, mode);
    }
    case 'email': {
      const { required } = attr as Schema.Attribute.Email;
      const s = z.string().email();
      return applyRequired(s, required === true, mode);
    }
    case 'uid': {
      const { required } = attr as Schema.Attribute.UID;
      const s = z.string();
      return applyRequired(s, required === true, mode);
    }
    case 'integer': {
      const { required, min, max } = attr as Schema.Attribute.Integer;
      let s = z.number().int();
      if (min !== undefined) s = applyMin(s, min, mode);
      if (max !== undefined) s = s.max(max);
      return applyRequired(s, required === true, mode);
    }
    case 'biginteger': {
      const { required } = attr as Schema.Attribute.BigInteger;
      const s = z.string();
      return applyRequired(s, required === true, mode);
    }
    case 'decimal':
    case 'float': {
      const { required, min, max } = attr as Schema.Attribute.Decimal;
      let s = z.number();
      if (min !== undefined) s = applyMin(s, min, mode);
      if (max !== undefined) s = s.max(max);
      return applyRequired(s, required === true, mode);
    }
    case 'boolean': {
      const { required } = attr as Schema.Attribute.Boolean;
      const s = z.boolean();
      return applyRequired(s, required === true, mode);
    }
    case 'date':
    case 'datetime':
    case 'time':
    case 'timestamp': {
      const { required } = attr as Schema.Attribute.Date;
      const s = z.string();
      return applyRequired(s, required === true, mode);
    }
    case 'enumeration': {
      const { required, enum: values } = attr as Schema.Attribute.Enumeration<string[]>;
      if (Array.isArray(values) && values.length > 0) {
        const s = z.enum(values as [string, ...string[]]);
        return applyRequired(s, required === true, mode);
      }
      const s = z.string();
      return applyRequired(s, required === true, mode);
    }
    case 'json': {
      const { required } = attr as Schema.Attribute.JSON;
      const s = z.any();
      return applyRequired(s, required === true, mode);
    }
    case 'blocks': {
      const { required } = attr as Schema.Attribute.Blocks;
      const s = buildBlocksInputSchema();
      return applyRequired(s, required === true, mode);
    }
    case 'component': {
      // Cast to a plain record to avoid generic defaults on `repeatable` (Constants.False)
      const componentAttr = attr as unknown as {
        required?: boolean;
        repeatable?: boolean;
        component?: string;
        min?: number;
        max?: number;
      };
      const componentUid = componentAttr.component;
      const componentSchema: z.ZodTypeAny =
        componentUid !== undefined
          ? buildComponentInputSchema(strapi, componentUid, visited, mode)
          : z.record(z.string(), z.unknown());

      let s: z.ZodTypeAny = componentSchema;
      if (componentAttr.repeatable === true) {
        s = applyAggregateBounds(z.array(componentSchema), componentAttr, mode);
        s = withWholesaleReplaceHint(s, mode);
      }
      // Repeatable components are aggregates: the entity validator requires the key on
      // create even for drafts. Non-repeatable ones follow the scalar draft projection.
      return componentAttr.repeatable === true
        ? applyAggregateRequired(s, componentAttr.required === true, mode)
        : applyRequired(s, componentAttr.required === true, mode);
    }
    case 'dynamiczone': {
      const dzAttr = attr as unknown as {
        required?: boolean;
        min?: number;
        max?: number;
        components?: string[];
      };
      const itemSchema = buildDynamicZoneItemSchema(
        strapi,
        Array.isArray(dzAttr.components) === true ? (dzAttr.components as string[]) : [],
        visited,
        mode
      );
      let s = applyAggregateBounds(z.array(itemSchema), dzAttr, mode);
      s = withWholesaleReplaceHint(s, mode);
      return applyAggregateRequired(s, dzAttr.required === true, mode);
    }
    case 'media': {
      const mediaAttr = attr as unknown as { required?: boolean; multiple?: boolean };
      const s = mediaAttr.multiple === true ? z.array(z.any()) : z.any();
      // Media is never hard-gated — enforcement is flag-dependent and lenient by default.
      return applyRelationalRequired(s, mediaAttr.required === true, mode);
    }
    case 'relation': {
      const relAttr = attr as Schema.Attribute.Relation;
      // The same "is this relation a list" rule as the output shaping, so what `get_*` returns as
      // an array is written as one: a bare `endsWith('ToMany')` misses `morphMany`.
      const isToMany = isManyRelationForMcp(relAttr);
      // A morphTo relation has no fixed target: each entry names its content type in `__type`
      // (`document-service/transform/relations/utils/target-uid.ts`), so it has no documentId
      // shorthand, and every object form requires `__type`.
      const isMorphTo = relAttr.relation === 'morphToOne' || relAttr.relation === 'morphToMany';
      const isAdminUser = (relAttr as { target?: string }).target === 'admin::user';

      const relDocumentId = z
        .string()
        .min(1)
        .describe('Strapi document ID (e.g. "z7v8zma53x01r6oceimv922b").');

      const morphType = z
        .string()
        .refine((uid) => isMorphTargetUid(strapi, uid), {
          message: 'expected the uid of a content type',
        })
        .describe('Content type of the related entry (e.g. "api::article.article").');
      const morphShape = isMorphTo === true ? { __type: morphType } : {};
      const relShorthand: z.ZodTypeAny[] = isMorphTo === true ? [] : [relDocumentId];
      const entryForm = isMorphTo === true ? '{ documentId, __type, ' : '{ documentId, ';

      const relLongHand = z
        .object({
          documentId: relDocumentId,
          ...morphShape,
          locale: z
            .string()
            .optional()
            .describe('Target locale. Defaults to source document locale.'),
          status: z
            .enum(['draft', 'published'])
            .optional()
            .describe('Target version status. Defaults based on draftAndPublish config.'),
        })
        .strict();

      // A read may return a relation with more than its identity: the fields of the related entry
      // when it is populated. Inside a dynamic-zone entry, which used to be `z.any()`, that object
      // must still be writable back, so the positions `get_*` fills (a to-one value, an item of a
      // to-many array) drop the extra keys instead of rejecting them. `connect`, `disconnect` and
      // `set` are only ever written by hand, so they stay strict.
      //
      // - `locale` may be `null` (a non-localized entry): the server treats it as absent
      //   (`getRelationTargetLocale`).
      // - `status` is not limited to the two versions: a related type without draft & publish can
      //   have a field of that name, which the server ignores (`getRelationTargetStatus`).
      // - Admin users keep the strict shape: `get_*` returns them unshaped (`shape-relations.ts`),
      //   and how an `admin::user` relation is read and written is not settled yet, so this does
      //   not widen what a write accepts for them.
      const relReadBack =
        mode.inDynamicZone === true && isAdminUser === false
          ? z
              .object({
                ...relLongHand.shape,
                locale: z
                  .string()
                  .nullable()
                  .optional()
                  .describe('Target locale. Defaults to source document locale.'),
                status: z
                  .unknown()
                  .optional()
                  .describe(
                    'Target version status, "draft" or "published". Ignored when the target has no draft & publish.'
                  ),
              })
              .describe('A related entry given by "documentId"; its other fields are ignored.')
          : relLongHand;

      const relEntryOf = (longHand: z.ZodTypeAny): z.ZodTypeAny =>
        unionOf([...relShorthand, longHand]);

      let s: z.ZodTypeAny;

      if (isToMany === true) {
        const relEntry = relEntryOf(relLongHand);

        const relConnectPosition = z
          .object({
            before: z.string().optional().describe('Document ID to insert before.'),
            after: z.string().optional().describe('Document ID to insert after.'),
            start: z.boolean().optional().describe('Insert at start of list.'),
            end: z.boolean().optional().describe('Insert at end of list (default).'),
          })
          .strict();

        const relConnectEntry = z
          .object({
            documentId: relDocumentId,
            ...morphShape,
            locale: z.string().optional(),
            status: z.enum(['draft', 'published']).optional(),
            position: relConnectPosition
              .optional()
              .describe('Ordering hint. Default: { end: true }.'),
          })
          .strict();

        const relationObject = z
          .object({
            connect: z
              .array(relEntryOf(relConnectEntry))
              .optional()
              .describe(
                `Add relations. Each entry: ${isMorphTo === true ? '' : 'documentId string, or '}${entryForm}locale?, status?, position? }.`
              ),
            disconnect: z
              .array(relEntry)
              .optional()
              .describe(
                `Remove relations. Each entry: ${isMorphTo === true ? '' : 'documentId string, or '}${entryForm}locale?, status? }.`
              ),
            set: z
              .union([z.array(relEntry), z.null()])
              .optional()
              .describe(
                'Replace all relations. Array replaces existing; null clears all. Mutually exclusive with connect/disconnect.'
              ),
          })
          .strict()
          .refine(
            (value) =>
              value.set === undefined ||
              (value.connect === undefined && value.disconnect === undefined),
            {
              message: 'set is mutually exclusive with connect and disconnect',
              path: ['set'],
            }
          );

        // Inside a dynamic-zone entry, also accept the array `get_*` returns
        // (`shape-relations.ts`), which the Document Service stores as `{ set }`
        // (`map-relation.ts`). Before the entries were typed they were `z.any()`, so writing a
        // zone back as it was read worked, and must keep working. Elsewhere the relation stays
        // a single object, as it always was.
        s =
          mode.inDynamicZone === true
            ? z.union([
                relationObject,
                z
                  .array(relEntryOf(relReadBack))
                  .describe(
                    `Replace all relations, like "set": each entry is ${isMorphTo === true ? '' : 'a documentId string, or '}${entryForm}locale?, status? }.`
                  ),
              ])
            : relationObject;
      } else {
        s = unionOf([
          ...relShorthand,
          relReadBack,
          z.null().describe('Set to null to clear the relation.'),
        ]);
      }

      // Relations are never hard-gated — enforcement is flag-dependent and lenient by default.
      return applyRelationalRequired(s, relAttr.required === true, mode);
    }
    default: {
      const unknownAttr: unknown = attr;
      if (isCustomFieldAttribute(unknownAttr)) {
        const customField = strapi.get('custom-fields').get(unknownAttr.customField);
        if (customField !== undefined) {
          return attributeToInputSchema(
            strapi,
            {
              ...unknownAttr,
              type: customField.type,
            } as unknown as Schema.Attribute.AnyAttribute,
            visited,
            mode
          );
        }
      }
      return z.unknown();
    }
  }
};

/**
 * Options controlling how `buildDataSchema` projects the required/min constraints.
 */
export type BuildDataSchemaOptions = {
  /**
   * The write the schema validates. Defaults to `create`. Updates are partial, so every
   * attribute becomes optional regardless of the model. Whether the write targets a draft
   * (and therefore relaxes required/min) is derived from the model's draft & publish flag.
   */
  operation?: 'create' | 'update';
  /**
   * Appended to the `data` description: on `update_*` / `write_*`, what a call that creates
   * requires, already filtered to the token's permitted fields (`describeRequiredOnCreate`).
   */
  note?: string;
};

const isAggregateAttribute = (attr: Schema.Attribute.AnyAttribute): boolean =>
  attr.type === 'dynamiczone' ||
  (attr.type === 'component' && (attr as { repeatable?: boolean }).repeatable === true);

/** What the server requires on a create that the `update_*` / `write_*` schema marks optional. */
export type RequiredOnCreate = {
  /** Top-level attributes. */
  fields: string[];
  /**
   * Draft & publish only: required repeatable components and dynamic zones nested in a
   * component, as paths (`seo.links`, `items[].links`, `sections[shared.hero].links`). Each is
   * required whenever the component holding it is sent.
   */
  nested: string[];
};

/**
 * Collects the required aggregates nested in the component `componentUid`, whose value sits at
 * `prefix`. A cycle back to a component being walked stops the walk, as in
 * `buildComponentObjects`.
 */
function collectNestedRequiredAggregates(
  strapi: Core.Strapi,
  componentUid: string,
  prefix: string,
  visited: Set<string>,
  out: string[]
): void {
  const component = getComponentSchema(strapi, componentUid);
  if (component === undefined || visited.has(componentUid) === true) {
    return;
  }

  visited.add(componentUid);
  for (const [key, attr] of Object.entries(component.attributes)) {
    // Only what the write schema offers: never name a private or non-writable field.
    if (key === 'id' || !isWritableComponentAttribute(component, key)) {
      continue;
    }
    const path = `${prefix}.${key}`;
    if ((attr as { required?: boolean }).required === true && isAggregateAttribute(attr)) {
      out.push(path);
    }
    collectInAttribute(strapi, attr, path, visited, out);
  }
  visited.delete(componentUid);
}

/** Walks into a component or dynamic-zone attribute whose value sits at `path`. */
function collectInAttribute(
  strapi: Core.Strapi,
  attr: Schema.Attribute.AnyAttribute,
  path: string,
  visited: Set<string>,
  out: string[]
): void {
  if (attr.type === 'component') {
    const { component, repeatable } = attr as { component?: string; repeatable?: boolean };
    if (component !== undefined) {
      const at = repeatable === true ? `${path}[]` : path;
      collectNestedRequiredAggregates(strapi, component, at, visited, out);
    }
  } else if (attr.type === 'dynamiczone') {
    const { components = [] } = attr as { components?: string[] };
    for (const uid of components) {
      collectNestedRequiredAggregates(strapi, uid, `${path}[${uid}]`, visited, out);
    }
  }
}

/**
 * Lists what the server requires when `update_*` or `write_*` creates a document version,
 * although their update schema marks it optional.
 *
 * - Without draft & publish the create is published: every required top-level attribute,
 *   except relations and media, whose enforcement depends on `api.documents.strictRelations`.
 *   Fields nested in components are not listed: an id-less component on update is already
 *   validated as a creation by the schema (`buildComponentObjects`), as on create.
 * - With draft & publish the create is a draft, which skips required scalars and single
 *   components. Required repeatable components and dynamic zones are still required on every
 *   create (see `applyAggregateRequired`), at the top level and inside any component that is
 *   sent. The update schema relaxes the nested ones (`mode.replacement`), because on an
 *   existing version a draft keeps update semantics, so they are listed in `nested`.
 *
 * `exclude` drops top-level attributes from `fields` only. On a localized model, pass the shared
 * (non-localized) attributes for a create of a new locale: the Document Service may take them
 * from an existing locale before validating (`repository.ts` → `copyNonLocalizedFields`), so
 * they are not named. What sits under them stays in `nested`: an agent may still send a shared
 * component or list, and what it sends is validated as a creation. Those paths are conditional
 * anyway ("inside a component you send").
 *
 * `describeTool` names the result in the tool description, because the per-tool input schema
 * cannot know whether a call will update or create.
 */
export const getRequiredOnCreateFields = (
  strapi: Core.Strapi,
  schema: Struct.ContentTypeSchema | ContentManagerModelForMcp,
  attributes: Struct.SchemaAttributes,
  options: { exclude?: readonly string[] } = {}
): RequiredOnCreate => {
  const draftAndPublish =
    (schema as { options?: { draftAndPublish?: boolean } }).options?.draftAndPublish === true;
  const exclude = new Set(options.exclude ?? []);

  const fields: string[] = [];
  const nested: string[] = [];

  for (const [key, attr] of Object.entries(attributes)) {
    if (
      contentTypes.isWritableAttribute(schema as Struct.ContentTypeSchema, key) !== true ||
      contentTypes.isPrivateAttribute(schema as Struct.ContentTypeSchema, key) === true ||
      attr.type === 'relation' ||
      attr.type === 'media'
    ) {
      continue;
    }

    if ((attr as { required?: boolean }).required === true && exclude.has(key) !== true) {
      if (draftAndPublish === false || isAggregateAttribute(attr) === true) {
        fields.push(key);
      }
    }

    if (draftAndPublish === true) {
      collectInAttribute(strapi, attr, key, new Set(), nested);
    }
  }

  return { fields, nested };
};

/**
 * Derives a per-content-type `data` Zod schema from the model's writable attributes.
 * Uses `contentTypes.isWritableAttribute` to filter system-managed keys
 * (id, documentId, timestamps, createdBy, updatedBy, localizations, locale, etc.).
 * Unknown keys are rejected (strict mode) — invalid field names fail at the MCP boundary.
 *
 * Required-field handling mirrors admin/REST draft leniency:
 * - Updates relax every attribute to optional; required attributes still carry the
 *   required hint so the agent can distinguish them from optional ones.
 * - Writes to a draft & publish model target a draft (MCP create resolves to a draft;
 *   MCP update edits the draft version). Drafts skip required and minimum validation, so
 *   those are relaxed to match the admin panel. This covers scalar `min`/`minLength` as
 *   well as the aggregate `min` on repeatable components and dynamic zones — admin and
 *   entity validation skip all of them for drafts.
 * - Draft writes additionally accept an explicit `null` on scalars and non-repeatable
 *   components, not just omission. The two are not equivalent on update — omission keeps the
 *   current value, `null` clears it — so an optional-only schema would leave no way to clear a
 *   field. Published writes keep `notNull()`, and aggregates are cleared with `[]` rather than
 *   `null`. Non-required attributes are nullable in every mode, since the server never applies
 *   `notNull()` to them. See `nullableForMode` and `applyAggregateRequired`.
 * - Create on a non-D&P model keeps the hard gate on required scalars and on `min` (writes
 *   are published and the entity validator enforces them). A non-D&P update stays partial
 *   (required relaxed) but keeps `min`, since the write is published. On a non-required
 *   repeatable component or dynamic zone, `min` lets `[]` through, as `addMinMax` does (see
 *   `applyAggregateBounds`).
 * - Relations and media are never hard-gated (flag-dependent, lenient by default), and
 *   carry configuration-neutral required wording since enforcement hinges on
 *   `api.documents.strictRelations`.
 * - Component values on update are a union: an `id`-bearing patch (contents optional, the
 *   server UPDATEs that row) or an id-less replacement (validated with the create projection,
 *   since the server CREATEs a fresh row). Without draft & publish the replacement must carry
 *   its required fields, as the entity validator also demands; on a draft it is lenient, as
 *   the server is. See `buildComponentInputSchema`. Dynamic-zone entries are a union over the
 *   zone's allowed components, selected by `__component`, and inherit the same split. Both
 *   unions report the failing branch's field errors (`dispatchUnion`).
 * - Required *aggregates* (repeatable components, dynamic zones) are the one exception to
 *   draft leniency: the entity validator requires their key on create regardless of
 *   `isDraft`, so relaxing it here would advertise a write the server rejects. See
 *   `applyAggregateRequired`.
 *
 * NOTE: `update_*` (collection) and `write_*` (single-type upsert) can reach a *create*
 * on the server — a missing locale is created (`collection-handlers.ts`), and an upsert
 * creates on first write or for a missing locale (`single-type-handlers.ts`). That create is
 * checked late, by the entity validator, rather than at this Zod boundary: every required
 * field on a non-D&P model, and the required aggregates on a D&P model too, since drafts do
 * not relax those. This is intentional: the input schema is resolved per-tool before the
 * request, so it cannot know whether a given call will update an existing version or create
 * a new one. The partial schema keeps the common update path ergonomic, the `data` description
 * names the fields checked on that create (`getRequiredOnCreateFields`, filtered per token
 * through `options.note`), and the handlers
 * reject component ids on it (`assertNoComponentIdsOnCreate`).
 */
export const buildDataSchema = (
  strapi: Core.Strapi,
  schema: Struct.ContentTypeSchema | ContentManagerModelForMcp,
  attributes: Struct.SchemaAttributes,
  permittedFields?: Set<string> | null,
  options: BuildDataSchemaOptions = {}
): z.ZodTypeAny => {
  const draftAndPublish =
    (schema as { options?: { draftAndPublish?: boolean } }).options?.draftAndPublish === true;
  const mode: InputSchemaMode = {
    operation: options.operation ?? 'create',
    draftAndPublish,
  };

  const shape: Record<string, z.ZodTypeAny> = {};

  for (const [key, attr] of Object.entries(attributes)) {
    const isPermitted =
      permittedFields === null ||
      permittedFields === undefined ||
      permittedFields.has(key) === true;

    if (
      isPermitted === true &&
      contentTypes.isWritableAttribute(schema as Struct.ContentTypeSchema, key) === true &&
      contentTypes.isPrivateAttribute(schema as Struct.ContentTypeSchema, key) !== true
    ) {
      shape[key] = attributeToInputSchema(strapi, attr, new Set(), mode);
    }
  }

  return z
    .object(shape)
    .strict()
    .describe(`Document field values to write.${options.note ?? ''}`);
};
