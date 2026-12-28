import { ARTICLE_UID, AUTHOR_UID, CATEGORY_UID, type Resources } from '../utils';
import * as fixtures from './fixtures';
import * as schemas from './schemas';

/** The shared resources: 4 content types, 5 components, 3 more locales and their fixtures. */
const resources: Resources = {
  contentTypes: [schemas.category, schemas.article, schemas.author, schemas.mixedContent],
  components: [
    schemas.comp,
    schemas.dzComp,
    schemas.dzOtherComp,
    schemas.compoUniqueAll,
    schemas.compoUniqueTopLevel,
  ],
  locales: [
    { name: 'nl', code: 'nl' }, // Dutch
    { name: 'it', code: 'it' }, // Italian
    { name: 'es', code: 'es' }, // Spanish
  ],
  fixtures: [
    { model: 'category', uid: CATEGORY_UID, entries: fixtures.category },
    { model: 'article', uid: ARTICLE_UID, entries: fixtures.article },
    { model: 'author', uid: AUTHOR_UID, entries: fixtures.author },
    { model: 'mixed-content', uid: 'api::mixed-content.mixed-content', entries: [] },
  ],
};

export default resources;
