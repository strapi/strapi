import { Modal } from '@strapi/design-system';
import { render, screen, server, waitFor } from '@tests/utils';
import { http, HttpResponse } from 'msw';

import { BulkLocalePublishAction, BulkLocaleUnpublishAction } from '../CMHeaderActions';

import type { DocumentActionComponent } from '@strapi/content-manager/strapi-admin';

const REQUIRED = 'This value is required.';

const mockPublishMany = jest.fn();
// Stable, like the memoized `validate` of the real hook
const mockDocument = {
  schema: { options: { draftAndPublish: true } },
  validate: (document: { headline?: string | null }) =>
    document.headline ? null : { headline: REQUIRED },
};

jest.mock('@strapi/content-manager/strapi-admin', () => ({
  unstable_useDocument: () => mockDocument,
  unstable_useDocumentActions: () => ({ publishMany: mockPublishMany, unpublishMany: jest.fn() }),
  buildValidParams: (query: unknown) => query,
}));

jest.mock('../../hooks/useI18n', () => ({
  useI18n: () => ({ hasI18n: true, canPublish: ['en', 'fr', 'de', 'es'] }),
}));

const DRAFTS: Record<string, { headline: string | null }> = {
  fr: { headline: null },
  de: { headline: 'Sommerführer' },
};

const requestedLocales: Array<string | null> = [];

const ACTION_PROPS = {
  activeTab: 'draft',
  collectionType: 'collection-types',
  documentId: 'doc-1',
  model: 'api::article.article',
  document: { id: 1, documentId: 'doc-1', locale: 'en', status: 'draft', headline: 'Summer guide' },
  meta: {
    availableLocales: [
      { locale: 'fr', status: 'draft' },
      { locale: 'de', status: 'draft' },
      { locale: 'es', status: 'published' },
    ],
    availableStatus: [],
  },
} as unknown as Parameters<DocumentActionComponent>[0];

/**
 * Opens the action's modal the way the edit view does: `onClick` first, then the dialog.
 */
const ActionButton = ({ action }: { action: DocumentActionComponent }) => {
  const description = action(ACTION_PROPS);

  if (description?.dialog?.type !== 'modal') {
    return null;
  }

  const { title, content, footer, onClose } = description.dialog;
  const Content = content as React.ComponentType<{ onClose: () => void }>;
  const Footer = footer as React.ComponentType<{ onClose: () => void }>;

  return (
    <Modal.Root onOpenChange={(isOpen) => !isOpen && onClose?.()}>
      <Modal.Trigger>
        <button onClick={(event) => description.onClick?.(event)}>Open</button>
      </Modal.Trigger>
      <Modal.Content>
        <Modal.Title>{title}</Modal.Title>
        <Content onClose={() => {}} />
        <Footer onClose={() => {}} />
      </Modal.Content>
    </Modal.Root>
  );
};

const getRow = (locale: string) =>
  screen.getByRole('checkbox', { name: `Select ${locale}` }).closest('tr')!;

describe('BulkLocaleAction', () => {
  beforeEach(() => {
    requestedLocales.length = 0;
    mockPublishMany.mockClear();

    server.use(
      http.get('/content-manager/collection-types/:model/:documentId', ({ request }) => {
        const locale = new URL(request.url).searchParams.get('locale');
        requestedLocales.push(locale);

        return HttpResponse.json({ data: { documentId: 'doc-1', ...DRAFTS[locale!] }, meta: {} });
      })
    );
  });

  it('shows the errors of the locales that are not open in the edit view', async () => {
    const { user } = render(<ActionButton action={BulkLocalePublishAction} />);
    await user.click(screen.getByRole('button', { name: 'Open' }));

    await waitFor(() => expect(getRow('fr')).toHaveTextContent(`headline: ${REQUIRED}`));
    expect(getRow('en')).toHaveTextContent('Ready to publish');
    expect(getRow('de')).toHaveTextContent('Ready to publish');
    expect(getRow('es')).toHaveTextContent('Already Published');
  });

  it('only publishes the selected locales without errors', async () => {
    const { user } = render(<ActionButton action={BulkLocalePublishAction} />);
    await user.click(screen.getByRole('button', { name: 'Open' }));
    await waitFor(() => expect(getRow('fr')).toHaveTextContent(REQUIRED));

    await user.click(screen.getByRole('checkbox', { name: 'Select fr' }));
    expect(screen.getByRole('button', { name: 'Publish' })).toBeDisabled();

    await user.click(screen.getByRole('checkbox', { name: 'Select de' }));
    await user.click(screen.getByRole('button', { name: 'Publish' }));

    expect(mockPublishMany).toHaveBeenCalledWith(
      expect.objectContaining({ params: expect.objectContaining({ locale: ['de'] }) })
    );
  });

  it('loads the drafts of the unpublished locales each time the modal opens', async () => {
    const { user } = render(<ActionButton action={BulkLocalePublishAction} />);
    expect(requestedLocales).toEqual([]);

    await user.click(screen.getByRole('button', { name: 'Open' }));
    await waitFor(() => expect(getRow('fr')).toHaveTextContent(REQUIRED));
    expect(requestedLocales.sort()).toEqual(['de', 'fr']);

    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Open' }));
    await waitFor(() => expect(requestedLocales.sort()).toEqual(['de', 'de', 'fr', 'fr']));
  });

  it.each([
    ['is refused', () => new HttpResponse(null, { status: 403 })],
    ['fails', () => HttpResponse.error()],
  ])('still checks the other locales when the request for one %s', async (_, respond) => {
    server.use(
      http.get('/content-manager/collection-types/:model/:documentId', ({ request }) =>
        new URL(request.url).searchParams.get('locale') === 'fr'
          ? HttpResponse.json({ data: { documentId: 'doc-1', headline: null }, meta: {} })
          : respond()
      )
    );

    const { user } = render(<ActionButton action={BulkLocalePublishAction} />);
    await user.click(screen.getByRole('button', { name: 'Open' }));

    await waitFor(() => expect(getRow('fr')).toHaveTextContent(REQUIRED));
    expect(getRow('de')).toHaveTextContent('Ready to publish');
  });

  it('does not publish a locale before its draft is checked', async () => {
    let sendDrafts = () => {};
    const isReady = new Promise<void>((resolve) => {
      sendDrafts = resolve;
    });
    server.use(
      http.get('/content-manager/collection-types/:model/:documentId', async () => {
        await isReady;

        return HttpResponse.json({ data: { documentId: 'doc-1', headline: 'Title' }, meta: {} });
      })
    );

    const { user } = render(<ActionButton action={BulkLocalePublishAction} />);
    await user.click(screen.getByRole('button', { name: 'Open' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select fr' }));

    expect(getRow('fr')).toHaveTextContent('Checking the required fields');
    expect(screen.getByRole('button', { name: /Publish/ })).toBeDisabled();

    sendDrafts();
    await waitFor(() => expect(getRow('fr')).toHaveTextContent('Ready to publish'));
    expect(screen.getByRole('button', { name: 'Publish' })).toBeEnabled();
  });

  it('does not load drafts to unpublish locales', async () => {
    const { user } = render(<ActionButton action={BulkLocaleUnpublishAction} />);
    await user.click(screen.getByRole('button', { name: 'Open' }));

    expect(await screen.findByText('Ready to unpublish')).toBeInTheDocument();
    expect(requestedLocales).toEqual([]);
  });
});
