import { Form } from '@strapi/admin/strapi-admin';
import { render as renderRTL, waitFor, act, screen, server } from '@tests/utils';
import { http, HttpResponse } from 'msw';
import { Route, Routes } from 'react-router-dom';

import { RelationModalRenderer } from '../Relations/RelationModal';
import { UIDInput, UIDInputProps } from '../UID';

const waitForInput = async () => {
  await waitFor(() => expect(screen.queryByTestId('loading-wrapper')).not.toBeInTheDocument());
  await screen.findByRole('textbox');
};

const render = ({
  initialValues = { name: 'test' },
  initialEntry = '/content-manager/collection-types/api::address.address/create',
  inRelationModal = false,
  ...props
}: Partial<UIDInputProps> & {
  initialValues?: object;
  initialEntry?: string;
  inRelationModal?: boolean;
} = {}) => {
  const input = <UIDInput label="Label" name="name" type="uid" {...props} />;
  const ui = inRelationModal ? <RelationModalRenderer>{() => input}</RelationModalRenderer> : input;

  return renderRTL(ui, {
    renderOptions: {
      wrapper: ({ children }) => (
        <Routes>
          {[
            '/content-manager/:collectionType/:slug',
            '/content-manager/:collectionType/:slug/:id',
            '/content-manager/:collectionType/:slug/clone/:origin',
          ].map((path) => (
            <Route
              key={path}
              path={path}
              element={
                <Form method="POST" onSubmit={jest.fn()} initialValues={initialValues}>
                  {children}
                </Form>
              }
            />
          ))}
        </Routes>
      ),
    },
    userEventOptions: {
      advanceTimers: jest.advanceTimersByTime,
    },
    initialEntries: [initialEntry],
  });
};

