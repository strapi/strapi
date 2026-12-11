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

const allowedKinds = (allowedTypes: AllowedMediaType[] | null | undefined): Set<string> =>
  new Set(
    (allowedTypes ?? [])
      .map((type) => SINGULAR[type])
      .filter((type): type is string => Boolean(type))
  );

/**
 * Whether a mime type satisfies a field's `allowedTypes`.
 *
 * No `allowedTypes` means the field takes anything. A file with no mime is only
 * allowed where `files` is, since nothing places it in one of the three media
 * kinds.
 *
 * This is strict: it takes the mime at face value, so it is the check for a
 * mime the server stored after sniffing the content. The browser's guess
 * cannot use it for ambiguous containers; see `filterAllowedFiles`.
 */
export const isMediaTypeAllowed = (
  allowedTypes: AllowedMediaType[] | null | undefined,
  mime: string | undefined
): boolean => {
  if (!allowedTypes || allowedTypes.length === 0) {
    return true;
  }

  const singularTypes = allowedKinds(allowedTypes);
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
 * Mimes the browser reports for containers it cannot tell apart. Browsers
 * guess the MIME from the extension, and Chrome maps `.ogg` to `audio/ogg`
 * whether the file holds Vorbis audio or Theora video.
 */
const AMBIGUOUS_MIME_KINDS: Record<string, string[]> = {
  'audio/ogg': ['video', 'audio'],
};

/**
 * The subset of `files` this field accepts, in the order they were given.
 *
 * Runs on the browser's extension-based guess, so a file whose container is
 * ambiguous passes whenever any kind it could be is allowed. The server
 * sniffs the real content on upload, and the stored mime is enforced when
 * the file is attached to the field.
 */
export const filterAllowedFiles = (
  allowedTypes: AllowedMediaType[] | null | undefined,
  files: globalThis.File[]
): globalThis.File[] =>
  files.filter((file) => {
    if (isMediaTypeAllowed(allowedTypes, file.type)) {
      return true;
    }

    const kinds = AMBIGUOUS_MIME_KINDS[file.type];

    if (!kinds || !allowedTypes || allowedTypes.length === 0) {
      return false;
    }

    const singularTypes = allowedKinds(allowedTypes);

    return kinds.some((kind) => singularTypes.has(kind));
  });
