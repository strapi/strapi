import { filterAllowedFiles, isMediaTypeAllowed } from '../allowedMediaTypes';

describe('isMediaTypeAllowed', () => {
  it('allows everything when the field has no restriction', () => {
    expect(isMediaTypeAllowed(undefined, 'audio/ogg')).toBe(true);
    expect(isMediaTypeAllowed(null, 'video/ogg')).toBe(true);
    expect(isMediaTypeAllowed([], 'audio/ogg')).toBe(true);
  });

  it('matches images, videos and audio on the mime family', () => {
    expect(isMediaTypeAllowed(['images'], 'image/png')).toBe(true);
    expect(isMediaTypeAllowed(['images'], 'video/mp4')).toBe(false);
    expect(isMediaTypeAllowed(['videos', 'audios'], 'audio/mpeg')).toBe(true);
  });

  it('treats "files" as everything that is not an image, a video or audio', () => {
    expect(isMediaTypeAllowed(['files'], 'application/pdf')).toBe(true);
    expect(isMediaTypeAllowed(['files'], 'image/png')).toBe(false);
  });

  it('rejects a file without a mime type once the field is restricted', () => {
    // No mime means no media kind, so only the `files` catch-all takes it.
    expect(isMediaTypeAllowed(['files'], '')).toBe(true);
    expect(isMediaTypeAllowed(['images'], undefined)).toBe(false);
  });

  /**
   * The stored MIME is strict: the server sniffs the content, so a stored
   * `audio/ogg` is Vorbis audio and nothing else. The browser's guess is
   * the ambiguous one; that is `filterAllowedFiles` below.
   */
  it('treats a stored audio/ogg as audio only', () => {
    expect(isMediaTypeAllowed(['audios'], 'audio/ogg')).toBe(true);
    expect(isMediaTypeAllowed(['videos'], 'audio/ogg')).toBe(false);
    expect(isMediaTypeAllowed(['images'], 'audio/ogg')).toBe(false);
    expect(isMediaTypeAllowed(['files'], 'audio/ogg')).toBe(false);
  });

  it('keeps video/ogg a video only', () => {
    expect(isMediaTypeAllowed(['videos'], 'video/ogg')).toBe(true);
    expect(isMediaTypeAllowed(['audios'], 'video/ogg')).toBe(false);
  });
});

describe('filterAllowedFiles', () => {
  const ogg = (name: string) => new File(['x'], name, { type: 'audio/ogg' });

  /**
   * Browsers guess the MIME from the extension: Chrome maps `.ogg` to
   * `audio/ogg` whether the file holds Vorbis audio or Theora video. The
   * pre-filter cannot tell them apart, so it lets the file through whenever
   * any kind it could be is allowed, and the stored MIME decides on attach.
   */
  it('lets an .ogg file through to a videos field', () => {
    expect(filterAllowedFiles(['videos'], [ogg('clip.ogg')])).toHaveLength(1);
  });

  it('lets an .ogg file through to an audios field', () => {
    expect(filterAllowedFiles(['audios'], [ogg('song.ogg')])).toHaveLength(1);
  });

  it('still keeps an .ogg file out of an images field', () => {
    expect(filterAllowedFiles(['images'], [ogg('clip.ogg')])).toHaveLength(0);
  });
});
