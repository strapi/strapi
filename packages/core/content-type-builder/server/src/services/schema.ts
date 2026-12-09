import { contentTypes as contentTypesUtils, errors } from '@strapi/utils';
import { mapValues } from 'lodash';

import type { Core, Internal, Schema } from '@strapi/types';

import createBuilder from './schema-builder';
import { createMigrationBuilder } from './migration-builder';
import type {
  AttributeRenamesMapping,
  RenameAttributeDefinition,
  UnsupportedRename,
} from './migration-builder';
import { finalizeSchemaMutation, rollbackSchemaMutation } from './schema-mutation';
import { getService } from '../utils';
import { isValidUidTarget } from '../utils/uid-target';
import { emitSchemaEvent } from '../utils/events';
import { validateUpdateSchema } from '../controllers/validation/schema';
import type { Schema as CTBSchema } from '../controllers/validation/schema';
import type { AttributeRenameMigrationMode } from '../config';
import {
  assertCanConvertToSingleType,
  assertCTBOwnedApplicationContentType,
  assertValidDisplayName,
  getRestrictRelationsTo,
  isContentTypeVisible,
} from './content-types';
import type { CoreContentStructureService } from './content-structure';
import type { FormattedAttribute, SchemaService } from '../types/services';

type ContentTypeKind = 'collectionType' | 'singleType';

const removeEmptyDefaultsOnUpdates = (schema: CTBSchema) => {
  schema.components.forEach((component) => {
    if (component.action === 'delete') {
      return;
    }

    component.attributes.forEach((attribute) => {
      if (attribute.action === 'update') {
        const { properties } = attribute;

        if ('default' in properties && properties.default === '') {
          properties.default = undefined;
        }
      }
    });
  });

  schema.contentTypes.forEach((contentType) => {
    if (contentType.action === 'delete') {
      return;
    }

    contentType.attributes.forEach((attribute) => {
      if (attribute.action === 'update') {
        const { properties } = attribute;

        if ('default' in properties && properties.default === '') {
          properties.default = undefined;
        }
      }
    });
  });
};

const removeDeletedUIDTargetFieldsOnUpdates = (schema: CTBSchema) => {
  schema.contentTypes.forEach((contentType) => {
    if (contentType.action === 'delete') {
      return;
    }

    contentType.attributes.forEach((attribute) => {
      if (attribute.action === 'update') {
        const { properties } = attribute;

        if (
          properties.type === 'uid' &&
          properties.targetField &&
          !contentType.attributes.some(
            (attr) => attr.action !== 'delete' && attr.name === properties.targetField
          )
        ) {
          properties.targetField = undefined;
        }
      }
    });
  });
};

/**
 * Composes the ordered rename hops of an updated type into an origin -> final
 * name map (`a -> b, b -> c` gives `a -> c`).
 */
const composeRenames = (hops: { oldName?: string; newName?: string }[]): Map<string, string> => {
  const originByName = new Map<string, string>();

  hops.forEach(({ oldName, newName }) => {
    if (!oldName || !newName || oldName === newName) {
      return;
    }

    const origin = originByName.get(oldName) ?? oldName;
    originByName.delete(oldName);
    originByName.set(newName, origin);
  });

  return new Map([...originByName].map(([name, origin]) => [origin, name]));
};

/**
 * Makes field conditions follow the renames of this save: a condition whose
 * `var` still names the origin of a rename is pointed at the field's final name.
 *
 * A `var` that names an attribute of the saved type is left alone: the caller
 * already rewrote it, or (in a swap) it cannot be told apart from one that was.
 */
