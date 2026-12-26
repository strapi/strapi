import { createRelationModalValidator } from '../RelationModal';

import type { UseDocument } from '../../../../../../hooks/useDocument';

/**
 * Mirrors the schema from https://github.com/strapi/strapi/issues/29049:
 * `file` and `href` are both required, but only one is visible depending on `target`.
 */
const schema = {
  uid: 'api::document.document',
  kind: 'collectionType',
  modelType: 'contentType',
  options: { draftAndPublish: true },
  attributes: {
    title: { type: 'string', required: true },
    target: {
      type: 'enumeration',
      enum: ['file', 'external'],
      default: 'file',
      required: true,
    },
    file: {
      type: 'media',
      multiple: false,
      allowedTypes: ['files', 'images'],
      required: true,
      conditions: { visible: { '==': [{ var: 'target' }, 'file'] } },
    },
    href: {
      type: 'string',
      required: true,
      conditions: { visible: { '==': [{ var: 'target' }, 'external'] } },
    },
  },
} as unknown as ReturnType<UseDocument>['schema'];

const image = { id: 1, name: 'sample.png', mime: 'image/png', url: '/uploads/sample.png' };

const createValidator = (initialValues: Record<string, unknown>) =>
  createRelationModalValidator({
    schema,
    components: {},
    status: 'draft',
    initialValues,
  });

describe('createRelationModalValidator', () => {
  it('skips a required field hidden by its condition when publishing', async () => {
    const values = { title: 'Repro doc', target: 'file', file: image, href: null };
    const validate = createValidator(values);

    await expect(validate(values, { status: 'published' })).resolves.toBeDefined();
  });

  it('still requires a visible required field when publishing', async () => {
    const values = { title: 'Repro doc', target: 'external', file: null, href: '' };
    const validate = createValidator(values);

    await expect(validate(values, { status: 'published' })).rejects.toMatchObject({
      inner: expect.arrayContaining([expect.objectContaining({ path: 'href' })]),
    });
  });

  it('does not require any field when saving a draft', async () => {
    const values = { title: '', target: 'external', file: null, href: '' };
    const validate = createValidator(values);

    await expect(validate(values, { status: 'draft' })).resolves.toBeDefined();
  });
});
