/**
 * @file This module provides a set of functions to convert Strapi schema attributes into Zod schemas.
 * It handles various attribute types, including primitive types, components, dynamic zones, media, and relations.
 * The module also provides functions to create input schemas for these attributes, which are used for validation
 * of incoming data.
 */

import { type Core, type Schema, UID } from '@strapi/types';

import {
  relations,
  maybeRequired,
  maybeReadonly,
  maybeWithDefault,
  maybeWithMinMax,
  augmentSchema,
} from '@strapi/utils';
import { z } from 'zod/v4';

import { BOOLEAN_LITERAL_VALUES } from './constants';

// eslint-disable-next-line import/no-cycle
import { CoreComponentRouteValidator } from './component';
import { CoreContentTypeRouteValidator } from './content-type';

import { safeSchemaCreation } from './utils';

/**
 * Converts a BigInteger attribute to a Zod schema.
 * @param attribute - The BigInteger attribute object from the Strapi schema.
 * @returns A Zod schema representing the BigInteger field.
 */
export const bigIntegerToSchema = (attribute: Schema.Attribute.BigInteger): z.Schema => {
  const { writable, required, min, max, default: defaultValue } = attribute;

  const schema = augmentSchema(z.string(), [
    (schema) => (min !== undefined ? schema.min(min as unknown as number) : schema),
    (schema) => (max !== undefined ? schema.max(max as unknown as number) : schema),
    maybeRequired(required),
    maybeWithDefault(defaultValue),
    maybeReadonly(writable),
  ]);

  return schema.describe('A biginteger field');
};

/**
 * Converts a blocks attribute to a Zod schema.
 * @returns A Zod schema representing the blocks field.
 */
export const blocksToSchema = (): z.Schema => {
  return z.array(z.any()).describe('A blocks field');
};

/**
 * Converts a boolean attribute to a Zod schema.
 * @param attribute - The Boolean attribute object from the Strapi schema.
 * @returns A Zod schema representing the boolean field.
 */
export const booleanToSchema = (attribute: Schema.Attribute.Boolean): z.Schema => {
  const { writable, required, default: defaultValue } = attribute;

  const schema = augmentSchema(z.boolean().nullable(), [
    maybeRequired(required),
    maybeWithDefault(defaultValue),
    maybeReadonly(writable),
  ]);

  return schema.describe('A boolean field');
};

/**
 * Converts a component attribute to a Zod schema.
 * @param attribute - The Component attribute object from the Strapi schema.
 * @returns A Zod schema representing the component field.
 */
export const componentToSchema = (
  strapi: Core.Strapi,
  attribute: Schema.Attribute.Component<UID.Component, boolean>
): z.Schema => {
  const { writable, required, min, max, component, repeatable } = attribute;

  const componentSchema = safeSchemaCreation(
    strapi,
    component,
    () => new CoreComponentRouteValidator(strapi, component).entry
  ) as z.ZodType;

  const baseSchema = repeatable ? z.array(componentSchema) : componentSchema;

  const schema = augmentSchema(baseSchema, [
    (schema) => (min !== undefined && schema instanceof z.ZodArray ? schema.min(min) : schema),
    (schema) => (max !== undefined && schema instanceof z.ZodArray ? schema.max(max) : schema),
    maybeRequired(required),
    maybeReadonly(writable),
  ]);

  return schema.describe('A component field');
};

/**
 * Converts a date attribute to a Zod schema.
 * @param attribute - The Date attribute object from the Strapi schema.
 * @returns A Zod schema representing the date field.
 */
export const dateToSchema = (attribute: Schema.Attribute.Date): z.Schema => {
  const { writable, required, default: defaultValue } = attribute;

  const schema = augmentSchema(z.string(), [
    maybeRequired(required),
    maybeWithDefault(defaultValue),
    maybeReadonly(writable),
  ]);

  return schema.describe('A date field');
};

/**
 * Converts a datetime attribute to a Zod schema.
 * @param attribute - The DateTime attribute object from the Strapi schema.
 * @returns A Zod schema representing the datetime field.
 */