const renameConditionVarsOnUpdates = (schema: CTBSchema) => {
  type AttributeEntry = {
    action?: string;
    name?: string;
    properties?: { conditions?: { visible?: Record<string, unknown> } };
  };
  type Entry = {
    action?: string;
    renames?: { oldName?: string; newName?: string }[];
    attributes?: AttributeEntry[];
  };

  const entries = [
    ...(schema.contentTypes as unknown as Entry[]),
    ...(schema.components as unknown as Entry[]),
  ];

  entries.forEach((entry) => {
    if (entry.action !== 'update' || !Array.isArray(entry.renames)) {
      return;
    }

    const renames = composeRenames(entry.renames);
    const savedAttributes = (entry.attributes ?? []).filter(
      (attribute) => attribute.action !== 'delete'
    );
    const saved = new Set(savedAttributes.map((attribute) => attribute.name));

    savedAttributes.forEach((attribute) => {
      Object.values(attribute.properties?.conditions?.visible ?? {}).forEach((rule) => {
        const fieldVar: unknown = Array.isArray(rule) ? rule[0] : undefined;

        if (
          typeof fieldVar !== 'object' ||
          fieldVar === null ||
          !('var' in fieldVar) ||
          typeof fieldVar.var !== 'string' ||
          saved.has(fieldVar.var)
        ) {
          return;
        }

        const finalName = renames.get(fieldVar.var);

        if (finalName !== undefined && saved.has(finalName)) {
          fieldVar.var = finalName;
        }
      });
    });
  });
};

/**
 * Keeps a uid field attached to its target when that target is renamed in this
 * save. A `targetField` that names a saved (non-deleted) attribute of the
 * payload is left alone: the caller already resolved it. When the renamed
 * target is not a string or text field (custom fields are resolved to their
 * underlying type), the uid is detached.
 */
const renameUIDTargetFieldsOnUpdates = (schema: CTBSchema) => {
  schema.contentTypes.forEach((contentType) => {
    if (contentType.action !== 'update' || !Array.isArray(contentType.renames)) {
      return;
    }

    const finalNames = composeRenames(contentType.renames);
    const savedAttributes = contentType.attributes.filter((attr) => attr.action !== 'delete');
    const saved = new Set(savedAttributes.map((attr) => attr.name));

    contentType.attributes.forEach((attribute) => {
      if (attribute.action !== 'update') {
        return;
      }

      const { properties } = attribute;

      if (properties.type !== 'uid' || !properties.targetField) {
        return;
      }

      const finalName = finalNames.get(properties.targetField);

      if (!finalName || saved.has(properties.targetField)) {
        return;
      }

      const target = savedAttributes.find((attr) => attr.name === finalName);

      properties.targetField =
        target && isValidUidTarget(target.properties) ? finalName : undefined;
    });
  });
};

interface CollectedRename {
  uid: string;
  oldName: string;
  newName: string;
  newAttribute?: RenameAttributeDefinition;
}

const getAttributeRenameMigrationMode = (): AttributeRenameMigrationMode => {
  return strapi
    .plugin('content-type-builder')
    .config('renameMigrations.attributes', 'prompt-before-save');
};

/**
 * Collects attribute renames from the update-schema payload. The admin sends an
 * ordered `renames` array per updated content-type / component: the exact path
 * of rename hops the user performed (e.g. `a -> tmp`, `b -> a`, `tmp -> b` for a
 * swap). Order is preserved so the generated migration can replay each hop
 * verbatim — which is inherently collision-free because the Content-Type Builder
 * never allows two fields to share a name at any instant.
 */
const collectRenames = (schema: CTBSchema): CollectedRename[] => {
  const renames: CollectedRename[] = [];

  type RenameHop = { oldName?: string; newName?: string };
  type AttributeEntry = { action?: string; name?: string; properties?: RenameAttributeDefinition };
  type RenameAwareEntry = {
    action?: string;
    uid: string;
    renames?: RenameHop[];
    attributes?: AttributeEntry[];
  };

  const collectFrom = (entries: RenameAwareEntry[]) => {
    entries
      .filter((entry) => entry.action === 'update' && Array.isArray(entry.renames))
      .forEach((entry) => {
        // Only the last hop onto a name produces the field that carries the
        // final definition: in `a -> b, b -> c, x -> b` the first `b` is `a`'s
        // intermediate name and the final `b` is `x`'s field.
        const lastHopByNewName = new Map<string, number>();
        entry.renames!.forEach((hop, index) => {
          if (hop.newName) {
            lastHopByNewName.set(hop.newName, index);
          }
        });

        entry.renames!.forEach((hop, index) => {
          if (hop.oldName && hop.newName && hop.oldName !== hop.newName) {
            // The definition the field ends up with in this save, so the builder
            // can refuse hops that also change the field's storage (type,
            // relation target, component…). Intermediate hops of a chain get no
            // definition and are checked when the chain completes.
            const newAttribute =
              lastHopByNewName.get(hop.newName) === index
                ? entry.attributes?.find(
                    (attribute) => attribute.action !== 'delete' && attribute.name === hop.newName
                  )?.properties
                : undefined;

            renames.push({
              uid: entry.uid,
              oldName: hop.oldName,
              newName: hop.newName,
              newAttribute,
            });
          }
        });
      });
  };

  collectFrom(schema.contentTypes as unknown as RenameAwareEntry[]);
  collectFrom(schema.components as unknown as RenameAwareEntry[]);

  return renames;
};

