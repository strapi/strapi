import type { APIRequestContext, Page } from '@playwright/test';

import { accessToken, expect, type SeedFixtures, type SeedResult } from '../../fixtures';

/**
 * Releases built through the admin API, for the tests whose subject isn't the UI that builds
 * them. The seed plan has no releases, so this stands in for the releases of the legacy
 * `with-admin` data (`seedWithAdminReleases`) and for the legacy `release-api.ts` helper.
 */

const MATCH_UID = 'api::match.match';

/** The pending release of `with-admin`: two articles and two authors, publish and unpublish. */
export const PENDING_RELEASE = 'Trent Crimm: The Independent';
/** The released release of `with-admin`: released, and the least recently updated release. */
export const RELEASED_RELEASE = 'Nate: A wonder kid';

type ReleaseCondition = 'allow_partial' | 'all_or_nothing';

interface ReleaseAction {
  contentType: string;
  entryDocumentId: string;
  locale?: string;
  type: 'publish' | 'unpublish';
}

/**
 * A draft match. `opponent` is required to publish, so a match without one is skipped by a run.
 */
export type MatchData = {
  kit_man: string;
  opponent?: string;
};

interface ReleaseOfMatches {
  name: string;
  releaseCondition: ReleaseCondition;
  matches: MatchData[];
  /** Both or neither: a scheduled release needs its timezone. Set once its actions are added. */
  schedule?: { scheduledAt: Date; timezone: string };
}

/** The admin API as the Super Admin: the page's request context and the admin's saved token. */
export interface AdminApi {
  request: APIRequestContext;
  token: string;
}

export const adminApi = (page: Page, storageStates: { admin: string }): AdminApi => ({
  request: page.request,
  token: accessToken(storageStates.admin),
});

/** Calls the admin API, expecting success, and returns the response's `data`. */
const adminRequest = async (
  { request, token }: AdminApi,
  method: 'get' | 'post' | 'put',
  url: string,
  data?: object
) => {
  const res = await request[method](url, {
    headers: { Authorization: `Bearer ${token}` },
    data,
  });
  expect(res.ok(), `${method.toUpperCase()} ${url}: ${await res.text()}`).toBeTruthy();
  return (await res.json()).data;
};

/** Creates an unscheduled release with these actions, and returns its id. */
export const createRelease = async (
  api: AdminApi,
  name: string,
  releaseCondition: ReleaseCondition,
  actions: ReleaseAction[] = []
): Promise<number> => {
  const release = await adminRequest(api, 'post', '/content-releases', {
    name,
    scheduledAt: null,
    timezone: null,
    releaseCondition,
  });
  for (const action of actions) {
    await adminRequest(api, 'post', `/content-releases/${release.id}/actions`, action);
  }
  return release.id;
};

/** Schedules a release, keeping its name and release mode. */
const scheduleRelease = async (
  api: AdminApi,
  releaseId: number,
  { name, releaseCondition }: { name: string; releaseCondition: ReleaseCondition },
  { scheduledAt, timezone }: { scheduledAt: Date; timezone: string }
) => {
  await adminRequest(api, 'put', `/content-releases/${releaseId}`, {
    name,
    scheduledAt: scheduledAt.toISOString(),
    timezone,
    releaseCondition,
  });
};

/** Runs a release now, as its Publish button does. Resolves to when it ran. */
export const publishRelease = async (api: AdminApi, releaseId: number): Promise<Date> => {
  const release = await adminRequest(api, 'post', `/content-releases/${releaseId}/publish`);
  return new Date(release.releasedAt);
};

/**
 * Seeds draft matches, then creates a release with a publish action for each: the UI can't create
 * an entry the release can't publish without filling the whole form.
 */
export const createReleaseOfMatches = async (
  api: AdminApi,
  seed: SeedFixtures['seed'],
  { name, releaseCondition, matches, schedule }: ReleaseOfMatches
): Promise<number> => {
  const { entries } =
    matches.length > 0
      ? await seed({ entries: matches.map((data) => ({ uid: MATCH_UID, data })) })
      : { entries: [] };

  const releaseId = await createRelease(
    api,
    name,
    releaseCondition,
    entries.map(({ documentId }) => ({
      contentType: MATCH_UID,
      entryDocumentId: documentId,
      type: 'publish' as const,
    }))
  );

  // Scheduled last, once it holds its entries, as a user would
  if (schedule) {
    await scheduleRelease(api, releaseId, { name, releaseCondition }, schedule);
  }

  return releaseId;
};

/**
 * The releases of the legacy `with-admin` data, on top of the base seed's entries: the released
 * release first (the least recently updated), then the pending one. Returns the pending one's id.
 */
export const seedWithAdminReleases = async (api: AdminApi, seeded: SeedResult): Promise<number> => {
  const documentId = (ref: string) => {
    const entry = seeded.entries.find((e) => e.ref === ref);
    if (!entry) {
      throw new Error(`No seeded entry "${ref}"`);
    }
    return entry.documentId;
  };

  const releasedId = await createRelease(api, RELEASED_RELEASE, 'all_or_nothing');
  await publishRelease(api, releasedId);

  return createRelease(api, PENDING_RELEASE, 'all_or_nothing', [
    {
      contentType: 'api::article.article',
      entryDocumentId: documentId('article-west-ham'),
      locale: 'en',
      type: 'unpublish',
    },
    {
      contentType: 'api::article.article',
      entryDocumentId: documentId('article-west-ham-fr'),
      locale: 'fr',
      type: 'publish',
    },
    {
      contentType: 'api::author.author',
      entryDocumentId: documentId('coach-beard'),
      type: 'unpublish',
    },
    {
      contentType: 'api::author.author',
      entryDocumentId: documentId('ted-lasso'),
      type: 'unpublish',
    },
  ]);
};
