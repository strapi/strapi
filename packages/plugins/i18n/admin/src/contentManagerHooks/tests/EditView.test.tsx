import * as React from 'react';

import { render, screen } from '@tests/utils';

import { mutateEditViewHook } from '../editView';

import type { EditFieldLayout, EditLayout } from '@strapi/content-manager/strapi-admin';

jest.mock('react-router-dom', () => {
  const actual = jest.requireActual('react-router-dom');
  return {
    ...actual,
    useParams: () => ({ slug: 'api::test.test' }),
  };
});

// Mock CM hooks used by tests
const mockUseDocumentLayout = jest.fn(() => ({ edit: undefined as unknown as EditLayout }));
const mockSharedFieldsLock = {
  isUnlocked: false,
  unlock: jest.fn(),
  relock: jest.fn(),
};
const mockUseHasDefaultLocaleEntry = jest.fn(() => true);
jest.mock('@strapi/content-manager/strapi-admin', () => {
  const actual = jest.requireActual('@strapi/content-manager/strapi-admin');
  return {
    ...actual,
    unstable_useDocumentLayout: () => mockUseDocumentLayout(),
    unstable_useHasDefaultLocaleEntry: () => mockUseHasDefaultLocaleEntry(),
    unstable_useI18nSharedFieldsLock: (
      _name: string,
      selector: (state: { isUnlocked: boolean }) => unknown
    ) => selector(mockSharedFieldsLock),
  };
});

const mockUseGetLocalesQuery = jest.fn(() => ({
  data: [{ code: 'en', isDefault: true, name: 'English' }],
}));
const mockUseQueryParams = jest.fn(() => [{ query: { plugins: { i18n: { locale: 'en' } } } }]);

jest.mock('../../services/locales', () => ({
  useGetLocalesQuery: () => mockUseGetLocalesQuery(),
}));

jest.mock('@strapi/admin/strapi-admin', () => {
  const actual = jest.requireActual('@strapi/admin/strapi-admin');
  return {
    ...actual,
    useQueryParams: () => mockUseQueryParams(),
  };
});

afterEach(() => {
  jest.clearAllMocks();
  mockSharedFieldsLock.isUnlocked = false;
  mockUseHasDefaultLocaleEntry.mockReturnValue(true);
});