/**
 * Drops renames whose final name is not an attribute after this save (it was
 * deleted in the same save), so no store is pointed at a field that is gone.
 */
const keepSavedAttributes = (
  schema: CTBSchema,
  mapping: AttributeRenamesMapping
): AttributeRenamesMapping => {
  type Entry = { action?: string; uid: string; attributes?: { action?: string; name?: string }[] };
  const entries = [
    ...(schema.contentTypes as unknown as Entry[]),
    ...(schema.components as unknown as Entry[]),
  ];

  const result: AttributeRenamesMapping = {};

  for (const [uid, renames] of Object.entries(mapping)) {
    const entry = entries.find((candidate) => candidate.uid === uid);
    const saved = new Set(
      (entry?.attributes ?? [])
        .filter((attribute) => attribute.action !== 'delete' && attribute.name)
        .map((attribute) => attribute.name as string)
    );

    for (const [origin, final] of Object.entries(renames)) {
      if (saved.has(final)) {
        result[uid] ??= {};
        result[uid][origin] = final;
      }
    }
  }

  return result;
};

const describeUnsupportedReason = (reason: UnsupportedRename['reason']): string => {
  switch (reason) {
    case 'type-changed':
      return 'the field type, relation or component also changed';
    case 'unsupported-type':
      return 'the field type cannot be migrated (e.g. polymorphic relation)';
    case 'attribute-not-found':
      return 'the field is not in the current schema';
    case 'target-occupied':
      return 'the target field still exists in the current schema';
    case 'model-not-found':
    default:
      return 'the type is not in the current schema';
  }
};

/**
 * Generates a single data-preserving rename migration for the accepted renames
 * in this save. Must run before the server reloads, while `strapi.db.metadata`
 * still reflects the old (pre-rename) schema. Resolves to the written file's
 * path (so a failed save can remove it), or `null` when nothing was written.
 */
const generateRenameMigrations = async (schema: CTBSchema): Promise<string | null> => {
  // In prompt modes the admin strips refused renames before sending the payload.
  if (getAttributeRenameMigrationMode() === 'never') {
    return null;
  }

  const renames = collectRenames(schema);
  if (renames.length === 0) {
    return null;
  }

  const migrationBuilder = createMigrationBuilder({ strapi });

  for (const { uid, oldName, newName, newAttribute } of renames) {
    migrationBuilder.addRenameAttribute(uid, { oldName, newName, newAttribute });
  }

  const attributeRenames = keepSavedAttributes(schema, migrationBuilder.attributeRenamesMapping());
  if (Object.keys(attributeRenames).length > 0) {
    migrationBuilder.addAttributeRenames(attributeRenames);
  }

  const unsupported = migrationBuilder.getUnsupported();
  if (unsupported.length > 0) {
    const fields = unsupported
      .map((u) => `${u.uid}.${u.oldName} (${describeUnsupportedReason(u.reason)})`)
      .join(', ');
    strapi.log.warn(
      `[content-type-builder] Could not generate a rename migration for ${unsupported.length} field(s): ${fields}. Data in these fields may not be preserved.`
    );
  }

  if (migrationBuilder.hasChanges()) {
    return migrationBuilder.writeFiles();
  }

  return null;
};

