import type { IsStrict } from '../../../core/strictness';
import type { ContentType } from '../../../data';
import type { Constants, Extends, If, Intersect, StrictEqual } from '../../../utils';
import type * as UID from '../../../uid';
import type { Attribute } from '../..';

export type MediaTargetUID = 'plugin::upload.file';
export type MediaKind = 'images' | 'videos' | 'files' | 'audios';

export interface MediaProperties<
  TKind extends MediaKind | undefined = undefined,
  TMultiple extends Constants.BooleanValue = Constants.False,
> {
  allowedTypes?: TKind | TKind[];
  multiple?: TMultiple;
}

/**
 * Represents a media Strapi attribute along with its options
 */
export type Media<
  TKind extends MediaKind | undefined = undefined,
  TMultiple extends Constants.BooleanValue = Constants.False,
> = Intersect<
  [
    Attribute.OfType<'media'>,
    // Properties
    MediaProperties<TKind, TMultiple>,
    // Options
    Attribute.ConfigurableOption,
    Attribute.RequiredOption,
    Attribute.PrivateOption,
    Attribute.WritableOption,
    Attribute.VisibleOption,
  ]
>;

/**
 * One entry of a file's `formats`: a resized copy of an image (`thumbnail`, and one per configured
 * breakpoint, `large`, `medium` and `small` by default), stored on the file row. It has no ID of its
 * own.
 */
export type MediaFormat = {
  name: string;
  hash: string;
  ext: string;
  mime: string;
  /** The `path` sent with the upload, or null without one */
  path: string | null;
  width: number;
  height: number;
  /** In kilobytes */
  size: number;
  /** Absent from the formats stored before Strapi 4.20.5 */
  sizeInBytes?: number;
  url: string;
  /**
   * Set on read when the upload provider is private: whether `url` was signed. Never stored on the
   * file row.
   */
  isUrlSigned?: boolean;
};

/**
 * The `plugin::upload.file` document, or the generic content-type document when that UID is not
 * registered.
 */
type MediaFileDocument = If<
  Extends<MediaTargetUID, UID.ContentType>,
  ContentType<Extract<MediaTargetUID, UID.ContentType>>,
  ContentType
>;

/**
 * A file of the upload plugin, as a populated media attribute holds it: the file document, with its
 * `formats` typed. `formats` is a JSON attribute of the file schema, so the document gives it no
 * shape: the upload plugin writes one {@link MediaFormat} per format, and `null` or `{}` for a file
 * without formats, such as a file that is not an image.
 */
type MediaFile = {
  [TName in keyof MediaFileDocument]: TName extends 'formats'
    ? Record<string, MediaFormat> | null
    : MediaFileDocument[TName];
};

/** A populated file: the upload file document with strict types, `any` without. */
type MediaFileValue = IsStrict extends false ? any : MediaFile;

/**
 * The value of a populated media attribute, an array of files when it is `multiple`. With strict
 * types, a file is the `plugin::upload.file` document, as a relation's value is its target's
 * document, with its `formats` typed ({@link MediaFormat}). Without strict types, a file is `any`. A
 * media attribute whose plurality is unknown, such as a generic attribute, is `any`.
 */
export type MediaValue<TMultiple extends Constants.BooleanValue = Constants.False> = If<
  StrictEqual<TMultiple, Constants.BooleanValue>,
  any,
  If<TMultiple, MediaFileValue[], MediaFileValue>
>;

export type GetMediaValue<TAttribute extends Attribute.Attribute> =
  TAttribute extends Media<
    // The file does not depend on the media kind
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    infer _TKind,
    infer TMultiple
  >
    ? MediaValue<TMultiple>
    : never;

export type MediaTarget<TAttribute extends Attribute.Attribute> =
  TAttribute extends Media<MediaKind | undefined, Constants.BooleanValue> ? MediaTargetUID : never;
