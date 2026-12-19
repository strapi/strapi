import { forms } from '../forms';

describe('forms attribute schema reserved names', () => {
  const reservedNames = {
    attributes: ['id', 'documentId', 'createdAt', 'status'],
    draftAndPublishAttributes: ['status'],
  };

  const extensions = {
    makeValidator: (_target: unknown, shape: unknown) => shape,
    makeCustomFieldValidator: (shape: unknown) => shape,
  } as any;

  it('allows status attribute when draftAndPublish is false', async () => {
    const schema = forms.attribute.schema(
      { attributes: [], options: { draftAndPublish: false } },
      'enumeration',
      reservedNames,
      [],
      { modifiedData: {}, initialData: {} } as any,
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
      { modifiedData: {}, initialData: {} } as any,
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
      { modifiedData: {}, initialData: {} } as any,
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
      schemaData: { modifiedData: {}, initialData: {} } as any,
      ctbFormsAPI: extensions,
      customFieldValidator: () => ({}),
    });

    await expect(schema.validateAt('name', { name: 'status' })).resolves.toBe('status');
  });
});