/**
 * Renames a single attribute on a content-type or component and generates the
 * data-preserving migration in one step. Used by the `strapi rename:field` CLI
 * command so scripted / non-UI workflows get the same behaviour as the admin.
 *
 * It reuses the regular `updateSchema` path (and therefore the same rename
 * resolver via `generateRenameMigrations`), so the migration is resolved against
 * the pre-reload `strapi.db.metadata` exactly like the admin save. The caller is
 * responsible for not reloading before this resolves (the CLI simply exits).
 *
 * Unlike the admin, there is no one to confirm a data-losing rename, so it
 * refuses before touching the schema when the rename cannot be migrated.
 */
export const renameAttribute = (async (
  uid: string,
  oldName: string,
  newName: string
): Promise<void> => {
  const { ApplicationError } = errors;

  if (!oldName || !newName) {
    throw new ApplicationError('Both an old and a new attribute name are required');
  }

  if (oldName === newName) {
    throw new ApplicationError(`Cannot rename "${oldName}" to itself`);
  }

  if (getAttributeRenameMigrationMode() === 'never') {
    throw new ApplicationError(
      'Rename migrations are disabled (`renameMigrations.attributes: never`); rename the field in the Content-Type Builder instead'
    );
  }

  const contentType = (strapi.contentTypes as Record<string, any>)[uid];
  const component = (strapi.components as Record<string, any>)[uid];
  const model = contentType ?? component;

  if (!model) {
    throw new ApplicationError(`No content-type or component found for uid "${uid}"`);
  }

  if (!model.attributes?.[oldName]) {
    throw new ApplicationError(`Attribute "${oldName}" does not exist on "${uid}"`);
  }

  if (model.attributes?.[newName]) {
    throw new ApplicationError(`Attribute "${newName}" already exists on "${uid}"`);
  }

  // Reuse the formatted, CTB-visible attributes (same shape the admin sends) so
  // the schema edit matches an admin save and the renamed key is the only change.
  const formattedSchema = await getSchema();
  const isComponent = Boolean(component);
  const entry = isComponent
    ? (formattedSchema.components as Record<string, any>)[uid]
    : (formattedSchema.contentTypes as Record<string, any>)[uid];

  // Custom fields are exposed with their underlying type; the admin sends them
  // back as `customField` so the schema file keeps them as custom fields.
  const toPayloadProperties = (properties: Record<string, any>) =>
    properties.customField ? { ...properties, type: 'customField' } : properties;

  const attributes = entry.attributes.map(({ name, ...properties }: Record<string, any>) => ({
    action: 'update',
    name: name === oldName ? newName : name,
    properties: toPayloadProperties(properties),
  }));

  // Dry run: the field keeps its definition, so only the rename itself can be
  // refused (system attribute, unsupported relation, occupied target…).
  const { name: _name, ...oldProperties } = entry.attributes.find(
    (attribute: Record<string, any>) => attribute.name === oldName
  ) ?? { name: oldName };
  const probe = createMigrationBuilder({ strapi });
  probe.addRenameAttribute(uid, {
    oldName,
    newName,
    newAttribute: toPayloadProperties(oldProperties),
  });

  const refused = probe.getUnsupported();
  if (refused.length > 0) {
    throw new ApplicationError(
      `Cannot rename "${oldName}" on "${uid}" without losing its data: ${refused
        .map(({ reason }) => describeUnsupportedReason(reason))
        .join(', ')}`
    );
  }

  const renames = [{ oldName, newName }];

  const payload = isComponent
    ? {
        contentTypes: [],
        components: [
          {
            action: 'update',
            uid,
            category: model.category,
            displayName: model.info?.displayName,
            icon: model.info?.icon,
            description: model.info?.description,
            pluginOptions: model.pluginOptions,
            renames,
            attributes,
          },
        ],
      }
    : {
        contentTypes: [
          {
            action: 'update',
            uid,
            kind: model.kind,
            displayName: model.info?.displayName,
            description: model.info?.description,
            draftAndPublish: Boolean(model.options?.draftAndPublish),
            options: model.options,
            pluginOptions: model.pluginOptions,
            renames,
            attributes,
          },
        ],
        components: [],
      };

  // Same checks as an admin save (name rules, reserved names, snake-case
  // uniqueness: `fooBar` next to an existing `foo_bar` would share a column).
  const { data } = await validateUpdateSchema({ data: payload });

  await updateSchema(data as CTBSchema);
}) satisfies Core.Implements<SchemaService['renameAttribute']>;

