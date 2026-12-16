import type { UID } from '@strapi/types';
import { contentTypes, relations, traverseEntity } from '@strapi/utils';

import { getInverseMorphTargetUid } from './inverse-morph-target';

type Attribute = NonNullable<Parameters<Parameters<typeof traverseEntity>[0]>[0]['attribute']>;

const { isPolymorphic } = relations;
const { isMorphToRelationalAttribute } = contentTypes;
const MEDIA_UID: UID.ContentType = 'plugin::upload.file';

/**
 * The content type a relation entry points to.
 */
const getRelationTargetUid = (
  attribute: Attribute,
  relation: { __type?: UID.Schema }
): UID.Schema => {
  if (attribute.type === 'media') {
    return MEDIA_UID;
  }

  // morphToOne / morphToMany entries name their target with __type
  if (isMorphToRelationalAttribute(attribute)) {
    return relation.__type as UID.Schema;
  }

  // The inverse morphOne / morphMany have a single target
  if (isPolymorphic(attribute)) {
    return getInverseMorphTargetUid(attribute.target, relation);
  }

  // Regular relations have a single target
  return attribute.target;
};

/**
 * The content type the `before` / `after` entries of a relation position point to.
 */
const getPositionTargetUid = (
  attribute: Attribute,
  targetUid: UID.Schema,
  position: { __type?: UID.Schema } | undefined
): UID.Schema => {
  if (isMorphToRelationalAttribute(attribute)) {
    return position?.__type ?? targetUid;
  }

  if (isPolymorphic(attribute)) {
    return getInverseMorphTargetUid(attribute.target, position ?? {});
  }

  return targetUid;
};

export { getRelationTargetUid, getPositionTargetUid };
