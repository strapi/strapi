import { render, screen } from '@strapi/admin/strapi-admin/test';

import { AttributeRow } from '../AttributeRow';

import type { AttributeRowProps } from '../AttributeRow';

jest.mock('../DataManager/useDataManager', () => ({
  useDataManager: jest.fn(() => ({
    isInDevelopmentMode: true,
    removeAttribute: jest.fn(),
    contentTypes: {
      'api::a-thing.a-thing': {
        uid: 'api::a-thing.a-thing',
        modelType: 'contentType',
        kind: 'collectionType',
        status: 'UNCHANGED',
        info: { displayName: 'aThing' },
        attributes: [],
      },
    },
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

jest.mock('../FormModalNavigation/useFormModalNavigation', () => ({
  useFormModalNavigation: jest.fn(() => ({
    onOpenModalEditField: jest.fn(),
    onOpenModalEditCustomField: jest.fn(),
  })),
}));

// The nested lists render their own rows and are not what these tests are about.
jest.mock('../ComponentList', () => ({ ComponentList: () => null }));
jest.mock('../DynamicZoneList', () => ({ DynamicZoneList: () => null }));

const parentType = {
  uid: 'api::article.article',
  modelType: 'contentType',
  kind: 'collectionType',
  status: 'UNCHANGED',
  info: { displayName: 'Article' },
  attributes: [],
} as unknown as AttributeRowProps['type'];

const renderRow = (item: Record<string, unknown>) =>
  render(
    <AttributeRow
      item={{ id: 'field', index: 0, ...item } as unknown as AttributeRowProps['item']}
      type={parentType}
    />
  );

describe('CTB | AttributeRow', () => {
  it('shows the related content type display name with the casing it was given', async () => {
    renderRow({
      name: 'thing',
      type: 'relation',
      relation: 'oneToOne',
      target: 'api::a-thing.a-thing',
    });

    expect(await screen.findByRole('link', { name: 'aThing' })).toBeInTheDocument();
  });

  it('shows the component display name with the casing it was given', async () => {
    renderRow({
      name: 'comp',
      type: 'component',
      component: 'default.a-comp',
      repeatable: false,
    });

    expect(await screen.findByRole('link', { name: 'aComp' })).toBeInTheDocument();
  });
});