// Develop's inferred results of `formatAttribute` and `formatAttributes`, written as named types so
// the published declarations reference them instead of inlining every attribute shape (and the
// `json-logic-js` types of `conditions`). Spreading drops the index signature of the attribute.
type LegacyAttribute = Schema.Attribute.AnyAttribute & Record<string, any>;
type WithoutIndexSignature<T> = { [K in keyof T as string extends K ? never : K]: T[K] };
type LegacyFormattedRelation<T> = T extends unknown
  ? WithoutIndexSignature<T & { targetAttribute: any }>
  : never;
type LegacyFormattedAttribute =
  | Exclude<LegacyAttribute, { type: 'relation' }>
  | LegacyFormattedRelation<Extract<LegacyAttribute, { type: 'relation' }>>;
type LegacyNamed<T> = T extends unknown ? WithoutIndexSignature<T & { name: string }> : never;
type LegacyNamedAttribute = LegacyNamed<LegacyFormattedAttribute>;

const formatAttributes = (
  model: any
): Core.IsStrict extends true
  ? Array<FormattedAttribute & { name: string }>
  : LegacyNamedAttribute[] => {
  const { getVisibleAttributes } = contentTypesUtils;

  // only get attributes that can be seen in the CTB
  return getVisibleAttributes(model).map((key) => {
    return { ...formatAttribute(model.attributes[key]), name: key };
  });
};

// Morph relations have no `inversedBy` or `mappedBy`: they read `undefined`, so their
// `targetAttribute` is `null`.
export const formatAttribute = ((
  attribute: Core.IsStrict extends true
    ? Parameters<SchemaService['formatAttribute']>[0] & { inversedBy?: string; mappedBy?: string }
    : Schema.Attribute.AnyAttribute & Record<string, any>
): Core.IsStrict extends true ? FormattedAttribute : LegacyFormattedAttribute => {
  if (attribute.type === 'relation') {
    return {
      ...attribute,
      targetAttribute: attribute.inversedBy || attribute.mappedBy || null,
      // Explicitly preserve conditions if they exist
      ...(attribute.conditions && { conditions: attribute.conditions }),
    };
  }

  return attribute;
}) satisfies Core.Implements<SchemaService['formatAttribute']>;

export const getSchema = (async () => {
  // Generic schemas: mapping every declared package schema exceeds the size limit (TS7056).
  const contentTypes = mapValues(
    strapi.contentTypes as Internal.Registry.GenericContentTypeSchemas,
    (contentType) => {
      const {
        uid,
        options,
        globalId,
        pluginOptions,
        kind,
        modelName,
        plugin,
        collectionName,
        info,
        modelType,
      } = contentType;

      return {
        uid,
        modelName,
        kind,
        globalId,
        options,
        pluginOptions,
        plugin,
        collectionName,
        info,
        modelType,
        attributes: formatAttributes(contentType),
        visible: isContentTypeVisible(contentType),
        restrictRelationsTo: getRestrictRelationsTo(contentType),
      };
    }
  );

  const components = mapValues(strapi.components, (component) => {
    const { uid, globalId, modelName, collectionName, info, category, modelType } = component;

    return {
      uid,
      modelName,
      globalId,
      modelType,
      collectionName,
      category,
      info,
      attributes: formatAttributes(component),
    };
  });

  const coreContentStructure: CoreContentStructureService = strapi.get('content-structure');
  const contentStructure = await coreContentStructure.getCleanedFile();

  return {
    contentStructure,
    contentTypes,
    components,
    settings: {
      renameMigrations: {
        attributes: getAttributeRenameMigrationMode(),
      },
    },
  };
}) satisfies Core.Implements<SchemaService['getSchema']>;

