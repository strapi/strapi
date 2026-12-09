// Media types with strict types (this program loads `@strapi/types/strict`). Without strict types,
// `tests/strict-off/media.ts` pins develop's loose types.
import type * as Data from '../../../data';
import type * as Documents from '../../../modules/documents';
import type * as EntityService from '../../../modules/entity-service';
import type * as Attribute from '..';
import type { Equal, Expect as Assert } from '../../../../tests/helpers/assert';

type IsAny<T> = 0 extends 1 & T ? true : false;

// Values are upload file documents, as a relation's value is its target's document. A generic
// media attribute, whose plurality is unknown, stays `any`.
type File = Attribute.MediaValue;

declare const valueChecks: [
  Assert<Equal<IsAny<File>, false>>,
  Assert<Equal<File['id'], Data.ID>>,
  Assert<Equal<File['documentId'], Data.DocumentID>>,
  Assert<Equal<Attribute.MediaValue<true>, File[]>>,
  Assert<Equal<Attribute.Value<Attribute.Media<'images'>>, File>>,
  Assert<Equal<Attribute.Value<Attribute.Media<'images', true>>, File[]>>,
  Assert<IsAny<Attribute.MediaValue<boolean>>>,
  Assert<IsAny<Attribute.Value<Attribute.Media<Attribute.MediaKind | undefined, boolean>>>>,
];
valueChecks satisfies unknown;

// @ts-expect-error A file document has an `id` and a `documentId`.
({ url: '/a.png' }) satisfies File;

// A file's `formats` holds one `MediaFormat` per format. This program registers no schema, so a file
// is the generic document and its `formats` is unknown, as its other attributes: the fixture
// `resources/media-formats` (`media-formats.vitest.test.ts`) registers the upload file schema and
// checks the typed `formats` of a populated media.
type Format = Attribute.MediaFormat;

declare const formatChecks: [
  Assert<Equal<[IsAny<Format>], [false]>>,
  Assert<
    Equal<
      [Format],
      [
        {
          name: string;
          hash: string;
          ext: string;
          mime: string;
          path: string | null;
          width: number;
          height: number;
          size: number;
          sizeInBytes?: number;
          url: string;
          isUrlSigned?: boolean;
        },
      ]
    >
  >,
  Assert<Equal<unknown, File['formats']>>,
];
formatChecks satisfies unknown;

declare const format: Format;
format.url satisfies string;
// @ts-expect-error `sizeInBytes` is absent from the formats stored before Strapi 4.20.5.
format.sizeInBytes satisfies number;
// @ts-expect-error `isUrlSigned` is set on read only, when the upload provider is private.
format.isUrlSigned satisfies boolean;
// @ts-expect-error A format is not a file: it has no `id`.
format.id satisfies unknown;

// Blocks image nodes hold a copy of some file fields, taken when the image was inserted: not a
// populated media value. The fields are the ones the entity validator checks on an image node
// (`imageNodeValidator`, `core/src/services/entity-validator/blocks-validator.ts`).
type ImageBlockNode = Extract<Attribute.BlocksValue[number], { type: 'image' }>;
type BlockImage = ImageBlockNode['image'];

declare const blocksChecks: [
  Assert<Equal<[IsAny<BlockImage>], [false]>>,
  Assert<
    Equal<
      [BlockImage],
      [
        {
          name: string;
          alternativeText?: string | null;
          url: string;
          caption?: string | null;
          width: number;
          height: number;
          formats?: Record<string, unknown> | null;
          hash: string;
          ext: string;
          mime: string;
          size: number;
          previewUrl?: string | null;
          provider: string;
          provider_metadata?: unknown;
          createdAt: string;
          updatedAt: string;
        },
      ]
    >
  >,
];
blocksChecks satisfies unknown;

declare const blockImage: BlockImage;
// @ts-expect-error An image node copies file fields, not the file document: it has no `id`.
blockImage.id satisfies unknown;
// @ts-expect-error An image node copies file fields, not the file document: it has no `documentId`.
blockImage.documentId satisfies unknown;

// Inputs take the relation input formats. Runtime evidence: `mapRelation` in the entity manager,
// `tests-next/api/tests/core/upload/content-api/upload.api-test.ts`.
type SingleMediaInput = Documents.Params.Attribute.GetValue<Attribute.Media<'images'>>;
type MultipleMediaInput = Documents.Params.Attribute.GetValue<Attribute.Media<'images', true>>;
type GenericMediaInput = Documents.Params.Attribute.GetValue<
  Attribute.Media<Attribute.MediaKind | undefined, boolean>
>;

declare const inputChecks: [
  Assert<IsAny<GenericMediaInput>>,
  // The deprecated Entity Service keeps develop's loose input.
  Assert<IsAny<EntityService.Params.Attribute.GetValue<Attribute.Media<'images'>>>>,
  Assert<Equal<EntityService.Params.Attribute.GetValue<Attribute.Media<'images', true>>, any[]>>,
];
inputChecks satisfies unknown;

12 satisfies SingleMediaInput;
'abc123' satisfies SingleMediaInput;
({ id: 12 }) satisfies SingleMediaInput;
({ documentId: 'abc123', locale: 'fr' }) satisfies SingleMediaInput;
null satisfies SingleMediaInput;
// @ts-expect-error A single media takes one file, not an array.
[12] satisfies SingleMediaInput;
// @ts-expect-error A single media takes no `connect`.
({ connect: [12] }) satisfies SingleMediaInput;
// @ts-expect-error A file input holds an ID or a document ID, no other file field.
({ id: 12, url: '/a.png' }) satisfies SingleMediaInput;

[12, 13] satisfies MultipleMediaInput;
['abc123'] satisfies MultipleMediaInput;
[{ id: 12 }, { documentId: 'abc123' }] satisfies MultipleMediaInput;
null satisfies MultipleMediaInput;
({ set: [12] }) satisfies MultipleMediaInput;
({ set: null }) satisfies MultipleMediaInput;
({ connect: [{ documentId: 'abc123' }], disconnect: [13] }) satisfies MultipleMediaInput;
({ connect: [12] }) satisfies MultipleMediaInput;
({ disconnect: [{ id: 13 }] }) satisfies MultipleMediaInput;
// @ts-expect-error An array holds IDs or objects, not both.
[12, { id: 13 }] satisfies MultipleMediaInput;
// @ts-expect-error A multiple media takes an array, not a single ID.
12 satisfies MultipleMediaInput;
// @ts-expect-error `connect` takes no `position`: the runtime always appends the file.
({ connect: [{ id: 12, position: { end: true } }] }) satisfies MultipleMediaInput;
// @ts-expect-error A file input holds an ID or a document ID, no other file field.
[{ id: 12, url: '/a.png' }] satisfies MultipleMediaInput;
