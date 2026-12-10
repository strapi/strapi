import { scaffoldComponent, scaffoldContentType, type App } from '@strapi/tests-shared';

import { USER_UID } from './constants';

export const NOTE_UID = 'api::note.note';
export const FOLDER_UID = 'api::folder.folder';
export const ARTICLE_UID = 'api::article.article';
export const TAG_UID = 'api::tag.tag';
export const ORGANIZATION_UID = 'api::organization.organization';
export const SEO_COMPONENT_UID = 'shared.seo';

/**
 * The project types the permission suites use, written before boot: `shared.seo`; a tag with draft
 * and publish; an organization; a folder, whose `notes` is the other side of a note's `folder`; a
 * note, whose `owner` is a one-way relation to the end user (what `is-owner` reads); an article with
 * draft and publish, whose `author` is a one-way relation to the end user and `tags` a one-way
 * relation to the tags.
 */
export const scaffoldFixtureTypes = (app: App) => {
  scaffoldComponent(app, {
    uid: SEO_COMPONENT_UID,
    displayName: 'seo',
    attributes: { metaTitle: { type: 'string' }, metaDescription: { type: 'text' } },
  });
  scaffoldContentType(app, {
    singularName: 'tag',
    displayName: 'Tag',
    draftAndPublish: true,
    attributes: { name: { type: 'string' } },
  });
  scaffoldContentType(app, {
    singularName: 'organization',
    displayName: 'Organization',
    attributes: { name: { type: 'string' } },
  });
  scaffoldContentType(app, {
    singularName: 'folder',
    displayName: 'Folder',
    attributes: {
      name: { type: 'string' },
      notes: { type: 'relation', relation: 'oneToMany', target: NOTE_UID, mappedBy: 'folder' },
    },
  });

  scaffoldContentType(app, {
    singularName: 'note',
    displayName: 'Note',
    attributes: {
      title: { type: 'string', required: true },
      body: { type: 'text' },
      secret: { type: 'string' },
      shared: { type: 'boolean', default: false },
      owner: { type: 'relation', relation: 'oneToOne', target: USER_UID },
      folder: { type: 'relation', relation: 'manyToOne', target: FOLDER_UID, inversedBy: 'notes' },
    },
  });
  scaffoldContentType(app, {
    singularName: 'article',
    displayName: 'Article',
    draftAndPublish: true,
    attributes: {
      title: { type: 'string', required: true },
      body: { type: 'text' },
      internalNotes: { type: 'text' },
      seo: { type: 'component', repeatable: false, component: SEO_COMPONENT_UID },
      author: { type: 'relation', relation: 'oneToOne', target: USER_UID },
      tags: { type: 'relation', relation: 'oneToMany', target: TAG_UID },
      organization: { type: 'relation', relation: 'oneToOne', target: ORGANIZATION_UID },
    },
  });
};
