import { DesignSystemProvider, lightTheme } from '@strapi/design-system';
import { fireEvent, render as renderRTL, screen, within } from '@testing-library/react';
import { IntlProvider } from 'react-intl';
import { MemoryRouter } from 'react-router-dom';

import { FormModal } from '../FormModal';
import { actions, initialState, reducer } from '../reducer';

import type { formsAPI as FormsAPI } from '../../../utils/formAPI';

let mockFormsAPI: typeof FormsAPI;
let mockReducerState = initialState;
let mockActionType = 'edit';
let mockKind = 'collectionType';
const mockDispatch = jest.fn();

jest.mock('react-redux', () => ({
  ...jest.requireActual('react-redux'),
  useDispatch: () => mockDispatch,
  useSelector: () => mockReducerState,
}));

jest.mock('@strapi/admin/strapi-admin', () => ({
  ...jest.requireActual('@strapi/admin/strapi-admin'),
  useStrapiApp: (_name: string, selector: (state: unknown) => unknown) =>
    selector({
      getPlugin: () => ({ apis: { forms: mockFormsAPI } }),
      customFields: { get: () => undefined },
    }),
  useNotification: () => ({ toggleNotification: jest.fn() }),
  useGuidedTour: () => jest.fn(),
}));

jest.mock('../../FormModalNavigation/useFormModalNavigation', () => ({
  useFormModalNavigation: () => ({
    onCloseModal: jest.fn(),
    actionType: mockActionType,
    forTarget: 'contentType',
    modalType: 'contentType',
    isOpen: true,
    kind: mockKind,
    targetUid: 'api::article.article',
    activeTab: 'basic',
    setActiveTab: jest.fn(),
  }),
}));

jest.mock('../../DataManager/useDataManager', () => ({
  useDataManager: () => ({
    contentTypes: {
      'api::article.article': {
        uid: 'api::article.article',
        modelType: 'contentType',
        kind: 'collectionType',
        info: { displayName: 'Article', singularName: 'article', pluralName: 'articles' },
        options: { draftAndPublish: true },
        attributes: [],
      },
    },
    components: {},
    nestedComponents: [],
    sortedContentTypesList: [],
    reservedNames: { models: [], attributes: [] },
    contentStructure: {
      sections: { collectionTypes: { groups: [] }, singleTypes: { groups: [] } },
    },
  }),
}));

jest.mock('../../CTBSession/ctbSession', () => ({
  ...jest.requireActual('../../CTBSession/ctbSession'),
  useCTBTracking: () => ({ trackUsage: jest.fn() }),
}));

jest.mock('../../FormModalHeader', () => ({
  FormModalHeader: () => {
    const { Modal } = jest.requireActual('@strapi/design-system');

    return (
      <Modal.Header>
        <Modal.Title>Edit Article</Modal.Title>
      </Modal.Header>
    );
  },
}));
jest.mock('../../FormModalSubHeader', () => ({ FormModalSubHeader: () => null }));
jest.mock('../../FormModalEndActions', () => ({ FormModalEndActions: () => null }));

const demoItem = {
  name: 'pluginOptions.demo.mode',
  type: 'text',
  intlLabel: { id: 'demo.mode', defaultMessage: 'Content availability' },
};

const KindProbe = ({ kind }: { kind?: string }) => <p>kind: {String(kind)}</p>;

const kindItem = { ...demoItem, type: 'demo-kind' };

type BaseItem = { name: string; type: string; intlLabel: { id: string; defaultMessage: string } };

const setup = (
  state: Partial<typeof initialState> = {},
  {
    actionType = 'edit',
    item = demoItem,
    advancedItem,
    extraBase,
    kind = 'collectionType',
  }: {
    actionType?: string;
    kind?: string;
    item?: BaseItem;
    advancedItem?: BaseItem;
    extraBase?: () => unknown[];
  } = {}
) => {
  mockActionType = actionType;
  mockKind = kind;
  mockDispatch.mockReset();
  jest.isolateModules(() => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires -- a fresh forms API: it is a module singleton
    mockFormsAPI = require('../../../utils/formAPI').formsAPI;
  });
  mockFormsAPI.components.add({ id: 'demo-kind', component: KindProbe });
  mockFormsAPI.extendContentType({ form: { base: () => [item] } });
  if (extraBase) {
    mockFormsAPI.extendContentType({ form: { base: extraBase as never } });
  }
  if (advancedItem) {
    mockFormsAPI.extendContentType({
      form: { advanced: () => [advancedItem] },
    });
  }

  mockReducerState = {
    ...initialState,
    initialData: { displayName: 'Article' },
    pristineData: { displayName: 'Article' },
    modifiedData: { displayName: 'Article', pluginOptions: { demo: { mode: '' } } },
    ...state,
  };

  // A new element each time, or rerender skips the update
  const ui = () => (
    <MemoryRouter>
      <IntlProvider locale="en" messages={{}} onError={() => {}}>
        <DesignSystemProvider>
          <FormModal />
        </DesignSystemProvider>
      </IntlProvider>
    </MemoryRouter>
  );
  const { rerender } = renderRTL(ui());

  return { rerender: () => rerender(ui()) };
};

