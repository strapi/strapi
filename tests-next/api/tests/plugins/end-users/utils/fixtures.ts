import {
  runInServer,
  scaffoldComponent,
  scaffoldContentType,
  type App,
  type Server,
} from '@strapi/tests-shared';

import { USER_UID } from './constants';
import { FIXTURES_SCRIPT } from './end-users-fixtures';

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
 * relation to the tags. `noteAttributes` adds attributes to the note (a suite that links a note to a
 * type of its own).
 */
export const scaffoldFixtureTypes = (
  app: App,
  { noteAttributes = {} }: { noteAttributes?: Record<string, Record<string, unknown>> } = {}
) => {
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
      ...noteAttributes,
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

export interface SeedNotesOptions {
  /** The `documentId`s of the users who own the notes */
  users: string[];
  /** How many folders */
  folders: number;
  /** How many notes */
  notes: number;
  /** The same seed and the same users give the same titles, owners, folders and flags */
  seed: number;
}

export interface SeededFolder {
  documentId: string;
  name: string;
}

export interface SeededNote {
  documentId: string;
  title: string;
  body: string;
  secret: string;
  shared: boolean;
  /** The owner's `documentId` */
  owner: string;
  /** The folder's `documentId` */
  folder: string;
}

export interface SeedResult {
  folders: SeededFolder[];
  notes: SeededNote[];
}

/**
 * Creates folders and notes in the server (`scaffoldEndUsersFixtures` first), in one transaction:
 * each note is owned by one of `users` and put in one of the folders, both picked by a generator
 * seeded with `seed`. Titles are `<word> <n>`, so they are unique and a `$startsWith` on a word
 * matches notes of several owners. Nothing is emptied first.
 */
export const seedNotes = (server: Server, options: SeedNotesOptions) =>
  runInServer<SeedResult>(server, FIXTURES_SCRIPT, 'seedNotes', options);
