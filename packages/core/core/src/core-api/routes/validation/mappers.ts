/**
 * @fileoverview
 * This file contains functions responsible for mapping Strapi attribute definitions to Zod schemas.
 */

import type { Core, Schema } from '@strapi/types';
import { omit } from 'lodash';
import * as z from 'zod/v4';

// eslint-disable-next-line import/no-cycle
import * as attributes from './attributes';

const isCustomFieldAttribute = (
  attribute: unknown
): attribute is { type: 'customField'; customField: string } => {
  return (
    !!attribute &&
    typeof attribute === 'object' &&
    (attribute as any).type === 'customField' &&
    typeof (attribute as any).customField === 'string'
  );
};

/**
 * Creates a Zod schema for a collection of Strapi attributes.
 *
 * @param attributes - An array of tuples, where each tuple contains the attribute name and its schema definition.
 * @returns A Zod object schema representing the combined attributes.
 *
 * @example
 * ```typescript
 * const myAttributes = [
 *   ['title', { type: 'string', required: true }],
 *   ['description', { type: 'text' }],
 * ];
 * const schema = createAttributesSchema(myAttributes);
 * // schema will be a Zod object with 'title' and 'description' fields,
 * // each mapped to their respective Zod schemas based on their Strapi attribute types.
 * ```
 */
export const createAttributesSchema = (
  strapi: Core.Strapi,
  attributes: [name: string, attribute: Schema.Attribute.AnyAttribute][]
) => {
  return attributes.reduce((acc, [name, attribute]) => {
    return acc.extend({
      get [name]() {
        return mapAttributeToSchema(strapi, attribute);
      },
    });
  }, z.object({}));
};

/**
 * Creates a Zod input schema for a collection of Strapi attributes.
 * This is typically used for validating incoming data (e.g., from API requests).
 *
 * @param attributes - An array of tuples, where each tuple contains the attribute name and its schema definition.
 * @returns A Zod object schema representing the combined input attributes.
 *
 * @example
 * ```typescript
 * const myInputAttributes = [
 *   ['email', { type: 'email', required: true }],
 *   ['description', { type: 'text', minLength: 8 }],
 * ];
 * const inputSchema = createAttributesInputSchema(myInputAttributes);
 * // inputSchema will be a Zod object with 'email' and 'description' fields,
 * // mapped to Zod schemas suitable for input validation.
 * ```
 */
export const createAttributesInputSchema = (
  strapi: Core.Strapi,
  attributes: [name: string, attribute: Schema.Attribute.AnyAttribute][]
) => {
  return attributes.reduce((acc, [name, attribute]) => {
    return acc.extend({
      get [name]() {
        return mapAttributeToInputSchema(strapi, attribute);
      },
    });
  }, z.object({}));
};

/**
 * Maps a Strapi attribute definition to a corresponding Zod validation schema.
 *
 * This function handles every Strapi attribute types and converts them into
 * appropriate Zod validation schemas.
 *
 * @param attribute - The Strapi attribute configuration object.
 * @returns A Zod schema that corresponds to the input attribute's type.
 * @throws {Error} Throws an error if an unsupported attribute type is provided.
 *
 * @example
 * ```typescript
 * const stringAttribute = { type: 'string', minLength: 3 };
 * const stringSchema = mapAttributeToSchema(stringAttribute); // Returns a Zod string schema with minLength.
 *
 * const booleanAttribute = { type: 'boolean', default: false };
 * const booleanSchema = mapAttributeToSchema(booleanAttribute); // Returns a Zod boolean schema with a default.
 * ```
 */
export const mapAttributeToSchema = (
  strapi: Core.Strapi,
  attribute: Schema.Attribute.AnyAttribute
): z.ZodTypeAny => {
  switch (attribute.type) {
    case 'biginteger':
      return attributes.bigIntegerToSchema(attribute);
    case 'blocks':
      return attributes.blocksToSchema();
    case 'boolean':
      return attributes.booleanToSchema(attribute);
    case 'component':
      return attributes.componentToSchema(strapi, attribute);
    case 'date':
      return attributes.dateToSchema(attribute);
    case 'datetime':
      return attributes.datetimeToSchema(attribute);
    case 'decimal':
      return attributes.decimalToSchema(attribute);
    case 'dynamiczone':
      return attributes.dynamicZoneToSchema(attribute);
    case 'email':
      return attributes.emailToSchema(attribute);
    case 'enumeration':
      return attributes.enumToSchema(attribute);
    case 'float':
      return attributes.floatToSchema(attribute);
    case 'integer':
      return attributes.integerToSchema(attribute);
    case 'json':
      return attributes.jsonToSchema(attribute);
    case 'media':
      return attributes.mediaToSchema(strapi, attribute);
    case 'relation':
      return attributes.relationToSchema(strapi, attribute);
    case 'password':
    case 'text':
    case 'richtext':
    case 'string':
      return attributes.stringToSchema(attribute);
    case 'time':
      return attributes.timeToSchema(attribute);
    case 'timestamp':
      return attributes.timestampToSchema(attribute);
    case 'uid':
      return attributes.uidToSchema(attribute);
    default: {
      if (isCustomFieldAttribute(attribute)) {
        const attrCF = attribute as { type: 'customField'; customField: string };
        const customField = strapi.get('custom-fields').get(attrCF.customField);
        if (!customField) {
          throw new Error(`Custom field '${attrCF.customField}' not found`);
        }

        // Re-dispatch with the resolved underlying Strapi kind
        return mapAttributeToSchema(strapi, { ...attrCF, type: customField.type });
      }

      const { type } = attribute as Schema.Attribute.AnyAttribute;

      throw new Error(`Unsupported attribute type: ${type}`);
    }
  }
};

