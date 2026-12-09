import type { Schema, Struct } from '../../../../..';

// The attributes of `plugin::upload.file` that the checks read. The upload plugin registers the
// whole schema (`packages/core/upload/server/src/types/content-types.ts`).
interface FileSchema extends Struct.CollectionTypeSchema {
  collectionName: 'files';
  info: { singularName: 'file'; pluralName: 'files'; displayName: 'File' };
  options: { draftAndPublish: false };
  attributes: {
    name: Schema.Attribute.String & Schema.Attribute.Required;
    formats: Schema.Attribute.JSON;
    url: Schema.Attribute.Text & Schema.Attribute.Required;
    provider_metadata: Schema.Attribute.JSON;
  };
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Strapi {
    // eslint-disable-next-line @typescript-eslint/no-namespace
    namespace Registries {
      interface PackageContentTypeSchemas {
        'plugin::upload.file': FileSchema;
      }
    }
  }
}
