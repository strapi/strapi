import { DesignSystemProvider } from '@strapi/design-system';
import { render as renderRTL, screen, within } from '@testing-library/react';
import { IntlProvider } from 'react-intl';
import { MemoryRouter } from 'react-router-dom';

import { FormModal } from '../FormModal';
import { initialState } from '../reducer';

import type { formsAPI as FormsAPI } from '../../../utils/formAPI';

let mockFormsAPI: typeof FormsAPI;
let mockReducerState = initialState;

jest.mock('react-redux', () => ({
  ...jest.requireActual('react-redux'),
  useDispatch: () => jest.fn(),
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
    actionType: 'edit',
    forTarget: 'contentType',
    modalType: 'contentType',
    isOpen: true,
    kind: 'collectionType',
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

const spacesItem = {
  name: 'pluginOptions.spaces.mode',
  type: 'text',
  intlLabel: { id: 'spaces.mode', defaultMessage: 'Content availability' },
};

const setup = (state: Partial<typeof initialState> = {}) => {
  jest.isolateModules(() => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires -- a fresh forms API: it is a module singleton
    mockFormsAPI = require('../../../utils/formAPI').formsAPI;
  });
  mockFormsAPI.extendContentType({ form: { base: () => [spacesItem] } });

  mockReducerState = {
    ...initialState,
    initialData: { displayName: 'Article' },
    pristineData: { displayName: 'Article' },
    modifiedData: { displayName: 'Article', pluginOptions: { spaces: { mode: '' } } },
    ...state,
  };

  renderRTL(
    <MemoryRouter>
      <IntlProvider locale="en" messages={{}} onError={() => {}}>
        <DesignSystemProvider>
          <FormModal />
        </DesignSystemProvider>
      </IntlProvider>
    </MemoryRouter>
  );
};

describe('FormModal | plugin items on the Basic settings tab of a content type', () => {
  it('shows them on the Basic settings tab, after the core fields', () => {
    setup();

    const basicPanel = screen.getByRole('tabpanel', { name: /basic settings/i });

    const textboxes = within(basicPanel).getAllByRole('textbox');

    expect(textboxes.at(0)).toHaveAccessibleName('Display name');
    expect(textboxes.at(-1)).toHaveAccessibleName('Content availability');
  });

  it('shows their error on the Basic settings tab', () => {
    setup({
      formErrors: {
        // The modal shows an error by its id; without translations, the id itself
        'pluginOptions.spaces.mode': { id: 'Pick a mode', defaultMessage: 'Pick a mode' },
      },
    });

    const basicPanel = screen.getByRole('tabpanel', { name: /basic settings/i });

    expect(within(basicPanel).getByText('Pick a mode')).toBeInTheDocument();
  });
});
