import { render, screen } from '@strapi/admin/strapi-admin/test';
import { Modal } from '@strapi/design-system';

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
});
