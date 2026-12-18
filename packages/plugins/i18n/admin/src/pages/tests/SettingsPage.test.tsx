import { useRBAC } from '@strapi/admin/strapi-admin';
import { render, screen, server } from '@tests/utils';
import { http, HttpResponse } from 'msw';

import { SettingsPage } from '../SettingsPage';

jest.mock('@strapi/admin/strapi-admin', () => {
  const actual = jest.requireActual('@strapi/admin/strapi-admin');

  return {
    ...actual,
    useRBAC: jest.fn(actual.useRBAC),
  };
});

const { useRBAC: actualUseRBAC } = jest.requireActual('@strapi/admin/strapi-admin');

const mockRBAC = (canUpdate: boolean) => {
  jest.mocked(useRBAC).mockImplementation(
    () =>
      ({
        isLoading: false,
        allowedActions: { canUpdate, canCreate: true, canDelete: true },
      }) as unknown as ReturnType<typeof useRBAC>
  );
};

const mockSettings = (aiLocalizationsAvailable: boolean) => {
  server.use(
    http.get('/i18n/settings', () =>
      HttpResponse.json({ data: { aiLocalizations: false, aiLocalizationsAvailable } })
    )
  );
};

describe('Settings Page', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('renders correctly with default data', async () => {
    render(<SettingsPage />);

    expect(screen.getByText('Loading content.')).toBeInTheDocument();

    expect(
      await screen.findByRole('heading', { name: 'Internationalization' })
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add new locale' })).toBeInTheDocument();
    expect(screen.getByRole('grid')).toBeInTheDocument();

    const HEADER_CELLS = ['ID', 'Display name', 'Default locale', 'Actions'];
    const EN_ROW_CELLS = ['1', 'English', 'Default', 'Edit English locale'];
    const FR_ROW_CELLS = ['2', 'Français', 'Edit Français locale Delete Français locale'];

    expect(screen.getByRole('row', { name: HEADER_CELLS.join(' ') })).toBeInTheDocument();
    expect(screen.getByRole('row', { name: EN_ROW_CELLS.join(' ') })).toBeInTheDocument();
    expect(screen.getByRole('row', { name: FR_ROW_CELLS.join(' ') })).toBeInTheDocument();

    HEADER_CELLS.forEach((cell) =>
      expect(screen.getByRole('gridcell', { name: cell })).toBeInTheDocument()
    );
    EN_ROW_CELLS.forEach((cell) =>
      expect(screen.getByRole('gridcell', { name: cell })).toBeInTheDocument()
    );
    FR_ROW_CELLS.forEach((cell) =>
      expect(screen.getByRole('gridcell', { name: cell })).toBeInTheDocument()
    );
  });

  it('renders the no locales layout correctly', async () => {
    server.use(http.get('/i18n/locales', () => HttpResponse.json([])));

    render(<SettingsPage />);

    expect(
      await screen.findByRole('heading', { name: 'Internationalization' })
    ).toBeInTheDocument();

    expect(screen.getByText('There are no locales')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Add new locale' })).toHaveLength(2);
  });

  it('should display AI translations section when AI is available', async () => {
    mockSettings(true);

    render(<SettingsPage />);

    // Wait for the page to load completely
    await screen.findByRole('heading', { name: 'Internationalization' });

    // Check that AI Translations section is visible
    expect(await screen.findByRole('heading', { name: 'AI Translations' })).toBeInTheDocument();
    expect(
      await screen.findByText(
        /Everytime you save in the Content Manager, our AI will use your default locale to translate all other locales automatically/i
      )
    ).toBeInTheDocument();
  });

  it('should not display AI translations section when AI is not available', async () => {
    mockSettings(false);

    render(<SettingsPage />);

    // Wait for the page to load
    await screen.findByRole('heading', { name: 'Internationalization' });

    // Check that AI Translations section is NOT visible
    expect(screen.queryByRole('heading', { name: 'AI Translations' })).not.toBeInTheDocument();
    expect(
      screen.queryByText(
        /Everytime you save in the Content Manager, our AI will use your default locale to translate all other locales automatically/i
      )
    ).not.toBeInTheDocument();
  });

  it('disables the AI translations toggle when the user cannot update locales', async () => {
    mockRBAC(false);
    mockSettings(true);

    render(<SettingsPage />);

    expect(await screen.findByRole('heading', { name: 'AI Translations' })).toBeInTheDocument();
    expect(screen.getByRole('checkbox')).toBeDisabled();
  });

  it('enables the AI translations toggle when the user can update locales', async () => {
    mockRBAC(true);
    mockSettings(true);

    render(<SettingsPage />);

    expect(await screen.findByRole('heading', { name: 'AI Translations' })).toBeInTheDocument();
    expect(screen.getByRole('checkbox')).toBeEnabled();
  });

  afterEach(() => {
    jest.mocked(useRBAC).mockImplementation(actualUseRBAC);
  });
});
