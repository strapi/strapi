import { castArray, get, has, cloneDeep, pick } from 'lodash';
import { errors, contentTypes as contentTypeUtils, relations } from '@strapi/utils';
import type { Data, Schema, Struct, UID } from '@strapi/types';
import { getService } from '../utils';

const {
  isRelationalAttribute,
  getVisibleAttributes,
  isTypedAttribute,
  getScalarAttributes,
  getRelationalAttributes,
} = contentTypeUtils;
const { ApplicationError } = errors;

const hasLocalizedOption = (modelOrAttribute: any) => {
  return get(modelOrAttribute, 'pluginOptions.i18n.localized') === true;
};

const getValidLocale = async (locale: unknown) => {
  const localesService = getService('locales');

  if (locale == null) {
    return localesService.getDefaultLocale();
  }

  // Bulk actions send a list of locale codes
  if (Array.isArray(locale)) {
    if (locale.length === 0 || !locale.every((code) => typeof code === 'string')) {
      throw new ApplicationError('Locale not found');
    }

    const existingCodes = new Set(
      ((await localesService.find()) ?? []).map(({ code }: { code: string }) => code)
    );

    if (!locale.every((code) => existingCodes.has(code))) {
      throw new ApplicationError('Locale not found');
    }

    return locale;
  }

  if (typeof locale !== 'string') {
    throw new ApplicationError('Locale not found');
  }

  const foundLocale = await localesService.findByCode(locale);
  if (!foundLocale) {
    throw new ApplicationError('Locale not found');
  }

  return locale;
};

/**
 * Returns whether an attribute is localized or not
 * @param {*} attribute
 * @returns
 */
const isLocalizedAttribute = (attribute: any) => {
  return (
    hasLocalizedOption(attribute) ||
    isRelationalAttribute(attribute) ||
    isTypedAttribute(attribute, 'uid')
  );
};

/**
 * Returns whether a model is localized or not
 * @param {*} model
 * @returns
 */
const isLocalizedContentType = (model: any) => {
  return hasLocalizedOption(model);
};

/**
 * Returns the list of attribute names that are not localized
 * @param {object} model
 * @returns {string[]}
 */
const getNonLocalizedAttributes = (model: any) => {
  return getVisibleAttributes(model).filter(
    (attrName) => !isLocalizedAttribute(model.attributes[attrName])
  );
};

const removeId = (value: any) => {
  if (typeof value === 'object' && has(value, 'id')) {
    delete value.id;
  }
};

const removeIds = (model: Struct.ComponentSchema | Struct.ContentTypeSchema) => (entry: any) =>
  removeIdsMut(model, cloneDeep(entry));

const removeIdsMut = (
  model: Struct.ComponentSchema | Struct.ContentTypeSchema,
  entry: any
): Record<string, any> => {
  if (entry == null) {
    return entry as unknown as Record<string, any>;
  }

  removeId(entry);

  for (const [attrName, attr] of Object.entries(model.attributes)) {
    const value = entry[attrName];
    if (attr.type === 'dynamiczone' && Array.isArray(value)) {
      value.forEach((compo) => {
        if (has(compo, '__component')) {
          const model = strapi.components[compo.__component];
          removeIdsMut(model, compo);
        }
      });
    } else if (attr.type === 'component') {
      const model = strapi.components[attr.component];
      if (Array.isArray(value)) {
        value.forEach((compo) => removeIdsMut(model, compo));
      } else {
        removeIdsMut(model, value);
      }
    }
  }

  return entry;
};

/**
 * Returns a copy of an entry picking only its non localized attributes
 * @param {object} model
 * @param {object} entry
 * @returns {object}
 */
const copyNonLocalizedAttributes = (
  model: Struct.ComponentSchema | Struct.ContentTypeSchema,
  entry: any
) => {
  const nonLocalizedAttributes = getNonLocalizedAttributes(model);

  return removeIds(model)(pick(entry, nonLocalizedAttributes));
};

/**
 * Returns the list of attribute names that are localized
 * @param {object} model
 * @returns {string[]}
 */
