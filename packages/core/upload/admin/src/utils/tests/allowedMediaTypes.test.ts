import { filterAllowedFiles, isMediaTypeAllowed } from '../allowedMediaTypes';

const file = (name: string, type: string) => new File(['x'], name, { type });

const names = (files: globalThis.File[]) => files.map(({ name }) => name);

describe('isMediaTypeAllowed', () => {
  it('takes the mime at face value', () => {
    expect(isMediaTypeAllowed(['videos'], 'video/ogg')).toBe(true);
    expect(isMediaTypeAllowed(['videos'], 'audio/ogg')).toBe(false);
  });

  it('allows a missing mime only where files are', () => {
    expect(isMediaTypeAllowed(['videos'], undefined)).toBe(false);
    expect(isMediaTypeAllowed(['files'], undefined)).toBe(true);
  });
});

describe('filterAllowedFiles', () => {
  it('keeps everything when the field has no allowedTypes', () => {
    const files = [file('a.png', 'image/png'), file('b.pdf', 'application/pdf')];

    expect(filterAllowedFiles(undefined, files)).toEqual(files);
    expect(filterAllowedFiles([], files)).toEqual(files);
  });

  it('drops the files of another kind, keeping the order', () => {
    const files = [
      file('a.png', 'image/png'),
      file('b.mp4', 'video/mp4'),
      file('c.jpg', 'image/jpeg'),
    ];

    expect(names(filterAllowedFiles(['images'], files))).toEqual(['a.png', 'c.jpg']);
  });

  // Chrome reports every .ogg as audio/ogg and every .ogv as video/ogg, whatever the codec.
  it.each([
    ['clip.ogg', 'audio/ogg', ['videos']],
    ['song.ogv', 'video/ogg', ['audios']],
    ['clip.ogx', 'application/ogg', ['videos']],
    ['song.ogx', 'application/ogg', ['audios']],
  ] as const)('lets %s (%s) through to a %j field', (name, type, allowedTypes) => {
    expect(names(filterAllowedFiles([...allowedTypes], [file(name, type)]))).toEqual([name]);
  });

  it('still drops an Ogg file where neither audio nor video is allowed', () => {
    expect(filterAllowedFiles(['images'], [file('clip.ogg', 'audio/ogg')])).toEqual([]);
  });

  it('lets a file with no browser mime through, for the server to identify', () => {
    expect(names(filterAllowedFiles(['videos'], [file('clip', '')]))).toEqual(['clip']);
  });
});
