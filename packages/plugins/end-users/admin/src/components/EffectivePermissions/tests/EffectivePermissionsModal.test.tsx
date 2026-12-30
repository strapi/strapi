import { within } from '@testing-library/react';
import { render, screen, server } from '@tests/utils';
import { http, HttpResponse } from 'msw';

import { ARTICLE, CATEGORY, LAYOUT, PREMIUM } from '../../../pages/Roles/tests/fixtures';
import { EffectivePermissionsModal } from '../EffectivePermissionsModal';

import type { ConditionListItem } from '../../../../../shared/contracts/conditions';
import type { RoleDetail } from '../../../../../shared/contracts/roles';
import type { EffectivePermissions } from '../../../../../shared/contracts/user-security';

const PRO_ONLY: ConditionListItem = {
  name: 'api::pro-only',
  displayName: 'Pro only',
  subjects: [ARTICLE],
  source: 'builder',
  params: [],
  stamp: false,
  lockedFields: false,
  usedBy: 1,
  usedByRoles: [],
  editable: true,
  builder: {
    version: 2,
    slug: 'pro-only',
    displayName: 'Pro only',
    appliesTo: { kind: 'types', types: [ARTICLE] },
    inputs: [],
    who: {
      match: 'all',
      checks: [
        {
          kind: 'attribute',
          source: 'profile',
          attribute: 'plan',
          operator: '$eq',
          value: { kind: 'fixed', value: 'pro' },
        },
      ],
    },
    which: { kind: 'group', match: 'all', items: [] },
    onSave: { stamp: [], locked: [] },
  },
};

const IS_OWNER: ConditionListItem = {
  name: 'plugin::end-users.is-owner',
  displayName: 'Is owner',
  subjects: [ARTICLE],
  source: 'builtin',
  params: [],
  stamp: false,
  lockedFields: false,
  usedBy: 0,
  usedByRoles: [],
  editable: false,
};

/** A second role that grants Category: Premium grants Article */
const CATEGORY_READER: RoleDetail = {
  ...PREMIUM,
  documentId: 'c1',
  name: 'Category reader',
  permissions: [
    {
      documentId: 'c-1',
      action: `${CATEGORY}.find`,
      subject: null,
      properties: { fields: ['name'] },
      conditions: [],
    },
  ],
};

const EFFECTIVE: EffectivePermissions = {
  roles: [
    { documentId: 'p1', name: 'Premium member', type: 'custom' },
    { documentId: 'c1', name: 'Category reader', type: 'custom' },
  ],
  routes: [],
  subjects: {
    [ARTICLE]: {
      find: {
        fields: ['title', 'body', 'slug', 'cover', 'author'],
        conditions: [PRO_ONLY.name, IS_OWNER.name],
        populateDepth: 2,
      },
      'read-drafts': { fields: null, conditions: [], populateDepth: null },
      update: { fields: null, conditions: [], populateDepth: null },
    },
    [CATEGORY]: { find: { fields: ['name'], conditions: [], populateDepth: null } },
  },
};

const serve = (effective: EffectivePermissions = EFFECTIVE) => {
  const roles = [PREMIUM, CATEGORY_READER];

  server.use(
    http.get('/end-users/users/u1/effective-permissions', () =>
      HttpResponse.json({ data: effective })
    ),
    http.get('/end-users/permissions/layout', () => HttpResponse.json({ data: LAYOUT })),
    http.get('/end-users/conditions', () => HttpResponse.json({ data: [PRO_ONLY, IS_OWNER] })),
    http.get('/end-users/conditions/builder-layout', () =>
      HttpResponse.json({
        data: { contentTypes: [], userAttributes: [], profileAttributes: [], roles: [] },
      })
    ),
    http.get('/end-users/roles/:documentId', ({ params }) =>
      HttpResponse.json({ data: roles.find(({ documentId }) => documentId === params.documentId) })
    )
  );
};

const renderModal = (props: Partial<React.ComponentProps<typeof EffectivePermissionsModal>> = {}) =>
  render(<EffectivePermissionsModal documentId="u1" open onClose={jest.fn()} {...props} />);

