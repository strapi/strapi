---
title: Testing
description: 'Unit and end-to-end tests of the Media Library admin: helpers, msw handlers, the e2e tests of both libraries, and what jsdom cannot catch.'
tags:
  - frontend
  - testing
  - e2e
---

# Testing

## Unit tests

Unit tests live in a `tests/` folder next to the code they test, for example `pages/Assets/components/AssetDetails/tests/AssetDetailsDrawer.test.tsx`. Jest runs them with [`jest.config.front.js`](https://github.com/strapi/strapi/blob/develop/packages/core/upload/jest.config.front.js).

- Import the helpers from `@tests/utils`. The Jest config maps it to `admin/tests/utils.ts`, which re-exports `render`, `server` and the Testing Library helpers from `@strapi/admin/strapi-admin/test`. `render` wraps the component in the admin providers.
- [`admin/tests/setup.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/upload/admin/tests/setup.ts) starts the msw `server` and installs the default handlers from `admin/tests/handlers.ts` before each test. It also mocks `legacy/hooks/useTracking` and `legacy/hooks/useSettings` for every test.
- HTTP mocks use msw 2. Override a handler for one test with `server.use(...)`:

```ts
import { server } from '@tests/utils';
import { http, HttpResponse } from 'msw';

let captured: { id: string; file: FormDataEntryValue | null } | undefined;

server.use(
  http.post('/upload/files/:id/replace', async ({ request, params }) => {
    const body = await request.formData();
    captured = { id: String(params.id), file: body.get('files') };
    return HttpResponse.json({ ...asset, name: 'replacement.png' });
  })
);
```

`request.formData()` returns the multipart body, files included. Two problems would break it without a patch. msw 2 clones each request before the resolver runs, and under undici the clone locks the body. A jsdom `FormData` body also loses its multipart encoding when undici serializes it across realms. The Jest environment of `@strapi/admin-test-utils` installs [`request-body-stash.ts`](https://github.com/strapi/strapi/blob/develop/packages/admin-test-utils/src/patches/request-body-stash.ts), which keeps the original string or `FormData` body on the request. `AssetDetailsDrawer.test.tsx` reads the replaced file this way.

### What jsdom cannot catch

jsdom has no layout engine. It computes no sizes, no overflow, no stacking and no pointer geometry. A unit test still passes when a layout breaks.

For example, a quarter turn in the crop editor takes the image out of the normal flow. The crop area then has no content to size it, so `AssetCropEditor.tsx` renders a spacer `div` in its place. Without the spacer, the crop area collapses, and the unit tests still pass.

Check positional changes in a real browser, and cover them with an e2e test.

## End-to-end tests

The e2e tests of both libraries are in the ui suite, which runs them on Chromium and WebKit:

| Library               | Where                                                                                                                                 |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Current Media Library | [`tests-next/ui/tests/media-library/`](https://github.com/strapi/strapi/tree/develop/tests-next/ui/tests/media-library)               |
| Legacy Media Library  | [`tests-next/ui/tests/media-library/legacy/`](https://github.com/strapi/strapi/tree/develop/tests-next/ui/tests/media-library/legacy) |

### The current Media Library (ui suite)

The new Media Library is the default UI, so the specs need no flag. They follow the [ui suite README](https://github.com/strapi/strapi/blob/develop/tests-next/ui/README.md): most start from the base seed (`test.use({ seedPlan: BASE_SEED, resetScope: 'test' })`), whose nine media files include `ted_lasso_profile.jpeg` (5616 × 3744, used by the crop tests). `empty-state.ui-test.ts` uses no seed: the empty database is an empty library. The files the tests upload are in `tests-next/ui/fixtures/uploads/` (`UPLOADS` from the fixtures). The `test-image*.jpg` files are 1 × 1 PNGs with a `.jpg` name.

```bash
cd tests-next/ui
npx playwright test tests/media-library
TESTS_WEBKIT=true npx playwright test tests/media-library --project=webkit
```

The page objects are in `tests-next/ui/pages/`:

- `media-library/assets-page.ts` (`AssetsPage`): the Media Library page. `item(name)` is a card in grid view or a row in table view, by its exact name. `createFolder` waits until the list shows the folder.
- `media-library/asset-details-drawer.ts` (`AssetDetailsDrawer`): the drawer and its crop editor. The drawer is named after its asset once loaded, so `root` is the dialog that holds the "File info" heading. The header close button and the dismiss button of the drawer's own alert are both named "Close", so `close()` presses Escape. The "File info" details have no role: `detail(label)` reads them from the drawer's text.
- `media-library/upload-progress-dialog.ts` (`UploadProgressDialog`): uploads report there, not in a notification.
- `content-manager/media-field.ts` (`MediaField`, `BlocksField`): a media or Blocks field of the edit view. No role groups a field's label with its controls, so these find the field root structurally (`editViewField`).

Drag-and-drop uploads (`uploadWithDragAndDrop`, `MediaField.dropFiles`) dispatch drag events with a `DataTransfer` built in the page. This works in Chromium and in Playwright's WebKit. Start waiting for the file chooser before the click that opens it (`page.waitForEvent('filechooser')`, then the click): the event can fire before a later listener exists.

Copy-link steps need clipboard access: the files that use it grant it with `test.use({ permissions })`.

### The legacy Media Library

The legacy specs are in the ui suite too, in `tests-next/ui/tests/media-library/legacy/`. The admin reads `useLegacyMediaLibrary` when it is built, so these files ask for an app whose admin was built with the flag, the `legacy-media-library` app variant:

```ts
test.use({ appVariant: 'legacy-media-library' });
```

Playwright runs them in workers of their own, on a copy of that app. See "Tests that need another app" in the [ui suite README](https://github.com/strapi/strapi/blob/develop/tests-next/ui/README.md). Their page objects are in `tests-next/ui/pages/media-library/legacy-media-library.ts` (`LegacyAssetsPage`, `LegacyUploadDialog`, `LegacyMediaField`).

```bash
cd tests-next/ui
npx playwright test tests/media-library/legacy
```

`tests/e2e/tests/admin/page-objects/AssetsPage.ts` stays only for `tests/e2e/tests/admin/home.spec.ts`, which uploads a file through it.
