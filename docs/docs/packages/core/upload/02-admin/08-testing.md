---
title: Testing
description: 'Unit and end-to-end tests of the Media Library admin: helpers, msw handlers, the two e2e suites, and what jsdom cannot catch.'
tags:
  - frontend
  - testing
  - e2e
status: draft
review_notes:
  - The e2e section moved to the ui suite (CMS-1976). Its commands for the ui suite were run; check the CI job names once the `e2e_media_library` job is removed.
  - The legacy suite's local command was checked against the runner source but not run. Run it, then remove this note and the status.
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

The Media Library has two e2e suites:

| Suite                 | Where                                                                                                                         | Runs                                            |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| Current Media Library | [`tests-next/ui/tests/media-library/`](https://github.com/strapi/strapi/tree/develop/tests-next/ui/tests/media-library)       | The ui suite's jobs, on Chromium and WebKit     |
| Legacy Media Library  | [`tests/e2e/tests/media-library/legacy/`](https://github.com/strapi/strapi/tree/develop/tests/e2e/tests/media-library/legacy) | The `e2e_media_library_legacy` job, on Chromium |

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

The two specs in `legacy/` need the server started with `USE_LEGACY_MEDIA_LIBRARY=true`, which the ui suite can't set per spec yet. They gate their suite on `E2E_MEDIA_LIBRARY`:

```ts
describeOnCondition(process.env.E2E_MEDIA_LIBRARY === 'legacy')('Media Library', () => {
  // ...
});
```

Two checks enforce the gate:

- Without `E2E_MEDIA_LIBRARY`, the runner does not start the `media-library` domain at all, and prints why. This keeps the domain out of the shared e2e matrix.
- `tests/utils/__tests__/e2e-domains.test.ts` fails when a spec of the domain lacks the gate, or has a `test(` or `test.describe(` block at the top level.

`useLegacyMediaLibrary` (an input of the CI job) becomes the `USE_LEGACY_MEDIA_LIBRARY` variable, which `tests/app-template/config/features.js` reads. The admin UI gets the flag when it is built, not when the server starts. `yarn test:e2e` rebuilds the admin on every run, so the variable takes effect. See the [e2e setup](../../../../contributing/03-testing/e2e/00-setup.md) for the runner. Use `yarn test:e2e:ce` to match CI: plain `yarn test:e2e` switches to the Enterprise Edition when `STRAPI_LICENSE` is set.

```bash
USE_LEGACY_MEDIA_LIBRARY=true E2E_MEDIA_LIBRARY=legacy yarn test:e2e:ce --domains=media-library
```

`tests/e2e/tests/media-library/page-objects/AssetsPage.ts` stays only for `tests/e2e/tests/admin/home.spec.ts`, which uploads a file through it.
