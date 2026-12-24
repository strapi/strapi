import * as z from 'zod/v4';
import { strings, validateZodSchema, contentTypes } from '@strapi/utils';
import type { Struct, UID } from '@strapi/types';
import { isNumber, isObject, snakeCase } from 'lodash';

import { isReservedAttributeName, isReservedModelName } from '../../services/builder';
import { coreUids, typeKinds } from '../../services/constants';
import { isConfigurable } from '../../utils/attributes';
import { isValidUidTarget } from '../../utils/uid-target';

import {
  CATEGORY_NAME_REGEX,
  ICON_REGEX,
  COLLECTION_NAME_REGEX,
  KEBAB_BASE_REGEX,
  NAME_REGEX,
} from './common';
import { contentStructureFileSchema, type ContentStructureFileInput } from './content-structure';

type SchemaMeta =
  | {
      modelType: 'contentType';
      kind?: Struct.ContentTypeKind;
    }
  | {
      modelType: 'component';
    };

type SuperRefinement<T> = (value: T, ctx: z.RefinementCtx) => void | Promise<void>;

const uniqueAttributeName: SuperRefinement<{ name: string }[]> = (attributes, ctx) => {
  const names = new Set(attributes.map((attribute) => snakeCase(attribute.name)));
  if (names.size !== attributes.length) {
    ctx.addIssue({
      code: 'custom',
      message: 'Attributes must have unique names',
    });
  }
};

const verifyUidTargetField: SuperRefinement<
  {
    action: 'create' | 'update' | 'delete';
    name: string;
    properties?: {
      type: unknown;
      customField?: unknown;
      targetField?: string | null;
    };
  }[]
> = (attributes, ctx) => {
  attributes.forEach((attribute) => {
    if (!attribute.properties) {
      return;
    }

    const { properties, action } = attribute;

    if (properties.type === 'uid' && properties.targetField) {
      const targetAttr = attributes.find(
        (attr) => attr.action !== 'delete' && attr.name === properties.targetField
      );

      if (!targetAttr) {
        // NOTE: on update we are setting it to undefined later in the process instead to handle renames
        if (action === 'create') {
          ctx.addIssue({
            code: 'custom',
            message: 'Target does not exist',
          });
        }
      } else if (!targetAttr.properties || !isValidUidTarget(targetAttr.properties)) {
        ctx.addIssue({
          code: 'custom',
          message: 'Invalid target type',
        });
      }
    }
  });
};

const verifySingularAndPluralNames: SuperRefinement<Record<string, unknown>> = (obj, ctx) => {
  // singular and plural can only be provided on creation
  if (obj.action !== 'create') {
    return;
  }

  if (obj.singularName === obj.pluralName) {
    ctx.addIssue({
      code: 'custom',
      message: 'Singular and plural names must be different',
      path: ['singularName'],
    });
  }
};

type ContentTypeSchemaAction = {
  action: 'create' | 'update' | 'delete';
  draftAndPublish?: boolean;
  uid?: UID.ContentType;
  renames?: Array<{ oldName: string; newName: string }>;
  attributes?: Array<{ action: 'create' | 'update' | 'delete'; name: string }>;
};

// The payload carries the full attribute list and the saved schema is built from
// it, so the names that will be written are the payload attributes that are not
// deleted. The rename hops do not decide what is saved. The one exception is
// non-configurable attributes: the builder keeps them from the current schema
// whatever the payload says, so they are always part of the saved schema.
const getEffectiveAttributeNames = (contentType: ContentTypeSchemaAction): string[] => {
  const names = new Set(
    (contentType.attributes ?? [])
      .filter((attribute) => attribute.action !== 'delete')
      .map((attribute) => attribute.name)
  );

  if (contentType.action === 'update' && contentType.uid) {
    const existingAttributes = strapi.contentTypes[contentType.uid]?.attributes ?? {};

    for (const [name, attribute] of Object.entries(existingAttributes)) {
      if (!isConfigurable(attribute)) {
        names.add(name);
      }
    }
  }

  return [...names];
};

const isDraftAndPublishOnlyReservedName = (name: string) =>
  isReservedAttributeName(name) &&
  !contentTypes.isReservedAttributeName(name, { draftAndPublish: false });