export const datetimeToSchema = (attribute: Schema.Attribute.DateTime): z.Schema => {
  const { writable, required, default: defaultValue } = attribute;

  const schema = augmentSchema(z.string(), [
    maybeRequired(required),
    maybeWithDefault(defaultValue),
    maybeReadonly(writable),
  ]);

  return schema.describe('A datetime field');
};

/**
 * Converts a decimal attribute to a Zod schema.
 * @param attribute - The Decimal attribute object from the Strapi schema.
 * @returns A Zod schema representing the decimal field.
 */
export const decimalToSchema = (attribute: Schema.Attribute.Decimal): z.Schema => {
  const { writable, required, min, max, default: defaultValue } = attribute;

  const schema = augmentSchema(z.number(), [
    maybeWithMinMax(min, max),
    maybeRequired(required),
    maybeWithDefault(defaultValue),
    maybeReadonly(writable),
  ]);

  return schema.describe('A decimal field');
};

/**
 * Converts a dynamic zone attribute to a Zod schema.
 * @param attribute - The DynamicZone attribute object from the Strapi schema.
 * @returns A Zod schema representing the dynamic zone field.
 */
export const dynamicZoneToSchema = (attribute: Schema.Attribute.DynamicZone): z.Schema => {
  const { writable, required, min, max } = attribute;

  const baseSchema = z.array(z.any());

  const schema = augmentSchema(baseSchema, [
    maybeWithMinMax(min, max),
    maybeRequired(required),
    maybeReadonly(writable),
  ]);

  return schema.describe('A dynamic zone field');
};

/**
 * Converts an email attribute to a Zod schema.
 * @param attribute - The Email attribute object from the Strapi schema.
 * @returns A Zod schema representing the email field.
 */
export const emailToSchema = (attribute: Schema.Attribute.Email): z.Schema => {
  const { writable, required, default: defaultValue, minLength, maxLength } = attribute;

  const baseSchema = z.email();

  const schema = augmentSchema(baseSchema, [
    maybeWithMinMax(minLength, maxLength),
    maybeRequired(required),
    maybeWithDefault(defaultValue),
    maybeReadonly(writable),
  ]);

  return schema.describe('An email field');
};

/**
 * Returns the allowed values of an enumeration attribute.
 *
 * An enumeration custom field can be registered without an `enum` option, so its attributes
 * may have no `enum`. Such an attribute allows no value: the entity validator rejects every
 * non-null value, so an empty list keeps route validation as strict while letting the schema build.
 */
const getEnumValues = (attribute: Schema.Attribute.Enumeration<string[]>): string[] => {
  return Array.isArray(attribute.enum) === true ? attribute.enum : [];
};

/**
 * Converts an enumeration attribute to a Zod schema.
 * @param attribute - The Enumeration attribute object from the Strapi schema.
 * @returns A Zod schema representing the enumeration field.
 */
export const enumToSchema = (attribute: Schema.Attribute.Enumeration<string[]>): z.Schema => {
  const { writable, required, default: defaultValue } = attribute;

  const baseSchema = z.enum(getEnumValues(attribute));

  const schema = augmentSchema(baseSchema, [
    maybeRequired(required),
    maybeWithDefault(defaultValue),
    maybeReadonly(writable),
  ]);

  return schema.describe('An enum field');
};

/**
 * Converts a float attribute to a Zod schema.
 * @param attribute - The Float attribute object from the Strapi schema.
 * @returns A Zod schema representing the float field.
 */
export const floatToSchema = (attribute: Schema.Attribute.Float): z.Schema => {
  const { writable, required, min, max, default: defaultValue } = attribute;

  const schema = augmentSchema(z.number(), [
    maybeWithMinMax(min, max),
    maybeRequired(required),
    maybeReadonly(writable),
    maybeWithDefault(defaultValue),
  ]);

  return schema.describe('A float field');
};

/**
 * Converts an integer attribute to a Zod schema.
 * @param attribute - The Integer attribute object from the Strapi schema.
 * @returns A Zod schema representing the integer field.
 */