describe('UIDInput', () => {
  // If a previous test throws before `jest.useRealTimers()`, fake timers leak into
  // the next test and break msw v2's interceptor.
  afterEach(() => {
    jest.useRealTimers();
  });

  test('renders', async () => {
    render({
      hint: 'hint',
      required: true,
    });
    await waitForInput();

    // The value wasn't changed so the availability check should not be shown
    expect(screen.queryByText('Unavailable')).not.toBeInTheDocument();
    expect(screen.queryByText('Available')).not.toBeInTheDocument();

    expect(screen.getByText('Label')).toBeInTheDocument();
    expect(screen.getByText('*')).toBeInTheDocument();
    expect(screen.getByText('hint')).toBeInTheDocument();
    expect(screen.getByRole('textbox')).toHaveValue('test');
  });

  /**
   * TODO: re-add this test once errors are reimplemented
   */
  test.skip('renders an error', async () => {
    render();
    await waitForInput();

    await screen.findByText('Unavailable');

    expect(screen.getByText('error')).toBeInTheDocument();
  });

  test('Hides the regenerate label when disabled', async () => {
    render({ disabled: true, initialValues: {} });
    await waitForInput();

    expect(screen.queryByRole('button', { name: /regenerate/i })).not.toBeInTheDocument();
  });

  test('Regenerates the value based on the target field', async () => {
    // MSW v2 / undici use microtasks internally between request emission and handler
    // resolution. Faking `queueMicrotask` / `setImmediate` doesn't block completion but
    // stalls them long enough that each fetch here takes ~10s instead of ~100ms. Keep
    // them real so the file runs in single-digit seconds.
    jest.useFakeTimers({ doNotFake: ['queueMicrotask', 'setImmediate'] });
    const { user } = render({ initialValues: { name: 'foo' } });
    await waitForInput();

    expect(await screen.findByRole('textbox', { name: 'Label' })).not.toHaveValue('regenerated');
    await user.click(screen.getByRole('button', { name: /regenerate/i }));
    await waitFor(() => expect(screen.queryByTestId('loading-wrapper')).not.toBeInTheDocument());

    expect(screen.getByRole('textbox', { name: 'Label' })).toHaveValue('regenerated');
    jest.useRealTimers();
  });

  test('If the field is required and the value is empty it should automatically fill it', async () => {
    render({
      initialValues: {},
      required: true,
    });
    await waitForInput();

    await waitFor(() =>
      expect(screen.getByRole('textbox', { name: 'Label' })).toHaveValue('regenerated')
    );
  });

  test('If the field is required and the value is not empty it should not automatically fill it', async () => {
    render({
      initialValues: {
        name: 'Title',
      },
      required: true,
    });
    await waitForInput();

    expect(screen.getByRole('textbox', { name: 'Label' })).not.toHaveValue('regenerated');
  });

  test('Checks the availability', async () => {
    const { user } = render({
      required: true,
      initialValues: {
        name: 'init',
      },
    });
    await waitForInput();

    // The value wasn't changed so the availability check should not be shown
    expect(screen.queryByText('Available')).not.toBeInTheDocument();
    expect(screen.queryByText('Unvailable')).not.toBeInTheDocument();

    // MSW v2 / undici use microtasks internally between request emission and handler
    // resolution. Faking `queueMicrotask` / `setImmediate` doesn't block completion but
    // stalls them long enough that each fetch here takes ~10s instead of ~100ms. Keep
    // them real so the file runs in single-digit seconds.
    jest.useFakeTimers({ doNotFake: ['queueMicrotask', 'setImmediate'] });
    const input = screen.getByRole('textbox');
    await user.clear(input);
    await user.type(input, 'not-taken');

    // Skip debouncing delay
    act(() => {
      jest.advanceTimersByTime(4000);
    });

    await waitFor(() => expect(screen.queryByTestId('loading-wrapper')).not.toBeInTheDocument());
    expect(await screen.findByText(/^Available$/)).toBeInTheDocument();

    // Change the value to make it unavailable
    await user.type(input, 'taken');
    act(() => {
      jest.advanceTimersByTime(4000);
    });
    expect(await screen.findByText(/^Unavailable$/)).toBeInTheDocument();

    jest.runOnlyPendingTimers();
    jest.useRealTimers();
  });

  test('reserves space for availability feedback and truncates long UID values', async () => {
    jest.useFakeTimers({ doNotFake: ['queueMicrotask', 'setImmediate'] });
    server.use(
      http.post('/content-manager/uid/check-availability', () =>
        HttpResponse.json({ isAvailable: false })
      )
    );

    const { user } = render({
      required: true,
      initialValues: {
        name: 'init',
      },
    });
    await waitForInput();

    const input = screen.getByRole('textbox');
    await user.clear(input);
    await user.type(input, 'this-is-a-very-long-uid-value-that-is-already-used');

    act(() => {
      jest.advanceTimersByTime(4000);
    });

    const availability = await screen.findByText(/^Unavailable$/);
    const availabilityContainer = availability.parentElement;

    if (!availabilityContainer) {
      throw new Error('Expected availability feedback to have a container');
    }

    expect(window.getComputedStyle(availabilityContainer).position).not.toBe('absolute');
    expect(window.getComputedStyle(input).textOverflow).toBe('ellipsis');

    jest.runOnlyPendingTimers();
    jest.useRealTimers();
  });

  test('Does not check availability when a changed value is cleared', async () => {
    // MSW v2 / undici use microtasks internally between request emission and handler
    // resolution. Faking `queueMicrotask` / `setImmediate` doesn't block completion but
    // stalls them long enough that each fetch here takes ~10s instead of ~100ms. Keep
    // them real so the file runs in single-digit seconds.
    jest.useFakeTimers({ doNotFake: ['queueMicrotask', 'setImmediate'] });
    let availabilityChecks = 0;
    server.use(
      http.post('/content-manager/uid/check-availability', () => {
        availabilityChecks += 1;

        return HttpResponse.json({ isAvailable: false });
      })
    );

    const { user } = render({
      required: true,
      initialValues: {
        name: 'init',
      },
    });
    await waitForInput();

    const input = screen.getByRole('textbox');
    await user.clear(input);

    act(() => {
      jest.advanceTimersByTime(4000);
    });
    await Promise.resolve();

    expect(availabilityChecks).toBe(0);
    expect(screen.queryByText('Available')).not.toBeInTheDocument();
    expect(screen.queryByText('Unavailable')).not.toBeInTheDocument();

    jest.runOnlyPendingTimers();
    jest.useRealTimers();
  });

  test('Does not check the initial availability without a value', async () => {
    render({
      required: true,
      initialValues: {
        name: '',
      },
    });
    await waitForInput();

    expect(screen.queryByText('Available')).not.toBeInTheDocument();
    expect(screen.queryByText('Unavailable')).not.toBeInTheDocument();
  });

  test.each([
    ['the document being edited', 'collection-types/api::address.address/12345', '12345', false],
    ['the document of a single type', 'single-types/api::address.address', '12345', false],
    ['no document when creating', 'collection-types/api::address.address/create', undefined, false],
    [
      'no document when cloning',
      'collection-types/api::address.address/clone/12345',
      undefined,
      false,
    ],
    [
      'the document of a relation modal opened when cloning',
      'collection-types/api::address.address/clone/12345',
      '12345',
      true,
    ],
  ])('Sends %s with the generate request', async (_label, path, expected, inRelationModal) => {
    jest.useFakeTimers({ doNotFake: ['queueMicrotask', 'setImmediate'] });
    let body: { documentId?: string } = { documentId: 'no request yet' };
    server.use(
      http.get('/content-manager/single-types/:uid', () =>
        HttpResponse.json({ data: { documentId: '12345', id: 1 }, meta: {} })
      ),
      http.post<never, { documentId?: string }>(
        '/content-manager/uid/generate',
        async ({ request }) => {
          body = await request.json();

          return HttpResponse.json({ data: 'regenerated' });
        }
      )
    );

    const { user } = render({
      initialEntry: `/content-manager/${path}`,
      inRelationModal,
    });
    await waitForInput();

    await waitFor(async () => {
      await user.click(screen.getByRole('button', { name: /regenerate/i }));
      expect(body.documentId).toBe(expected);
    });
  });

  test.each([
    ['Checks the unchanged value when cloning', false, 1],
    ['Does not check the unchanged value in a relation modal opened when cloning', true, 0],
  ])('%s', async (_label, inRelationModal, expected) => {
    let availabilityChecks = 0;
    server.use(
      http.post('/content-manager/uid/check-availability', () => {
        availabilityChecks += 1;

        return HttpResponse.json({ isAvailable: false });
      })
    );

    render({
      initialEntry: '/content-manager/collection-types/api::address.address/clone/12345',
      inRelationModal,
    });
    await waitForInput();
    await act(async () => {
      await new Promise((resolve) => {
        setTimeout(resolve, 500);
      });
    });

    expect(availabilityChecks).toBe(expected);
    expect(screen.queryAllByText('Unavailable')).toHaveLength(expected);
  });
});
