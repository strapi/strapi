# @strapi/tests-e2e

The UI suite of `/tests-next`: Playwright tests named `*.ui-test.ts`, in `tests/`. Shared
behaviour (apps, ports, databases, resets, edition) is in the [`/tests-next` README](../README.md).

## Before the first run

```bash
yarn install
yarn build                                  # again after changing anything under packages/
yarn playwright install chromium webkit     # once per Playwright version
```

## Run

The config is [`playwright.config.ts`](./playwright.config.ts). Each way to run it below uses
the same config, so the same projects, edition filter and global setup apply.

```bash
# From the repo root, like CI
yarn nx run @strapi/tests-e2e:test
yarn nx run @strapi/tests-e2e:test -- --project=chromium tests/app

# From tests-next/ui
cd tests-next/ui
yarn test                                   # same as `npx playwright test`
npx playwright test tests/app/browser.ui-test.ts
npx playwright test --ui                    # UI mode
```

- **UI mode**: global setup (see [The app](#the-app)) runs when the UI opens, and every run in
  that window reuses it. After a `yarn build`, reopen the UI or rerun global setup from its
  Settings panel. Each run starts the Strapi server again, and the Stop button stops it.
- **VS Code**: see [VS Code](#vs-code).
- **A failed test**: its report entry has a `server.log` attachment, what the worker's Strapi
  server printed from the start of the test (its `beforeEach` included) to its end
  (`serverLogOnFailure` in [`fixtures/app.ts`](./fixtures/app.ts)). Passing tests get none. The
  server keeps its last 200 KB of output, so a very verbose test loses its first lines. In CI it
  is in the uploaded HTML report, next to the trace.

Run `npx playwright` from `tests-next/ui`, or pass `--config tests-next/ui/playwright.config.ts`:
from another folder, it doesn't use this config.

## Writing a test

Import `test` and `expect` from [`fixtures`](./fixtures/index.ts) (`@strapi/tests-e2e/fixtures`),
never from `@playwright/test`: tests in this folder use the relative path, `../../fixtures`.

```ts
import { expect, test } from '../../fixtures';

// Data the tests of this file share, seeded once after the file's reset.
test.use({ seedPlan: { adminRoles: [{ name: 'Reviewer' }] } });

// The page starts logged in as the Super Admin (`role: 'admin'`, default).
test('opens the seeded role', async ({ page, seeded }) => {
  const [reviewer] = seeded.adminRoles; // { id, name, code }
  await page.goto(`/admin/settings/roles/${reviewer.id}`); // baseURL is the worker's server
  await expect(page.getByRole('textbox', { name: 'Name' })).toHaveValue('Reviewer');
});

test.describe('as an editor', () => {
  test.use({ role: 'editor' });

  test('cannot open the seeded role', async ({ page, seeded }) => {
    await page.goto(`/admin/settings/roles/${seeded.adminRoles[0].id}`);
    // ...
  });
});

test('blocks an end user', async ({ seed, unique }) => {
  const username = unique('reader');
  // Data for this test only, typed after the plan: `users` is there, `locales` is not.
  const { users } = await seed({
    users: [{ username, email: `${username}@example.com`, password: 'Testing123!' }],
  });
  // ...
});
```

- **`role`**: the page starts logged in as `'admin'` (default, Super Admin), `'editor'` or
  `'author'` with `test.use({ role })`, or logged out with `null`. `ROLES` and `CREDENTIALS`
  come from the entry too. See [Roles](#roles).
- **`resetScope`**: the database goes back to the worker's snapshot before each file, and each
  `--repeat-each` run of it (`'file'`, default), so a file's `beforeAll` and tests share data, or
  before each test (`test.use({ resetScope: 'test' })`). See [Resets](../README.md).
- **Seeding**: a `SeedPlan` (locales, admin roles and users, end users, media, review workflows,
  entries, API tokens; see [Set up an app](../README.md#set-up-an-app)) goes through the running server.
  - `test.use({ seedPlan })` + `seeded`: seeded on the first use after a reset, then reused:
    once per file with `file` scope, once per test with `test` scope.
  - `seed(plan)`: in a test, `beforeEach` or a file-scope `beforeAll`. It returns the created ids,
    documentIds and access keys. With `test` scope it throws in `beforeAll`, whose data the reset
    would wipe before the first test.
  - `unique(label)`: a name no other call returns in the worker, for names and emails a file
    creates more than once. Plans in `test.use` are static: give their names by hand, different
    in each `describe` of a file (API token names and admin emails are unique).
- **Edition and features**: tag EE-only tests `@ee` (CE runs leave them out); declare what a
  test needs with `test.use({ requires: { ee: [...], future: [...] } })`, which fails the test
  when the instance lacks it; read the instance with the `features` fixture. See
  [Edition](../README.md#edition).
- **Server**: the `server` fixture is the worker's Strapi server (`server.url`, `server.app`).
- **Scheduled releases** (Content Releases, EE): `runScheduledRelease(server, releaseId)` from
  `@strapi/tests-shared` runs now the job the scheduler armed for a release, as its cron would at
  the release's date (`trigger: 'scheduled'`, in the scheduler's context), then cancels it.
  Schedule the release at any future date first: no test waits for the real date. It resolves to
  `{ outcome: 'released' }` or `{ outcome: 'failed', error }` (a blocked release), and throws when
  the release isn't scheduled or already ran. It goes through the test plugin
  (`POST /api/tests/content-releases/run-scheduled`). Example:
  [`releases-page.ui-test.ts`](./tests/content-releases/releases-page.ui-test.ts).
- **Schema changes**: a test that saves in the Content-Type Builder declares it with
  `test.use({ changesSchema: true })`. See [Tests that change the schema](#tests-that-change-the-schema).
- **Another app**: a file that needs a feature flag or a plugin the default app doesn't have asks
  for an app variant, `test.use({ appVariant: 'strapi-cloud' })`. See
  [Tests that need another app](#tests-that-need-another-app).

There is no `sharedSetup`: the per-file reset and `seedPlan` give each file its own data, and
`role` its login, with no module-level registry of setup ids that two files could share.

## Tests that change the schema

Saving in the Content-Type Builder writes the schema into the worker's app (`src`, and
`database/migrations` for a renamed field whose data is kept) and restarts its server, which
changes the database tables. The snapshot restore (about 20 ms) can't undo that: it copies rows
into the live tables. A test or hook that saves a schema declares it, in its file or `describe`:

```ts
import { expect, test } from '../../fixtures';
import { ContentTypeBuilderPage, EditViewPage } from '../../pages';

test.use({ changesSchema: true });

test('renames a field', async ({ page }) => {
  const builder = new ContentTypeBuilderPage(page);
  await page.goto('/admin');
  await builder.open('Dog');
  await builder.editField('personality');
  await builder.fieldDialog.name.fill('temperament');
  await builder.fieldDialog.finish();
  await builder.save({ renames: 'preserve' }); // returns once the restarted admin is usable
  // ...
});
```

- **What it restores**: at the next reset after a test or hook that has the option (the next
  file with `file` scope, the next test with `test` scope), the `schemaRestore` fixture of
  [`fixtures/app.ts`](./fixtures/app.ts) stops the worker's server, puts its `src` and
  `database/migrations` back as the template's, copies the snapshot file over its database, and
  starts it again on the same port (`restoreApp` in `@strapi/tests-shared`). The database reset
  then runs as usual. The same `server` object stays valid. A file can change the schema in its
  `beforeAll` and use it in all its tests ([`tests/i18n/editview.ui-test.ts`](./tests/i18n/editview.ui-test.ts)):
  with `file` scope, nothing is restored before the file ends.
- **Waiting for the restart**: `ContentTypeBuilderPage.save()` waits as the admin does. After the
  save, the admin shows the `Waiting for restart` overlay and polls
  `GET /content-type-builder/update-schema-status` every 200 ms. The server being replaced
  answers `isUpdating: true` until it stops, so `isUpdating: false` comes from the restarted
  server only. The page object waits for that answer, then for the overlay to close (the admin
  has fetched the new schema and permissions). No sleep and no health polling in the test.
  `strapi develop --no-watch-admin --no-build-admin` (the workers' mode) restarts like a plain
  `strapi develop`: the builder is enabled (`autoReload`), and the primary process replaces its
  worker on the same port.
- **What it costs**: measured locally, 3 runs each, the save and its restart take 1.1 to 1.6 s on
  Chromium and 1.2 to 3 s on WebKit, and the restore before the next file 1.4 to 1.9 s on
  Chromium and 1.4 to 2.2 s on WebKit (one server boot, the same for both browsers). It runs in
  its own fixture time (60 s), not in the next test's timeout.
- **Why it is opt-in**: the restore is one server boot, about 70 times a snapshot restore. Files
  that don't declare `changesSchema` never pay it. Without the option, a schema change leaks
  into the next file of the worker, and its database reset fails on the changed tables.
- **Interrupted runs**: a run stopped in the middle of such a test leaves the worker's app
  changed. The next run puts it back when the worker starts (`cloneApp` restores `src` and
  `database/migrations` of a kept copy, about 7 ms when nothing changed).
- **Fields as data**: the Content-Type Builder specs describe the fields they add as data
  (`FieldSpec`) and add them with [`tests/content-type-builder/fields.ts`](./tests/content-type-builder/fields.ts)
  (`createContentType`, `createComponent`, `addFieldsToContentType`), which also checks each
  field's row after the save. Its `save: false` builds several types for one save, one restart.
- **Self-tests**: [`tests/db/schema-restore-1.ui-test.ts`](./tests/db/schema-restore-1.ui-test.ts)
  (`test` scope: the next test starts on the template) and `schema-restore-2` and `-3` (`file`
  scope: the next file does). Run them with `--workers=1` to be sure `-3` runs after `-2` in the
  same worker.

## Tests that need another app

Some screens only exist in an admin built differently: the legacy Media Library
(`useLegacyMediaLibrary` in `config/features`) or the "Deploy" home widget (the strapi-cloud
plugin). `strapi build` bakes the feature flags and the plugin list into the admin bundle, so an
env var or a config change at server start isn't enough: these files run on another app, with its
own admin build. A spec file asks for it at its top:

```ts
import { expect, test } from '../../fixtures';

// The "Deploy" widget shows only when the admin was built with the strapi-cloud plugin.
test.use({ appVariant: 'strapi-cloud' });
```

- **The variants** are in [`setup/app-variants.ts`](./setup/app-variants.ts) (`APP_VARIANTS`):
  config files to scaffold and repo packages to add to the app's dependencies. Today:
  `legacy-media-library` (`features.useLegacyMediaLibrary`) and `strapi-cloud`
  (`@strapi/plugin-cloud`). Add one there rather than changing the default app for every file.
- **How it works**: `appVariant` is a worker option. Playwright never runs files with different
  worker options in the same worker: a file with a variant runs in a worker of its own (the files
  of the same variant share it), and the next file without it in a new worker on the default app.
  Nothing restores anything: each worker starts its server from its template, the ui app or the
  variant's. The worker copies the variant's app (`ui-<variant>-<n>`), on the same port as the
  default worker of its slot, with its own snapshot, role users and storage states.
- **The variant's app**: the first worker that needs it copies the ui app (`ui-<variant>`),
  scaffolds the variant and builds its admin, under a lock file so that two workers build it once.
  A run without a variant file never builds it. It is kept between runs like the worker copies,
  and built again when the ui app changes or the variant's definition does.
- **Only at the top of a file**: Playwright refuses a worker option in a `describe`. A test that
  needs a variant goes in a file of its own (`tests/admin/home-deploy-now.ui-test.ts`).
- **What it costs**, measured locally, 3 runs each, Chromium and WebKit alike: building a variant's
  admin about 10 s, once per run that uses it (and never again locally while nothing changes).
  Then the variant's worker start, 2.5 to 3.4 s, plus the start of the next default worker in that
  slot, 2.5 to 3.1 s. The other files don't pay anything: their worker starts on the default app
  as before. Prefer the default app: a variant only for what the default app can't show.
- **With `changesSchema`**: the restore puts the variant's own `src` and database back
  (`appTemplate`), so a variant file can save in the Content-Type Builder. Prefer a field the
  [schema](#the-schema-and-the-base-seed) already has: no variant file changes the schema today.
- **Self-tests**: [`tests/app/app-variant-1.ui-test.ts`](./tests/app/app-variant-1.ui-test.ts) runs
  on the `legacy-media-library` variant (its admin has the flag) and `app-variant-2` checks that
  the next file runs on the default app. Run them with `--workers=1`.

## Page Objects and interactions

Selectors live in Page Objects, never in tests. When the selector strategy changes (test ids, a
design-system update), only Page Objects change.

| Folder                                       | What                                                                                                                                                                                         |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`pages/`](./pages/index.ts)                 | One class per page of the panel, grouped like the panel's URLs (`pages/settings/roles-page.ts`, `pages/settings/users-permissions/roles-page.ts`, `pages/content-manager/edit-view-page.ts`) |
| [`components/`](./components/index.ts)       | UI shared by pages: `Navigation` (main menu, Settings menu), `ConfirmDialog`, `Notifications` (wait for one and close it)                                                                    |
| [`pages/responses.ts`](./pages/responses.ts) | `adminResponse(page, method, pathname)`: waits for the admin API call a click causes                                                                                                         |
| [`pages/frames.ts`](./pages/frames.ts)       | `twoFrames(page)`: waits for two painted frames, before a check that something is absent when nothing visible ends the render                                                                |

Tests create Page Objects with `new`, from the page they drive. Example from
[`tests/settings/rbac/create-role.ui-test.ts`](./tests/settings/rbac/create-role.ui-test.ts):

```ts
import { expect, test } from '../../../fixtures';
import { RolePage, RolesPage } from '../../../pages';

test('Super Admin can create a new role', { tag: ['@critical'] }, async ({ page }) => {
  const roles = new RolesPage(page);
  const role = new RolePage(page);

  await roles.goto();
  await roles.addRole();
  await role.fill({ name: 'Publisher', description: 'Role with publishing capabilities' });
  await role.permission('Publish', 'article').check();
  await role.create();

  await roles.open(); // through the main navigation and the Settings menu
  await expect(roles.cell('Publisher', 'Role with publishing capabilities')).toBeVisible();
});
```

- **Constructors, not a fixture.** A Page Object only needs a `Page`, so `new RolesPage(page)`
  works the same for the test's page and for a second context opened as another role
  (`storageStates`). The fixtures stay about the app, roles and data.
- **One class per page, component objects for shared UI.** A page opens itself (`goto()` by URL,
  `open()` through `Navigation`) and waits until it shows (its heading or first field). The menus
  are in `Navigation` only, so a menu change is fixed in one place. A page a test only opens and
  never acts on gets no class: [`SettingsPage`](./pages/settings/settings-page.ts) opens any
  Settings page by section and link and exposes its `heading(name)` (the Settings smoke test).
  Two pages with the same title get names that say which one (`RolesPage` for admin roles,
  `UsersPermissionsRolesPage` for end-user roles).
- **Page Objects act and expose locators; tests assert.** `roles.row('Editor')`,
  `role.permission('Read', 'article')` and `user.roles` are locators the test checks with
  `expect`. Waiting for the page to be ready (`await expect(this.heading).toBeVisible()`) is the
  only `expect` inside a Page Object.
- **Selectors**: roles and accessible names (`getByRole`, `getByText`), scoped to a landmark or a
  row (`navigation 'Settings'`, `row.filter({ has: gridcell })`), `exact: true` when a name is a
  prefix of another (`Editor` / `Super Editor`, `Settings` / `Profile settings`). No positional index (`nth()`, `.last()`), XPath, `'..'` or CSS selectors: a legacy one
  that uses them is rewritten from the page's accessibility tree, not ported. `.first()` only
  picks between copies of one control (`Add new role` shows above and below the list).
  Exception, the edit view's nested fields: a component, media or Blocks field's label and
  controls share no role or accessible name (its design-system `Field.Root` is a plain `div`),
  and a component's fields are named after their attribute (`title` and `seo.title` are both
  `title`).
  [`editViewField`](./pages/content-manager/media-field.ts) takes the innermost `div` that
  holds the label and a control (`.last()`), and
  [`EditViewPage.textFieldAt`](./pages/content-manager/edit-view-page.ts) a textbox by its `name`
  attribute. [`EditViewPage.addRepeatableEntry`](./pages/content-manager/edit-view-page.ts)
  finds the empty-entry button of a repeatable field the same way. The other exception is the
  i18n lock icon ([`EditViewPage.sharedFieldLock`](./pages/content-manager/edit-view-page.ts)),
  which is `aria-hidden`. The Content-Type Builder's relation dialog has three more
  ([`FieldDialog`](./pages/content-type-builder/content-type-builder-page.ts)): two kind
  buttons both named `has many` (`data-relation-type` tells them apart), two `Field name` boxes
  (their `name` attribute), and a target menu button named after the current target
  (`aria-haspopup`). The builder's list of fields also holds the fields of each component
  field, inside its row and under their own names (`seo` has a `title`, like Article):
  [`ContentTypeBuilderPage.editField`](./pages/content-type-builder/content-type-builder-page.ts)
  takes the first `Edit <field>` button, the type's own field, listed before the component's.
  Page objects build on these; specs don't.
  [`RolesPage.row`](./pages/settings/roles-page.ts) replaces a substring row match,
  [`Navigation.settingsLink`](./components/navigation.ts) replaces the XPath of `navToHeader`.
- **Waits**: no `networkidle`, no `clickAndWait`, no `waitForTimeout`. After a click, wait for
  what it causes: a locator (`expect(dialog).toBeHidden()`), a URL
  (`expect(page).toHaveURL(/roles\/\d+$/)` after creating a role), or the API response when
  nothing visible changes (`RolePage.save()`):

  ```ts
  const saved = adminResponse(this.page, 'PUT', /^\/admin\/roles\/\d+$/);
  await this.page.getByRole('button', { name: 'Save' }).click();
  await saved; // throws when the response isn't a success
  ```

- **Content types and data**: tests use the content types of the [schema](#the-schema-and-the-base-seed),
  and start from an empty database unless they opt in to the base seed.

## Migrating a domain

The legacy suite (`tests/e2e`) moves here domain by domain (`settings` first), a large domain in
slices.

- **Where a new test goes**: where its domain lives at that moment, `tests/e2e` until the domain
  is migrated, `tests-next/ui` after. While a migration PR for a domain is open, new tests for
  that domain are agreed with its author and migrated in the same PR. The legacy folder is not
  frozen as a whole.
- **A domain in slices**: a large domain (`content-manager`) moves a few files per PR. Its
  remaining legacy specs keep running in `tests/e2e`, and the domain stays in `DOMAIN_WEIGHTS`
  until its last file moves. The folder layout is the same on both sides, so each slice deletes
  its own legacy files and `tests/e2e/shard-weights.json` entries.
- **Moved, not rewritten**: a migrated test keeps its name, tags, intent and assertions. Only
  what this suite does differently changes: setup (`role` instead of UI logins, `seedPlan` /
  `seed` instead of DTS imports and `sharedSetup`), selectors (into Page Objects) and forbidden
  waits. Each test is independent: it seeds what it needs and never relies on another test.

- **Same place, new suffix**: `tests/e2e/tests/<domain>/<path>/<name>.spec.ts` becomes
  `tests/<domain>/<path>/<name>.ui-test.ts` (`rbac/scenarios/create-new-role.scenario.ui-test.ts`).
- **Check the data the test relies on, not only its steps.** The legacy DTS packets (`with-admin`)
  are not the app's defaults: there, the built-in Author role can publish articles; in this app it
  can't. When a test relies on such a difference, seed the state it needs (a role with its own
  `permissions`, a user, entries) instead of changing a built-in role or user the other files log
  in with. Walk the flow in the browser first, as the role and the data the test will have.
- **The app is a plain create-strapi-app** (Users & Permissions, plus the plugins of
  `@strapi/strapi`): no Documentation plugin, unlike the legacy test app. A step that needs a
  plugin the app doesn't have is dropped and listed in the inventory with that reason.
- **Editions**: a legacy test that runs in both editions and must keep running in EE runs gets
  `@smoke` (EE runs replay `@ee` and `@smoke` only). `describeOnCondition(edition === 'EE')`
  becomes `@ee` plus `test.use({ requires: { ee: [...] } })` with the license features it shows.
- **Logins as another user**: a second context as a built-in role uses
  `browser.newContext({ storageState: storageStates.author })`; a seeded user logs in with
  `logIn` (see [Roles](#roles)). A logout and a login form in the middle of a legacy test become
  that second context, unless the login itself is what the test checks.
- **Names the test creates**: each `--repeat-each` run of a file starts on the snapshot, so a
  fixed name the file creates once is fine. A user, role or end user the file creates more than
  once needs `unique(label)` (legacy tests used `Date.now()` because nothing reset end users).

Checklist for each migration PR:

1. **Inventory**: list every legacy test of the migrated files, and say where each one went
   (file and test name) or why it was dropped.
2. **Delete the legacy files** in the same PR, with their entries in
   `tests/e2e/shard-weights.json` and any legacy helper only they used. When the whole domain
   goes, also remove it from `DOMAIN_WEIGHTS` in `tests/scripts/run-tests.js` and from examples
   that name it. The legacy runner lists its domains from the folders of `tests/e2e/tests`, so
   no list needs editing; check it still starts (`yarn test:e2e --domains admin -- --list`).
3. **Runtime**: give the runtime of the migrated tests next to the legacy baseline (a local run
   of the legacy specs, or their `tests/e2e/shard-weights.json` CI weights). Run the legacy
   suite with its own `HOME` (`HOME=$PWD/.e2e-home`, keeping `PLAYWRIGHT_BROWSERS_PATH`):
   its setup runs `yalc push`, which updates the legacy test apps of every other checkout on the
   machine.
4. **Check that each migrated test can fail**: break the step it checks (skip the save, the
   permission change) and see it fail on the assertion it exists for.

## The schema and the base seed

[`setup/schema.ts`](./setup/schema.ts) holds the content types and components of the ui app,
written by global setup before any server starts, so the database snapshot and the default
Editor and Author roles include them. They are those of the legacy test app
(`tests/app-template`) that the CE domains use (search, admin, i18n, content-manager,
media-library), with the same names, attributes and options (i18n localization, draft and
publish), in [`setup/schema/content-types.ts`](./setup/schema/content-types.ts) and
[`setup/schema/components.ts`](./setup/schema/components.ts):

| Content type      | Kind       | Draft and publish | Localized |
| ----------------- | ---------- | ----------------- | --------- |
| `article`         | collection | yes               | yes       |
| `author`          | collection | yes               | no        |
| `cat`, `dog`      | collection | yes               | no        |
| `category`        | collection | no                | yes       |
| `complex`         | collection | no                | yes       |
| `country`         | collection | no                | yes       |
| `homepage`        | single     | yes               | yes       |
| `match`           | collection | yes               | no        |
| `product`         | collection | yes               | yes       |
| `relation-lab`    | collection | yes               | no        |
| `relation-target` | collection | yes               | no        |
| `shop`            | single     | yes               | yes       |
| `team`            | collection | yes               | yes       |
| `unique`          | collection | yes               | yes       |
| `upcoming-match`  | single     | yes               | no        |

Components: `component-category.component`, `component-category.component-two`, `match.player`,
`meta.seo`, `page-blocks.content-and-image`, `page-blocks.hero-image`,
`page-blocks.product-carousel`, `product.variations`, `unique.all`, `unique.top-level`.

One component and one attribute the legacy app didn't have, built in the Content-Type Builder by
the legacy conditional-fields spec: `navigation.link` (two required text fields, each shown for one
value of its `target` enumeration), in
[`setup/schema/conditional-fields.ts`](./setup/schema/conditional-fields.ts), and the repeatable
`links` of `article`, in [`setup/schema/content-types.ts`](./setup/schema/content-types.ts).

Left out: `condition` and the `single-type-*` types, which no CE spec uses. A migrated spec
finds what it had in the legacy app. Add a content type, component or attribute only when a
migrated spec needs one the legacy app didn't have, such as one it built in the Content-Type
Builder.

**The base seed** ([`fixtures/base-seed.ts`](./fixtures/base-seed.ts), `BASE_SEED` from the
fixtures) rebuilds the entries of the legacy `with-admin` data that the specs rely on:

- locales `fr`, `de` and `es` (`en` is the default locale of the app);
- the 9 media files, from [`fixtures/media`](./fixtures/media) (`ted_lasso_profile.jpeg`…);
- 3 authors with their profile pictures, 4 articles (2 `en`, 2 `fr`, each its own document as in
  `with-admin`) with their authors, 3 products (the first with its image, SEO and variations),
  the `en` shop with its dynamic zone (also `BASE_SHOP`, for a plan that seeds it with other
  data), and the upcoming match. Every entry is a draft.

A file opts in with its `seedPlan`; the others start from an empty database. It costs about 2 s
per seed (9 uploads), so once per file with `file` scope, once per test with `test` scope:

```ts
import { BASE_SEED, test } from '../../fixtures';

test.use({ seedPlan: BASE_SEED });
// Or with data of its own on top, in the same seed:
test.use({ seedPlan: { ...BASE_SEED, adminRoles: [{ name: 'Reviewer' }] } });

test('opens an article', async ({ page, seeded }) => {
  // Each entry and media file of the base seed has a `ref`.
  const article = seeded.entries.find(({ ref }) => ref === 'article-west-ham');
  // ...
});
```

The base seed doesn't rebuild the admin users, roles and API tokens of `with-admin` (the app has
its own, see [Roles](#roles)), its releases and review workflows (EE), its media folders, or its
Content Manager view configuration (the app uses the default layouts). A spec that relies on one
of these seeds it: the review-workflows specs assign the `Default` workflow to articles with
`reviewWorkflows: [{ name: 'Default', contentTypes: ['api::article.article'] }]`.

## The app

Global setup prepares one app, `test-apps/next/ui`, and builds its admin panel. The next runs
reuse both when nothing that shapes them changed (`prepareApp` in `@strapi/tests-shared`), which
saves about 10 s per run and keeps every file of the app as it was:

- The app is regenerated when the Strapi version, the generation code
  (`tests-next/shared/src/app/generate*` and `config.ts`, the test plugin entry) or
  create-strapi-app (`dist`, `templates`) changed.
- The admin panel is rebuilt with the app, when `build/` is missing, when a `STRAPI_*` env var of
  the run changed, or when a package under `packages/` was built again (`yarn build`,
  `yarn watch`).
- `TESTS_REGENERATE=true` deletes the app and starts from a new one. Deleting
  `test-apps/next/ui` does the same.

Global setup prints what it did, for example `ui app reused, admin reused in 0.2 s`. CI always
starts from a fresh checkout, so it always generates and builds.

No server runs on `test-apps/next/ui` itself: each worker copies it to `test-apps/next/ui-<n>`
(`cloneApp`, `n` the worker's `parallelIndex`), without its database and uploads, and runs the
copy. A copy is kept between runs until the template changes (it is regenerated, its admin is
rebuilt, or its `package.json`, `src` or `config` change), so a rerun doesn't rewrite its `.env`
(see [VS Code](#vs-code)). `TESTS_REGENERATE=true` recopies them too. A file with an
`appVariant` runs on a copy of the variant's app instead (see
[Tests that need another app](#tests-that-need-another-app)).

The app has the preview config of the legacy test app: preview on, with a URL
(`https://strapi.io/preview/<uid>/<documentId>/<locale>/<status>`) for every content type but
`product`. Config scaffolded with `scaffoldConfig` is JSON and can't hold the handler function, so
global setup copies the server script [`setup/server/preview.js`](./setup/server/preview.js),
which sets `admin.preview` in the register phase.

## VS Code

Install the Playwright Test extension (`ms-playwright.playwright`) and open the repo root. The
extension finds `tests-next/ui/playwright.config.ts`; select it in the Testing view if it lists
other configs. Set env vars such as `TESTS_WEBKIT` with the `playwright.env` setting.

- **Projects**: the extension shows its Projects section only when the config has two projects
  or more. Locally the config has `chromium` only, so the section is hidden. Set
  `"playwright.env": { "TESTS_WEBKIT": "true" }` to see and pick `chromium` and `webkit`.
- **Runs that end with no result**: the extension restarts its test server when a file named
  `*.env*` changes anywhere in the workspace, which drops the run in progress (grey icon, "The
  test case did not report any output"). Generating the app writes its `.env`, so the first run
  on a new app (first run, `TESTS_REGENERATE=true`, or a change that regenerates it) can end that
  way. Run it again: the app is then reused and its `.env` stays as it is. To avoid it, add this
  to your `.vscode/settings.json`:

  ```json
  { "files.watcherExclude": { "**/test-apps/**": true } }
  ```

## Projects

| Project    | Browser                        | Server mode | Runs                                     |
| ---------- | ------------------------------ | ----------- | ---------------------------------------- |
| `chromium` | Desktop Chrome                 | `develop`   | always                                   |
| `webkit`   | Desktop Safari, scale factor 1 | `develop`   | in CI (`CI` set), or `TESTS_WEBKIT=true` |

```bash
TESTS_WEBKIT=true yarn test                       # both projects
TESTS_WEBKIT=true yarn test --project=webkit      # WebKit only
```

Without `TESTS_WEBKIT=true` or `CI`, `--project=webkit` fails with `Project(s) "webkit" not
found`.

The server mode (`serverMode`) is a project option, read by the worker fixture in
[`fixtures/app.ts`](./fixtures/app.ts). A project for another mode only adds an entry to
`projects`, with no change to the fixtures. Only `develop` exists today.

CI runs each project in several `tests-next ui` jobs, one per shard (`--project=<name>
--shard=<i>/<total>`, see [Workers and shards](#workers-and-shards)).

## Workers and shards

Each worker runs its own copy of the app (see [The app](#the-app)) on its own port and SQLite
database, so spec files run in parallel. The tests of a file run in order in one worker: the
`file` reset scope needs it (`fullyParallel` stays off). The config runs half the CPU cores
(Playwright's default), capped to 20, the ports of the ui range (`SUITE_PORT_RANGE` in
`@strapi/tests-shared`). Pick another count with `--workers`, up to 20.

```bash
yarn test --workers=4
yarn test --shard=1/2   # the first half of the files; --shard=2/2 runs the rest
```

In CI, CE WebKit runs in 6 shards, CE Chromium in 4 and the EE legs in 2. Chromium jobs use the
default worker count, and WebKit jobs run one worker: on a CI runner, two WebKit workers and their
servers slow each other down until long tests run out of time. One worker makes WebKit slower,
hence its extra shards. Playwright splits by test count, not duration, so a shard with the long
relation specs takes longer than the others.

`--shard` splits by file: `1/2` and `2/2` together run every file once. Since a file can land in
any worker, after any other file, a spec never relies on what another file did.

## Roles

A test starts logged in as a role, with no login form. Pick it with the `role` option of
[`fixtures/app.ts`](./fixtures/app.ts), exported by the [entry](#writing-a-test):

```ts
import { test } from '../../fixtures';

test.use({ role: 'editor' }); // 'admin' (default, Super Admin), 'editor', 'author', or null
```

| `role`   | Admin user (`CREDENTIALS` in [`fixtures/auth.ts`](./fixtures/auth.ts)) | Strapi role |
| -------- | ---------------------------------------------------------------------- | ----------- |
| `admin`  | `admin@tests.strapi.io`                                                | Super Admin |
| `editor` | `editor@tests.strapi.io`                                               | Editor      |
| `author` | `author@tests.strapi.io`                                               | Author      |
| `null`   | none: the page starts logged out                                       |             |

Once per worker, before the database snapshot, the `server` fixture creates the three users and
logs each one in through `POST /admin/login`. It saves one storage state per role (refresh
cookie, the access token in localStorage, and the guided tour turned off, `GUIDED_TOUR_OFF`) under
`test-results/.auth/<project>-<port>/<role>.json`. The users and their sessions are in the
snapshot, so every reset keeps them. A test that logs out or logs in again only changes the
database until the next reset.

Only the tests of the login itself drive the login form (`role: null`):
[`tests/auth/login.ui-test.ts`](./tests/auth/login.ui-test.ts) (suite self-test) and the admin
login, sign-up and session specs in [`tests/admin`](./tests/admin). Use the `baseURL` (the
worker's server) for navigation: `page.goto('/admin')`. A test whose subject is a logout and a
new login (`content-manager/listview.ui-test.ts`, the saved sorting) uses `LoginPage` too.

### Another user in the same test

A test that acts as two users (the Super Admin changes a role, then its user checks what it can
do) opens a second browser context. Contexts from the `browser` fixture get the project's
options, `baseURL` included.

```ts
import { accessToken, logIn, test } from '../../fixtures';

// A built-in role: its saved storage state.
test('as the author too', async ({ browser, storageStates }) => {
  const context = await browser.newContext({ storageState: storageStates.author });
  // ...
  await context.close();
});

// A custom role: seed the role and a user, then log the user in through the API.
test('as a seeded user', async ({ browser, server, seed, unique }) => {
  const credentials = { email: `${unique('publisher')}@tests.strapi.io`, password: 'Testing123!' };
  await seed({
    adminRoles: [
      {
        name: 'Publisher',
        code: 'publisher',
        permissions: [
          { action: 'plugin::content-manager.explorer.publish', subject: 'api::article.article' },
        ],
      },
    ],
    adminUsers: [{ ...credentials, firstname: 'A', lastname: 'Publisher', roles: ['publisher'] }],
  });
  const { storageState, token } = await logIn(server, credentials);
  const context = await browser.newContext({ storageState });
  // `token`: the user's bearer token for admin API calls.
  await context.close();
});
```

- **`logIn(server, { email, password })`** ([`fixtures/auth.ts`](./fixtures/auth.ts)) is the
  login the role users get, for any admin user: `POST /admin/login`, then a storage state with the
  access token and the guided tour off, and the token itself.
- **`accessToken(storageStates.admin)`**: the bearer token saved in a role's storage state, for
  admin API calls without another login.
- **Rate limit**: `admin::rateLimit` allows 5 login attempts per email and IP in 5 minutes. Each
  `logIn` is one, so give a seeded user a `unique` email.

## Environment variables

| Variable                           | Default | Effect                                                                                                                                      |
| ---------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `TESTS_WEBKIT`                     | unset   | `true` adds the `webkit` project locally                                                                                                    |
| `CI`                               | unset   | Adds the `webkit` project, forbids `test.only`, JUnit and HTML                                                                              |
| `STRAPI_TEST_EDITION`              | `ce`    | `ee` runs the `@ee` and `@smoke` tests only                                                                                                 |
| `STRAPI_LICENSE`                   | unset   | The license of `ee` runs, required there; dropped in `ce` runs                                                                              |
| `STRAPI_DISABLE_LICENSE_PING`      | unset   | `true` checks a gold license offline, as CI's EE jobs do (see [License](#license))                                                          |
| `TESTS_PORT_BASE`                  | `8600`  | First port of the suites; the ui suite uses the first range                                                                                 |
| `TESTS_REGENERATE`                 | unset   | `true` regenerates the app and rebuilds its admin panel                                                                                     |
| `PIWI_DASHBOARD_URL`               | unset   | Adds the Piwi reporter (flaky tracking), see below                                                                                          |
| `PIWI_FIXTURES`                    | unset   | `true`, with the reporter: Piwi capture (slows each test)                                                                                   |
| `STRAPI_ENTERPRISE_PLUGINS_PATH`   | unset   | Enables the plugins installed there in the app ([Enterprise plugins](../../docs/docs/contributing/03-testing/e2e/03-enterprise-plugins.md)) |
| `PLAYWRIGHT_TRACE_SNAPSHOTS`       | unset   | `false` records traces without DOM and network snapshots                                                                                    |
| `TESTS_REQUIRE_ENTERPRISE_PLUGINS` | unset   | `true` fails the run without the plugins path or when no Enterprise plugins test ran                                                        |

### License

An `ee` run needs `STRAPI_LICENSE`. Strapi reads the license features in one of two ways:

- **Online** (the default): Strapi asks the license registry, and its list of features wins.
- **Offline**, with `STRAPI_DISABLE_LICENSE_PING=true` and a gold license: Strapi doesn't call the
  registry. A license with no `features` list gets the gold defaults (`DEFAULT_FEATURES.gold` in
  `packages/core/core/src/ee/license.ts`), which include `cms-advanced-preview` but not
  `cms-byok-ai`. An expired license is rejected offline, and the run fails as CE.

The `ee` legs of the `tests-next ui` CI job check the license offline, like the legacy e2e and API
jobs. Run with `STRAPI_DISABLE_LICENSE_PING=true` to get the same features locally. The
`e2e_enterprise_plugins` job checks it online, because BYOK needs `cms-byok-ai`.

CI passes `PIWI_DASHBOARD_URL`, `PIWI_API_KEY` and `PIWI_RUN_LABEL`
(`<run id>-<attempt>-tests-next-<edition>-<project>`) to each `tests-next ui` job, so its flaky
tests show up on the Piwi dashboard next to the legacy suite's. Without the secrets (fork PRs)
the reporter stays off.