export const verifyDraftAndPublishReservedAttributes: SuperRefinement<ContentTypeSchemaAction> = (
  contentType,
  ctx
) => {
  if (contentType.action === 'delete' || !contentType.draftAndPublish) {
    return;
  }

  const reservedAttributeNames = contentTypes.findDraftAndPublishReservedAttributeNames(
    getEffectiveAttributeNames(contentType)
  );

  if (reservedAttributeNames.length > 0) {
    ctx.addIssue({
      code: 'custom',
      message: contentTypes.getDraftAndPublishEnableBlockedMessage(reservedAttributeNames),
      path: ['draftAndPublish'],
    });
  }
};

const verifyContentTypeDraftAndPublish: SuperRefinement<ContentTypeSchemaAction> = (
  contentType,
  ctx
) => {
  if (contentType.action === 'delete') {
    return;
  }

  const existingDraftAndPublish =
    contentType.action === 'update' && typeof strapi !== 'undefined'
      ? Boolean(strapi?.contentTypes?.[contentType.uid]?.options?.draftAndPublish)
      : false;
  const isDraftAndPublishEnabled = contentType.draftAndPublish ?? existingDraftAndPublish;

  let hasMutationIssue = false;

  if (isDraftAndPublishEnabled) {
    (contentType.attributes ?? []).forEach((attr, index) => {
      if (attr.action === 'create' && isDraftAndPublishOnlyReservedName(attr.name)) {
        hasMutationIssue = true;
        ctx.addIssue({
          code: 'custom',
          message: 'Attribute name is reserved',
          path: ['attributes', index, 'name'],
        });
      }
    });

    if (contentType.action === 'update') {
      (contentType.renames ?? []).forEach((hop, index) => {
        if (isDraftAndPublishOnlyReservedName(hop.newName)) {
          hasMutationIssue = true;
          ctx.addIssue({
            code: 'custom',
            message: 'Attribute name is reserved',
            path: ['renames', index, 'newName'],
          });
        }
      });
    }
  }

  if (!hasMutationIssue) {
    verifyDraftAndPublishReservedAttributes(contentType, ctx);
  }
};

export const maxLengthGreaterThanMinLength: SuperRefinement<Record<string, unknown>> = (
  value,
  ctx
) => {
  if (
    value.maxLength != null &&
    value.minLength != null &&
    isNumber(value.maxLength) &&
    isNumber(value.minLength)
  ) {
    if (value.maxLength < value.minLength) {
      ctx.addIssue({
        code: 'custom',
        message: 'maxLength must be greater or equal to minLength',
        path: ['maxLength'],
      });
    }
  }
};

export const maxGreaterThanMin: SuperRefinement<Record<string, unknown>> = (value, ctx) => {
  if (value.max != null && value.min != null && isNumber(value.max) && isNumber(value.min)) {
    if (value.max < value.min) {
      ctx.addIssue({
        code: 'custom',
        message: 'max must be greater or equal to min',
        path: ['max'],
      });
    }
  }
};

const checkUserTarget: SuperRefinement<{
  type: string;
  target?: string;
  relation?: string;
  targetAttribute?: string | null;
}> = (value, ctx) => {
  if (value.type !== 'relation') {
    return;
  }

  if (value.target === undefined || value.relation === undefined) {
    return;
  }

  const { target, relation, targetAttribute } = value;

  if (
    target === coreUids.STRAPI_USER &&
    (!STRAPI_USER_RELATIONS.includes(relation) || targetAttribute !== undefined)
  ) {
    ctx.addIssue({
      code: 'custom',
      path: ['relation'],
      message: `Relations to ${coreUids.STRAPI_USER} must be one of the following values: ${STRAPI_USER_RELATIONS.join(', ')} without targetAttribute`,
    });
  }
};

const uidRefinement: SuperRefinement<{
  type: string;
  default?: unknown;
  targetField?: string | null;
}> = (value, ctx) => {
  if (value.targetField != null && value.default != null) {
    ctx.addIssue({
      code: 'custom',
      message: 'Cannot define a default UID if the targetField is set',
      path: ['default'],
    });
  }
};