const getLocalizedAttributes = (model: any) => {
  return getVisibleAttributes(model).filter((attrName) =>
    isLocalizedAttribute(model.attributes[attrName])
  );
};

const isPresentObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

type RelationLink = { id: Data.ID; documentId: Data.DocumentID };

// `sentId` comes from the request: `String()` throws on some objects
const isSameId = (sentId: unknown, id: unknown) =>
  (typeof sentId === 'string' || typeof sentId === 'number') && String(sentId) === String(id);

const isSameComponent = (component: Record<string, unknown>, related: Record<string, unknown>) =>
  isSameId(component.id, related.id) && component.__component === related.__component;

const isLinkTarget = (item: unknown, link: RelationLink) => {
  if (!isPresentObject(item)) {
    return item === link.documentId || isSameId(item, link.id);
  }

  return item.documentId ? item.documentId === link.documentId : isSameId(item.id, link.id);
};

const fillRelation = (
  attribute: Schema.Attribute.Relation,
  value: unknown,
  links: RelationLink | RelationLink[],
  { hasKnownId, versionLinks }: { hasKnownId: boolean; versionLinks: RelationLink[] }
) => {
  if (value === undefined) {
    return links;
  }

  if (!isPresentObject(value) || 'set' in value || 'id' in value || 'documentId' in value) {
    return value;
  }

  const connect = castArray(value.connect ?? []);
  const disconnect = castArray(value.disconnect ?? []);

  if (connect.length === 0 && disconnect.length === 0) {
    return links;
  }

  const connectsAllLinks =
    connect.length > 0 &&
    (relations.isAnyToOne(attribute) || (!hasKnownId && disconnect.length === 0));

  if (connectsAllLinks || relations.isPolymorphic(attribute)) {
    return value;
  }

  // A document can be linked through several rows, and an item can hold the id of any of them
  const changedDocuments = versionLinks
    .filter((link) => [...connect, ...disconnect].some((item) => isLinkTarget(item, link)))
    .map(({ documentId }) => documentId);
  const keptLinks = castArray(links)
    .filter(({ documentId }) => !changedDocuments.includes(documentId))
    .map(({ id, documentId }) => ({ id, documentId }));

  return { ...value, connect: [...keptLinks, ...connect] };
};

// List items are matched by id in every version, never by position
const fillComponentRelations = (
  attribute: Schema.Attribute.AnyAttribute,
  value: unknown,
  relatedValues: unknown[]
) => {
  if (attribute.type !== 'component' && attribute.type !== 'dynamiczone') {
    return;
  }

  const isList = attribute.type === 'dynamiczone' || attribute.repeatable;
  const relatedComponents = relatedValues.flat().filter(isPresentObject);

  for (const component of castArray(value).filter(isPresentObject)) {
    const matches = relatedComponents.filter((related) => isSameComponent(component, related));
    const sources = isList ? matches : relatedValues;
    const [source] = sources;

    if (!isPresentObject(source)) {
      continue;
    }

    const uid =
      attribute.type === 'component'
        ? attribute.component
        : (component.__component as UID.Component);

    for (const [name, nested] of Object.entries(strapi.getModel(uid).attributes)) {
      if (nested.type !== 'relation') {
        fillComponentRelations(
          nested,
          component[name],
          sources.map((related) => get(related, name))
        );
      } else if (source[name] != null) {
        component[name] = fillRelation(
          nested,
          component[name],
          source[name] as RelationLink | RelationLink[],
          {
            hasKnownId: matches.length > 0,
            versionLinks: sources.flatMap((related) => get(related, name) ?? []),
          }
        );
      }
    }
  }
};

