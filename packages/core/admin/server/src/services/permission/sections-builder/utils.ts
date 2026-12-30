import { pick, curry, matchesProperty } from 'lodash';
import { contentTypes as contentTypesUtils } from '@strapi/utils';

import type { Core, Internal, Struct } from '@strapi/types';

const { isVisibleAttribute } = contentTypesUtils;

const isOfKind = (kind: unknown) => matchesProperty('kind', kind);

const resolveContentType = (uid: Internal.UID.ContentType): Struct.ContentTypeSchema => {
  return strapi.contentTypes[uid];
};

const isNotInSubjects = (subjects: any) => (uid: unknown) =>
  !subjects.find((subject: any) => subject.uid === uid);

const hasProperty = curry((property: unknown, subject: any) => {
  return !!subject.properties.find((prop: any) => prop.value === property);
});

const getValidOptions = (options: object) => pick(options, ['applyToProperties']);

const toSubjectTemplate = (ct: any) => ({
  uid: ct.uid,
  label: ct.info.singularName,
  properties: [],
});

/**
 * Whether the content type is hidden from the content manager (`visible: false`).
 * Only the value `false` hides it, as in the role defaults (`services/role.ts`).
 */
const isHiddenFromContentManager = (model?: Struct.Schema) =>
  (model?.pluginOptions?.['content-manager'] as { visible?: boolean } | undefined)?.visible ===
  false;

/**
 * The hidden content types that a visible relation points at: the relation of a displayed content
 * type, or of a component it uses (also in a dynamic zone). A relation field shows the label of its
 * target, and reading that label needs `explorer.read` on the target, so these are the hidden
 * types a role has a reason to be granted Read on.
 * The internal relations (`createdBy`, `updatedBy`, the review workflow ones) are not visible
 * attributes, a media attribute is not a relation, and a polymorphic relation has no target, so
 * none of them adds a type here.
 */
const getHiddenRelationTargets = ({
  contentTypes,
  components,
}: Pick<Core.Strapi, 'contentTypes' | 'components'>) => {
  const targets = new Set<string>();
  const visitedComponents = new Set<string>();

  const visitComponent = (uid: Internal.UID.Component) => {
    if (visitedComponents.has(uid) || !components[uid]) {
      return;
    }

    visitedComponents.add(uid);
    visit(components[uid]);
  };

  const visit = (model: Struct.Schema) => {
    Object.entries(model.attributes).forEach(([name, attribute]) => {
      if (!isVisibleAttribute(model, name)) {
        return;
      }

      if (attribute.type === 'relation' && 'target' in attribute) {
        if (isHiddenFromContentManager(contentTypes[attribute.target])) {
          targets.add(attribute.target);
        }
      } else if (attribute.type === 'component') {
        visitComponent(attribute.component);
      } else if (attribute.type === 'dynamiczone') {
        attribute.components.forEach(visitComponent);
      }
    });
  };

  Object.values(contentTypes)
    .filter((contentType) => !isHiddenFromContentManager(contentType))
    .forEach(visit);

  return targets;
};

export {
  isOfKind,
  resolveContentType,
  isNotInSubjects,
  hasProperty,
  getValidOptions,
  toSubjectTemplate,
  isHiddenFromContentManager,
  getHiddenRelationTargets,
};
