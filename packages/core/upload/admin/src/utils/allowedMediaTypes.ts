/**
 * The `allowedTypes` values a `media` attribute can carry, and the mime prefix
 * each one stands for. `files` is the catch-all: anything that is not an image,
 * video or audio.
 */
export type AllowedMediaType = 'files' | 'images' | 'videos' | 'audios';

const MEDIA_KINDS = ['image', 'video', 'audio'] as const;

const SINGULAR: Record<AllowedMediaType, string> = {
  files: 'file',
  images: 'image',
  videos: 'video',
  audios: 'audio',
};

/**
 * Whether a mime type satisfies a field's `allowedTypes`.
 *
 * No `allowedTypes` means the field takes anything. A file with no mime is only
 * allowed where `files` is, since nothing places it in one of the three media
 * kinds.
 */
export const isMediaTypeAllowed = (
  allowedTypes: AllowedMediaType[] | null | undefined,
  mime: string | undefined
): boolean => {
  if (!allowedTypes || allowedTypes.length === 0) {
    return true;
  }

  const singularTypes = new Set(
    allowedTypes.map((type) => SINGULAR[type]).filter((type): type is string => Boolean(type))
  );
  const kind = mime?.split('/')[0];

  if (!kind) {
    return singularTypes.has('file');
  }

  if (singularTypes.has('file') && !MEDIA_KINDS.includes(kind as (typeof MEDIA_KINDS)[number])) {
    return true;
  }

  return singularTypes.has(kind);
};

/**
 * Browser mimes that do not tell the media kind, with the kinds the server may
 * store instead. Browsers guess `File.type` from the extension, and an Ogg
 * container holds audio or video alike: Chrome reports every `.ogg` as
 * `audio/ogg` and every `.ogv` as `video/ogg`. The server reads the codec and
 * stores what the file really holds.
 */
const AMBIGUOUS_MIMES: Record<string, string[]> = {
  'audio/ogg': ['video/ogg'],
  'video/ogg': ['audio/ogg'],
  'application/ogg': ['audio/ogg', 'video/ogg'],
};

/**
 * Whether a file the browser picked may be sent for a field with `allowedTypes`.
 *
 * Lenient where the browser's mime cannot be trusted: an ambiguous mime passes
 * when any kind the server may store is allowed, and a file with no mime passes
 * everywhere, since only the server can tell what it is. A caller that lets
 * such files through must check the stored mime with `isMediaTypeAllowed`
 * before using the uploaded file.
 */
const mayUploadFile = (
  allowedTypes: AllowedMediaType[] | null | undefined,
  file: globalThis.File
): boolean => {
  if (!file.type) {
    return true;
  }

  return [file.type, ...(AMBIGUOUS_MIMES[file.type] ?? [])].some((mime) =>
    isMediaTypeAllowed(allowedTypes, mime)
  );
};

/** The subset of `files` that may be sent for this field, in the order they were given. */
export const filterAllowedFiles = (
  allowedTypes: AllowedMediaType[] | null | undefined,
  files: globalThis.File[]
): globalThis.File[] => files.filter((file) => mayUploadFile(allowedTypes, file));
