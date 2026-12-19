import { describe, test, expect } from 'vitest';

import { getMultipartFileName } from '../multipart-filename';

// formidable 2.x `IncomingForm.prototype._getFileName`, kept here as the reference behaviour.
// It is quadratic in the header length, so it is only run on short headers.
const referenceFileName = (headerValue: string) => {
  const m = headerValue.match(/\bfilename=("(.*?)"|([^()<>{}[\]@,;:"?=\s/\t]+))($|;\s)/i);
  if (!m) return null;

  const match = m[2] || m[3] || '';
  let originalFilename = match.substr(match.lastIndexOf('\\') + 1);
  originalFilename = originalFilename.replace(/%22/g, '"');
  originalFilename = originalFilename.replace(/&#([\d]{4});/g, (_, code) =>
    String.fromCharCode(code)
  );

  return originalFilename;
};

// Small deterministic generator, so a failure can be replayed
const createRandom = (seed: number) => {
  let state = seed;
  return () => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return state / 2147483648;
  };
};

const PIECES = [
  '\v',
  '\f',
  '\ufeff',
  '\u3000',
  '\ud83d',
  '&#065;',
  'filename=',
  'FileName=',
  'name=',
  'filename*=',
  'xfilename=',
  '"',
  '""',
  ';',
  '; ',
  ';\t',
  ' ',
  '\r',
  '\n',
  '\u2028',
  '\u00a0',
  '\\',
  '%22',
  '&#0065;',
  '=',
  '/',
  'a',
  'b.png',
  'é',
  'İ',
  '_',
  '0',
  'form-data',
];

describe('getMultipartFileName', () => {
  test.each([
    ['form-data; name="files"; filename="photo.png"', 'photo.png'],
    ['form-data; name="files"; filename=photo.png', 'photo.png'],
    ['form-data; name="files"; FILENAME="photo.png"', 'photo.png'],
    ['form-data; name="files"; filename="photo.png"; size=10', 'photo.png'],
    ['form-data; name="files"; filename="C:\\Users\\me\\photo.png"', 'photo.png'],
    ['form-data; name="files"; filename="say %22hi%22.txt"', 'say "hi".txt'],
    ['form-data; name="files"; filename="&#0233;t&#0233;.txt"', 'été.txt'],
    ['form-data; name="files"; filename="a;b.txt"', 'a;b.txt'],
    ['form-data; name="files"; filename=""', ''],
    ['form-data; name="files"; filename*=UTF-8\'\'photo.png', null],
    ['form-data; name="files"', null],
    ['form-data; name="files"; xfilename="photo.png"', null],
    ['form-data; name="files"; filename="photo.png', null],
    ['form-data; name="files"; filename=a;filename=b', 'b'],
    ['form-data; name="files"; filename=a; filename=b', 'a'],
    ['form-data; name="files"; filename=filename=b', 'b'],
    ['form-data; name="files"; filename="a b; filename=c', 'c'],
    ['form-data; name="files"; filename="a\nb"', null],
    ['form-data; name="files"; filename="photo.png";', null],
    ['form-data; name="files"; filename="photo.png"; ', 'photo.png'],
    ['form-data; name="files"; a_filename=photo.png', null],
    ['form-data; name="files"; 1filename=photo.png', null],
    ['form-data; name="files"; filename="photo\\"', ''],
  ])('reads %j as %j', (header, expected) => {
    expect(getMultipartFileName(header)).toBe(expected);
    expect(referenceFileName(header)).toBe(expected);
  });

  test('reads the same filename as formidable for generated headers', () => {
    const random = createRandom(42);

    for (let run = 0; run < 20000; run += 1) {
      const count = Math.floor(random() * 12);
      let header = '';
      for (let piece = 0; piece < count; piece += 1) {
        header += PIECES[Math.floor(random() * PIECES.length)];
      }

      expect(getMultipartFileName(header)).toBe(referenceFileName(header));
    }
  });

  test('reads a long header in linear time', () => {
    const header = `form-data; name="files"; ${'filename="report.pdf '.repeat(50000)}`;

    const start = performance.now();
    expect(getMultipartFileName(header)).toBeNull();
    expect(performance.now() - start).toBeLessThan(500);
  });
});
