import { Form } from '@strapi/admin/strapi-admin';
import { render as renderRTL, screen, waitFor, fireEvent, act } from '@tests/utils';
import { Route, Routes } from 'react-router-dom';

import { CopiedComponentsProvider } from '../../Component/CopiedComponents';
import { DynamicZone, DynamicZoneProps } from '../Field';

import type { ComponentCopyModalProps } from '../../Component/ComponentCopyModal';

/**
 * We _could_ unmock this and use it, but it requires more
 * harnessing then is necessary and it's not worth it for these
 * tests when really we're focussing on dynamic zone behaviour.
 */
jest.mock('../../../InputRenderer', () => ({
  InputRenderer: () => 'INPUTS',
}));

const useDocMock = jest.fn();
const useDocumentMock = jest.fn();

jest.mock('../../../../../../hooks/useDocument', () => ({
  useDoc: (...args: unknown[]) => useDocMock(...args),
  useDocument: (...args: unknown[]) => useDocumentMock(...args),
}));

jest.mock('../../../../../../hooks/useDocumentLayout', () => ({
  useDocumentLayout: () => ({
    edit: {
      components: {
        'blog.test-como': { settings: { mainField: 'name' } },
      },
    },
  }),
}));

jest.mock('@strapi/admin/strapi-admin', () => ({
  ...jest.requireActual('@strapi/admin/strapi-admin'),
  useIsDesktop: jest.fn().mockReturnValue(true),
}));

/**
 * The copy itself is covered by the modal tests, here the modal hands the field ready-made copies
 * and reports what the field tells it.
 */
const mockModalProps = jest.fn();
const mockInsertResult = jest.fn();

jest.mock('../../Component/ComponentCopyModal', () => ({
  ComponentCopyModal: (props: ComponentCopyModalProps) => {
    mockModalProps(props);

    return (
      <div role="dialog" aria-label="copy modal">
        {[1, 2].map((count) => (
          <button
            key={count}
            type="button"
            onClick={() => {
              mockInsertResult(
                props.onInsert(
                  Array.from({ length: count }, (_, index) => ({
                    __component: props.componentUid,
                    name: `Copy ${index + 1}`,
                  }))
                )
              );
              props.onClose();
            }}
          >
            {`Insert ${count}`}
          </button>
        ))}
      </div>
    );
  },
}));