// A plugin input that holds an object gets its errors on nested keys
const demoObjectItem = {
  name: 'pluginOptions.demo',
  type: 'text',
  intlLabel: { id: 'demo', defaultMessage: 'Content availability' },
};

// The design system marks a tab in error with its danger colour only
const DANGER_600 = lightTheme.colors.danger600;

describe('FormModal | plugin items on the Basic settings tab of a content type', () => {
  it.each(['create', 'edit'])(
    'shows them on the Basic settings tab, after the core fields (%s)',
    (actionType) => {
      setup({}, { actionType });

      const basicPanel = screen.getByRole('tabpanel', { name: /basic settings/i });

      const textboxes = within(basicPanel).getAllByRole('textbox');

      expect(textboxes.at(0)).toHaveAccessibleName('Display name');
      expect(textboxes.at(-1)).toHaveAccessibleName('Content availability');
    }
  );

  it('does not crash on a handler that returns sections', () => {
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
    setup({}, { extraBase: () => [{ sectionTitle: null, items: [demoItem] }] });

    const basicPanel = screen.getByRole('tabpanel', { name: /basic settings/i });

    expect(within(basicPanel).getAllByRole('textbox').at(-1)).toHaveAccessibleName(
      'Content availability'
    );
    expect(consoleError).toHaveBeenCalledTimes(1);

    consoleError.mockRestore();
  });

  it('shows their error on the Basic settings tab', () => {
    setup({
      formErrors: {
        // The modal shows an error by its id; without translations, the id itself
        'pluginOptions.demo.mode': { id: 'Pick a mode', defaultMessage: 'Pick a mode' },
      },
    });

    const basicPanel = screen.getByRole('tabpanel', { name: /basic settings/i });

    expect(within(basicPanel).getByText('Pick a mode')).toBeInTheDocument();
  });

  it('marks the Basic settings tab for an error on a nested key of a plugin input', () => {
    setup(
      {
        formErrors: {
          'pluginOptions.demo.option': {
            id: 'Pick an option',
            defaultMessage: 'Pick an option',
          },
        },
      },
      { item: demoObjectItem }
    );

    expect(screen.getByRole('tab', { name: /basic settings/i })).toHaveStyle({ color: DANGER_600 });
  });

  it('marks the Advanced settings tab, and only it, for an error on a nested key of an advanced plugin input', () => {
    setup(
      {
        formErrors: {
          'pluginOptions.teams.owner': { id: 'Pick an owner', defaultMessage: 'Pick an owner' },
        },
      },
      {
        advancedItem: {
          name: 'pluginOptions.teams',
          type: 'text',
          intlLabel: { id: 'teams', defaultMessage: 'Teams' },
        },
      }
    );

    expect(screen.getByRole('tab', { name: /advanced settings/i })).toHaveStyle({
      color: DANGER_600,
    });
    expect(screen.getByRole('tab', { name: /basic settings/i })).not.toHaveStyle({
      color: DANGER_600,
    });
  });

  it('clears the errors on nested keys of a plugin input when it changes', () => {
    setup(
      {
        formErrors: {
          'pluginOptions.demo.option': {
            id: 'Pick an option',
            defaultMessage: 'Pick an option',
          },
          pluralName: { id: 'Required', defaultMessage: 'Required' },
        },
      },
      { item: demoObjectItem }
    );

    fireEvent.change(screen.getByRole('textbox', { name: 'Content availability' }), {
      target: { value: 'central' },
    });

    expect(mockDispatch).toHaveBeenCalledWith(
      actions.setErrors({ errors: { pluralName: { id: 'Required', defaultMessage: 'Required' } } })
    );
  });

  it('gives a custom input the kind of the new content type on create', () => {
    // Finish creates the type with the navigation kind, whatever the form state holds
    setup(
      { modifiedData: { displayName: 'Article', kind: 'collectionType', pluginOptions: {} } },
      { actionType: 'create', item: kindItem, kind: 'singleType' }
    );

    expect(screen.getByText('kind: singleType')).toBeInTheDocument();
  });

  it('gives a custom input the kind from the form on edit, so a Type toggle shows', () => {
    const { rerender } = setup(
      { modifiedData: { displayName: 'Article', kind: 'collectionType', pluginOptions: {} } },
      { item: kindItem }
    );
    // The store is a mock: apply what the modal dispatches to its state
    mockDispatch.mockImplementation((action) => {
      mockReducerState = reducer(mockReducerState, action);
    });

    expect(screen.getByText('kind: collectionType')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('radio', { name: /single type/i }));
    rerender();

    expect(screen.getByText('kind: singleType')).toBeInTheDocument();
  });
});
