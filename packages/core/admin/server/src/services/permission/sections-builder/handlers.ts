import type { Internal } from '@strapi/types';
import { contentTypes } from '@strapi/utils';
import {
  toSubjectTemplate,
  getValidOptions,
  hasProperty,
  isNotInSubjects,
  resolveContentType,
  isOfKind,
  isHiddenFromContentManager,
  getHiddenRelationTargets,
} from './utils';
import type { Action } from '../../../domain/action';

const { isVisibleAttribute } = contentTypes;

const READ_ACTION_ID = 'plugin::content-manager.explorer.read';

/**
 * The hidden content types the Roles editor lists for this action: for Read, the hidden types
 * that a visible relation points at (a role needs Read on them to see their label in the relation).
 * No other action lists a hidden type, and neither does a hidden type that nothing visible points
 * at (e.g. admin::session): they stay valid explorer.read subjects for super admin only (#26844).
 */
const getListedHiddenUids = (actionId: string) =>
  actionId === READ_ACTION_ID ? getHiddenRelationTargets(strapi) : new Set<string>();

export type ContentTypesSection = {
  actions: Action[];
  subjects: any[];
};

export type ActionArraySection = Action[];

/**
 * Transforms & adds the given  setting action to the section
 * Note: The action is transformed to a setting specific format
 * @param options
 * @param options.action
 * @param section
 */
const settings = ({ action, section }: { action: Action; section: ActionArraySection }) => {
  const { category, subCategory, displayName, actionId } = action;

  section.push({
    displayName,
    category,
    subCategory,
    // TODO: Investigate at which point the action property is transformed to actionId
    // @ts-expect-error - action should be actionID
    action: actionId,
  });
};

/**
 * Transforms & adds the given plugin action to the section
 * Note: The action is transformed to a plugin specific format
 * @param {object} options
 * @param {Action} options.action
 * @param {ActionArraySection} section
 */
const plugins = ({ action, section }: { action: Action; section: ActionArraySection }) => {
  const { pluginName, subCategory, displayName, actionId } = action;

  section.push({
    displayName,
    // @ts-expect-error - plugin should be pluginName, TODO: Investigate at which point the plugin property
    plugin: pluginName,
    subCategory,
    action: actionId,
  });
};

/**
 * Transforms & adds the given action to the section's actions field
 * Note: The action is transformed to a content-type specific format
 * @param {object} options
 * @param {Action} options.action
 * @param {ContentTypesSection} section
 */
const contentTypesBase = ({
  action,
  section,
}: {
  action: Action;
  section: ContentTypesSection;
}) => {
  const { displayName, actionId, subjects, options } = action;

  // Strip non-displayed content types so they don't appear as configurable subjects
  // in the roles UI, except the hidden relation targets for Read (see getListedHiddenUids).
  const listedHiddenUids = getListedHiddenUids(actionId);
  const filteredSubjects = subjects?.filter(
    (uid) =>
      !isHiddenFromContentManager(strapi.contentTypes[uid as Internal.UID.ContentType]) ||
      listedHiddenUids.has(uid as string)
  );

  section.actions.push({
    // @ts-expect-error - label should be displayName, TODO: Investigate at which point the label property
    label: displayName,
    actionId,
    subjects: filteredSubjects,
    ...getValidOptions(options),
  });
};

/**
 * Initialize the subjects array of a section based on the action's subjects
 */
const subjectsHandlerFor =
  (kind: string) =>
  ({ action, section: contentTypesSection }: { action: Action; section: ContentTypesSection }) => {
    // TODO: add a type guard for UID.ContentType
    const subjects = action.subjects as Internal.UID.ContentType[];

    if (!subjects?.length) {
      return;
    }

    const listedHiddenUids = getListedHiddenUids(action.actionId);

    const newSubjects = subjects
      // Ignore already added subjects
      .filter(isNotInSubjects(contentTypesSection.subjects))
      // Transform UIDs into content-types
      .map(resolveContentType)
      // Only keep specific kind of content-types
      .filter(isOfKind(kind))
      // Exclude content types hidden from the content manager.
      // Those types are valid explorer.read subjects so that super admin can read relation targets,
      // but they should not appear as configurable permissions in the roles UI. The exception is
      // a hidden type that a visible relation points at, for Read only (e.g. the role of
      // plugin::users-permissions.user): a role needs Read on it to see the label of the relation.
      .filter((ct) => !isHiddenFromContentManager(ct) || listedHiddenUids.has(ct.uid))
      // Transform the content-types into section's subjects
      .map(toSubjectTemplate);

    contentTypesSection.subjects.push(...newSubjects);
  };

const buildNode = (model: any, attributeName: string, attribute: any) => {
  if (!isVisibleAttribute(model, attributeName)) {
    return null;
  }

  const node = { label: attributeName, value: attributeName };

  if (attribute.required) {
    Object.assign(node, { required: true });
  }

  if (attribute.type === 'component') {
    const component = strapi.components[attribute.component];
    return { ...node, children: buildDeepAttributesCollection(component) };
  }

  return node;
};

const buildDeepAttributesCollection = (model: any): unknown => {
  return Object.entries(model.attributes)
    .map(([attributeName, attribute]) => buildNode(model, attributeName, attribute))
    .filter((node) => node !== null);
};

/**
 * Create and populate the fields property for section's subjects based on the action's subjects list
 */
const fieldsProperty = ({ action, section }: { action: Action; section: ContentTypesSection }) => {
  const { subjects } = action;

  section.subjects
    .filter((subject) => subjects?.includes(subject.uid))
    .forEach((subject) => {
      const { uid } = subject;
      const contentType = resolveContentType(uid);

      if (hasProperty('fields', subject)) {
        return;
      }

      const fields = buildDeepAttributesCollection(contentType);
      const fieldsProp = { label: 'Fields', value: 'fields', children: fields };

      subject.properties.push(fieldsProp);
    });
};

export { plugins, settings, subjectsHandlerFor, contentTypesBase, fieldsProperty };