describe('mutateEditViewHook – label action injection and localization', () => {
  const makeEditField = (overrides: Record<string, unknown> = {}): EditFieldLayout =>
    ({
      attribute: { type: 'string', pluginOptions: { i18n: { localized: true } } },
      disabled: false,
      hint: '',
      label: 'Title',
      name: 'title',
      mainField: 'id',
      placeholder: '',
      required: false,
      size: 12,
      unique: false,
      visible: true,
      type: 'string',
      ...overrides,
    }) as unknown as EditFieldLayout;

  const makeEditLayout = (opts: {
    ctLocalized: boolean;
    topFields?: EditFieldLayout[][];
    components?: EditLayout['components'];
  }): EditLayout => {
    return {
      layout: opts.topFields ? [[...opts.topFields]] : [[[]]],
      components: opts.components ?? {},
      metadatas: {},
      options: {
        i18n: { localized: opts.ctLocalized },
      },
      settings: {
        bulkable: false,
        defaultSortBy: '',
        defaultSortOrder: 'asc',
        filterable: false,
        searchable: false,
        pageSize: 10,
        mainField: 'id',
      },
    } as unknown as EditLayout;
  };

  it('does nothing when content type is not localized', () => {
    const titleField = makeEditField();

    const layout = makeEditLayout({ ctLocalized: false, topFields: [[titleField]] });

    const { layout: mutated } = mutateEditViewHook({ layout });
    const mutatedField = mutated.layout[0][0][0];
    expect(mutatedField.labelAction).toBeUndefined();
  });

  it('shows the localized tooltip without a native title tooltip (root-level field)', async () => {
    const titleField = makeEditField();

    const layout = makeEditLayout({ ctLocalized: true, topFields: [[titleField]] });

    // Provide layout for render-time logic
    mockUseDocumentLayout.mockReturnValue({ edit: layout });

    const { layout: mutated } = mutateEditViewHook({ layout });
    const action = mutated.layout[0][0][0].labelAction as React.ReactElement | undefined;
    expect(React.isValidElement(action)).toBe(true);

    if (action) {
      const { user } = render(action);
      expect(screen.getByText(/This value is unique for the selected locale/i)).toBeInTheDocument();
      const label = screen.getByText(
        /This value is unique for the selected locale/i
      ).parentElement!;
      expect(label).not.toHaveAttribute('title');

      await user.hover(label.lastElementChild!);
      expect(await screen.findByRole('tooltip')).toHaveTextContent(
        'This value is unique for the selected locale'
      );
    }
  });

  it('does not show a localization icon for a non-localized field on the default locale', () => {
    const componentUid = 'shared.button';

    const layout = makeEditLayout({
      ctLocalized: true,
      topFields: [
        [
          makeEditField({
            attribute: {
              type: 'component',
              component: componentUid,
              pluginOptions: { i18n: { localized: false } },
            },
            label: 'CTA',
            name: 'cta',
            type: 'component',
          }),
        ],
      ],
      components: {
        [componentUid]: {
          layout: [],
          settings: {
            displayName: 'Button',
          } as unknown as EditLayout['components'][string]['settings'],
        },
      },
    });

    mockUseDocumentLayout.mockReturnValue({ edit: layout });
    mockUseQueryParams.mockReturnValue([{ query: { plugins: { i18n: { locale: 'en' } } } }]);
    mockUseGetLocalesQuery.mockReturnValue({
      data: [{ code: 'en', isDefault: true, name: 'English' }],
    });

    const { layout: mutated } = mutateEditViewHook({ layout });
    const action = mutated.layout[0][0][0].labelAction as React.ReactElement<{
      title: { id: string };
    }>;

    // NonLocalizedLabelAction mounts but renders null on the default locale (#24890).
    expect(React.isValidElement(action)).toBe(true);
    render(action);
    expect(
      screen.queryByText(/This value is unique for the selected locale/i)
    ).not.toBeInTheDocument();
    expect(screen.queryByText(/This value is common to all locales/i)).not.toBeInTheDocument();
  });

  it('shows a locked tooltip for non-localized fields on a non-default locale', () => {
    const titleField = makeEditField({
      attribute: { type: 'string', pluginOptions: { i18n: { localized: false } } },
    });

    const layout = makeEditLayout({ ctLocalized: true, topFields: [[titleField]] });
    mockUseDocumentLayout.mockReturnValue({ edit: layout });
    mockUseQueryParams.mockReturnValue([{ query: { plugins: { i18n: { locale: 'fr' } } } }]);
    mockUseGetLocalesQuery.mockReturnValue({
      data: [
        { code: 'en', isDefault: true, name: 'English' },
        { code: 'fr', isDefault: false, name: 'French' },
      ],
    });

    const { layout: mutated } = mutateEditViewHook({ layout });
    const action = mutated.layout[0][0][0].labelAction as React.ReactElement<{
      title: { id: string };
    }>;

    expect(action.props.title.id).toBe('i18n.Field.not-localized');
    render(action);
    expect(
      screen.getByText(/This value is common to all locales. Edit it in the default locale./i)
    ).toBeInTheDocument();
  });

  it('shows an unlocked tooltip after the editor accepts the warning', () => {
    mockSharedFieldsLock.isUnlocked = true;

    const titleField = makeEditField({
      attribute: { type: 'string', pluginOptions: { i18n: { localized: false } } },
    });

    const layout = makeEditLayout({ ctLocalized: true, topFields: [[titleField]] });
    mockUseDocumentLayout.mockReturnValue({ edit: layout });
    mockUseQueryParams.mockReturnValue([{ query: { plugins: { i18n: { locale: 'fr' } } } }]);
    mockUseGetLocalesQuery.mockReturnValue({
      data: [
        { code: 'en', isDefault: true, name: 'English' },
        { code: 'fr', isDefault: false, name: 'French' },
      ],
    });

    const { layout: mutated } = mutateEditViewHook({ layout });
    const action = mutated.layout[0][0][0].labelAction as React.ReactElement<{
      title: { id: string };
    }>;

    render(action);
    expect(
      screen.getByText(/This value is common to all locales. Saving will update every locale./i)
    ).toBeInTheDocument();
  });

  it('does not show a lock icon when the document has no default-locale entry', () => {
    mockUseHasDefaultLocaleEntry.mockReturnValue(false);

    const titleField = makeEditField({
      attribute: { type: 'string', pluginOptions: { i18n: { localized: false } } },
    });

    const layout = makeEditLayout({ ctLocalized: true, topFields: [[titleField]] });
    mockUseDocumentLayout.mockReturnValue({ edit: layout });
    mockUseQueryParams.mockReturnValue([{ query: { plugins: { i18n: { locale: 'fr' } } } }]);
    mockUseGetLocalesQuery.mockReturnValue({
      data: [
        { code: 'en', isDefault: true, name: 'English' },
        { code: 'fr', isDefault: false, name: 'French' },
      ],
    });

    const { layout: mutated } = mutateEditViewHook({ layout });
    const action = mutated.layout[0][0][0].labelAction as React.ReactElement<{
      title: { id: string };
    }>;

    render(action);
    expect(screen.queryByText(/This value is common to all locales/i)).not.toBeInTheDocument();
  });

  it('renders the history restore warning when a shared-field title is rewritten', () => {
    const titleField = makeEditField({
      attribute: { type: 'string', pluginOptions: { i18n: { localized: false } } },
    });
    const layout = makeEditLayout({ ctLocalized: true, topFields: [[titleField]] });
    const { layout: mutated } = mutateEditViewHook({ layout });
    const action = mutated.layout[0][0][0].labelAction as React.ReactElement<{
      title: { id: string; defaultMessage: string };
    }>;

    render(
      React.cloneElement(action, {
        title: {
          id: 'history.content.not-localized',
          defaultMessage:
            'This value is common to all locales. If you restore this version and save the changes, the content will be replaced for all locales.',
        },
      })
    );

    expect(
      screen.getByText(/If you restore this version and save the changes/i)
    ).toBeInTheDocument();
  });

  it('shows a locked tooltip for non-localized dynamic zones on a non-default locale', () => {
    const dzField = makeEditField({
      attribute: {
        type: 'dynamiczone',
        components: ['shared.button'],
        pluginOptions: { i18n: { localized: false } },
      },
      label: 'Body',
      name: 'body',
      type: 'dynamiczone',
    });

    const layout = makeEditLayout({ ctLocalized: true, topFields: [[dzField]] });
    mockUseDocumentLayout.mockReturnValue({ edit: layout });
    mockUseQueryParams.mockReturnValue([{ query: { plugins: { i18n: { locale: 'fr' } } } }]);
    mockUseGetLocalesQuery.mockReturnValue({
      data: [
        { code: 'en', isDefault: true, name: 'English' },
        { code: 'fr', isDefault: false, name: 'French' },
      ],
    });

    const { layout: mutated } = mutateEditViewHook({ layout });
    const action = mutated.layout[0][0][0].labelAction as React.ReactElement<{
      title: { id: string };
    }>;

    render(action);
    expect(
      screen.getByText(/This value is common to all locales. Edit it in the default locale./i)
    ).toBeInTheDocument();
  });

  it('does not stamp lock icons onto nested component fields', () => {
    const componentUid = 'shared.button';
    const nestedField = makeEditField({
      attribute: { type: 'string', pluginOptions: { i18n: { localized: false } } },
      label: 'Label',
      name: 'label',
    });

    const layout = makeEditLayout({
      ctLocalized: true,
      topFields: [
        [
          makeEditField({
            attribute: {
              type: 'component',
              component: componentUid,
              pluginOptions: { i18n: { localized: false } },
            },
            label: 'CTA',
            name: 'cta',
            type: 'component',
          }),
        ],
      ],
      components: {
        [componentUid]: {
          layout: [[nestedField]],
          settings: {
            displayName: 'Button',
          } as unknown as EditLayout['components'][string]['settings'],
        },
      },
    });

    mockUseDocumentLayout.mockReturnValue({ edit: layout });
    mockUseQueryParams.mockReturnValue([{ query: { plugins: { i18n: { locale: 'fr' } } } }]);
    mockUseGetLocalesQuery.mockReturnValue({
      data: [
        { code: 'en', isDefault: true, name: 'English' },
        { code: 'fr', isDefault: false, name: 'French' },
      ],
    });

    const { layout: mutated } = mutateEditViewHook({ layout });
    const nestedAction = mutated.components[componentUid].layout[0][0].labelAction;
    expect(nestedAction).toBeUndefined();
  });

  it('treats relations without i18n pluginOptions as localized (server parity)', () => {
    const relationField = makeEditField({
      attribute: { type: 'relation' },
    });

    const layout = makeEditLayout({ ctLocalized: true, topFields: [[relationField]] });
    mockUseDocumentLayout.mockReturnValue({ edit: layout });
    mockUseQueryParams.mockReturnValue([{ query: { plugins: { i18n: { locale: 'fr' } } } }]);
    mockUseGetLocalesQuery.mockReturnValue({
      data: [
        { code: 'en', isDefault: true, name: 'English' },
        { code: 'fr', isDefault: false, name: 'French' },
      ],
    });

    const { layout: mutated } = mutateEditViewHook({ layout });
    const action = mutated.layout[0][0][0].labelAction as React.ReactElement<{
      title: { id: string };
    }>;

    render(action);
    expect(screen.getByText(/This value is unique for the selected locale/i)).toBeInTheDocument();
    expect(screen.queryByText(/This value is common to all locales/i)).not.toBeInTheDocument();
  });
});
