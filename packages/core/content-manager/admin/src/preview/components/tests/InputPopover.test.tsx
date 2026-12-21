import { render, screen } from '@tests/utils';

import { DocumentRBAC, useDocumentRBAC } from '../../../features/DocumentRBAC';
import { useShouldLockNonLocalizedField } from '../../../hooks/useI18nFieldLock';
import { InputPopover } from '../InputPopover';

import type { Permission } from '@strapi/admin/strapi-admin';
import type { Schema } from '@strapi/types';

const MODEL = 'api::article.article';

const schema = {
  attributes: {
    title: { type: 'string' },
    description: { type: 'text' },
    content: { type: 'blocks' },
    seo: { type: 'component', component: 'shared.seo', repeatable: false },
    sections: { type: 'component', component: 'shared.section', repeatable: true },
    dz: { type: 'dynamiczone', components: ['shared.section'] },
  },
};

const attributes: Record<string, Schema.Attribute.AnyAttribute> = {
  title: { type: 'string' },
  description: { type: 'text' },
  content: { type: 'blocks' },
  'seo.metaTitle': { type: 'string' },
  'seo.metaDescription': { type: 'string' },
  'sections.0.title': { type: 'string' },
  'dz.0.title': { type: 'string' },
};

let popoverPath = 'title';

jest.mock('../../pages/Preview', () => ({
  usePreviewContext: (_name: string, selector: (state: unknown) => unknown) =>
    selector({
      iframeRef: { current: { src: 'http://localhost:3000', getBoundingClientRect: () => ({}) } },
      popoverField: {
        path: popoverPath,
        attribute: attributes[popoverPath],
        position: { width: 0, height: 0, top: 0, left: 0 },
        blockIndex: popoverPath === 'content' ? 0 : null,
      },
      setPopoverField: jest.fn(),
      document: { documentId: 'doc' },
      schema,
      components: {},
    }),
}));

jest.mock('../../../pages/EditView/components/InputRenderer', () => ({
  InputRenderer: ({ name, disabled }: { name: string; disabled: boolean }) => (
    <span>{`${name} ${disabled ? 'disabled' : 'editable'}`}</span>
  ),
}));

jest.mock('../../../hooks/useI18nFieldLock', () => ({
  useShouldLockNonLocalizedField: jest.fn(() => false),
}));

const permission = (id: number, action: string, fields: string[]): Permission => ({
  id,
  action: `plugin::content-manager.explorer.${action}`,
  actionParameters: {},
  subject: MODEL,
  properties: { fields },
  conditions: [],
});

const ALL_FIELDS = [
  'title',
  'description',
  'content',
  'seo.metaTitle',
  'seo.metaDescription',
  'sections.title',
  'dz',
];

const RBACReady = () =>
  useDocumentRBAC('test', (rbac) => rbac.isLoading) ? null : <span>permissions ready</span>;

const renderPopover = async (path: string, updateFields: string[] | null) => {
  popoverPath = path;
  const permissions = [permission(1, 'read', ALL_FIELDS)];
  if (updateFields) {
    permissions.push(permission(2, 'update', updateFields));
  }

  render(
    <DocumentRBAC model={MODEL} permissions={permissions}>
      <RBACReady />
      {/* The mocked InputRenderer is the only reader of the document response */}
      <InputPopover
        documentResponse={{} as Parameters<typeof InputPopover>[0]['documentResponse']}
      />
    </DocumentRBAC>,
    { providerOptions: { permissions: () => permissions } }
  );
  // Every field is disabled while permissions load, so assert only once they have
  await screen.findByText('permissions ready');
};

describe('<InputPopover />', () => {
  beforeEach(() => {
    jest.mocked(useShouldLockNonLocalizedField).mockReturnValue(false);
  });

  it('disables the field when the user can read the type but not update it', async () => {
    await renderPopover('title', null);

    expect(screen.getByText('title disabled')).toBeInTheDocument();
  });

  it('disables only the fields the user cannot update', async () => {
    await renderPopover('description', ['title']);

    expect(screen.getByText('description disabled')).toBeInTheDocument();
  });

  it.each([
    ['title', ALL_FIELDS],
    ['content', ['content']],
    ['seo.metaTitle', ['seo.metaTitle']],
    ['sections.0.title', ['sections.title']],
    ['dz.0.title', ['dz']],
  ])('keeps %s editable when the user can update it', async (path, updateFields) => {
    await renderPopover(path, updateFields);

    expect(screen.getByText(`${path} editable`)).toBeInTheDocument();
  });

  it.each([
    ['content', ['title']],
    ['seo.metaDescription', ['seo.metaTitle']],
    ['sections.0.title', ['title']],
    ['dz.0.title', ['title']],
  ])('disables %s when the user cannot update it', async (path, updateFields) => {
    await renderPopover(path, updateFields);

    expect(screen.getByText(`${path} disabled`)).toBeInTheDocument();
  });

  it('keeps the lock of non-localized fields when the user can update them', async () => {
    jest.mocked(useShouldLockNonLocalizedField).mockReturnValue(true);
    await renderPopover('title', ALL_FIELDS);

    expect(screen.getByText('title disabled')).toBeInTheDocument();
  });
});