const enumRefinement: SuperRefinement<{
  type: string;
  default?: unknown;
  enum?: string[];
}> = (value, ctx) => {
  if (value.type === 'enumeration' && value.default != null && value.enum != null) {
    if (value.default === '' || !value.enum.some((v) => v === value.default)) {
      ctx.addIssue({
        code: 'custom',
        message: 'Default value must be one of the enum values',
        path: ['default'],
      });
    }
  }
};

const conditionSchema = z.object({
  visible: z.record(z.string(), z.array(z.any())),
});

const basePropertiesSchema = z.object({
  type: z.enum([
    'string',
    'text',
    'richtext',
    'blocks',
    'json',
    'enumeration',
    'password',
    'email',
    'integer',
    'biginteger',
    'float',
    'decimal',
    'time',
    'datetime',
    'date',
    'timestamp',
    'boolean',
    'component',
    'uid',
    'customField',
    'media',
    'relation',
    'dynamiczone',
  ]),
  configurable: z.boolean().nullish(),
  private: z.boolean().nullish(),
  // Keep null invalid so searchability is always an explicit boolean when provided.
  searchable: z.boolean().optional(),
  pluginOptions: z.record(z.string(), z.unknown()).optional(),
  conditions: z.preprocess((val) => {
    return val;
  }, conditionSchema.optional()),
});

const maxLengthSchema = z.number().int().positive().optional();
const minLengthSchema = z.number().int().positive().optional();

const requiredSchema = z.boolean().optional();
const uniqueSchema = z.boolean().optional();

const STRAPI_USER_RELATIONS = ['oneToOne', 'oneToMany'];

const baseRelationSchema = z.object({
  type: z.literal('relation'),
  relation: z.enum([
    'oneToOne',
    'oneToMany',
    'manyToOne',
    'manyToMany',
    'morphOne',
    'morphMany',
    'morphToOne',
    'morphToMany',
  ]),
  configurable: z.boolean().nullish(),
  required: requiredSchema,
  private: z.boolean().nullish(),
  pluginOptions: z.record(z.string(), z.unknown()).optional(),
  conditions: z.preprocess((val) => {
    return val;
  }, conditionSchema.optional()),
});

const oneToOneSchema = baseRelationSchema.extend({
  relation: z.literal('oneToOne'),
  target: z.string(),
  targetAttribute: z.string().nullish(),
});

const oneWaySchema = baseRelationSchema.extend({
  relation: z.literal('oneToOne'),
  target: z.string(),
});

const oneToManySchema = baseRelationSchema.extend({
  relation: z.literal('oneToMany'),
  target: z.string(),
  targetAttribute: z.string().nullish(),
});

const manyWaySchema = baseRelationSchema.extend({
  relation: z.literal('oneToMany'),
  target: z.string(),
});

const manyToOneSchema = baseRelationSchema.extend({
  relation: z.literal('manyToOne'),
  target: z.string(),
  targetAttribute: z.string().nullish(),
});

const manyToManySchema = baseRelationSchema.extend({
  relation: z.literal('manyToMany'),
  target: z.string(),
  targetAttribute: z.string().nullish(),
});

const morphOneSchema = baseRelationSchema.extend({
  relation: z.literal('morphOne'),
  target: z.string(),
  targetAttribute: z.string().nullish(),
});

const morphManySchema = baseRelationSchema.extend({
  relation: z.literal('morphMany'),
  target: z.string(),
  targetAttribute: z.string().nullish(),
});

const morphToOneSchema = baseRelationSchema.extend({
  relation: z.literal('morphToOne'),
});

const morphToManySchema = baseRelationSchema.extend({
  relation: z.literal('morphToMany'),
});