export const updateSchema = (async (schema: CTBSchema) => {
  const builder = createBuilder();
  const apiHandler = getService('api-handler') as typeof import('./api-handler');

  const { components, contentTypes, contentStructure } = schema;

  // Reject protected/plugin deletes before builders, API backups, or folder reconciliation can
  // mutate anything. This is the server-side invariant for crafted update requests.
  contentTypes
    .filter((contentType) => contentType.action === 'delete')
    .forEach((contentType) => assertCTBOwnedApplicationContentType(contentType.uid));

  // An update without `displayName` keeps the stored one; a create has none to fall back on.
  for (const contentType of contentTypes) {
    if (
      contentType.action === 'create' ||
      (contentType.action === 'update' && contentType.displayName !== undefined)
    ) {
      assertValidDisplayName(contentType.displayName);
    }
  }

  // Same guard as the edit content-type route, run before anything is written.
  for (const contentType of contentTypes) {
    if (contentType.action === 'update' && contentType.kind === 'singleType') {
      if (strapi.contentTypes[contentType.uid]?.kind === 'collectionType') {
        await assertCanConvertToSingleType(contentType.uid);
      }
    }
  }

  // pre-process data
  removeEmptyDefaultsOnUpdates(schema);
  renameUIDTargetFieldsOnUpdates(schema);
  removeDeletedUIDTargetFieldsOnUpdates(schema);
  renameConditionVarsOnUpdates(schema);

  const upsertedUids = new Map<string, ContentTypeKind>();
  const deletedUids = new Set<string>();
  const generatedApiNames: string[] = [];
  const backedUpApiUids: string[] = [];
  let schemaAlreadyRolledBack = false;
  let migrationFilePath: string | null = null;
  const APIsToDelete = contentTypes
    .filter((contentType) => contentType.action === 'delete')
    .map((contentType) => contentType.uid);

  try {
    for (const contentType of contentTypes) {
      if (contentType.action === 'create') {
        upsertedUids.set(contentType.uid, contentType.kind ?? 'collectionType');
      } else if (contentType.action === 'update' && contentType.kind) {
        // A kind switch in the same save must override the registry's stale kind,
        // otherwise a folder assignment into the new section fails validation.
        upsertedUids.set(contentType.uid, contentType.kind);
      } else if (contentType.action === 'delete') {
        deletedUids.add(contentType.uid);
      }
    }

    // Validate folder references before anything is written. This will throw if invalid.
    getService('content-structure').validateFromUpdate({
      incomingStructure: contentStructure,
      upsertedUids,
      deletedUids,
    });

    // we pre create empty typesk
    for (const contentType of contentTypes) {
      if (contentType.action === 'create') {
        builder.createContentType({
          ...contentType,
          attributes: {},
        });
      }
    }

    // we pre create empty types
    for (const component of components) {
      if (component.action === 'create') {
        builder.createComponent({
          ...component,
          attributes: {},
        });
      }
    }

    for (const contentType of contentTypes) {
      const { action, uid } = contentType;

      if (action === 'create') {
        builder.createContentTypeAttributes(
          uid,
          contentType.attributes.reduce((acc: any, attr: any) => {
            acc[attr.name] = attr.properties;
            return acc;
          }, {})
        );

        if (!contentType.plugin) {
          // Track before generation because a generator failure can leave a partial skeleton.
          generatedApiNames.push(contentType.singularName);
          await getService('content-types').generateAPI({
            displayName: contentType!.displayName,
            singularName: contentType!.singularName,
            pluralName: contentType!.pluralName,
            kind: contentType!.kind,
          });
        }
      }

      if (action === 'update') {
        builder.editContentType({
          ...contentType,
          attributes: contentType.attributes.reduce((acc: any, attr: any) => {
            if (attr.action === 'delete') {
              return acc;
            }

            acc[attr.name] = attr.properties;
            return acc;
          }, {}),
        });
      }

      if (action === 'delete') {
        builder.deleteContentType(uid);
        await apiHandler.backup(uid);
        backedUpApiUids.push(uid);
      }
    }

    for (const component of components) {
      const { action, uid } = component;

      if (action === 'create') {
        builder.createComponentAttributes(
          uid,
          component.attributes.reduce((acc: any, attr: any) => {
            acc[attr.name] = attr.properties;
            return acc;
          }, {})
        );
      }

      if (action === 'update') {
        builder.editComponent({
          ...component,
          attributes: component.attributes.reduce((acc: any, attr: any) => {
            if (attr.action === 'delete') {
              return acc;
            }

            acc[attr.name] = attr.properties;
            return acc;
          }, {}),
        });
      }

      if (action === 'delete') {
        builder.deleteComponent(uid);
      }
    }

    // run sanity checks on the schema
    // Relations target existing types
    // Bidirectional relation have their counterpart in the schema
    // Components target existing components
    // Nested components target existing components
    // Dynamic zones target existing components

    // Generate rename migrations before reloading, while strapi.db.metadata still
    // reflects the pre-rename schema (the controller triggers the reload after this).
    migrationFilePath = await generateRenameMigrations(schema);

    // The rows of renamed components are rewritten separately below, so that a failure
    // before that point leaves them untouched while the catch restores the files.
    const schemaFilesWritten = await builder.writeFiles({ renameComponentRows: false });

    if (!schemaFilesWritten) {
      schemaAlreadyRolledBack = true;
      throw new errors.ApplicationError('Invalid schema edition');
    }

    for (const uid of APIsToDelete) {
      await apiHandler.clear(uid, { preserveBackup: true });
    }

    // Rewrite the rows that store a renamed component uid, then commit the single folder
    // file last: groups.json cannot be restored once written, and every preceding
    // filesystem mutation can. The folder commit runs inside the row transaction, so if it
    // fails the rows are rolled back and the catch restores the files: rows and files stay
    // on the old uid. If the database COMMIT itself fails after groups.json is written,
    // groups.json keeps the new folder layout; that is harmless, as unknown uids are
    // dropped when groups.json is read.
    await builder.renameComponentRows({
      // Runs inside the row transaction: filesystem only, no database call in here (with
      // a single-connection pool it would wait for the transaction forever).
      beforeCommit: () =>
        getService('content-structure').commitFromUpdate({
          incomingStructure: contentStructure,
          deletedUids,
        }),
    });
  } catch (error) {
    await rollbackSchemaMutation({
      builder,
      apiHandler,
      backedUpApiUids,
      generatedApiNames,
      schemaAlreadyRolledBack,
      migrationFilePath,
    });

    throw error;
  }

  // Backup cleanup is deliberately outside the compensating boundary: at this point all
  // user-visible artifacts, including groups.json, have committed.
  for (const error of await finalizeSchemaMutation({ apiHandler, backedUpApiUids })) {
    strapi.log.error(error);
  }

  for (const contentType of contentTypes) {
    if (contentType.action === 'delete') {
      await emitSchemaEvent('content-type.delete', {
        contentType: builder.contentTypes.get(contentType.uid),
      });
    }

    if (contentType.action === 'update') {
      await emitSchemaEvent('content-type.update', {
        contentType: builder.contentTypes.get(contentType.uid),
      });
    }

    if (contentType.action === 'create') {
      await emitSchemaEvent('content-type.create', {
        contentType: builder.contentTypes.get(contentType.uid),
      });
    }
  }

  for (const component of components) {
    if (component.action === 'delete') {
      await emitSchemaEvent('component.delete', {
        component: builder.components.get(component.uid),
      });
    }

    if (component.action === 'update') {
      await emitSchemaEvent('component.update', {
        component: builder.components.get(component.uid),
      });
    }

    if (component.action === 'create') {
      await emitSchemaEvent('component.create', {
        component: builder.components.get(component.uid),
      });
    }
  }
}) satisfies Core.Implements<SchemaService['updateSchema']>;