describe('EffectivePermissionsModal', () => {
  it('groups permissions by type, the first one open, and names the role each comes from', async () => {
    serve();
    const { user } = renderModal();

    const article = await screen.findByRole('region', { name: 'Article' });

    // The roles, as chips
    expect(screen.getByText('Roles')).toBeVisible();
    expect(screen.getAllByText('Premium member')[0]).toBeVisible();

    // The other type waits behind its heading
    expect(screen.queryByRole('region', { name: 'Category' })).not.toBeInTheDocument();

    // One row per action the user holds on the type, with the role it comes from (read per role,
    // so it appears once the roles are loaded)
    const find = within(article).getByRole('row', { name: /Find/ });

    expect(within(find).getByText('title, body, slug')).toBeVisible();
    expect(within(find).getByText('+2 more')).toBeVisible();
    expect(within(find).getByText('2 levels')).toBeVisible();
    expect(await within(find).findByText('Premium member')).toBeVisible();
    expect(within(article).queryByText('Category reader')).not.toBeInTheDocument();

    const readDrafts = within(article).getByRole('row', { name: /Read drafts/ });

    // Neither fields nor a depth apply to it
    expect(within(readDrafts).getAllByText('—')).toHaveLength(2);
    // Fields apply to Update, and mean nothing for an action that has none
    expect(
      within(within(article).getByRole('row', { name: /Update/ })).getByText('Every field')
    ).toBeVisible();
    expect(within(readDrafts).queryByText('Every field')).not.toBeInTheDocument();

    // The other role grants the other type
    await user.click(screen.getByRole('button', { name: 'Category' }));

    const category = await screen.findByRole('region', { name: 'Category' });

    expect(await within(category).findByText('Category reader')).toBeVisible();
    expect(within(category).queryByText('Premium member')).not.toBeInTheDocument();
  });

  it('says so for a user with no role, and for roles that grant nothing', async () => {
    serve({ roles: [], routes: [], subjects: {} });

    const none = renderModal();

    expect(
      await screen.findByText('This user has no role and cannot access any content.')
    ).toBeVisible();
    none.unmount();

    serve({
      roles: [{ documentId: 'n1', name: 'Newsletter', type: 'custom' }],
      routes: [],
      subjects: {},
    });
    renderModal();

    expect(await screen.findByText('Newsletter')).toBeVisible();
    expect(
      screen.getByText("None of this user's roles gives access to any content.")
    ).toBeVisible();
  });

  it('says so when the permissions could not be loaded', async () => {
    server.use(
      http.get('/end-users/users/u1/effective-permissions', () =>
        HttpResponse.json(
          { error: { status: 500, name: 'Error', message: 'boom' } },
          { status: 500 }
        )
      )
    );
    renderModal();

    expect(
      await screen.findByText("This user's permissions could not be loaded. Close and try again.")
    ).toBeVisible();
  });

  it('quotes a builder condition through summarize', async () => {
    serve();
    renderModal();

    const article = await screen.findByRole('region', { name: 'Article' });

    expect(await within(article).findByText('Pro only')).toBeVisible();
    // The sentence summarize writes for the condition's Who check
    expect(
      await within(article).findByText(/Only for users who have a profile with plan is 'pro'/)
    ).toBeVisible();
    // A condition of code or the plugin is named, not quoted
    expect(within(article).getByText('Is owner')).toBeVisible();
  });

  it('has a Close in its footer, like the sessions dialog', async () => {
    serve();
    const onClose = jest.fn();
    const { user } = renderModal({ onClose });

    await screen.findByRole('region', { name: 'Article' });
    await user.click(screen.getByRole('button', { name: 'Close' }));

    expect(onClose).toHaveBeenCalled();
  });

  it('reads nothing while it is closed', async () => {
    let asked = false;

    serve();
    server.use(
      http.get('/end-users/users/u1/effective-permissions', () => {
        asked = true;

        return HttpResponse.json({ data: EFFECTIVE });
      })
    );

    renderModal({ open: false });

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(asked).toBe(false);
  });
});
