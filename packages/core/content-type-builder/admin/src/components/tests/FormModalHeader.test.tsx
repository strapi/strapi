import { render, screen } from '@strapi/admin/strapi-admin/test';
import { Modal } from '@strapi/design-system';

import { useDataManager } from '../DataManager/useDataManager';
import { FormModalHeader } from '../FormModalHeader';

import type { Internal } from '@strapi/types';

jest.mock('../DataManager/useDataManager', () => ({
  useDataManager: jest.fn(() => ({ components: {}, contentTypes: {} })),
}));

jest.mock('../FormModalNavigation/useFormModalNavigation', () => ({
  useFormModalNavigation: jest.fn(() => ({ onOpenModalAddField: jest.fn() })),
}));

// The schema is gone, e.g. its creation was undone while the field modal was still open.
const missingUid: Internal.UID.ContentType = 'api::article.article';

const renderHeader = (modalType: string) =>
  render(
    <Modal.Root open>
      <Modal.Content>
        <Modal.Title>Field modal</Modal.Title>
        <FormModalHeader
          actionType="create"
          attributeName="title"
          attributeType="text"
          contentTypeKind="collectionType"
          dynamicZoneTarget=""
          forTarget="contentType"
          modalType={modalType}
          targetUid={missingUid}
        />
      </Modal.Content>
    </Modal.Root>
  );

describe('CTB | FormModalHeader', () => {
  it('renders the attribute header when the target schema no longer exists', async () => {
    renderHeader('attribute');

    expect(await screen.findByText('Title')).toBeInTheDocument();
  });

  it('renders the choose attribute header when the target schema no longer exists', async () => {
    renderHeader('chooseAttribute');

    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });

  it('shows the component display name with the casing it was given', async () => {
    jest.mocked(useDataManager).mockReturnValue({
      components: {
        'default.a-comp': {
          uid: 'default.a-comp',
          category: 'default',
          modelType: 'component',
          info: { displayName: 'aComp' },
          attributes: [],
        },
      },
      contentTypes: {},
    } as unknown as ReturnType<typeof useDataManager>);

    render(
      <Modal.Root open>
        <Modal.Content>
          <Modal.Title>Field modal</Modal.Title>
          <FormModalHeader
            actionType="create"
            attributeName="title"
            attributeType="text"
            contentTypeKind="collectionType"
            dynamicZoneTarget=""
            forTarget="component"
            modalType="attribute"
            targetUid="default.a-comp"
          />
        </Modal.Content>
      </Modal.Root>
    );

    expect(await screen.findByText('aComp (Default - aComp)')).toBeInTheDocument();
    expect(screen.getByText('Title')).toBeInTheDocument();
  });
});