const createRelationSchema = (meta: SchemaMeta) => {
  switch (meta.modelType) {
    case 'contentType': {
      switch (meta.kind) {
        case 'singleType':
          return z.discriminatedUnion('relation', [
            oneToOneSchema,
            oneToManySchema,
            morphOneSchema,
            morphManySchema,
            morphToOneSchema,
            morphToManySchema,
          ]);

        case 'collectionType':
          return z.discriminatedUnion('relation', [
            oneToOneSchema,
            oneToManySchema,
            manyToOneSchema,
            manyToManySchema,
            morphOneSchema,
            morphManySchema,
            morphToOneSchema,
            morphToManySchema,
          ]);
        default:
          throw new Error('Invalid content type kind');
      }
    }

    case 'component': {
      return z.discriminatedUnion('relation', [oneWaySchema, manyWaySchema]);
    }
    default:
      throw new Error('Invalid model type');
  }
};

const richTextSchema = basePropertiesSchema.extend({
  type: z.literal('richtext'),
  required: requiredSchema,
  minLength: minLengthSchema,
  maxLength: maxLengthSchema,
  default: z.string().optional(),
});

const blocksSchema = basePropertiesSchema.extend({
  type: z.literal('blocks'),
  required: requiredSchema,
});

const jsonSchema = basePropertiesSchema.extend({
  type: z.literal('json'),
  required: requiredSchema,
  default: z
    .unknown()
    .optional()
    .refine((value) => {
      if (value === undefined) {
        return true;
      }

      if (isNumber(value) || value === null || isObject(value) || Array.isArray(value)) {
        return true;
      }

      try {
        JSON.parse(value as string);

        return true;
      } catch {
        return false;
      }
    }),
});

const enumerationSchema = basePropertiesSchema.extend({
  type: z.literal('enumeration'),
  required: requiredSchema,
  default: z.string().optional(),
  enumName: z
    .string()
    .optional()
    .refine((value) => {
      return value === '' || NAME_REGEX.test(value as string);
    }, 'Invalid enum name'),
  enum: z
    .array(
      z.string().refine((value) => {
        return value === '' || !strings.startsWithANumber(value as string);
      })
    )
    .min(1)
    .refine((values) => {
      const filtered = [...new Set(values)];
      return filtered.length === values.length;
    }),
});

const textSchema = basePropertiesSchema.extend({
  type: z.literal('text'),
  default: z.string().nullish(),
  minLength: minLengthSchema,
  maxLength: maxLengthSchema,
  required: requiredSchema,
  unique: uniqueSchema,
  regex: z
    .string()
    .optional()
    .refine((value) => {
      return value === '' || !!new RegExp(value as string);
    }, 'Invalid regular expression pattern'),
});

const stringSchema = textSchema.extend({
  type: z.literal('string'),
});

const passwordSchema = basePropertiesSchema.extend({
  type: z.literal('password'),
  required: requiredSchema,
  minLength: minLengthSchema,
  maxLength: maxLengthSchema,
});

const emailSchema = basePropertiesSchema.extend({
  type: z.literal('email'),
  required: requiredSchema,
  minLength: minLengthSchema,
  maxLength: maxLengthSchema,
  default: z.string().email().optional(),
  unique: uniqueSchema,
});

const integerSchema = basePropertiesSchema.extend({
  type: z.literal('integer'),
  required: requiredSchema,
  default: z.number().int().optional(),
  unique: uniqueSchema,
  min: z.number().int().optional(),
  max: z.number().int().optional(),
});

const bigIntegerSchema = basePropertiesSchema.extend({
  type: z.literal('biginteger'),
  required: requiredSchema,
  unique: uniqueSchema,
  default: z.string().regex(/^\d*$/).nullish(),
  min: z.string().regex(/^\d*$/).nullish(),
  max: z.string().regex(/^\d*$/).nullish(),
});

const floatSchema = basePropertiesSchema.extend({
  type: z.literal('float'),
  required: requiredSchema,
  unique: uniqueSchema,
  default: z.number().optional(),
  min: z.number().optional(),
  max: z.number().optional(),
});

const decimalSchema = basePropertiesSchema.extend({
  type: z.literal('decimal'),
  required: requiredSchema,
  unique: uniqueSchema,
  default: z.number().optional(),
  min: z.number().optional(),
  max: z.number().optional(),
});

const timeSchema = basePropertiesSchema.extend({
  type: z.literal('time'),
  required: requiredSchema,
  unique: uniqueSchema,
  default: z.string().optional(),
});

const dateSchema = timeSchema.extend({
  type: z.literal('date'),
});