export const integerToSchema = (attribute: Schema.Attribute.Integer): z.Schema => {
  const { writable, required, min, max, default: defaultValue } = attribute;

  const baseSchema = z.number().int();

  const schema = augmentSchema(baseSchema, [
    maybeWithMinMax(min, max),
    maybeRequired(required),
    maybeReadonly(writable),
    maybeWithDefault(defaultValue),
  ]);

  return schema.describe('An integer field');
};

/**
 * Converts a JSON attribute to a Zod schema.
 * @param attribute - The JSON attribute object from the Strapi schema.
 * @returns A Zod schema representing the JSON field.
 */
export const jsonToSchema = (attribute: Schema.Attribute.JSON): z.Schema => {
  const { writable, required, default: defaultValue } = attribute;

  const schema = augmentSchema(z.any(), [
    maybeRequired(required),
    maybeWithDefault(defaultValue),
    maybeReadonly(writable),
  ]);

  return schema.describe('A JSON field');
};

/**
 * Converts a media attribute to a Zod schema.
 * @param attribute - The Media attribute object from the Strapi schema.
 * @returns A Zod schema representing the media field.
 */
export const mediaToSchema = (
  strapi: Core.Strapi,
  attribute: Schema.Attribute.Media<Schema.Attribute.MediaKind | undefined, boolean>
): z.Schema => {
  const { writable, required, multiple } = attribute;

  const uploadPlugin = strapi.plugin('upload');

  // @ts-expect-error there is a mismatch between a raw module and a loader module
  const fileSchema = uploadPlugin.contentTypes.file as Struct.ContentTypeSchema;

  const mediaSchema = safeSchemaCreation(
    strapi,
    fileSchema.uid,
    () => new CoreContentTypeRouteValidator(strapi, fileSchema.uid).document
  ) as z.ZodType;

  const baseSchema = multiple ? z.array(mediaSchema) : mediaSchema;

  const schema = augmentSchema(baseSchema, [maybeRequired(required), maybeReadonly(writable)]);

  return schema.describe('A media field');
};

/**
 * Converts a relation attribute to a Zod schema.
 * @param attribute - The Relation attribute object from the Strapi schema.
 * @returns A Zod schema representing the relational field.
 */
export const relationToSchema = (
  strapi: Core.Strapi,
  attribute: Schema.Attribute.Relation
): z.Schema => {
  if (!('target' in attribute)) {
    return z.any();
  }

  const { writable, required, target } = attribute as Schema.Attribute.RelationWithTarget;

  const targetSchema = safeSchemaCreation(
    strapi,
    target,
    () => new CoreContentTypeRouteValidator(strapi, target).document
  ) as z.ZodType;

  const baseSchema = relations.isAnyToMany(attribute) ? z.array(targetSchema) : targetSchema;

  const schema = augmentSchema(baseSchema, [maybeRequired(required), maybeReadonly(writable)]);

  return schema.describe('A relational field');
};

/**
 * Converts a string, text, rich text, or password attribute to a Zod schema.
 * @param attribute - The String, Text, RichText, or Password attribute object from the Strapi schema.
 * @returns A Zod schema representing the field.
 */
export const stringToSchema = (
  attribute:
    | Schema.Attribute.String
    | Schema.Attribute.Text
    | Schema.Attribute.RichText
    | Schema.Attribute.Password
): z.Schema => {
  const { writable, required, default: defaultValue, minLength, maxLength } = attribute;

  const schema = augmentSchema(z.string(), [
    maybeWithMinMax(minLength, maxLength),
    maybeRequired(required),
    maybeWithDefault(defaultValue),
    maybeReadonly(writable),
  ]);

  return schema.describe(`A ${attribute.type} field`);
};

/**
 * Converts a time attribute to a Zod schema.
 * @param attribute - The Time attribute object from the Strapi schema.
 * @returns A Zod schema representing the time field.
 */
