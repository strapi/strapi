// _uploadImage with real sharp; responsive sequencing is in responsive-parallelism.test.ts.
import path from 'path';
import fs from 'fs';
import fse from 'fs-extra';
import _ from 'lodash';
import sharp from 'sharp';
import createUploadService from '../../upload';
import imageManipulation from '../../image-manipulation';

const defaultBreakpoints: Record<string, unknown> = {
  large: 1000,
  medium: 750,
};

const defaultConfig = {
  'plugin::upload': {
    breakpoints: defaultBreakpoints,
  },
};

const setBreakpoints = (breakpoints: Record<string, unknown>) => {
  defaultConfig['plugin::upload'].breakpoints = breakpoints;
};

// Set up initial mock before service creation
global.strapi = {
  config: {
    get: (path: any, defaultValue: any) => _.get(defaultConfig, path, defaultValue),
  },
  plugins: {
    upload: {
      services: {
        provider: {
          upload: jest.fn(),
        },
        upload: {
          getSettings: () => ({ responsiveDimensions: false }),
        },
        'image-manipulation': imageManipulation,
      },
    },
  },
  plugin: (name: string) => global.strapi.plugins[name],
} as any;

const uploadService = createUploadService({} as any);

const imageFilePath = path.join(__dirname, './image.png');
const webpFilePath = path.join(__dirname, './image.webp');
const animatedGifFilePath = path.join(__dirname, './animated-test.gif');
const tmpWorkingDirectory = path.join(__dirname, './tmp');

function mockUploadProvider(uploadFunc: any, props?: any) {
  const { responsiveDimensions = false } = props || {};

  // Only mutate the parts that depend on the parameters
  global.strapi.plugins.upload.services.provider.upload = uploadFunc;
  global.strapi.plugins.upload.services.upload.getSettings = () => ({ responsiveDimensions });
}

const getFileData = (filePath: string) => ({
  alternativeText: 'image.png',
  caption: 'image.png',
  ext: '.png',
  folder: undefined,
  folderPath: '/',
  filepath: filePath,
  getStream: () => fs.createReadStream(filePath),
  hash: 'image_d9b4f84424',
  height: 1000,
  size: 4,
  width: 1500,
  tmpWorkingDirectory,
  name: 'image.png',
});

