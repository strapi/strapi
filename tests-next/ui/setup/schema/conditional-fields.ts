import type { ComponentDefinition } from '@strapi/tests-shared';

/**
 * The components of the Content Manager conditional-fields specs that the legacy app didn't have:
 * the legacy spec built them in the Content-Type Builder before reading them in the Content
 * Manager. The `links` attribute of `article` (setup/schema/content-types.ts) uses `navigation.link`.
 */
export const CONDITIONAL_FIELDS_COMPONENTS: ComponentDefinition[] = [
  {
    // Two required fields, each shown for one value of `target`: publishing checks only the
    // visible one.
    uid: 'navigation.link',
    displayName: 'Link',
    icon: 'link',
    attributes: {
      target: {
        type: 'enumeration',
        enum: ['Same window', 'New window'],
      },
      linkInternal: {
        type: 'text',
        required: true,
        conditions: {
          visible: { '==': [{ var: 'target' }, 'Same window'] },
        },
      },
      linkExternal: {
        type: 'text',
        required: true,
        conditions: {
          visible: { '==': [{ var: 'target' }, 'New window'] },
        },
      },
    },
  },
];
