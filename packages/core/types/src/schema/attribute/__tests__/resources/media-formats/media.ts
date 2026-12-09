// The `formats` of a populated media with strict types, in a program that registers the upload file
// schema. Runtime evidence for the stored keys: "upload resolves to the stored file rows" in
// `tests-next/api/tests/core/upload/admin/upload-service-results.api-test.ts`. `signFileUrls`
// (`packages/core/upload/server/src/services/file.ts`) adds `isUrlSigned` to each format on read
// when the provider is private. Formats stored before Strapi 4.20.5 have no `sizeInBytes`.
import type { Data, Schema } from '../../../../..';
import type { Equal, Expect } from '../../../../../../tests/helpers/assert';

type File = Schema.Attribute.MediaValue;
type FileDocument = Data.ContentType<'plugin::upload.file'>;
type Format = Schema.Attribute.MediaFormat;
type IsAny<T> = 0 extends 1 & T ? true : false;

declare const checks: [
  Expect<Equal<IsAny<File['formats']>, false>>,
  // Optional and nullable, as every attribute of a document.
  Expect<Equal<File['formats'], Record<string, Format> | null | undefined>>,
  Expect<Equal<Schema.Attribute.MediaValue<true>[number]['formats'], File['formats']>>,
  Expect<
    Equal<Schema.Attribute.Value<Schema.Attribute.Media<'images'>>['formats'], File['formats']>
  >,
  // Only `formats` differs from the file document, whose `formats` stays a JSON value: other JSON
  // attributes are not typed either.
  Expect<Equal<Omit<File, 'formats'>, Omit<FileDocument, 'formats'>>>,
  Expect<Equal<FileDocument['formats'], Schema.Attribute.JsonValue | null | undefined>>,
  Expect<Equal<File['provider_metadata'], Schema.Attribute.JsonValue | null | undefined>>,
  Expect<Equal<File['url'], string | null | undefined>>,
  Expect<Equal<File['id'], Data.ID>>,
  // A format
  Expect<Equal<Format['url'], string>>,
  Expect<Equal<Format['path'], string | null>>,
  Expect<Equal<Format['width'], number>>,
  Expect<Equal<Format['sizeInBytes'], number | undefined>>,
  Expect<Equal<Format['isUrlSigned'], boolean | undefined>>,
];
checks satisfies unknown;

declare const file: File;

export const thumbnailUrl: string | undefined = file.formats?.thumbnail.url;
export const isSigned: boolean | undefined = file.formats?.thumbnail.isUrlSigned;
export const bytes: number | undefined = file.formats?.large.sizeInBytes;
export const formatNames: string[] = Object.keys(file.formats ?? {});
// @ts-expect-error `formats` is `null` for a file without formats, and absent when it is not selected.
file.formats.thumbnail satisfies unknown;
// @ts-expect-error A format is not a file: it has no `id`.
file.formats?.thumbnail.id satisfies unknown;
// @ts-expect-error The URL of a format is a string.
file.formats?.thumbnail.url satisfies number | undefined;
// @ts-expect-error `isUrlSigned` is absent when the file was not read through a signing service.
file.formats?.thumbnail.isUrlSigned satisfies boolean;
// @ts-expect-error `sizeInBytes` is absent from the formats stored before Strapi 4.20.5.
file.formats?.thumbnail.sizeInBytes satisfies number;

const stored = {
  name: 'thumbnail_cover.png',
  hash: 'thumbnail_cover_abc123',
  ext: '.png',
  mime: 'image/png',
  path: null,
  width: 245,
  height: 138,
  size: 12.3,
  url: '/uploads/thumbnail_cover_abc123.png',
};

null satisfies File['formats'];
({}) satisfies File['formats'];
({ thumbnail: stored }) satisfies File['formats'];
({ thumbnail: { ...stored, sizeInBytes: 12300, isUrlSigned: false } }) satisfies File['formats'];
// @ts-expect-error A format has the stored fields, among them its `url`.
({ thumbnail: { name: 'thumbnail_cover.png' } }) satisfies File['formats'];
// @ts-expect-error `formats` holds formats by name, not an array.
[stored] satisfies File['formats'];
// @ts-expect-error `isUrlSigned` is a boolean.
({ thumbnail: { ...stored, isUrlSigned: 'yes' } }) satisfies File['formats'];