export const timeToSchema = (attribute: Schema.Attribute.Time): z.Schema => {
  const { writable, required, default: defaultValue } = attribute;

  const schema = augmentSchema(z.string(), [
    maybeRequired(required),
    maybeWithDefault(defaultValue),
    maybeReadonly(writable),
  ]);

  return schema.describe('A time field');
};

/**
 * Converts a timestamp attribute to a Zod schema.
 * @param attribute - The Timestamp attribute object from the Strapi schema.
 * @returns A Zod schema representing the timestamp field.
 */
export const timestampToSchema = (attribute: Schema.Attribute.Timestamp): z.Schema => {
  const { writable, required, default: defaultValue } = attribute;

  const baseSchema = z.union([z.string(), z.number()]);

  const schema = augmentSchema(baseSchema, [
    maybeRequired(required),
    maybeWithDefault(defaultValue),
    maybeReadonly(writable),
  ]);

  return schema.describe('A timestamp field');
};

/**
 * Converts a UID attribute to a Zod schema.
 * @param attribute - The UID attribute object from the Strapi schema.
 * @returns A Zod schema representing the UID field.
 */
export const uidToSchema = (attribute: Schema.Attribute.UID): z.Schema => {
  const { writable, required, default: defaultValue, minLength, maxLength } = attribute;

  const schema = augmentSchema(z.string(), [
    maybeWithMinMax(minLength, maxLength),
    maybeRequired(required),
    maybeWithDefault(defaultValue),
    maybeReadonly(writable),
  ]);

  return schema.describe('A UID field');
};

/*
 * Input schemas
 *
 * Input schemas describe the request bodies the content API accepts. They follow the shapes the
 * entity validator accepts (it runs yup with `strict: false`), and parsing must return the input
 * unchanged:
 * - non-required attributes accept `null`, which clears the field;
 * - they carry no `.default()`: defaults belong to the document service, and a parse that adds them
 *   would reset defaulted fields on every partial update.
 */

type InputPresence = {
  required?: boolean;
  default?: unknown;
  conditions?: { visible?: unknown };
};

/**
 * Sets whether an input value can be missing or `null`:
 * - a non-required attribute is optional, and nullable unless `nullable` is `false`: `null`
 *   clears the field;
 * - an attribute with a `conditions.visible` rule is optional and nullable: the entity validator
 *   skips every check while the rule hides it, and the rule depends on the rest of the entry;
 * - a required attribute with a default is optional, the entity validator applies the default
 *   on creation;
 * - any other required attribute must be present.
 */
const maybeRequiredInput = (
  { required, default: defaultValue, conditions }: InputPresence,
  { nullable = true }: { nullable?: boolean } = {}
) => {
  return <T extends z.Schema>(schema: T) => {
    if (conditions?.visible !== undefined) {
      return schema.nullable().optional();
    }

    if (required !== true) {
      return nullable === true ? schema.nullable().optional() : schema.optional();
    }

    if (defaultValue !== undefined) {
      return schema.optional();
    }

    return schema.nonoptional();
  };
};

/**
 * Numbers can be sent as JSON numbers or as numeric strings, which the entity validator casts with
 * yup `number()` (decimals and exponents, as in `1e3` or `1.0`). Each part of the pattern matches
 * a different character class, so it never backtracks. It has no flags, because the OpenAPI
 * document keeps the pattern source without them.
 */
