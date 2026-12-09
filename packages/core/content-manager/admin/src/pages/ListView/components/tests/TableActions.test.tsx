import { render, screen } from '@tests/utils';

import { DEFAULT_TABLE_ROW_ACTIONS } from '../TableActions';

import type { DocumentActionProps } from '../../../../content-manager';

jest.mock('../../../../features/DocumentRBAC', () => ({
  useDocumentRBAC: (_name: string, selector: (state: { canRead: boolean }) => unknown) =>
    selector({ canRead: true }),
}));

const OpenInNewTabAction = DEFAULT_TABLE_ROW_ACTIONS.find(
  (action) => action.name === 'OpenInNewTabAction'
)!;

const props: DocumentActionProps = {
  activeTab: 'draft',
  collectionType: 'collection-types',
  documentId: 'doc-a',
  model: 'api::article.article',
};

const Action = () => {
  const action = OpenInNewTabAction(props);

  return (
    <button type="button" onClick={() => action?.onClick?.({} as React.SyntheticEvent)}>
      {action?.label}
    </button>
  );
};

describe('OpenInNewTabAction', () => {
  it('opens the entry in a new tab that gets a copy of this tab sessionStorage', async () => {
    const tab = { opener: window } as unknown as Window;
    const open = jest.spyOn(window, 'open').mockReturnValue(tab);
    const { user } = render(<Action />, {
      initialEntries: ['/content-manager/collection-types/api::article.article'],
    });

    await user.click(screen.getByRole('button', { name: 'Open in new tab' }));

    // `noreferrer` would imply `noopener` too
    expect(open).toHaveBeenCalledWith(expect.stringContaining('doc-a'), '_blank');
    expect(tab.opener).toBeNull();
    open.mockRestore();
  });
});