const fillUnsetAttributes = (
  modelDef: Struct.ComponentSchema | Struct.ContentTypeSchema,
  entry: any,
  relatedEntry: any
) => {
  const relatedEntryCopy = copyNonLocalizedAttributes(modelDef, relatedEntry);

  for (const [field, value] of Object.entries(relatedEntryCopy)) {
    const attr = modelDef.attributes?.[field];
    // Empty arrays are the admin create-locale default for required repeatable
    // components and dynamic zones. Other array-valued fields, such as JSON and
    // multiple media, may be intentionally cleared and must remain untouched.
    const isEmptyComponentValue =
      Array.isArray(entry[field]) &&
      entry[field].length === 0 &&
      ((attr?.type === 'component' && attr.repeatable) || attr?.type === 'dynamiczone');
    const isUnset = entry[field] == null || isEmptyComponentValue;

    if (isUnset) {
      entry[field] = value;
      continue;
    }

    // A present-but-shallow non-repeatable component (nested keys omitted or [])
    // must still inherit those nested values. Otherwise saving a secondary locale
    // syncs the shallow object to every locale and wipes nested data.
    if (
      attr?.type === 'component' &&
      !attr.repeatable &&
      isPresentObject(entry[field]) &&
      isPresentObject(value)
    ) {
      fillUnsetAttributes(strapi.getModel(attr.component), entry[field], value);
    }
  }
};

/**
 * Fill non localized fields of an entry if there are nil, and the relations of its components
 * @param {Object} entry entry to fill
 * @param {Object} relatedEntry values used to fill
 * @param {Object} options
 * @param {Object} options.model corresponding model
 * @param {Object[]} [options.versions] every version of the document
 */
const fillNonLocalizedAttributes = (
  entry: any,
  relatedEntry: any,
  { model, versions = [] }: { model: any; versions?: Record<string, unknown>[] }
) => {
  if (relatedEntry == null || entry == null) {
    return;
  }

  const modelDef = strapi.getModel(model);
  if (!modelDef) {
    return;
  }

  for (const field of getNonLocalizedAttributes(modelDef)) {
    fillComponentRelations(
      modelDef.attributes[field],
      entry[field],
      [relatedEntry, ...versions].map((version) => version[field])
    );
  }

  fillUnsetAttributes(modelDef, entry, relatedEntry);
};

/**
 * build the populate param to
 * @param {String} modelUID uid of the model, could be of a content-type or a component
 */
const getNestedPopulateOfNonLocalizedAttributes = (modelUID: any): string[] => {
  const schema = strapi.getModel(modelUID);
  const scalarAttributes = getScalarAttributes(schema);
  const nonLocalizedAttributes = getNonLocalizedAttributes(schema);

  const allAttributes = [...scalarAttributes, ...nonLocalizedAttributes];
  if (schema.modelType === 'component') {
    // When called recursively on a non localized component we
    // need to explicitly populate that components relations
    allAttributes.push(...getRelationalAttributes(schema));
  }

  const currentAttributesToPopulate = allAttributes.filter((value, index, self) => {
    return self.indexOf(value) === index && self.lastIndexOf(value) === index;
  });

  const attributesToPopulate = [...currentAttributesToPopulate];
  for (const attrName of currentAttributesToPopulate) {
    const attr = schema.attributes[attrName];
    if (attr.type === 'component') {
      const nestedPopulate = getNestedPopulateOfNonLocalizedAttributes(attr.component).map(
        (nestedAttr) => `${attrName}.${nestedAttr}`
      );
      attributesToPopulate.push(...nestedPopulate);
    } else if (attr.type === 'dynamiczone') {
      attr.components.forEach((componentName) => {
        const nestedPopulate = getNestedPopulateOfNonLocalizedAttributes(componentName).map(
          (nestedAttr) => `${attrName}.${nestedAttr}`
        );
        attributesToPopulate.push(...nestedPopulate);
      });
    }
  }

  return attributesToPopulate;
};

const contentTypes = () => ({
  isLocalizedContentType,
  getValidLocale,
  getLocalizedAttributes,
  getNonLocalizedAttributes,
  copyNonLocalizedAttributes,
  fillNonLocalizedAttributes,
  getNestedPopulateOfNonLocalizedAttributes,
});

type ContentTypesService = typeof contentTypes;

export default contentTypes;
export { ContentTypesService };
