import { castArray, cloneDeep, get, isPlainObject, unset } from 'lodash';
import type { Data, UID } from '@strapi/types';

import { transformData } from '../transform/data';
import { getRelationTargetUid } from '../transform/relations/utils/target-uid';

/**
 * A relation of a component that targets the document holding the component
 */
interface SelfRelation {
  componentUid: UID.Component;
  /** Path of the component instance in the entry data, e.g. `['links', '0']` */
  componentPath: string[];
  attributeName: string;
}

interface RestoreOptions {
  locale?: string | null;
  status?: 'draft' | 'published';
  /** Whether to leave out the other targets that have no entry in this locale, or to throw */
  allowMissingId?: boolean;
}

/**
 * The entries a relation value links, whatever its shape: a documentId, an entry, a list of
 * them, or `{ set }` / `{ connect }`.
 */
const getLinkedEntries = (value: unknown): Array<Record<string, unknown>> => {
  if (Array.isArray(value)) {
    return value.flatMap(getLinkedEntries);
  }

  if (typeof value === 'string') {
    return [{ documentId: value }];
  }

  if (!isPlainObject(value)) {
    return [];
  }

  const entry = value as Record<string, unknown>;

  return 'set' in entry || 'connect' in entry
    ? [...getLinkedEntries(entry.set), ...getLinkedEntries(entry.connect)]
    : [entry];
};

/**
 * Finds the relations of the components in `data`, nested ones included, that target the document
 * the data belongs to.
 */
const find = (
  uid: UID.ContentType,
  documentId: Data.DocumentID,
  data: Record<string, unknown>
): SelfRelation[] => {
  const selfRelations: SelfRelation[] = [];

  const visitComponent = (
    componentUid: UID.Component | undefined,
    instance: Record<string, unknown> | null,
    componentPath: string[]
  ) => {
    if (!componentUid || !instance || !strapi.getModel(componentUid)) {
      return;
    }

    for (const [name, attribute] of Object.entries(strapi.getModel(componentUid).attributes)) {
      // Relations stored in a column of the component are written by id, not by document
      if (
        attribute.type === 'relation' &&
        attribute.useJoinTable !== false &&
        (attribute.relation as string) !== 'morphToOne' &&
        getLinkedEntries(instance[name]).some(
          (entry) =>
            entry.documentId === documentId && getRelationTargetUid(attribute, entry) === uid
        )
      ) {
        selfRelations.push({ componentUid, componentPath, attributeName: name });
      }
    }

    visit(componentUid, instance, componentPath);
  };

  const visit = (schemaUid: UID.Schema, source: Record<string, unknown>, path: string[]) => {
    for (const [name, attribute] of Object.entries(strapi.getModel(schemaUid).attributes)) {
      if (attribute.type !== 'component' && attribute.type !== 'dynamiczone') {
        continue;
      }

      const value = source[name] ?? [];

      castArray(value as any).forEach((instance, index) => {
        visitComponent(
          attribute.type === 'component' ? attribute.component : instance?.__component,
          instance,
          Array.isArray(value) ? [...path, name, `${index}`] : [...path, name]
        );
      });
    }
  };

  visit(uid, data, []);

  return selfRelations;
};

/**
 * Returns `data` without the given relations.
 */
const omit = <TData extends Record<string, unknown>>(
  data: TData,
  selfRelations: SelfRelation[]
): TData => {
  if (selfRelations.length === 0) {
    return data;
  }

  const copy = cloneDeep(data);
  selfRelations.forEach(({ componentPath, attributeName }) =>
    unset(copy, [...componentPath, attributeName])
  );

  return copy;
};

/**
 * Writes the given relations of `data` on the entry created from it.
 *
 * The shared components of a document are copied to a locale that gets its first row. A relation to
 * the document itself then targets that row, so it can only be resolved once the row exists. The
 * whole relation is written, not only its self target, to keep the order of a list.
 */
const restore = async (
  uid: UID.ContentType,
  entry: { id: Data.ID },
  data: Record<string, unknown>,
  selfRelations: SelfRelation[],
  options: RestoreOptions
) => {
  if (selfRelations.length === 0) {
    return;
  }

  const resolvedData = await transformData(data, { ...options, uid, useRequestCache: false });
  // Same populate as the copied row, so that both list the same components in the same order
  const createdEntry = await strapi.db.query(uid).findOne({
    where: { id: entry.id },
    populate: strapi.localization.getNestedPopulateOfNonLocalizedAttributes(uid),
  });

  // One at a time: the queries share this transaction's connection
  for (const { componentUid, componentPath, attributeName } of selfRelations) {
    await strapi.db.query(componentUid).update({
      where: { id: get(createdEntry, componentPath).id },
      data: { [attributeName]: get(resolvedData, [...componentPath, attributeName]) },
    });
  }
};

export { find, omit, restore };
export type { SelfRelation };