describe('DynamicZone', () => {
  beforeEach(() => {
    // Keep DocumentContext deterministic by avoiding RTK-query / schema fetch timing.
    useDocMock.mockReturnValue({
      collectionType: 'collectionType',
      model: 'api::address.address',
      id: 'create',
    });

    useDocumentMock.mockReturnValue({
      isLoading: false,
      components: {
        'blog.test-como': {
          category: 'blog',
          info: { displayName: 'test comp' },
          attributes: {
            name: { type: 'string', default: 'toto' },
          },
        },
        'seo.metadata': {
          category: 'seo',
          info: { displayName: 'metadata' },
          attributes: {},
        },
      },
    });
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  const defaultProps = {
    attribute: {
      type: 'dynamiczone',
      components: ['blog.test-como', 'seo.metadata'],
    },
    disabled: false,
    hint: 'dynamic description',
    label: 'dynamic zone',
    name: 'DynamicZoneComponent',
    type: 'dynamiczone',
  } satisfies DynamicZoneProps;

  const render = ({
    initialFormValues = {},
    ...props
  }: Partial<DynamicZoneProps> & { initialFormValues?: object } = {}) => ({
    ...renderRTL(<DynamicZone {...defaultProps} {...props} />, {
      renderOptions: {
        wrapper: ({ children }) => (
          <Routes>
            <Route
              path="/content-manager/:collectionType/:slug/:id"
              element={
                <Form initialValues={initialFormValues} method="POST" onSubmit={jest.fn()}>
                  <CopiedComponentsProvider>{children}</CopiedComponentsProvider>
                </Form>
              }
            />
          </Routes>
        ),
      },
      initialEntries: ['/content-manager/collectionType/api::address.address/create'],
    }),
  });

  const waitForQueryToFinish = async () => {
    // Wait for the button to be rendered (DocumentContext is mocked to be "ready").
    const addComponentButton = await screen.findByRole('button', { name: /Add a component to/i });
    expect(addComponentButton).toBeEnabled();
  };

  describe('rendering', () => {
    it('should render the label and description when there are no dynamic components', async () => {
      render();

      await waitForQueryToFinish();

      expect(screen.getByText('dynamic zone')).toBeInTheDocument();
      expect(screen.getByText('dynamic description')).toBeInTheDocument();
      expect(screen.getByText('(0)')).toBeInTheDocument();
      expect(screen.queryByRole('list')).not.toBeInTheDocument();
    });

    it('should render the AddComponentButton by default and render the ComponentPicker when that button is clicked', async () => {
      const { user } = render();

      await waitForQueryToFinish();

      const addComponentButton = screen.getByRole('button', { name: /Add a component to/i });

      expect(addComponentButton).toBeInTheDocument();

      await user.click(addComponentButton);

      expect(screen.getByText('Pick one component')).toBeInTheDocument();
    });

    it('should render the dynamic zone of components when there are dynamic components to render', async () => {
      render({
        initialFormValues: {
          DynamicZoneComponent: [
            {
              __temp_key__: '0',
              __component: 'blog.test-como',
              name: 'test',
            },
          ],
        },
      });

      await waitForQueryToFinish();

      expect(screen.getByText('dynamic zone')).toBeInTheDocument();
      expect(screen.getByText('dynamic description')).toBeInTheDocument();

      expect(screen.getByText('test comp - test')).toBeInTheDocument();
    });

    // Regression test for https://github.com/strapi/strapi/issues/26815
    it('should not crash when the dynamic zone value is null', async () => {
      render({
        initialFormValues: {
          DynamicZoneComponent: null,
        },
      });

      // Before the fix, a `null` value bypassed the `value = []` default and crashed
      // on `value.length` / `value.map`.
      await waitForQueryToFinish();

      expect(screen.getByRole('button', { name: /Add a component to/i })).toBeInTheDocument();
    });

    it('should ignore dynamic-zone component UIDs whose schema is unavailable', async () => {
      const { user } = render({
        attribute: {
          ...defaultProps.attribute,
          components: ['blog.test-como', 'shared.deleted-component'],
        },
      });

      await waitForQueryToFinish();

      await user.click(screen.getByRole('button', { name: /Add a component to/i }));

      expect(screen.getByRole('button', { name: 'test comp' })).toBeInTheDocument();
      expect(
        screen.queryByRole('button', { name: 'shared.deleted-component' })
      ).not.toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: 'test comp' }));

      expect(await screen.findByText('test comp - toto')).toBeInTheDocument();
    });

    it('should render a preview image in the picker for a component whose info defines one', async () => {
      useDocumentMock.mockReturnValue({
        isLoading: false,
        components: {
          'blog.test-comp': {
            category: 'blog',
            info: { displayName: 'test comp', preview: '/_component-screenshots/test.png' },
            attributes: {
              name: { type: 'string', default: 'toto' },
            },
          },
        },
      });

      const { user } = render({
        attribute: {
          ...defaultProps.attribute,
          components: ['blog.test-comp'],
        },
      });

      await waitForQueryToFinish();

      await user.click(screen.getByRole('button', { name: /Add a component to/i }));

      // info.preview must flow through Field -> ComponentCategory and render as an <img>.
      const preview = screen.getByAltText('test comp');
      expect(preview).toHaveAttribute('src', '/_component-screenshots/test.png');
    });
  });

  describe('callbacks', () => {
    it('should call the addComponentToDynamicZone callback when the AddComponentButton is clicked', async () => {
      const { user } = render();

      await waitForQueryToFinish();

      await user.click(screen.getByRole('button', { name: /Add a component to/i }));
      await user.click(
        screen.getByRole('button', {
          name: 'test comp',
        })
      );

      expect(await screen.findByText('test comp - toto')).toBeInTheDocument();
    });

    it('should call the removeComponentFromDynamicZone callback when the RemoveButton is clicked', async () => {
      const { user } = render({
        initialFormValues: {
          DynamicZoneComponent: [
            {
              __temp_key__: '0',
              __component: 'blog.test-como',
              name: 'test',
            },
          ],
        },
      });

      await waitForQueryToFinish();

      await user.click(screen.getByRole('button', { name: 'Delete - test' }));

      expect(screen.queryByText(/test comp/)).not.toBeInTheDocument();
    });
  });

  describe('side effects', () => {
    /**
     * TODO: re-add this test when errors are reimplemented
     */
    it.skip('should call the toggleNotification callback if the amount of dynamic components has hit its max and the user tries to add another', async () => {
      const { user, getByRole } = render({
        attribute: {
          ...defaultProps.attribute,
          max: 3,
        },
      });

      const addComponentButton = getByRole('button', { name: /Add a component to/i });

      await user.click(addComponentButton);

      await screen.findByText('Warning:');
    });
  });

  describe('Accessibility', () => {
    it('should have have description text', async () => {
      render({
        initialFormValues: {
          DynamicZoneComponent: [
            {
              __temp_key__: '0',
              __component: 'blog.test-como',
              name: 'test',
            },
          ],
        },
      });

      await waitForQueryToFinish();

      expect(screen.getByText('Press spacebar to grab and re-order')).toBeInTheDocument();
    });

    it('should update the live text when an item has been grabbed', async () => {
      const { user } = render({
        initialFormValues: {
          DynamicZoneComponent: [
            {
              __temp_key__: '0',
              __component: 'blog.test-como',
              name: 'test',
            },
          ],
        },
      });

      await waitForQueryToFinish();

      const [draggedItem] = screen.getAllByRole('button', { name: 'Drag' });

      await waitFor(() => {
        draggedItem.focus();
      });

      await user.keyboard('[Space]');

      expect(
        screen.getByText(
          /Press up and down arrow to change position, Spacebar to drop, Escape to cancel/
        )
      ).toBeInTheDocument();
    });

    it('should change the live text when an item has been moved', async () => {
      const { user } = render({
        initialFormValues: {
          DynamicZoneComponent: [
            {
              __temp_key__: '0',
              __component: 'blog.test-como',
              name: 'test',
            },
          ],
        },
      });

      await waitForQueryToFinish();

      const [draggedItem] = screen.getAllByRole('button', { name: 'Drag' });

      await waitFor(() => {
        draggedItem.focus();
      });

      await user.keyboard('[Space]');
      await user.keyboard('[ArrowDown]');

      expect(screen.getByText(/New position in list/)).toBeInTheDocument();
    });

    it('should change the live text when an item has been dropped', async () => {
      const { user } = render({
        initialFormValues: {
          DynamicZoneComponent: [
            {
              __temp_key__: 'a0',
              __component: 'blog.test-como',
              name: 'test',
            },
            {
              __temp_key__: 'a5',
              __component: 'blog.test-como',
              name: 'other',
            },
          ],
        },
      });

      await waitForQueryToFinish();

      const [draggedItem] = screen.getAllByRole('button', { name: 'Drag' });

      await waitFor(() => {
        draggedItem.focus();
      });

      await user.keyboard('[Space]');
      await user.keyboard('[ArrowDown]');
      await user.keyboard('[Space]');

      expect(screen.getByText(/dropped/)).toBeInTheDocument();
    });

    it('should change the live text after the reordering interaction has been cancelled', async () => {
      const { user } = render({
        initialFormValues: {
          DynamicZoneComponent: [
            {
              __temp_key__: '0',
              __component: 'blog.test-como',
              name: 'test',
            },
          ],
        },
      });

      await waitForQueryToFinish();

      const [draggedItem] = screen.getAllByRole('button', { name: 'Drag' });

      await waitFor(() => {
        draggedItem.focus();
      });

      await user.keyboard('[Space]');
      await user.keyboard('[Escape]');

      expect(screen.getByText(/Re-order cancelled/)).toBeInTheDocument();
    });
  });

  describe('copying existing content', () => {
    beforeEach(() => {
      // Copying is only offered on collection types.
      useDocMock.mockReturnValue({
        collectionType: 'collection-types',
        model: 'api::address.address',
        id: 'create',
      });
    });

    const openCopyModal = async (user: ReturnType<typeof render>['user']) => {
      await user.click(screen.getByRole('button', { name: /Add a component to/i }));
      await user.click(screen.getByRole('button', { name: 'test comp' }));
      await user.click(screen.getByRole('menuitem', { name: /Use existing content/ }));
    };

    it('should insert the copies, flag them and close the picker', async () => {
      const { user } = render({
        initialFormValues: {
          DynamicZoneComponent: [
            { __temp_key__: 'a0', __component: 'blog.test-como', name: 'existing', id: 1 },
          ],
        },
      });

      await waitForQueryToFinish();
      await openCopyModal(user);

      expect(mockModalProps).toHaveBeenCalledWith(
        expect.objectContaining({
          componentUid: 'blog.test-como',
          maxSelection: Infinity,
          mode: 'dynamiczone',
          selection: 'multiple',
          sourceFieldName: 'DynamicZoneComponent',
        })
      );

      await user.click(screen.getByRole('button', { name: 'Insert 2' }));

      expect(mockInsertResult).toHaveBeenLastCalledWith(true);
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(screen.queryByText('Pick one component')).not.toBeInTheDocument();
      expect(screen.getByText('test comp - Copy 1')).toBeInTheDocument();
      expect(screen.getByText('test comp - Copy 2')).toBeInTheDocument();
      expect(screen.getAllByText('Copied')).toHaveLength(2);

      // a component added empty is not flagged
      await user.click(screen.getByRole('button', { name: /Add a component to/i }));
      await user.click(screen.getByRole('button', { name: 'test comp' }));
      await user.click(screen.getByRole('menuitem', { name: /Empty component/ }));

      expect(await screen.findByText('test comp - toto')).toBeInTheDocument();
      expect(screen.getAllByText('Copied')).toHaveLength(2);
    });

    it('should tell the modal how many components can still be added and refuse more', async () => {
      const { user } = render({
        attribute: { ...defaultProps.attribute, max: 2 },
        initialFormValues: {
          DynamicZoneComponent: [
            { __temp_key__: 'a0', __component: 'blog.test-como', name: 'existing', id: 1 },
          ],
        },
      });

      await waitForQueryToFinish();
      await openCopyModal(user);

      expect(mockModalProps).toHaveBeenCalledWith(expect.objectContaining({ maxSelection: 1 }));

      // the safety net, should the modal still hand over too many copies
      await user.click(screen.getByRole('button', { name: 'Insert 2' }));

      expect(mockInsertResult).toHaveBeenLastCalledWith(false);
      expect(
        await screen.findByText('You have already reached the maximum number of fields')
      ).toBeInTheDocument();
      expect(screen.queryByText('test comp - Copy 1')).not.toBeInTheDocument();
    });
  });

  describe('forceOpen auto-expand', () => {
    afterEach(async () => {
      // Flush pending requestAnimationFrame callbacks scheduled by the forceOpen
      // effect. Without this, the rAF from test N leaks into test N+1 and can
      // interfere with its render.
      await act(async () => {
        await new Promise((r) => setTimeout(r, 0));
      });
    });

    it('should expand the new component accordion when adding to an empty zone', async () => {
      const { user } = render();

      await waitForQueryToFinish();

      await user.click(screen.getByRole('button', { name: /Add a component to/i }));
      await user.click(screen.getByRole('button', { name: 'test comp' }));

      // The newly added accordion should be expanded (its content is visible)
      expect(await screen.findByText('test comp - toto')).toBeInTheDocument();
    });

    it('should expand the new component when adding to a non-empty zone', async () => {
      const { user } = render({
        initialFormValues: {
          DynamicZoneComponent: [
            {
              __temp_key__: 'a0',
              __component: 'blog.test-como',
              name: 'existing',
              id: 1,
            },
          ],
        },
      });

      await waitForQueryToFinish();

      expect(screen.getByText('test comp - existing')).toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: /Add a component to/i }));
      await user.click(screen.getByRole('button', { name: 'test comp' }));

      // Both the existing and new component should be visible
      await waitFor(() => {
        const triggers = screen.getAllByRole('button', { name: /test comp/i });
        expect(triggers.length).toBe(2);
      });

      // The new component should have its accordion expanded (default name is 'toto')
      expect(await screen.findByText('test comp - toto')).toBeInTheDocument();
    });

    it('should forceOpen the inserted component when using "Add component above"', async () => {
      const { user } = render({
        initialFormValues: {
          DynamicZoneComponent: [
            {
              __temp_key__: 'a0',
              __component: 'blog.test-como',
              name: 'first',
              id: 1,
            },
            {
              __temp_key__: 'a5',
              __component: 'blog.test-como',
              name: 'second',
              id: 2,
            },
          ],
        },
      });

      await waitForQueryToFinish();

      expect(screen.getByText('test comp - first')).toBeInTheDocument();
      expect(screen.getByText('test comp - second')).toBeInTheDocument();

      // Open the "More actions" menu on the second component and add above
      const moreButtons = screen.getAllByRole('button', { name: 'More actions' });
      await user.click(moreButtons[1]);
      await user.click(screen.getByRole('menuitem', { name: 'Add component above' }));

      /**
       * @note – fireEvent is needed here (same pattern as existing DynamicComponent tests)
       */
      fireEvent.click(screen.getByRole('menuitem', { name: 'test comp' }));

      // There should now be 3 components (the inserted one between first and second)
      await waitFor(() => {
        const triggers = screen.getAllByRole('button', { name: /test comp/i });
        expect(triggers.length).toBe(3);
      });
    });
  });
});
