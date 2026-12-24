import { forms } from '../forms';

import type { FormAPI } from '../../../../utils/formAPI';
import type { SchemaData } from '../utils/getUsedAttributeNames';

describe('forms attribute schema reserved names', () => {
  const reservedNames = {
    attributes: ['id', 'documentId', 'createdAt', 'status'],
    draftAndPublishAttributes: ['status'],
  };

  const schemaData: SchemaData = { modifiedData: {}, initialData: {} };

  const extensions: {
    makeValidator: FormAPI['makeValidator'];
    makeCustomFieldValidator: FormAPI['makeCustomFieldValidator'];
  } = {
    makeValidator: (_target, shape) => shape,
    makeCustomFieldValidator: (shape) => shape,
  };

  it('allows status attribute when draftAndPublish is false', async () => {
    const schema = forms.attribute.schema(
      { attributes: [], options: { draftAndPublish: false } },
      'enumeration',
      reservedNames,
      [],
      schemaData,
      extensions
    );

    await expect(schema.validateAt('name', { name: 'status' })).resolves.toBe('status');
  });

  it('rejects status attribute when draftAndPublish is true', async () => {
    const schema = forms.attribute.schema(
      { attributes: [], options: { draftAndPublish: true } },
      'enumeration',
      reservedNames,
      [],
      schemaData,
      extensions
    );

    await expect(schema.validateAt('name', { name: 'status' })).rejects.toThrow();
  });

  it('rejects always-reserved attribute names even when draftAndPublish is false', async () => {
    const schema = forms.attribute.schema(
      { attributes: [], options: { draftAndPublish: false } },
      'string',
      reservedNames,
      [],
      schemaData,
      extensions
    );

    await expect(schema.validateAt('name', { name: 'documentId' })).rejects.toThrow();
  });

  it('allows status for custom fields when draftAndPublish is false', async () => {
    const schema = forms.customField.schema({
      schemaAttributes: [],
      attributeType: 'string',
      reservedNames,
      draftAndPublish: false,
      schemaData,
      ctbFormsAPI: extensions,
      customFieldValidator: () => ({}),
    });

    await expect(schema.validateAt('name', { name: 'status' })).resolves.toBe('status');
  });

  it('rejects status as relation targetAttribute when target has draftAndPublish enabled', async () => {
    const relationData = {
      initialData: {},
      modifiedData: {
        name: 'blog',
        relation: 'oneToOne',
        target: 'api::article.article',
        targetAttribute: 'status',
      },
      targetDraftAndPublish: true,
    };

    const schema = forms.attribute.schema(
      { attributes: [], options: { draftAndPublish: false } },
      'relation',
      reservedNames,
      [],
      relationData,
      extensions
    );

    await expect(schema.validateAt('targetAttribute', relationData.modifiedData)).rejects.toThrow();
  });

  it('allows status as relation targetAttribute when target has draftAndPublish disabled', async () => {
    const relationData = {
      initialData: {},
      modifiedData: {
        name: 'blog',
        relation: 'oneToOne',
        target: 'api::article.article',
        targetAttribute: 'status',
      },
      targetDraftAndPublish: false,
    };

    const schema = forms.attribute.schema(
      { attributes: [], options: { draftAndPublish: false } },
      'relation',
      reservedNames,
      [],
      relationData,
      extensions
    );

    await expect(schema.validateAt('targetAttribute', relationData.modifiedData)).resolves.toBe(
      'status'
    );
  });
});