const dateTimeSchema = timeSchema.extend({
  type: z.literal('datetime'),
});

const timeStampSchema = basePropertiesSchema.extend({
  type: z.literal('timestamp'),
});

const booleanSchema = basePropertiesSchema.extend({
  type: z.literal('boolean'),
  required: requiredSchema,
  default: z.boolean().optional(),
});

const componentSchema = basePropertiesSchema.extend({
  type: z.literal('component'),
  component: z.string(),
  repeatable: z.boolean().optional(),
  required: requiredSchema,
  min: z.number().optional(),
  max: z.number().optional(),
});

const dynamicZoneSchema = basePropertiesSchema.extend({
  type: z.literal('dynamiczone'),
  components: z.array(z.string()).nonempty(),
  required: requiredSchema,
  min: z.number().optional(),
  max: z.number().optional(),
});

const mediaSchema = basePropertiesSchema.extend({
  type: z.literal('media'),
  multiple: z.boolean().optional(),
  required: requiredSchema,
  allowedTypes: z
    .array(z.enum(['images', 'videos', 'files', 'audios']))
    .nonempty()
    .optional(),
});

const uidSchema = basePropertiesSchema.extend({
  type: z.literal('uid'),
  targetField: z.string().nullish(),
  required: requiredSchema,
  default: z.string().nullish(),
  minLength: minLengthSchema,
  maxLength: maxLengthSchema,
  options: z
    .object({
      separator: z.string().optional(),
      lowercase: z.boolean().optional(),
      decamelize: z.boolean().optional(),
      customReplacements: z.array(z.array(z.string()).length(2)).optional(),
      preserveLeadingUnderscore: z.boolean().optional(),
    })
    .optional(),
  regex: z
    .string()
    .optional()
    .refine((value) => {
      return value === '' || !!new RegExp(value as string);
    }, 'Invalid regular expression pattern'),
});

const customFieldSchema = basePropertiesSchema.extend({
  type: z.literal('customField'),
  customField: z.string(),
});

const attributePropertiesSchema = (meta: SchemaMeta) => {
  const relationSchema = createRelationSchema(meta);

  const base = z.union([
    mediaSchema,
    textSchema,
    stringSchema,
    richTextSchema,
    blocksSchema,
    jsonSchema,
    enumerationSchema,
    passwordSchema,
    emailSchema,
    integerSchema,
    bigIntegerSchema,
    floatSchema,
    decimalSchema,
    timeSchema,
    dateSchema,
    dateTimeSchema,
    timeStampSchema,
    booleanSchema,
    componentSchema,
    customFieldSchema.passthrough(),

    relationSchema,
  ]);

  if (meta.modelType === 'component') {
    return base
      .superRefine(enumRefinement)
      .superRefine(checkUserTarget)
      .superRefine(maxGreaterThanMin)
      .superRefine(maxLengthGreaterThanMinLength);
  }

  return z
    .union([...base.options, uidSchema, dynamicZoneSchema])
    .superRefine(enumRefinement)
    .superRefine(checkUserTarget)
    .superRefine(uidRefinement)
    .superRefine(maxGreaterThanMin)
    .superRefine(maxLengthGreaterThanMinLength);
};

const createAttributeSchema = (meta: SchemaMeta) => {
  const isNameReserved =
    meta.modelType === 'contentType'
      ? (value: string) => contentTypes.isReservedAttributeName(value, { draftAndPublish: false })
      : isReservedAttributeName;

  return z.object({
    action: z.literal('create'),
    name: z
      .string()
      .regex(NAME_REGEX)
      .refine((value) => !isNameReserved(value), 'Attribute name is reserved'),
    properties: attributePropertiesSchema(meta),
  });
};

const updateAttributeSchema = (meta: SchemaMeta) =>
  z.object({
    action: z.literal('update'),
    name: z.string(),
    properties: attributePropertiesSchema(meta),
  });

