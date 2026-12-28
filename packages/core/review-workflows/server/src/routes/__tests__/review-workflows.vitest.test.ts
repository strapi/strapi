import { describe, expect, test } from 'vitest';

import routes from '../review-workflows';

describe('review workflow routes', () => {
  test('content-manager entry routes use explicit collection-types and single-types paths', () => {
    const entryRoutes = routes.routes.filter((route) =>
      String(route.path).startsWith('/content-manager/')
    );

    expect(entryRoutes.map((route) => `${route.method} ${route.path}`)).toEqual([
      'PUT /content-manager/collection-types/:model_uid/:id/stage',
      'PUT /content-manager/single-types/:model_uid/:id/stage',
      'GET /content-manager/collection-types/:model_uid/:id/stages',
      'GET /content-manager/single-types/:model_uid/:id/stages',
      'PUT /content-manager/collection-types/:model_uid/:id/assignee',
      'PUT /content-manager/single-types/:model_uid/:id/assignee',
    ]);
  });
});
