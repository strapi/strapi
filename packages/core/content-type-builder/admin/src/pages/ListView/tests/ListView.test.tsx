import { render, screen } from '@strapi/admin/strapi-admin/test';
import { darkTheme, lightTheme } from '@strapi/design-system';
import { Route, Routes } from 'react-router-dom';
import { ThemeProvider } from 'styled-components';

import { CTBSessionProvider } from '../../../components/CTBSession/ctbSession';
import { FormModalNavigationProvider } from '../../../components/FormModalNavigation/FormModalNavigationProvider';
import ListView from '../ListView';

import type { Internal } from '@strapi/types';

const mockUid: Internal.UID.ContentType = 'api::article.article';

jest.mock('../../../components/DataManager/useDataManager', () => ({
  useDataManager: () => ({
    contentTypes: {
      [mockUid]: {
        uid: mockUid,
        modelType: 'contentType',
        info: { displayName: 'Article' },
        attributes: [],
      },
    },
  }),
}));

describe('CTB | ListView', () => {
  it.each([lightTheme, darkTheme])(
    'shows only the table shadow around the empty field list in $colorScheme mode',
    (theme) => {
      render(
        <ThemeProvider theme={theme}>
          <CTBSessionProvider>
            <FormModalNavigationProvider>
              <Routes>
                <Route path="/:contentTypeUid" element={<ListView />} />
              </Routes>
            </FormModalNavigationProvider>
          </CTBSessionProvider>
        </ThemeProvider>,
        { initialEntries: [`/${mockUid}`] }
      );

      const emptyState = screen.getByRole('button', { name: 'Add new field' }).parentElement;
      expect(emptyState).toHaveStyle({ boxShadow: 'none' });
      expect(emptyState?.parentElement).toHaveStyle({ boxShadow: theme.shadows.tableShadow });
    }
  );
});
