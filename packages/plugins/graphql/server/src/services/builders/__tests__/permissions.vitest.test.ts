import { describe, expect, it, vi } from 'vitest';

import {
  createWriteGuard,
  getOutputScope,
  isSubjectAware,
  recordWriteScope,
  requestedStatus,
  statusArg,
  stringArg,
} from '../permissions';

const note = { uid: 'api::note.note', modelType: 'contentType', kind: 'collectionType' } as any;
const article = {
  uid: 'api::article.article',
  modelType: 'contentType',
  kind: 'collectionType',
  options: { draftAndPublish: true },
} as any;

const makeStrapi = (overrides: Record<string, unknown> = {}) =>
  ({
    contentAPI: {
      permissions: {
        isSubjectAware: vi.fn(() => true),
        checker: { filtersFor: vi.fn(() => ({})) },
        publishIfAllowed: vi.fn(async () => false),
      },
      sanitize: { output: vi.fn(async (data) => data) },
    },
    localization: {
      isLocalizedContentType: vi.fn(() => false),
      getDefaultLocale: vi.fn(async () => 'en'),
    },
    documents: vi.fn(() => ({ count: vi.fn(async () => 0), findOne: vi.fn(async () => null) })),
    ...overrides,
  }) as any;

describe('stringArg and statusArg', () => {
  it('read null, an empty string and anything but a string as no value', () => {
    expect(stringArg(null)).toBeUndefined();
    expect(stringArg('')).toBeUndefined();
    expect(stringArg(3)).toBeUndefined();
    expect(stringArg('fr')).toBe('fr');
    expect(stringArg('*')).toBe('*');
  });

  it('keep draft and published only', () => {
    expect(statusArg('draft')).toBe('draft');
    expect(statusArg('published')).toBe('published');
    expect(statusArg(null)).toBeUndefined();
    expect(statusArg('DRAFT')).toBeUndefined();
  });
});

describe('isSubjectAware', () => {
  it('asks the permission utilities about the context auth', () => {
    const strapi = makeStrapi();
    const auth = { ability: {} };

    expect(isSubjectAware(strapi, { state: { auth } })).toBe(true);
    expect(strapi.contentAPI.permissions.isSubjectAware).toHaveBeenCalledWith(auth);
    expect(isSubjectAware(strapi, undefined)).toBe(true);
    expect(strapi.contentAPI.permissions.isSubjectAware).toHaveBeenLastCalledWith(undefined);
  });
});

describe('getOutputScope', () => {
  it('keeps a draft or published status and a locale as asked', async () => {
    const strapi = makeStrapi();

    expect(await getOutputScope(strapi, note, { status: 'draft', locale: 'fr' })).toEqual({
      status: 'draft',
      locale: 'fr',
    });
    expect(await getOutputScope(strapi, note, { status: 'DRAFT', locale: null })).toEqual({});
  });

  it('reads a localized type with no locale in the default locale', async () => {
    const strapi = makeStrapi();
    strapi.localization.isLocalizedContentType.mockReturnValue(true);

    expect(await getOutputScope(strapi, note, { status: 'published' })).toEqual({
      status: 'published',
      locale: 'en',
    });
    expect(await getOutputScope(strapi, note, { locale: '*' })).toEqual({ locale: '*' });
  });
});

describe('recordWriteScope', () => {
  it('remembers a draft & publish entity by its version, under the response key of the root field', () => {
    const context: any = {};

    recordWriteScope(context, { path: { key: 'created' } }, article, { publishedAt: null });
    recordWriteScope(context, { path: { key: 'other' } }, article, { publishedAt: '2026-01-01' });

    expect(context.writeScopeByPath.get('created')).toEqual({ status: 'draft' });
    expect(context.writeScopeByPath.get('other')).toEqual({ status: 'published' });
  });

  it('reads a type without draft & publish as published, and records nothing without a key', () => {
    const context: any = {};

    recordWriteScope(context, { path: { key: 'k' } }, note, { publishedAt: null });
    recordWriteScope(context, undefined, note, {});

    expect(context.writeScopeByPath.get('k')).toEqual({ status: 'published' });
    expect(context.writeScopeByPath.size).toBe(1);
  });
});

describe('requestedStatus', () => {
  const node = (value: { kind: string; name?: { value: string } }) => ({
    arguments: [{ name: { value: 'status' }, value }],
  });
  const literal = { kind: 'EnumValue', value: 'PUBLISHED' };
  const variable = (name: string) => ({ kind: 'Variable', name: { value: name } });

  it('is the draft a client asked for, which is never the schema default', () => {
    expect(requestedStatus('draft', { fieldNodes: [node({ kind: 'EnumValue' })] })).toBe('draft');
    expect(requestedStatus('draft', undefined)).toBe('draft');
  });

  it('is none for a value that is not a status, null included', () => {
    expect(requestedStatus(null, { fieldNodes: [node(literal)] })).toBeUndefined();
    expect(requestedStatus('DRAFT', { fieldNodes: [node(literal)] })).toBeUndefined();
    expect(requestedStatus(undefined, { fieldNodes: [node(literal)] })).toBeUndefined();
  });

  it('is published when the client wrote the argument as a literal', () => {
    expect(requestedStatus('published', { fieldNodes: [node(literal)] })).toBe('published');
  });

  it('is none when the client left the argument out and the schema default filled it in', () => {
    expect(requestedStatus('published', { fieldNodes: [{ arguments: [] }] })).toBeUndefined();
    expect(requestedStatus('published', { fieldNodes: [{}] })).toBeUndefined();
    expect(requestedStatus('published', { fieldNodes: [] })).toBeUndefined();
    expect(requestedStatus('published', undefined)).toBeUndefined();
  });

  it('is published for a variable the request gave a value, and none for one it left out', () => {
    const fieldNodes = [node(variable('s'))];

    expect(requestedStatus('published', { fieldNodes, variableValues: { s: 'published' } })).toBe(
      'published'
    );
    expect(requestedStatus('published', { fieldNodes, variableValues: {} })).toBeUndefined();
    expect(requestedStatus('published', { fieldNodes })).toBeUndefined();
  });

  it('reads every occurrence of the field: one that sent the argument is enough', () => {
    const fieldNodes = [{ arguments: [] }, node(literal)];

    expect(requestedStatus('published', { fieldNodes })).toBe('published');
  });

  it('ignores the other arguments', () => {
    const other = { arguments: [{ name: { value: 'locale' }, value: { kind: 'StringValue' } }] };

    expect(requestedStatus('published', { fieldNodes: [other] })).toBeUndefined();
  });
});

describe('createWriteGuard', () => {
  it('writes through permissions.write for the type, with the options it is given', async () => {
    const strapi = makeStrapi();
    strapi.contentAPI.permissions.write = vi.fn(async () => ({ documentId: 'd1' }));
    const options = { action: 'update' as const, documentId: 'd1', status: 'draft' as const };

    await expect(createWriteGuard(strapi, article).write({ id: 1 }, options)).resolves.toEqual({
      documentId: 'd1',
    });
    expect(strapi.contentAPI.permissions.write).toHaveBeenCalledWith(
      { id: 1 },
      'api::article.article',
      options
    );
  });
});
