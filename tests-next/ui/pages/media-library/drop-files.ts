/// <reference lib="dom" />
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { expect, type JSHandle, type Locator, type Page } from '@playwright/test';

const MIME_TYPES: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
};

/** A `DataTransfer` holding the files, as a drop from the OS carries them. */
export const filesDataTransfer = async (
  page: Page,
  files: string | string[]
): Promise<JSHandle<DataTransfer>> => {
  const data = [files].flat().map((file) => {
    const filename = path.basename(file);
    return {
      // A plain array: a Buffer doesn't serialize through `evaluateHandle`.
      bytes: Array.from(new Uint8Array(readFileSync(file))),
      filename,
      mimeType: MIME_TYPES[path.extname(filename).toLowerCase()] ?? 'application/octet-stream',
    };
  });

  return page.evaluateHandle((items) => {
    const dataTransfer = new DataTransfer();
    for (const { bytes, filename, mimeType } of items) {
      dataTransfer.items.add(new File([new Uint8Array(bytes)], filename, { type: mimeType }));
    }
    return dataTransfer;
  }, data);
};

/** Dispatches the drag events of a drop on `target` (no drop when `drop` is false). */
export const dispatchDrag = async (
  target: Locator,
  dataTransfer: JSHandle<DataTransfer>,
  { drop = true } = {}
) => {
  await target.dispatchEvent('dragenter', { dataTransfer });
  await target.dispatchEvent('dragover', { dataTransfer });
  if (drop) {
    await target.dispatchEvent('drop', { dataTransfer });
  }
};

/**
 * Drops files on `target`. With `invite` (the "Drop here" overlay), drags again until it shows
 * before dropping: a drop zone that remounts while its page settles loses a first `dragenter`.
 */
export const dropFiles = async (
  page: Page,
  target: Locator,
  files: string | string[],
  invite?: Locator
) => {
  const dataTransfer = await filesDataTransfer(page, files);
  if (invite) {
    await expect(async () => {
      await dispatchDrag(target, dataTransfer, { drop: false });
      await expect(invite).toBeVisible({ timeout: 1_000 });
    }).toPass();
  } else {
    await dispatchDrag(target, dataTransfer, { drop: false });
  }
  await target.dispatchEvent('drop', { dataTransfer });
};
