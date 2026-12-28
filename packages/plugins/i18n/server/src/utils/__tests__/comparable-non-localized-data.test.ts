import { toComparableNonLocalizedData } from '../comparable-non-localized-data';

const models: Record<string, any> = {
  'default.link': {
    attributes: {
      label: { type: 'string' },
      page: { type: 'relation', relation: 'oneToOne', target: 'api::page.page' },
      pages: { type: 'relation', relation: 'oneToMany', target: 'api::page.page' },
      morph: { type: 'relation', relation: 'morphToMany' },
      nested: { type: 'component', component: 'default.link', repeatable: true },
    },
  },
};

const page = {
  attributes: {
    title: { type: 'string' },
    link: { type: 'component', component: 'default.link', repeatable: false },
    blocks: { type: 'dynamiczone', components: ['default.link'] },
  },
} as any;

const getModel = (uid: string) => models[uid];

const target = (id: number, documentId: string, locale = 'en') => ({
  id,
  documentId,
  locale,
  updatedAt: `2026-01-0${id}`,
});

describe('toComparableNonLocalizedData', () => {
  it('reduces relations in components, nested components and dynamic zones to their document and locale', () => {
    const data = {
      title: 'Home',
      link: {
        label: 'self',
        page: target(1, 'home'),
        pages: [target(2, 'other', 'fr')],
        nested: [{ label: 'nested', page: target(3, 'home') }],
      },
      blocks: [{ __component: 'default.link', label: 'dz', page: target(4, 'home') }],
    };

    expect(toComparableNonLocalizedData(page, data, getModel)).toEqual({
      title: 'Home',
      link: {
        label: 'self',
        page: { documentId: 'home', locale: 'en' },
        pages: [{ documentId: 'other', locale: 'fr' }],
        nested: [{ label: 'nested', page: { documentId: 'home', locale: 'en' } }],
      },
      blocks: [
        { __component: 'default.link', label: 'dz', page: { documentId: 'home', locale: 'en' } },
      ],
    });
  });

  it('treats a recreated row of the same document and locale as unchanged', () => {
    const before = toComparableNonLocalizedData(
      page,
      { link: { label: 'self', page: target(1, 'home') } },
      getModel
    );
    const after = toComparableNonLocalizedData(
      page,
      { link: { label: 'self', page: target(5, 'home') } },
      getModel
    );

    expect(after).toEqual(before);
  });

  it('still tells relations to other documents or locales apart', () => {
    const before = toComparableNonLocalizedData(
      page,
      { link: { page: target(1, 'home') } },
      getModel
    );

    expect(
      toComparableNonLocalizedData(page, { link: { page: target(1, 'other') } }, getModel)
    ).not.toEqual(before);
    expect(
      toComparableNonLocalizedData(page, { link: { page: target(1, 'home', 'fr') } }, getModel)
    ).not.toEqual(before);
  });

  it('keeps the type of morph targets', () => {
    const comparable = (type: string) =>
      toComparableNonLocalizedData(page, { link: { morph: [{ id: 1, __type: type }] } }, getModel);

    expect(comparable('api::a.a')).toEqual({ link: { morph: [{ id: 1, __type: 'api::a.a' }] } });
    expect(comparable('api::b.b')).not.toEqual(comparable('api::a.a'));
  });

  it('does not change the data it is given', () => {
    const data = { link: { page: target(1, 'home') } };

    toComparableNonLocalizedData(page, data, getModel);

    expect(data.link.page).toEqual(target(1, 'home'));
  });

  it('treats locale-matched relations to the same document as equal across sibling locales', () => {
    const enSibling = toComparableNonLocalizedData(
      page,
      {
        link: { label: 'self', page: target(1, 'tag-1', 'en') },
        blocks: [{ __component: 'default.link', label: 'dz', page: target(2, 'tag-2', 'en') }],
      },
      getModel,
      'en'
    );
    const frNewLocale = toComparableNonLocalizedData(
      page,
      {
        link: { label: 'self', page: target(3, 'tag-1', 'fr') },
        blocks: [{ __component: 'default.link', label: 'dz', page: target(4, 'tag-2', 'fr') }],
      },
      getModel,
      'fr'
    );

    expect(frNewLocale).toEqual(enSibling);
  });

  it('still tells relations apart when documentId changes or locale does not match entryLocale', () => {
    const enSibling = toComparableNonLocalizedData(
      page,
      { link: { label: 'self', page: target(1, 'tag-1', 'en') } },
      getModel,
      'en'
    );

    expect(
      toComparableNonLocalizedData(
        page,
        { link: { label: 'self', page: target(3, 'tag-2', 'fr') } },
        getModel,
        'fr'
      )
    ).not.toEqual(enSibling);

    expect(
      toComparableNonLocalizedData(
        page,
        { link: { label: 'self', page: target(3, 'tag-1', 'en') } },
        getModel,
        'fr'
      )
    ).not.toEqual(enSibling);
  });
});