const NUMERIC_STRING_PATTERN = /^\s*[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?\s*$/;

/**
 * Big integers are cast by the entity validator from digits only (`BIG_INTEGER_REGEX`).
 */
const BIG_INTEGER_STRING_PATTERN = /^\s*[-+]?\d+\s*$/;

/**
 * Longer strings are rejected before the pattern runs. 100 characters hold any value a database
 * numeric column can store.
 */
const MAX_NUMERIC_STRING_LENGTH = 100;

/**
 * Reads a `min` or `max` option as the entity validator does (`toNumberSafe`): a number or a
 * numeric string, anything else means no bound.
 */
const toNumberBound = (value: unknown): number | undefined => {
  if (value === undefined || value === null) {
    return undefined;
  }

  const bound = Number(value);
  return Number.isFinite(bound) === true ? bound : undefined;
};

/**
 * A number sent as a JSON number or as a numeric string. Like the entity validator, it checks
 * `min` and `max` on their own, on the number the string casts to, and integers truncate them.
 */
const numberInputSchema = (
  { min, max }: { min?: unknown; max?: unknown },
  { integer }: { integer: boolean }
) => {
  const toBound = (value: unknown) => {
    const bound = toNumberBound(value);
    return bound !== undefined && integer === true ? Math.trunc(bound) : bound;
  };

  const lower = toBound(min);
  const upper = toBound(max);

  const isValidNumber = (value: number) => {
    return (
      Number.isFinite(value) === true &&
      (integer === false || Number.isInteger(value) === true) &&
      (lower === undefined || value >= lower) &&
      (upper === undefined || value <= upper)
    );
  };

  let numberSchema = integer === true ? z.number().int() : z.number();
  if (lower !== undefined) {
    numberSchema = numberSchema.min(lower);
  }
  if (upper !== undefined) {
    numberSchema = numberSchema.max(upper);
  }

  const stringSchema = z
    .string()
    .max(MAX_NUMERIC_STRING_LENGTH, { abort: true })
    .regex(NUMERIC_STRING_PATTERN, { abort: true })
    .refine((value) => isValidNumber(Number(value.trim())), {
      message: `Expected ${integer === true ? 'an integer' : 'a number'} within the bounds`,
    })
    .describe('A number sent as a string');

  return z.union([numberSchema, stringSchema]);
};

/**
 * Applies `minLength` and `maxLength` on their own, as the entity validator does.
 */
const withLengthBounds = (minLength?: number, maxLength?: number) => {
  return <T extends z.ZodString | z.ZodEmail>(schema: T): T => {
    let next = schema;
    if (Number.isInteger(minLength) === true) {
      next = next.min(minLength as number) as T;
    }
    if (Number.isInteger(maxLength) === true) {
      next = next.max(maxLength as number) as T;
    }
    return next;
  };
};

/**
 * A list of repeatable component or dynamic zone entries, with the entity validator's count
 * bounds (`addMinMax`): `max` always applies, `min` applies to a required attribute or to a
 * non-empty list, so an empty list still clears a non-required attribute.
 */
const entryListSchema = ({
  required,
  min,
  max,
}: {
  required?: boolean;
  min?: number;
  max?: number;
}) => {
  let schema = z.array(z.any());

  if (Number.isInteger(max) === true) {
    schema = schema.max(max as number);
  }

  if (Number.isInteger(min) === true) {
    const minCount = min as number;

    schema =
      required === true
        ? schema.min(minCount)
        : schema.refine(
            (entries) => entries.length === 0 || entries.length >= minCount,
            `Expected no entries or at least ${minCount}`
          );
  }

  return schema;
};

/**
 * Converts a BigInteger attribute to a Zod schema for input validation.
 * @param attribute - The BigInteger attribute object from the Strapi schema.
 * @returns A Zod schema for input validation of the BigInteger field.
 */
export const bigIntegerToInputSchema = (attribute: Schema.Attribute.BigInteger) => {
  // The entity validator does not apply `min` and `max` to big integers, so neither does the schema
  const baseSchema = z.union([
    z
      .string()
      .max(MAX_NUMERIC_STRING_LENGTH, { abort: true })
      .regex(BIG_INTEGER_STRING_PATTERN)
      .describe('An integer sent as a string'),
    z.number().int(),
  ]);

  const schema = augmentSchema(baseSchema, [maybeRequiredInput(attribute)]);

  return schema.describe('A biginteger field');
};

/**
 * Converts a blocks attribute to a Zod schema for input validation.
 * @param attribute - The Blocks attribute object from the Strapi schema.
 * @returns A Zod schema for input validation of the blocks field.
 */
export const blocksToInputSchema = (attribute: Schema.Attribute.Blocks) => {
  // TODO: better support blocks data structure
  const schema = augmentSchema(z.array(z.any()), [maybeRequiredInput(attribute)]);

  return schema.describe('A blocks field');
};

/**
 * Converts a boolean attribute to a Zod schema for input validation.
 * @param attribute - The Boolean attribute object from the Strapi schema.
 * @returns A Zod schema for input validation of the boolean field.
 */
export const booleanToInputSchema = (attribute: Schema.Attribute.Boolean) => {
  const { required, conditions } = attribute;

  // Draft saves accept `null` for a required boolean, so it stays nullable. `maybeRequiredInput`
  // already makes the other booleans nullable.
  const isNullableRequired = required === true && conditions?.visible === undefined;
  const booleanSchema = z.union([z.boolean(), z.enum(BOOLEAN_LITERAL_VALUES)]);
  const baseSchema = isNullableRequired === true ? booleanSchema.nullable() : booleanSchema;

  const schema = augmentSchema(baseSchema, [maybeRequiredInput(attribute)]);

  return schema.describe('A boolean field');
};

/**
 * Converts a component attribute to a Zod schema for input validation.
 * @param attribute - The Component attribute object from the Strapi schema.
 * @returns A Zod schema for input validation of the component field.
 */
export const componentToInputSchema = (
  attribute: Schema.Attribute.Component<UID.Component, boolean>
) => {
  const { repeatable } = attribute;

  const baseSchema = repeatable === true ? entryListSchema(attribute) : z.any();

  const schema = augmentSchema(baseSchema, [
    // The entity validator rejects `null` for a repeatable component
    maybeRequiredInput(attribute, { nullable: repeatable !== true }),
  ]);

  return schema.describe('A component field');
};

/**
 * Converts a date attribute to a Zod schema for input validation.
 * @param attribute - The Date attribute object from the Strapi schema.
 * @returns A Zod schema for input validation of the date field.
 */
export const dateToInputSchema = (attribute: Schema.Attribute.Date) => {
  const schema = augmentSchema(z.string(), [maybeRequiredInput(attribute)]);

  return schema.describe('A date field');
};

/**
 * Converts a datetime attribute to a Zod schema for input validation.
 * @param attribute - The DateTime attribute object from the Strapi schema.
 * @returns A Zod schema for input validation of the datetime field.
 */
export const datetimeToInputSchema = (attribute: Schema.Attribute.DateTime) => {
  const schema = augmentSchema(z.string(), [maybeRequiredInput(attribute)]);

  return schema.describe('A datetime field');
};

/**
 * Converts a decimal attribute to a Zod schema for input validation.
 * @param attribute - The Decimal attribute object from the Strapi schema.
 * @returns A Zod schema for input validation of the decimal field.
 */
export const decimalToInputSchema = (attribute: Schema.Attribute.Decimal) => {
  const schema = augmentSchema(numberInputSchema(attribute, { integer: false }), [
    maybeRequiredInput(attribute),
  ]);

  return schema.describe('A decimal field');
};

/**
 * Converts a dynamic zone attribute to a Zod schema for input validation.
 * @param attribute - The DynamicZone attribute object from the Strapi schema.
 * @returns A Zod schema for input validation of the dynamic zone field.
 */
export const dynamicZoneToInputSchema = (attribute: Schema.Attribute.DynamicZone) => {
  const schema = augmentSchema(entryListSchema(attribute), [
    // The entity validator rejects `null` for a dynamic zone
    maybeRequiredInput(attribute, { nullable: false }),
  ]);

  return schema.describe('A dynamic zone field');
};

/**
 * Converts an email attribute to a Zod schema for input validation.
 * @param attribute - The Email attribute object from the Strapi schema.
 * @returns A Zod schema for input validation of the email field.
 */
export const emailToInputSchema = (attribute: Schema.Attribute.Email) => {
  const { minLength, maxLength } = attribute;

  const baseSchema = z.email();

  const schema = augmentSchema(baseSchema, [
    withLengthBounds(minLength, maxLength),
    maybeRequiredInput(attribute),
  ]);

  return schema.describe('An email field');
};

/**
 * Converts an enumeration attribute to a Zod schema for input validation.
 * @param attribute - The Enumeration attribute object from the Strapi schema.
 * @returns A Zod schema for input validation of the enumeration field.
 */
export const enumerationToInputSchema = (attribute: Schema.Attribute.Enumeration<string[]>) => {
  const baseSchema = z.enum(getEnumValues(attribute));

  const schema = augmentSchema(baseSchema, [maybeRequiredInput(attribute)]);

  return schema.describe('An enum field');
};

/**
 * Converts a float attribute to a Zod schema for input validation.
 * @param attribute - The Float attribute object from the Strapi schema.
 * @returns A Zod schema for input validation of the float field.
 */
export const floatToInputSchema = (attribute: Schema.Attribute.Float) => {
  const schema = augmentSchema(numberInputSchema(attribute, { integer: false }), [
    maybeRequiredInput(attribute),
  ]);

  return schema.describe('A float field');
};

/**
 * Converts an integer attribute to a Zod schema for input validation.
 * @param attribute - The Integer attribute object from the Strapi schema.
 * @returns A Zod schema for input validation of the integer field.
 */
export const integerToInputSchema = (attribute: Schema.Attribute.Integer) => {
  const schema = augmentSchema(numberInputSchema(attribute, { integer: true }), [
    maybeRequiredInput(attribute),
  ]);

  return schema.describe('An integer field');
};

/**
 * Converts a JSON attribute to a Zod schema for input validation.
 * @param attribute - The JSON attribute object from the Strapi schema.
 * @returns A Zod schema for input validation of the JSON field.
 */
export const jsonToInputSchema = (attribute: Schema.Attribute.JSON) => {
  const schema = augmentSchema(z.any(), [maybeRequiredInput(attribute)]);

  return schema.describe('A JSON field');
};

/**
 * A reference to a related entry: its document ID, its entry ID, or an object with one of them.
 * A `documentId` object can select the locale of the related document. Input validation reads the
 * other keys of a direct reference as attributes of the related entry, so they are kept as sent
 * and left to it.
 */
const relationReferenceSchema = z
  .union([
    z.string().describe('A document ID'),
    z.number().describe('An entry ID'),
    z
      .looseObject({ documentId: z.string(), locale: z.string().nullable().optional() })
      .describe('A related document, with its locale'),
    z.looseObject({ id: z.union([z.string(), z.number()]) }).describe('A related entry'),
  ])
  .describe('A related entry');

/**
 * Inside `connect`, `disconnect` and `set`, a reference object can also select the status of the
 * related document and the position of the connection. The document service
 * (`getRelationTargetStatus`) reads a `null` status as none and any status other than `published`
 * as draft, so the status is any string.
 */
const relationOperationItemSchema = z
  .union([
    z.string().describe('A document ID'),
    z.number().describe('An entry ID'),
    z
      .looseObject({
        documentId: z.string(),
        locale: z.string().nullable().optional(),
        status: z
          .string()
          .nullable()
          .optional()
          .describe('`published`, or `draft` for any other value'),
        position: z
          .record(z.string(), z.unknown())
          .optional()
          .describe('Where to connect the entry: before, after, start or end'),
      })
      .describe('A related document, with its locale, status or connect position'),
    z
      .looseObject({
        id: z.union([z.string(), z.number()]),
        position: z
          .record(z.string(), z.unknown())
          .optional()
          .describe('Where to connect the entry: before, after, start or end'),
      })
      .describe('A related entry, with its connect position'),
  ])
  .describe('A related entry');

const relationReferencesSchema = z
  .union([relationOperationItemSchema, z.array(relationOperationItemSchema)])
  .nullable()
  .optional();

const RELATION_OPERATIONS = ['connect', 'disconnect', 'set'] as const;

/**
 * Relation operations: `connect` and `disconnect` add or remove related entries, `set` replaces
 * them all, `null` skips an operation. The object holds at least one of them. Other keys (for
 * example `options`) are kept.
 */
const relationOperationsSchema = z
  .looseObject({
    connect: relationReferencesSchema,
    disconnect: relationReferencesSchema,
    set: relationReferencesSchema,
  })
  .refine(
    (value) => RELATION_OPERATIONS.some((operation) => value[operation] !== undefined),
    'Expected at least one of connect, disconnect or set'
  )
  .describe('Relation operations: connect, disconnect, or set related entries');

/**
 * Relation and media values: operations, a list of references, or one reference. To-one
 * relations and single media accept a list too: the document service reads its entry.
 */
const relationInputSchema = z.union([
  relationOperationsSchema,
  z.array(relationReferenceSchema),
  relationReferenceSchema,
]);

/**
 * The entity validator checks required relations and media only with
 * `api.documents.strictRelations`, which is off by default, so their input is always optional.
 */
const relationPresence: InputPresence = { required: false };

/**
 * Converts a media attribute to a Zod schema for input validation.
 * @param attribute - The Media attribute object from the Strapi schema.
 * @returns A Zod schema for input validation of the media field.
 */
export const mediaToInputSchema = (
  attribute: Schema.Attribute.Media<Schema.Attribute.MediaKind | undefined, boolean>
) => {
  // A single media also accepts an empty update, `{}` or `{ options }`, which keeps its file
  const baseSchema =
    attribute.multiple === true
      ? relationInputSchema
      : z.union([
          relationInputSchema,
          z
            .strictObject({ options: z.record(z.string(), z.unknown()).optional() })
            .describe('An empty update, which keeps the file'),
        ]);

  const schema = augmentSchema(baseSchema, [maybeRequiredInput(relationPresence)]);

  return schema.describe('A media field');
};

/**
 * Converts a relation attribute to a Zod schema for input validation.
 * @returns A Zod schema for input validation of the relational field.
 */
export const relationToInputSchema = () => {
  const schema = augmentSchema(relationInputSchema, [maybeRequiredInput(relationPresence)]);

  return schema.describe('A relational field');
};

/**
 * Converts a string, text, rich text, or password attribute to a Zod schema for input validation.
 * @param attribute - The String, Text, RichText, or Password attribute object from the Strapi schema.
 * @returns A Zod schema for input validation of the field.
 */
export const textToInputSchema = (
  attribute:
    | Schema.Attribute.String
    | Schema.Attribute.Text
    | Schema.Attribute.RichText
    | Schema.Attribute.Password
) => {
  const { minLength, maxLength } = attribute;

  const schema = augmentSchema(z.string(), [
    withLengthBounds(minLength, maxLength),
    maybeRequiredInput(attribute),
  ]);

  return schema.describe(`A ${attribute.type} field`);
};

/**
 * Converts a time attribute to a Zod schema for input validation.
 * @param attribute - The Time attribute object from the Strapi schema.
 * @returns A Zod schema for input validation of the time field.
 */
export const timeToInputSchema = (attribute: Schema.Attribute.Time) => {
  const schema = augmentSchema(z.string(), [maybeRequiredInput(attribute)]);

  return schema.describe('A time field');
};

/**
 * Converts a timestamp attribute to a Zod schema for input validation.
 * @param attribute - The Timestamp attribute object from the Strapi schema.
 * @returns A Zod schema for input validation of the timestamp field.
 */
export const timestampToInputSchema = (attribute: Schema.Attribute.Timestamp) => {
  const baseSchema = z.union([z.string(), z.number()]);

  const schema = augmentSchema(baseSchema, [maybeRequiredInput(attribute)]);

  return schema.describe('A timestamp field');
};

/**
 * Converts a UID attribute to a Zod schema for input validation.
 * @param attribute - The UID attribute object from the Strapi schema.
 * @returns A Zod schema for input validation of the UID field.
 */
export const uidToInputSchema = (attribute: Schema.Attribute.UID) => {
  const { minLength, maxLength } = attribute;

  const schema = augmentSchema(z.string(), [
    withLengthBounds(minLength, maxLength),
    maybeRequiredInput(attribute),
  ]);

  return schema.describe('A UID field');
};