// Ordered list of attribute rename hops performed by the user for a given
// content-type / component, used to generate a data-preserving rename migration.
// The order is significant: the migration replays each hop verbatim.
// Names end up in generated migration code, so they are held to the attribute
// name rules. The new name is held to the same reserved-name rules as a newly
// created attribute: for content types, `status` is reserved only while draft
// and publish is enabled (enforced by `verifyDraftAndPublishReservedAttributes`).
// The old name only has to be a name an attribute can legally carry today:
// `status` is reserved only while draft and publish is enabled, and renaming it
// away is exactly how a type gets to enable it.
const renameHopNameSchema = z.string().min(1).max(64).regex(NAME_REGEX);

const renameHopOldNameSchema = renameHopNameSchema.refine(
  (value) => !contentTypes.isReservedAttributeName(value, { draftAndPublish: false }),
  'Attribute name is reserved'
);

const createRenameHopNewNameSchema = (meta: Pick<SchemaMeta, 'modelType'>) => {
  const isNameReserved =
    meta.modelType === 'contentType'
      ? (value: string) => contentTypes.isReservedAttributeName(value, { draftAndPublish: false })
      : isReservedAttributeName;

  return renameHopNameSchema.refine(
    (value) => !isNameReserved(value),
    'Attribute name is reserved'
  );
};

const renamesSchema = (meta: Pick<SchemaMeta, 'modelType'>) =>
  z
    .array(
      z
        .object({
          oldName: renameHopOldNameSchema,
          newName: createRenameHopNewNameSchema(meta),
        })
        .refine((hop) => hop.oldName !== hop.newName, 'A rename must change the attribute name')
    )
    .max(200)
    .optional();

const deleteAttributeSchema = z.object({
  action: z.literal('delete'),
  name: z.string(),
});

const contentTypeUIDSchema = z.custom<UID.ContentType>((value) => {
  return typeof value === 'string' && value.length > 0;
});

const componentUIDSchema = z.custom<UID.Component>((value) => {
  return typeof value === 'string' && value.length > 0;
});

const categorySchema = z.string().min(1).regex(CATEGORY_NAME_REGEX);

const baseComponentSchema = z.object({
  uid: componentUIDSchema,
  displayName: z.string().min(1),
  icon: z.string().regex(ICON_REGEX).optional(),
  description: z.string().optional(),
  category: categorySchema,
  pluginOptions: z.record(z.string(), z.unknown()).optional(),
});

const createComponentSchema = baseComponentSchema.extend({
  action: z.literal('create'),
  config: z.record(z.string(), z.unknown()).optional().default({}),
  attributes: z
    .array(
      createAttributeSchema({
        modelType: 'component',
      })
    )
    .superRefine(uniqueAttributeName),
});

const updateComponentSchema = baseComponentSchema.extend({
  action: z.literal('update'),
  category: categorySchema.optional(),
  renames: renamesSchema({ modelType: 'component' }),
  attributes: z
    .array(
      z.discriminatedUnion('action', [
        createAttributeSchema({
          modelType: 'component',
        }),
        updateAttributeSchema({
          modelType: 'component',
        }),
        deleteAttributeSchema,
      ])
    )
    .superRefine(uniqueAttributeName),
});

const deleteComponentSchema = z.object({
  action: z.literal('delete'),
  uid: componentUIDSchema,
});

const baseContentTypeSchema = z.object({
  uid: contentTypeUIDSchema,
  displayName: z.string().min(1),
  description: z.string().optional(),
  draftAndPublish: z.boolean(),
  options: z.record(z.string(), z.unknown()).optional().default({}),
  pluginOptions: z.record(z.string(), z.unknown()).optional().default({}),
  kind: z.enum([typeKinds.SINGLE_TYPE, typeKinds.COLLECTION_TYPE]).optional(),
});

const baseCreateContentTypeSchema = baseContentTypeSchema.extend({
  action: z.literal('create'),
  plugin: z.string().min(1).optional(),
  collectionName: z.string().regex(COLLECTION_NAME_REGEX).optional(),
  singularName: z
    .string()
    .min(1)
    .regex(KEBAB_BASE_REGEX, 'Must be kebab case')
    .refine((value) => !isReservedModelName(value), 'Model name is reserved'),
  pluralName: z
    .string()
    .min(1)
    .regex(KEBAB_BASE_REGEX, 'Must be kebab case')
    .refine((value) => !isReservedModelName(value), 'Model name is reserved'),
  config: z.record(z.string(), z.unknown()).optional(),
});