/**
 * Replaces a custom field attribute with an attribute of its underlying Strapi type, keeping its
 * options.
 */
const resolveCustomFieldAttribute = (
  strapi: Core.Strapi,
  attribute: { type: 'customField'; customField: string }
): Schema.Attribute.AnyAttribute => {
  const customField = strapi.get('custom-fields').get(attribute.customField);
  if (!customField) {
    throw new Error(`Custom field '${attribute.customField}' not found`);
  }

  return { ...attribute, type: customField.type } as Schema.Attribute.AnyAttribute;
};

const hasVisibilityRule = (attribute: Schema.Attribute.AnyAttribute) => {
  const { conditions } = attribute as { conditions?: { visible?: unknown } };

  return conditions?.visible !== undefined;
};

/**
 * The options the entity validator does not check while a `conditions.visible` rule hides the
 * attribute. The rule also goes, so the attribute then maps as usual.
 */
const HIDDEN_ATTRIBUTE_SKIPPED_OPTIONS = ['min', 'max', 'minLength', 'maxLength', 'conditions'];

/**
 * Maps an attribute with a `conditions.visible` rule. The entity validator skips every check while
 * the rule hides the attribute, and the rule depends on the rest of the entry, so the schema keeps
 * the attribute type, drops its bounds, email format and enumeration values, and accepts a missing
 * value or `null`.
 */
const mapHiddenAttributeToInputSchema = (
  strapi: Core.Strapi,
  attribute: Schema.Attribute.AnyAttribute
): z.ZodTypeAny => {
  const withoutChecks = omit(
    attribute,
    HIDDEN_ATTRIBUTE_SKIPPED_OPTIONS
  ) as Schema.Attribute.AnyAttribute;

  // Email formats and enumeration values are checks too: a hidden one is any string
  const schema =
    withoutChecks.type === 'email' || withoutChecks.type === 'enumeration'
      ? attributes
          .textToInputSchema({ ...withoutChecks, type: 'string' } as Schema.Attribute.String)
          .describe(withoutChecks.type === 'email' ? 'An email field' : 'An enum field')
      : mapAttributeToInputSchema(strapi, withoutChecks);

  return schema.nullable().optional();
};

/**
 * Maps a Strapi attribute definition to a corresponding Zod input validation schema.
 *
 * This function handles every Strapi attribute types and converts them into
 * appropriate Zod validation schemas with their respective constraints.
 *
 * @param attribute - The Strapi attribute configuration object. Contains type information
 *                   and validation rules for the attribute.
 *
 * @returns A Zod schema that corresponds to the input attribute's type and validation rules
 *
 * @example
 * ```typescript
 * // String attribute with constraints
 * const stringAttribute = {
 *   type: 'string',
 *   minLength: 3,
 *   maxLength: 50,
 *   required: true
 * };
 * const stringSchema = mapAttributeToInputSchema(stringAttribute);
 *
 * // Enumeration attribute
 * const enumAttribute = {
 *   type: 'enumeration',
 *   enum: ['draft', 'published', 'archived']
 * };
 * const enumSchema = mapAttributeToInputSchema(enumAttribute);
 *
 * // Media attribute with multiple files
 * const mediaAttribute = {
 *   type: 'media',
 *   multiple: true
 * };
 * const mediaSchema = mapAttributeToInputSchema(mediaAttribute);
 * ```
 *
 * @throws {Error} Throws an error if an unsupported attribute type is provided
 *
 */
export const mapAttributeToInputSchema = (
  strapi: Core.Strapi,
  attribute: Schema.Attribute.AnyAttribute
): z.ZodTypeAny => {
  // Resolve a custom field first, so a visibility rule applies to its underlying type
  if (isCustomFieldAttribute(attribute)) {
    return mapAttributeToInputSchema(strapi, resolveCustomFieldAttribute(strapi, attribute));
  }

  if (hasVisibilityRule(attribute) === true) {
    return mapHiddenAttributeToInputSchema(strapi, attribute);
  }

  switch (attribute.type) {
    case 'biginteger':
      return attributes.bigIntegerToInputSchema(attribute);
    case 'blocks':
      return attributes.blocksToInputSchema(attribute);
    case 'boolean':
      return attributes.booleanToInputSchema(attribute);
    case 'component':
      return attributes.componentToInputSchema(attribute);
    case 'date':
      return attributes.dateToInputSchema(attribute);
    case 'datetime':
      return attributes.datetimeToInputSchema(attribute);
    case 'decimal':
      return attributes.decimalToInputSchema(attribute);
    case 'dynamiczone':
      return attributes.dynamicZoneToInputSchema(attribute);
    case 'email':
      return attributes.emailToInputSchema(attribute);
    case 'enumeration':
      return attributes.enumerationToInputSchema(attribute);
    case 'float':
      return attributes.floatToInputSchema(attribute);
    case 'integer':
      return attributes.integerToInputSchema(attribute);
    case 'json':
      return attributes.jsonToInputSchema(attribute);
    case 'media':
      return attributes.mediaToInputSchema(attribute);
    case 'relation':
      return attributes.relationToInputSchema();
    case 'password':
    case 'text':
    case 'richtext':
    case 'string':
      return attributes.textToInputSchema(attribute);
    case 'time':
      return attributes.timeToInputSchema(attribute);
    case 'timestamp':
      return attributes.timestampToInputSchema(attribute);
    case 'uid':
      return attributes.uidToInputSchema(attribute);
    default: {
      const { type } = attribute as Schema.Attribute.AnyAttribute;

      throw new Error(`Unsupported attribute type: ${type}`);
    }
  }
};
