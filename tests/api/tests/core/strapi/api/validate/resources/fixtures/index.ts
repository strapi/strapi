import type { UID } from '@strapi/types';

import type { Fixture } from '../../../../utils/fixtures';
import { article } from './article';
import { document } from './document';
import { relation } from './relation';

type Entries = Array<Record<string, unknown>>;

/** The entries of a content type, or a function of the fixtures created before them. */
export type FixtureEntries = Entries | ((fixtures: Record<string, Fixture[]>) => Entries);

export const fixtures: { 'content-types': Record<UID.ContentType, FixtureEntries> } = {
  'content-types': {
    'api::relation.relation': relation,
    'api::document.document': document,
    'api::article.article': article,
  },
};