const createSingleTypeSchema = baseCreateContentTypeSchema.extend({
  kind: z.literal(typeKinds.SINGLE_TYPE),
  attributes: z
    .array(
      createAttributeSchema({
        modelType: 'contentType',
        kind: 'singleType',
      })
    )
    .superRefine(uniqueAttributeName)
    .superRefine(verifyUidTargetField),
});

const createCollectionTypeSchema = baseCreateContentTypeSchema.extend({
  kind: z.literal(typeKinds.COLLECTION_TYPE),
  attributes: z
    .array(
      createAttributeSchema({
        modelType: 'contentType',
        kind: 'collectionType',
      })
    )
    .superRefine(uniqueAttributeName)
    .superRefine(verifyUidTargetField),
});

const baseUpdateContentTypeSchema = baseContentTypeSchema.extend({
  action: z.literal('update'),
  renames: renamesSchema({ modelType: 'contentType' }),
});

const updateSingleTypeSchema = baseUpdateContentTypeSchema.extend({
  kind: z.literal(typeKinds.SINGLE_TYPE).optional(),
  attributes: z
    .array(
      z.discriminatedUnion('action', [
        createAttributeSchema({
          modelType: 'contentType',
          kind: 'singleType',
        }),
        updateAttributeSchema({
          modelType: 'contentType',
          kind: 'singleType',
        }),
        deleteAttributeSchema,
      ])
    )
    .superRefine(uniqueAttributeName)
    .superRefine(verifyUidTargetField),
});

const updateCollectionTypeSchema = baseUpdateContentTypeSchema.extend({
  kind: z.literal(typeKinds.COLLECTION_TYPE).optional(),
  attributes: z
    .array(
      z.union([
        createAttributeSchema({
          modelType: 'contentType',
          kind: 'collectionType',
        }),
        updateAttributeSchema({
          modelType: 'contentType',
          kind: 'collectionType',
        }),
        deleteAttributeSchema,
      ])
    )
    .superRefine(uniqueAttributeName)
    .superRefine(verifyUidTargetField),
});

const deleteContentTypeSchema = z.object({
  action: z.literal('delete'),
  uid: contentTypeUIDSchema,
});

const schemaSchema = z.object({
  components: z
    .array(z.union([createComponentSchema, updateComponentSchema, deleteComponentSchema]))
    .optional()
    .default([]),
  contentTypes: z
    .array(
      z
        .union([
          createSingleTypeSchema,
          createCollectionTypeSchema,
          updateSingleTypeSchema,
          updateCollectionTypeSchema,
          deleteContentTypeSchema,
        ])
        .superRefine(verifySingularAndPluralNames)
        .superRefine(verifyContentTypeDraftAndPublish)
    )
    .optional()
    .default([]),
  contentStructure: contentStructureFileSchema.optional(),
});

type CreateComponentType = z.infer<typeof createComponentSchema>;
type UpdateComponentType = z.infer<typeof updateComponentSchema>;
type DeleteComponentType = z.infer<typeof deleteComponentSchema>;
type CreateCollectionType = z.infer<typeof createCollectionTypeSchema>;
type CreateSingleType = z.infer<typeof createSingleTypeSchema>;
type UpdateSingleType = z.infer<typeof updateSingleTypeSchema>;
type UpdateCollectionType = z.infer<typeof updateCollectionTypeSchema>;
type DeleteContentType = z.infer<typeof deleteContentTypeSchema>;

export type Schema = {
  components: Array<CreateComponentType | UpdateComponentType | DeleteComponentType>;
  contentTypes: Array<
    | CreateSingleType
    | CreateCollectionType
    | UpdateSingleType
    | UpdateCollectionType
    | DeleteContentType
  >;
  contentStructure?: ContentStructureFileInput;
};

const updateSchemaInput = z.object(
  {
    data: schemaSchema,
  },
  {
    error: (issue) =>
      issue.input === undefined
        ? 'Schema is required'
        : 'Invalid schema, expected an object with a data property',
  }
);

export const validateUpdateSchema = validateZodSchema(updateSchemaInput);
