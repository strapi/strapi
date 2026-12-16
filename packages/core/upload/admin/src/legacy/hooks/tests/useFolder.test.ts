import { renderHook, screen, server, waitFor } from '@tests/utils';
import { http, HttpResponse } from 'msw';

import { useFolder } from '../useFolder';

describe('useFolder', () => {
  afterEach(() => {
    jest.clearAllMocks();
  });

  test('fetches data from the right URL if no query param was set', async () => {
    const { result } = renderHook(() => useFolder(1));

    await waitFor(() => expect(result.current.isLoading).toBe(false));

    expect(result.current.data).toEqual({
      id: 1,
      name: 'test',
      parent: null,
      path: '/1',
      pathId: 1,
      createdAt: '2023-06-26T12:48:54.054Z',
      updatedAt: '2023-06-26T12:48:54.054Z',
      children: {
        count: 2,
      },
      files: {
        count: 0,
      },
    });
  });

  test('it does not fetch, if enabled is set to false', async () => {
    const { result } = renderHook(() => useFolder(1, { enabled: false }));

    await waitFor(() => expect(result.current.isLoading).toBe(false));

    expect(result.current.data).toBe(undefined);
  });

  test('calls toggleNotification in case of error', async () => {
    const originalConsoleError = console.error;
    console.error = jest.fn();

    server.use(http.get('/upload/folders/:id', () => new HttpResponse(null, { status: 500 })));

    const { result } = renderHook(() => useFolder(1));

    await waitFor(() => expect(result.current.isLoading).toBe(false));

    expect(screen.getByText('404 - Not found')).toBeInTheDocument();

    console.error = originalConsoleError;
    server.restoreHandlers();
  });
});
