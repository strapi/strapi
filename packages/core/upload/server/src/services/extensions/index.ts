import { async } from '@strapi/utils';
import {
  createSignCache,
  refreshEntitiesBlocksImages,
  refreshEntityBlocksImages,
  signEntityMedia,
  unsignEntityMedia,
} from './utils';

const signFileUrlsOnDocumentService = async () => {
  const { provider } = strapi.plugins.upload;
  const isPrivate = await provider.isPrivate();

  // We only need to sign the file urls if the provider is private
  if (!isPrivate) {
    return;
  }

  strapi.documents.use(async (ctx, next) => {
    const uid = ctx.uid;

    // One presign per distinct richtext URL for this call, whichever entry it
    // appears in. Scoped to the call: a signed URL is only as fresh as the
    // request that produced it.
    const cache = createSignCache();

    // Never persist a signature: richtext / blocks embed the URL itself, so an
    // expiring one would be frozen in the row. `clone` is included because the
    // submitted data is merged over the source row, so it can carry signed
    // values too. The response is signed again below, so callers still get a
    // usable URL back.
    if (
      (ctx.action === 'create' || ctx.action === 'update' || ctx.action === 'clone') &&
      ctx.params?.data
    ) {
      ctx.params.data = await unsignEntityMedia(ctx.params.data, uid, cache);
    }

    const result: any = await next();

    if (ctx.action === 'findMany') {
      // Shape: [ entry ]
      return async.map(result, (entry: any) => signEntityMedia(entry, uid, cache));
    }

    if (
      ctx.action === 'findFirst' ||
      ctx.action === 'findOne' ||
      ctx.action === 'create' ||
      ctx.action === 'update'
    ) {
      // Shape: entry
      return signEntityMedia(result, uid, cache);
    }

    if (
      ctx.action === 'delete' ||
      ctx.action === 'clone' ||
      ctx.action === 'publish' ||
      ctx.action === 'unpublish' ||
      ctx.action === 'discardDraft'
    ) {
      // Shape: { entries: [ entry ] }
      // ...
      return {
        ...result,
        entries: await async.map(result.entries, (entry: any) =>
          signEntityMedia(entry, uid, cache)
        ),
      };
    }

    return result;
  });
};

/**
 * Replace the image nodes of every blocks value with the current file rows.
 *
 * A blocks image node is a snapshot of the media taken when it was inserted:
 * it embeds the formats, dimensions and urls of the file at that time. When
 * the media is replaced or deleted in the Media Library, the snapshot keeps
 * pointing at formats that no longer exist (for example a `large` variant the
 * new, smaller image no longer generates). Media fields do not have the
 * problem because they are populated from the file row on every read; this
 * middleware does the same for blocks.
 *
 * Register it after `signFileUrlsOnDocumentService`, so a private provider's
 * URLs are signed after being refreshed.
 */
const refreshBlocksImagesOnDocumentService = async () => {
  strapi.documents.use(async (ctx, next) => {
    const uid = ctx.uid;
    const result = await next();

    const refresh = <T>(entry: T) => refreshEntityBlocksImages(entry, uid);

    if (ctx.action === 'findMany') {
      // Shape: [ entry ]
      return Array.isArray(result) ? refreshEntitiesBlocksImages(result, uid) : result;
    }

    if (
      ctx.action === 'findFirst' ||
      ctx.action === 'findOne' ||
      ctx.action === 'create' ||
      ctx.action === 'update'
    ) {
      // Shape: entry
      return refresh(result);
    }

    if (
      ctx.action === 'delete' ||
      ctx.action === 'clone' ||
      ctx.action === 'publish' ||
      ctx.action === 'unpublish' ||
      ctx.action === 'discardDraft'
    ) {
      // Shape: { entries: [ entry ] }
      if (
        !result ||
        typeof result !== 'object' ||
        Array.isArray(result) ||
        !('entries' in result) ||
        !Array.isArray(result.entries)
      ) {
        return result;
      }

      return {
        ...result,
        entries: await refreshEntitiesBlocksImages(result.entries, uid),
      };
    }

    return result;
  });
};

export default {
  signFileUrlsOnDocumentService,
  refreshBlocksImagesOnDocumentService,
};