describe('Upload image', () => {
  beforeAll(async () => {
    // Create tmp directory if it does not exist
    await fse.mkdir(tmpWorkingDirectory);
  });

  afterAll(async () => {
    // Remove tmp directory
    await fse.remove(tmpWorkingDirectory);
  });

  afterEach(() => {
    setBreakpoints(defaultBreakpoints);
  });

  test('Upload with thubmnail', async () => {
    const fileData = getFileData(imageFilePath);
    const upload = jest.fn();
    mockUploadProvider(upload);

    await uploadService._uploadImage(fileData);
    expect(upload).toHaveBeenCalledTimes(2);
  });

  test('Upload with responsive formats', async () => {
    const fileData = getFileData(imageFilePath);
    const upload = jest.fn();
    mockUploadProvider(upload, { responsiveDimensions: true });

    await uploadService._uploadImage(fileData);
    // 1 for the original image, 1 for thumbnail, 2 for the responsive formats
    expect(upload).toHaveBeenCalledTimes(4);
  });

  describe('Breakpoints with a format', () => {
    const breakpointsWithFormats = {
      large: 1000,
      large_webp: { breakpoint: 1000, format: 'webp' },
      medium: 750,
      medium_webp: { breakpoint: 750, format: 'webp' },
      medium_invalid_format: { breakpoint: 750, format: 'notwebp' },
    };

    const uploadedFiles = (upload: jest.Mock) =>
      Object.fromEntries(upload.mock.calls.map(([file]) => [file.hash, file]));

    test('Converts the image for breakpoints with a format and keeps the plain ones as is', async () => {
      setBreakpoints(breakpointsWithFormats);
      const fileData = getFileData(imageFilePath);
      const upload = jest.fn();
      mockUploadProvider(upload, { responsiveDimensions: true });

      await uploadService._uploadImage(fileData);

      // 1 for the original image, 1 for thumbnail, 4 for the responsive formats: the invalid format is ignored
      expect(upload).toHaveBeenCalledTimes(6);

      const files = uploadedFiles(upload);

      expect(files.large_image_d9b4f84424).toMatchObject({ name: 'large_image.png', ext: '.png' });
      expect((await sharp(files.large_image_d9b4f84424.filepath).metadata()).format).toBe('png');

      expect(files.large_webp_image_d9b4f84424).toMatchObject({
        name: 'large_webp_image.webp',
        ext: '.webp',
        mime: 'image/webp',
        width: 1000,
      });
      expect((await sharp(files.large_webp_image_d9b4f84424.filepath).metadata()).format).toBe(
        'webp'
      );

      expect(files.medium_webp_image_d9b4f84424).toMatchObject({ ext: '.webp', width: 750 });
      expect(files.medium_invalid_format_image_d9b4f84424).toBeUndefined();
    });

    test('Does not convert an image to the format it already has', async () => {
      setBreakpoints(breakpointsWithFormats);
      const fileData = getFileData(webpFilePath);
      const upload = jest.fn();
      mockUploadProvider(upload, { responsiveDimensions: true });

      await uploadService._uploadImage(fileData);

      // 1 for the original image, 1 for thumbnail, 2 for the plain responsive formats
      expect(upload).toHaveBeenCalledTimes(4);
    });

    test('Does not convert an AVIF image to AVIF (sharp reports it as heif)', async () => {
      const avifFilePath = path.join(tmpWorkingDirectory, 'source.avif');
      await sharp({ create: { width: 1200, height: 800, channels: 3, background: '#4945ff' } })
        .avif()
        .toFile(avifFilePath);
      expect((await sharp(avifFilePath).metadata()).format).toBe('heif');

      setBreakpoints({
        large_avif: { breakpoint: 1000, format: 'avif' },
        large_webp: { breakpoint: 1000, format: 'webp' },
      });
      mockUploadProvider(jest.fn(), { responsiveDimensions: true });

      const formats = await imageManipulation.generateResponsiveFormats(getFileData(avifFilePath));

      expect(formats.map(({ key }) => key)).toEqual(['large_webp']);
    });

    test('Uses the right extension and MIME type for JPEG', async () => {
      setBreakpoints({ small_jpeg: { breakpoint: 500, format: 'jpeg' } });
      mockUploadProvider(jest.fn(), { responsiveDimensions: true });

      const [{ file }] = await imageManipulation.generateResponsiveFormats(
        getFileData(imageFilePath)
      );

      expect(file).toMatchObject({
        name: 'small_jpeg_image.jpeg',
        ext: '.jpeg',
        mime: 'image/jpeg',
      });
      expect((await sharp(file.filepath).metadata()).format).toBe('jpeg');
    });

    test('Keeps the frames of an animated image only when the format supports animation', async () => {
      const source = await sharp(animatedGifFilePath, { animated: true }).metadata();
      expect(source.pages).toBeGreaterThan(1);

      const breakpoint = Math.max(source.width ?? 0, source.pageHeight ?? 0) - 1;
      setBreakpoints({
        animated: { breakpoint, format: 'webp' },
        still: { breakpoint, format: 'png' },
      });
      mockUploadProvider(jest.fn(), { responsiveDimensions: true });

      const formats = await imageManipulation.generateResponsiveFormats(
        getFileData(animatedGifFilePath)
      );
      const [animated, still] = formats.map(({ file }) => file);

      const animatedMetadata = await sharp(animated.filepath, { animated: true }).metadata();
      expect(animatedMetadata.pages).toBe(source.pages);

      // A single frame, not every frame stacked in one tall image
      const stillMetadata = await sharp(still.filepath, { animated: true }).metadata();
      expect(stillMetadata.pages ?? 1).toBe(1);
      expect(stillMetadata.height).toBe(animated.height);
      expect(still.height).toBe(animated.height);
    });
  });
});
