import { renderHook, server, waitFor } from '@tests/utils';
import { http, HttpResponse } from 'msw';

import { useAILocalizationJobsPolling } from '../useAILocalizationJobsPolling';

const mockUseI18n = jest.fn();

jest.mock('../useI18n', () => ({
  useI18n: () => mockUseI18n(),
}));

const mockSettings = (settings: {
  aiLocalizations: boolean;
  aiLocalizationsAvailable: boolean;
}) => {
  server.use(http.get('/i18n/settings', () => HttpResponse.json({ data: settings })));
};

const mockJobs = () => {
  const requests: string[] = [];

  server.use(
    http.get('/i18n/ai-localization-jobs/*', ({ request }) => {
      requests.push(new URL(request.url).pathname);

      return HttpResponse.json({ data: { id: 1, status: 'completed' } });
    })
  );

  return requests;
};

const render = (props: Parameters<typeof useAILocalizationJobsPolling>[0]) =>
  renderHook(() => useAILocalizationJobsPolling(props));

// Give a (wrongly) fired request time to reach the mock server
const flush = () => new Promise((resolve) => setTimeout(resolve, 100));

const COLLECTION = {
  documentId: 'doc-1',
  model: 'api::article.article',
  collectionType: 'collection-types',
};

describe('useAILocalizationJobsPolling', () => {
  beforeEach(() => {
    mockUseI18n.mockReturnValue({ hasI18n: true });
  });

  it('requests the job when AI localizations are enabled and available', async () => {
    mockSettings({ aiLocalizations: true, aiLocalizationsAvailable: true });
    const requests = mockJobs();

    const { result } = render(COLLECTION);

    await waitFor(() => expect(result.current.status).toBe('completed'));
    expect(requests).toEqual([
      '/i18n/ai-localization-jobs/collection-types/api::article.article/doc-1',
    ]);
  });

  it('requests the single type job without a documentId', async () => {
    mockSettings({ aiLocalizations: true, aiLocalizationsAvailable: true });
    const requests = mockJobs();

    const { result } = render({ model: 'api::home.home', collectionType: 'single-types' });

    await waitFor(() => expect(result.current.status).toBe('completed'));
    expect(requests).toEqual(['/i18n/ai-localization-jobs/single-types/api::home.home']);
  });

  it.each([
    ['AI localizations are disabled', { aiLocalizations: false, aiLocalizationsAvailable: true }],
    [
      'AI localizations are unavailable',
      { aiLocalizations: true, aiLocalizationsAvailable: false },
    ],
  ])('does not request the job when %s', async (_, settings) => {
    mockSettings(settings);
    const requests = mockJobs();

    const { result } = render(COLLECTION);

    await flush();
    expect(result.current.status).toBeUndefined();
    expect(requests).toEqual([]);
  });

  it('does not request the job when the content type is not localized', async () => {
    mockSettings({ aiLocalizations: true, aiLocalizationsAvailable: true });
    mockUseI18n.mockReturnValue({ hasI18n: false });
    const requests = mockJobs();

    render(COLLECTION);

    await flush();
    expect(requests).toEqual([]);
  });

  it('does not request the job for a new collection type entry', async () => {
    mockSettings({ aiLocalizations: true, aiLocalizationsAvailable: true });
    const requests = mockJobs();

    render({ ...COLLECTION, documentId: undefined });

    await flush();
    expect(requests).toEqual([]);
  });
});
