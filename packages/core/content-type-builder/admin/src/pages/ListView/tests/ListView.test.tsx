import { render, screen } from '@strapi/admin/strapi-admin/test';
import { Route, Routes } from 'react-router-dom';

import ListView from '../ListView';

jest.mock('../../../components/DataManager/useDataManager', () => ({
  useDataManager: jest.fn(() => ({
    isInDevelopmentMode: true,
    isLoading: false,
    contentTypes: {},
    components: {
      'default.a-comp': {
        uid: 'default.a-comp',
        category: 'default',
        modelType: 'component',
        status: 'UNCHANGED',
        info: { displayName: 'aComp' },
        attributes: [],
      },
    },
  })),
}));

jest.mock('../../../components/FormModalNavigation/useFormModalNavigation', () => ({
  useFormModalNavigation: jest.fn(() => ({
    onOpenModalAddComponentsToDZ: jest.fn(),
    onOpenModalAddField: jest.fn(),
    onOpenModalEditSchema: jest.fn(),
  })),
}));

jest.mock('../../../components/CTBSession/ctbSession', () => ({
  useCTBTracking: jest.fn(() => ({ trackUsage: jest.fn() })),
}));

jest.mock('../../../components/List', () => ({
  List: () => null,
}));

const renderListView = () =>
  render(
    <Routes>
      <Route
        path="/plugins/content-type-builder/component-categories/:categoryUid/:componentUid"
        element={<ListView />}
      />
    </Routes>,
    {
      initialEntries: ['/plugins/content-type-builder/component-categories/default/default.a-comp'],
    }
  );

describe('CTB | ListView', () => {
  it('shows the display name in the title with the casing it was given', async () => {
    renderListView();

    expect(await screen.findByRole('heading', { name: 'aComp' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'AComp' })).not.toBeInTheDocument();
  });
});
