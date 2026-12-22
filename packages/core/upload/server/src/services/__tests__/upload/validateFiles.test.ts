import os from 'os';
import path from 'path';
import fs from 'fs';

import createUploadService from '../../upload';

const svgPath = path.join(os.tmpdir(), 'upload-validate-files-logo.svg');
const pngPath = path.join(__dirname, 'image.png');

let security: Record<string, unknown> = {};

global.strapi = {
  config: {
    get: (key: unknown, defaultValue?: unknown) =>
      Array.isArray(key) && key[1] === 'security' ? security : defaultValue,
  },
  log: { warn: jest.fn(), error: jest.fn() },
  plugins: { upload: { services: { file: {} } } },
  plugin: (name: string) => global.strapi.plugins[name],
} as any;

const uploadService = createUploadService({ strapi: global.strapi } as any);

describe('validateFiles', () => {
  beforeAll(() => {
    fs.writeFileSync(
      svgPath,
      '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>'
    );
  });

  afterAll(() => {
    fs.rmSync(svgPath, { force: true });
  });

  test('rejects a file whose type is denied by the upload security configuration', async () => {
    security = { allowedTypes: ['image/*'], deniedTypes: ['image/svg+xml'] };

    const { validFiles, errors } = await uploadService.validateFiles({
      originalFilename: 'logo.svg',
      mimetype: 'image/svg+xml',
      filepath: svgPath,
      size: 100,
    } as any);

    expect(validFiles).toHaveLength(0);
    expect(errors).toHaveLength(1);
    expect(errors[0].error).toMatchObject({
      code: 'MIME_TYPE_NOT_ALLOWED',
      message: "File type 'image/svg+xml' is not allowed",
    });
  });

  test('accepts a file whose type is allowed', async () => {
    security = { allowedTypes: ['image/*'], deniedTypes: ['image/svg+xml'] };

    const file = {
      originalFilename: 'image.png',
      mimetype: 'image/png',
      filepath: pngPath,
      size: 100,
    };

    const { validFiles, errors } = await uploadService.validateFiles(file as any);

    expect(errors).toHaveLength(0);
    expect(validFiles).toEqual([file]);
  });
});
