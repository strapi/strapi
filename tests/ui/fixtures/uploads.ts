import path from 'node:path';

const UPLOADS_DIR = path.join(__dirname, 'uploads');

/**
 * Files the Media Library tests upload, from `fixtures/uploads` (copies of the legacy
 * `tests/e2e/data/uploads`). The images are 1×1 PNGs with a `.jpg` name: fine to upload or
 * replace with, nothing to crop. Crop tests use `ted_lasso_profile.jpeg` of the base seed.
 */
export const UPLOADS = {
  image: path.join(UPLOADS_DIR, 'test-image.jpg'),
  image1: path.join(UPLOADS_DIR, 'test-image-1.jpg'),
  image2: path.join(UPLOADS_DIR, 'test-image-2.jpg'),
  pdf: path.join(UPLOADS_DIR, 'test-document.pdf'),
  /** Refused by the upload's type check. */
  blocked: path.join(UPLOADS_DIR, 'blocked-file.exe'),
} as const;
