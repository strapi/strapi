import React from 'react';

import { render, screen } from '@tests/utils';

import { capitalise } from '../../../../../../utils/strings';
import { isPermissionWithinCeiling } from '../../utils/createPermissionChecker';
import { Permissions, type PermissionsAPI } from '../Permissions';

import layout from './test-data.json';

import type { SubjectProperty } from '../../../../../../../../shared/contracts/permissions';
import type { Permission as AuthPermission } from '../../../../../../features/Auth';
import type { UID } from '@strapi/types';

const COLUMN_HEADERS = ['Create', 'Read', 'Update', 'Delete', 'Publish'];

const COLLECTION_TYPES = layout.sections.collectionTypes.subjects.map(
  (subject) => subject.uid.split('.')[1]
);

const ADDRESS_FIELDS: string[] =
  layout.sections.collectionTypes.subjects[0].properties[0].children.map((child) => child.label);

describe('Permissions', () => {
  it('should render correctly with no user interaction', async () => {
    render(<Permissions layout={layout} />);

    expect(screen.getByRole('tablist', { name: 'Tabs Permissions' })).toBeInTheDocument();

    expect(screen.getByRole('tab', { name: 'Collection Types' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Single Types' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Plugins' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Settings' })).toBeInTheDocument();

    expect(screen.getByRole('tabpanel', { name: 'Collection Types' })).toBeInTheDocument();

    COLUMN_HEADERS.forEach((head) =>
      expect(
        screen.getByRole('checkbox', { name: `Select all ${head} permissions` })
      ).toBeInTheDocument()
    );

    COLLECTION_TYPES.forEach((type) =>
      expect(
        screen.getByRole('checkbox', { name: `Select all ${capitalise(type)} permissions` })
      ).toBeInTheDocument()
    );

    COLLECTION_TYPES.forEach((type) =>
      COLUMN_HEADERS.forEach((head) => {
        if (type === 'address' && head === 'Publish') {
          return;
        }

        expect(
          screen.getByRole('checkbox', { name: `Select ${head} ${type} permission` })
        ).toBeInTheDocument();
      })
    );

    COLLECTION_TYPES.forEach((type) =>
      expect(screen.getByRole('button', { name: capitalise(type) })).toBeInTheDocument()
    );
  });

  it("should render the a content-type's subject accordion panel when selected", async () => {
    const { user } = render(<Permissions layout={layout} />);

    await user.click(screen.getByRole('button', { name: capitalise(COLLECTION_TYPES[0]) }));

    ADDRESS_FIELDS.forEach((field) => {
      expect(
        screen.getByRole('checkbox', { name: `Select all ${field} permissions` })
      ).toBeInTheDocument();

      COLUMN_HEADERS.filter((head) => head !== 'Publish' && head !== 'Delete').forEach((head) => {
        expect(
          screen.getByRole('checkbox', { name: `Select ${field} ${head} permission` })
        ).toBeInTheDocument();
      });
    });

    await user.click(screen.getByRole('button', { name: 'repeat_req_min' }));

    COLUMN_HEADERS.filter((head) => head !== 'Publish' && head !== 'Delete').forEach((head) => {
      expect(
        screen.getByRole('checkbox', { name: `Select repeat_req_min name ${head} permission` })
      ).toBeInTheDocument();
    });
  });

  it("should not render anything in the plugins tab because it's empty", async () => {
    const { user } = render(<Permissions layout={layout} />);

    await user.click(screen.getByRole('tab', { name: 'Plugins' }));

    expect(await screen.findByRole('tabpanel', { name: 'Plugins' })).toBeInTheDocument();

    expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
  });

  it('should render the settings tab as expected', async () => {
    const { user } = render(<Permissions layout={layout} />);

    await user.click(screen.getByRole('tab', { name: 'Settings' }));

    expect(await screen.findByRole('tabpanel', { name: 'Settings' })).toBeInTheDocument();

    [
      'Email email settings',
      'Media library media library settings',
      'Internationalization Internationalization settings',
    ].forEach((setting) => {
      expect(screen.getByRole('button', { name: setting })).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: 'Email email settings' }));

    expect(await screen.findByRole('checkbox', { name: 'Select all' })).toBeInTheDocument();

    expect(
      screen.getByRole('checkbox', { name: 'Access the Email Settings page' })
    ).toBeInTheDocument();
  });

  it('should keep a settings section disabled by config visible, editable and marked', async () => {
    const layoutWithAuditLogs = {
      ...layout,
      sections: {
        ...layout.sections,
        settings: [
          ...layout.sections.settings,
          {
            displayName: 'Read',
            category: 'audit logs',
            subCategory: 'options',
            action: 'admin::audit-logs.read',
            disabledByConfig: true,
          },
          {
            displayName: 'Export',
            category: 'audit logs',
            subCategory: 'options',
            action: 'admin::audit-logs.export',
            disabledByConfig: true,
          },
        ],
      },
    };

    const { user } = render(<Permissions layout={layoutWithAuditLogs} />);

    await user.click(screen.getByRole('tab', { name: 'Settings' }));
    await screen.findByRole('tabpanel', { name: 'Settings' });

    // Only the audit logs section carries the marker
    expect(screen.getAllByText('Disabled by configuration')).toHaveLength(1);

    // The marker sits inside the trigger, next to the title
    const auditLogsTrigger = screen.getByRole('button', {
      name: 'Audit logs Disabled by configuration audit logs settings',
    });
    expect(auditLogsTrigger).toHaveTextContent('Disabled by configuration');

    // The trigger clips its single line, so the title row and the badge text must wrap on narrow screens
    const badge = screen.getByText('Disabled by configuration').parentElement;
    expect(badge).toHaveStyle({ whiteSpace: 'normal' });
    expect(badge?.parentElement).toHaveStyle({ flexWrap: 'wrap' });

    await user.click(auditLogsTrigger);

    const readCheckbox = await screen.findByRole('checkbox', { name: 'Read' });
    expect(readCheckbox).toBeEnabled();
    expect(screen.getByRole('checkbox', { name: 'Export' })).toBeEnabled();

    await user.click(readCheckbox);

    expect(readCheckbox).toBeChecked();
  });
});

// ---------------------------------------------------------------------------
// Minimal i18n layout fixture for getPermissions() tests
// ---------------------------------------------------------------------------

const READ_ACTION = 'plugin::content-manager.explorer.read';
const ARTICLE_UID: UID.ContentType = 'api::article.article';

const i18nLayout = {
  conditions: [],
  sections: {
    collectionTypes: {
      subjects: [
        {
          uid: ARTICLE_UID,
          label: 'Article',
          properties: [
            {
              value: 'fields',
              label: 'Fields',
              children: [{ value: 'title', label: 'title' }],
            },
            {
              value: 'locales',
              label: 'Locales',
              children: [
                { value: 'en', label: 'English', isDefault: true },
                { value: 'fr', label: 'French' },
              ],
            },
          ],
        },
      ],
      actions: [
        {
          actionId: READ_ACTION,
          label: 'Read',
          applyToProperties: ['fields', 'locales'],
          subjects: [ARTICLE_UID],
        },
      ],
    },
    singleTypes: { subjects: [], actions: [] },
    plugins: { subjects: [] },
    settings: { subjects: [] },
  },
} as unknown as React.ComponentProps<typeof Permissions>['layout'];

const makePermission = (locales: string[] | null) => ({
  id: 1,
  createdAt: '',
  updatedAt: '',
  action: READ_ACTION,
  actionParameters: {},
  subject: ARTICLE_UID,
  properties: { fields: ['title'], locales },
  conditions: [],
});

const findArticleReadPermission = (
  permissionsToSend: ReturnType<PermissionsAPI['getPermissions']>['permissionsToSend']
) => permissionsToSend.find((p) => p.action === READ_ACTION && p.subject === ARTICLE_UID);

describe('getPermissions() — null locale restoration', () => {
  it('preserves locales: null when the user has not changed locale selections', async () => {
    const ref = React.createRef<PermissionsAPI>();

    render(<Permissions layout={i18nLayout} permissions={[makePermission(null)]} ref={ref} />);

    const { permissionsToSend } = ref.current!.getPermissions();
    const perm = findArticleReadPermission(permissionsToSend);

    expect(perm?.properties?.locales).toBeNull();
  });

  it('sends an explicit locale list when the user changes locale selections', async () => {
    const ref = React.createRef<PermissionsAPI>();

    const { user } = render(
      <Permissions layout={i18nLayout} permissions={[makePermission(null)]} ref={ref} />
    );

    await user.click(screen.getByRole('button', { name: 'Article' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select fr Read permission' }));

    const { permissionsToSend } = ref.current!.getPermissions();
    const perm = findArticleReadPermission(permissionsToSend);

    expect(perm?.properties?.locales).toEqual(['en']);
  });

  it('does not coerce explicit locale selections back to null', async () => {
    const ref = React.createRef<PermissionsAPI>();

    render(<Permissions layout={i18nLayout} permissions={[makePermission(['fr'])]} ref={ref} />);

    const { permissionsToSend } = ref.current!.getPermissions();
    const perm = findArticleReadPermission(permissionsToSend);

    expect(perm?.properties?.locales).toEqual(['fr']);
  });
});

describe('hasLocaleValidationErrors() — ref API', () => {
  it('returns false when every enabled action has at least one locale selected', async () => {
    const ref = React.createRef<PermissionsAPI>();

    render(<Permissions layout={i18nLayout} permissions={[makePermission(['en'])]} ref={ref} />);

    expect(ref.current!.hasLocaleValidationErrors()).toBe(false);
  });

  it('returns true when an enabled action has no locale selected', async () => {
    const ref = React.createRef<PermissionsAPI>();

    const { user } = render(
      <Permissions layout={i18nLayout} permissions={[makePermission(['en', 'fr'])]} ref={ref} />
    );

    await user.click(screen.getByRole('button', { name: 'Article' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select en Read permission' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select fr Read permission' }));

    expect(ref.current!.hasLocaleValidationErrors()).toBe(true);
  });
});

/**
 * Regression test: on the Create/Edit Admin Token screen the permission matrix is rendered with
 * `userPermissions` so selections are restricted to what the token owner is
 * allowed to grant. In that mode the per-subcategory "Select all" checkbox for
 * plugins/settings did nothing: plugin/setting permissions are stored with
 * `subject: null` and their real action id is the full `plugin::` leaf segment,
 * but the parent-checkbox reducer treated the category as the subject and the UI
 * subcategory as the action, so the owner-permission lookup never matched and
 * every leaf was filtered out.
 *
 * "Select all" must now select the subcategory actions the owner holds, while
 * still leaving out any action the owner does not have.
 */
describe('Permissions — "Select all" in Admin Token mode (userPermissions provided)', () => {
  const settingPermission = (action: string): AuthPermission => ({
    action,
    subject: null,
    properties: {},
    conditions: [],
  });

  it('selects the owner-granted actions of a settings subcategory and skips the rest', async () => {
    // Owner holds Create/Read/Update for i18n locales, but NOT Delete.
    const userPermissions: AuthPermission[] = [
      settingPermission('plugin::i18n.locale.create'),
      settingPermission('plugin::i18n.locale.read'),
      settingPermission('plugin::i18n.locale.update'),
    ];

    const { user } = render(
      <Permissions layout={layout} userPermissions={userPermissions} isFormDisabled={false} />
    );

    // Go to the Settings tab and open the Internationalization category.
    await user.click(screen.getByRole('tab', { name: 'Settings' }));
    await user.click(screen.getByRole('button', { name: /Internationalization/ }));

    const create = screen.getByLabelText('Create');
    const read = screen.getByLabelText('Read');
    const update = screen.getByLabelText('Update');
    const del = screen.getByLabelText('Delete');

    // The granted actions are enabled; the ungranted one is disabled.
    expect(create).not.toBeChecked();
    expect(del).toBeDisabled();

    // Click the subcategory "Select all".
    await user.click(screen.getByLabelText('Select all'));

    // Owner-granted actions get selected; the ungranted "Delete" stays unchecked.
    expect(create).toBeChecked();
    expect(read).toBeChecked();
    expect(update).toBeChecked();
    expect(del).not.toBeChecked();
  });
});

/**
 * On the role Create/Edit pages the matrix is rendered with the current user's
 * `userPermissions` (unless they are a super admin) so that an admin cannot grant a
 * permission they do not hold themselves. Unlike admin tokens, conditions are not
 * inherited from the user and the conditions modal stays editable.
 */
describe('Permissions — role editing with userPermissions (non super admin)', () => {
  const UNHELD_TOOLTIP = "You can't grant a permission you don't have yourself";
  const INHERITED_NOTICE =
    'These conditions are inherited from your permissions and are read-only.';

  const permission = (
    action: string,
    subject: string | null = null,
    properties: AuthPermission['properties'] = {},
    conditions: string[] = []
  ): AuthPermission => ({ action, subject, properties, conditions });

  const openI18nLocales = async (user: ReturnType<typeof render>['user']) => {
    await user.click(screen.getByRole('tab', { name: 'Settings' }));
    await user.click(screen.getByRole('button', { name: /Internationalization/ }));
  };

  it('disables the checkboxes of permissions the user does not hold and explains why', async () => {
    const userPermissions = [
      permission('plugin::content-manager.explorer.read', 'api::address.address'),
    ];

    const { user } = render(
      <Permissions layout={layout} userPermissions={userPermissions} isFormDisabled={false} />
    );

    const readAddress = screen.getByRole('checkbox', { name: 'Select Read address permission' });
    const createAddress = screen.getByRole('checkbox', {
      name: 'Select Create address permission',
    });

    expect(readAddress).toBeEnabled();
    expect(createAddress).toBeDisabled();

    await user.hover(createAddress);

    expect(await screen.findByRole('tooltip')).toHaveTextContent(UNHELD_TOOLTIP);
  });

  it('explains a disabled checkbox to keyboard users', async () => {
    const userPermissions = [
      permission('plugin::content-manager.explorer.read', 'api::address.address'),
    ];

    const { user } = render(
      <Permissions layout={layout} userPermissions={userPermissions} isFormDisabled={false} />
    );

    const createAddress = screen.getByRole('checkbox', {
      name: 'Select Create address permission',
    });
    const wrapper = createAddress.closest('[role="group"]');

    expect(wrapper).toHaveAccessibleName(UNHELD_TOOLTIP);

    // Tab until the wrapper of the disabled checkbox has the focus
    for (let i = 0; i < 20 && document.activeElement !== wrapper; i += 1) {
      await user.tab();
    }

    expect(wrapper).toHaveFocus();
    expect(await screen.findByRole('tooltip')).toHaveTextContent(UNHELD_TOOLTIP);
  });

  it('keeps a permission the role already holds checked, disabled and sent on save', async () => {
    const ref = React.createRef<PermissionsAPI>();
    const userPermissions = [
      permission('plugin::i18n.locale.create'),
      permission('plugin::i18n.locale.read'),
    ];
    const rolePermissions = [
      {
        id: 1,
        createdAt: '',
        updatedAt: '',
        action: 'plugin::i18n.locale.delete',
        actionParameters: {},
        subject: null,
        properties: {},
        conditions: [],
      },
    ];

    const { user } = render(
      <Permissions
        ref={ref}
        layout={layout}
        permissions={rolePermissions}
        userPermissions={userPermissions}
        isFormDisabled={false}
      />
    );

    await openI18nLocales(user);

    const del = screen.getByLabelText('Delete');

    expect(del).toBeChecked();
    expect(del).toBeDisabled();

    // "Select all" only ticks what the user holds and leaves the existing permission as is
    await user.click(screen.getByLabelText('Select all'));

    expect(screen.getByLabelText('Create')).toBeChecked();
    expect(screen.getByLabelText('Read')).toBeChecked();
    expect(screen.getByLabelText('Update')).not.toBeChecked();
    expect(del).toBeChecked();

    expect(ref.current!.getPermissions().permissionsToSend).toEqual(
      expect.arrayContaining([
        { action: 'plugin::i18n.locale.delete', subject: null, conditions: [], properties: {} },
        { action: 'plugin::i18n.locale.create', subject: null, conditions: [], properties: {} },
      ])
    );
  });

  it('does not let a property row checkbox tick an action the user does not hold', async () => {
    const userPermissions = [
      permission('plugin::content-manager.explorer.read', 'api::category.category', {
        fields: ['name'],
        locales: ['en'],
      }),
    ];

    const { user } = render(
      <Permissions layout={layout} userPermissions={userPermissions} isFormDisabled={false} />
    );

    await user.click(screen.getByRole('button', { name: 'Category' }));

    await user.click(screen.getByRole('checkbox', { name: 'Select all name permissions' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select all English (en) permissions' }));

    expect(screen.getByRole('checkbox', { name: 'Select name Read permission' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Select en Read permission' })).toBeChecked();
    expect(
      screen.getByRole('checkbox', { name: 'Select name Create permission' })
    ).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Select en Create permission' })).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Select en Delete permission' })).not.toBeChecked();
  });

  it('disables the locales the user does not hold and skips them when ticking the action', async () => {
    const ref = React.createRef<PermissionsAPI>();
    const layoutWithFrench: typeof layout = JSON.parse(JSON.stringify(layout));
    layoutWithFrench.sections.collectionTypes.subjects[1].properties[1].children.push({
      label: 'French (fr)',
      value: 'fr',
    });
    const userPermissions = [
      permission('plugin::content-manager.explorer.read', 'api::category.category', {
        fields: ['name'],
        locales: ['en'],
      }),
    ];

    const { user } = render(
      <Permissions
        ref={ref}
        layout={layoutWithFrench}
        userPermissions={userPermissions}
        isFormDisabled={false}
      />
    );

    await user.click(screen.getByRole('button', { name: 'Category' }));

    const readEn = screen.getByRole('checkbox', { name: 'Select en Read permission' });
    const readFr = screen.getByRole('checkbox', { name: 'Select fr Read permission' });

    expect(readEn).toBeEnabled();
    expect(readFr).toBeDisabled();

    await user.hover(readFr);

    expect(await screen.findByRole('tooltip')).toHaveTextContent(UNHELD_TOOLTIP);

    await user.click(screen.getByRole('checkbox', { name: 'Select Read category permission' }));

    expect(readEn).toBeChecked();
    expect(readFr).not.toBeChecked();

    const sent = ref
      .current!.getPermissions()
      .permissionsToSend.find(
        (perm) =>
          perm.action === 'plugin::content-manager.explorer.read' &&
          perm.subject === 'api::category.category'
      );

    expect(sent?.properties).toEqual({ fields: ['name'], locales: ['en'] });
  });

  it('reads a held permission with no locales key on a localized type as no locale', async () => {
    // Stored without `locales`: i18n enforces it as no locale
    const userPermissions = [
      permission('plugin::content-manager.explorer.read', 'api::category.category', {
        fields: ['name'],
      }),
    ];

    const { user } = render(
      <Permissions layout={layout} userPermissions={userPermissions} isFormDisabled={false} />
    );

    await user.click(screen.getByRole('button', { name: 'Category' }));

    expect(screen.getByRole('checkbox', { name: 'Select name Read permission' })).toBeEnabled();
    expect(screen.getByRole('checkbox', { name: 'Select en Read permission' })).toBeDisabled();
  });

  it('does not count a permission held only under an unregistered condition', async () => {
    const userPermissions = [
      permission('plugin::content-manager.explorer.read', 'api::address.address', {}, [
        'admin::does-not-exist',
      ]),
      permission('plugin::content-manager.explorer.create', 'api::address.address', {}, [
        'admin::does-not-exist',
        'admin::is-creator',
      ]),
    ];

    render(
      <Permissions layout={layout} userPermissions={userPermissions} isFormDisabled={false} />
    );

    expect(screen.getByRole('checkbox', { name: 'Select Read address permission' })).toBeDisabled();
    expect(
      screen.getByRole('checkbox', { name: 'Select Create address permission' })
    ).toBeEnabled();
  });

  it('keeps the conditions modal editable', async () => {
    const userPermissions = [permission('plugin::i18n.locale.create')];

    const { user } = render(
      <Permissions layout={layout} userPermissions={userPermissions} isFormDisabled={false} />
    );

    await openI18nLocales(user);
    await user.click(screen.getByLabelText('Create'));
    await user.click(screen.getByRole('button', { name: 'Settings' }));

    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Apply' })).toBeInTheDocument();
    expect(screen.queryByText(INHERITED_NOTICE)).not.toBeInTheDocument();
  });

  it('makes the conditions modal read-only only when conditions are inherited (admin tokens)', async () => {
    const userPermissions = [permission('plugin::i18n.locale.create')];

    const { user } = render(
      <Permissions
        layout={layout}
        userPermissions={userPermissions}
        inheritConditions
        isFormDisabled={false}
      />
    );

    await openI18nLocales(user);
    await user.click(screen.getByLabelText('Create'));
    await user.click(screen.getByRole('button', { name: 'Settings' }));

    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(screen.getByText(INHERITED_NOTICE)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Apply' })).not.toBeInTheDocument();
  });

  describe('combinations held on separate permissions', () => {
    const READ = 'plugin::content-manager.explorer.read';
    const CATEGORY = 'api::category.category';
    const IS_CREATOR = 'admin::is-creator';

    // Category with two fields and two locales
    const layoutWithDescriptionAndFrench: typeof layout = JSON.parse(JSON.stringify(layout));
    layoutWithDescriptionAndFrench.sections.collectionTypes.subjects[1].properties[0].children.push(
      { label: 'description', value: 'description', required: false }
    );
    layoutWithDescriptionAndFrench.sections.collectionTypes.subjects[1].properties[1].children.push(
      { label: 'French (fr)', value: 'fr' }
    );

    const findSentRead = (ref: React.RefObject<PermissionsAPI>) =>
      ref
        .current!.getPermissions()
        .permissionsToSend.find((perm) => perm.action === READ && perm.subject === CATEGORY);

    it('does not let the user combine the fields of one permission with the locales of another', async () => {
      const ref = React.createRef<PermissionsAPI>();
      const userPermissions = [
        permission(READ, CATEGORY, { fields: ['name'], locales: ['en'] }),
        permission(READ, CATEGORY, { fields: ['description'], locales: ['fr'] }),
      ];

      const { user } = render(
        <Permissions
          ref={ref}
          layout={layoutWithDescriptionAndFrench}
          userPermissions={userPermissions}
          isFormDisabled={false}
        />
      );

      await user.click(screen.getByRole('button', { name: 'Category' }));

      // The checkbox is re-mounted when its tooltip wrapper comes and goes, so query it each time
      const readCheckbox = (label: string) =>
        screen.getByRole('checkbox', { name: `Select ${label} Read permission` });

      // Nothing ticked yet: every held value can be picked
      expect(readCheckbox('fr')).toBeEnabled();

      await user.click(readCheckbox('name'));

      expect(readCheckbox('en')).toBeEnabled();
      expect(readCheckbox('fr')).toBeDisabled();
      expect(readCheckbox('description')).toBeEnabled();

      await user.hover(readCheckbox('fr'));
      expect(await screen.findByRole('tooltip')).toHaveTextContent(UNHELD_TOOLTIP);

      await user.click(readCheckbox('en'));

      expect(readCheckbox('description')).toBeDisabled();
      expect(findSentRead(ref)?.properties).toEqual({ fields: ['name'], locales: ['en'] });

      // Unticking opens the other combination up again: with only `en` left, `fr` can join it
      // (a locale on its own grants nothing) but `description` still cannot
      await user.click(readCheckbox('name'));

      expect(readCheckbox('fr')).toBeEnabled();
      expect(readCheckbox('description')).toBeDisabled();

      await user.click(readCheckbox('en'));

      expect(readCheckbox('description')).toBeEnabled();
    });

    it('ticks one held combination when selecting a whole action', async () => {
      const ref = React.createRef<PermissionsAPI>();
      const userPermissions = [
        permission(READ, CATEGORY, { fields: ['name'], locales: ['en'] }),
        permission(READ, CATEGORY, { fields: ['description'], locales: ['fr'] }),
      ];

      const { user } = render(
        <Permissions
          ref={ref}
          layout={layoutWithDescriptionAndFrench}
          userPermissions={userPermissions}
          isFormDisabled={false}
        />
      );

      await user.click(screen.getByRole('button', { name: 'Category' }));
      await user.click(screen.getByRole('checkbox', { name: 'Select Read category permission' }));

      expect(screen.getByRole('checkbox', { name: 'Select name Read permission' })).toBeChecked();
      expect(screen.getByRole('checkbox', { name: 'Select en Read permission' })).toBeChecked();
      expect(
        screen.getByRole('checkbox', { name: 'Select description Read permission' })
      ).not.toBeChecked();
      expect(screen.getByRole('checkbox', { name: 'Select fr Read permission' })).not.toBeChecked();

      expect(findSentRead(ref)?.properties).toEqual({ fields: ['name'], locales: ['en'] });
    });

    describe('fields held under different conditions', () => {
      const SAME_ROLE = 'admin::has-same-role-as-creator';
      const userPermissions = [
        permission(READ, CATEGORY, { fields: ['name'], locales: ['en'] }, [IS_CREATOR]),
        permission(READ, CATEGORY, { fields: ['description'], locales: ['en'] }, [SAME_ROLE]),
      ];

      const expectOneHeldPermission = (ref: React.RefObject<PermissionsAPI>) => {
        const checkedFields = ['name', 'description'].filter(
          (field) =>
            screen
              .getByRole('checkbox', { name: `Select ${field} Read permission` })
              .getAttribute('data-state') === 'checked'
        );

        expect(checkedFields).toHaveLength(1);

        const sent = findSentRead(ref)!;
        const [field] = sent.properties.fields!;

        expect(sent.properties.fields).toHaveLength(1);
        expect(sent.conditions).toEqual([field === 'name' ? IS_CREATOR : SAME_ROLE]);
        // What the server checks
        expect(isPermissionWithinCeiling(userPermissions, sent)).toBe(true);
      };

      it('ticks one held permission and its condition when selecting a whole action', async () => {
        const ref = React.createRef<PermissionsAPI>();
        const { user } = render(
          <Permissions
            ref={ref}
            layout={layoutWithDescriptionAndFrench}
            userPermissions={userPermissions}
            isFormDisabled={false}
          />
        );

        await user.click(screen.getByRole('button', { name: 'Category' }));
        await user.click(screen.getByRole('checkbox', { name: 'Select Read category permission' }));

        expectOneHeldPermission(ref);
      });

      it('ticks one held permission and its condition when selecting a whole column', async () => {
        const ref = React.createRef<PermissionsAPI>();
        // The column checkbox needs the action on every subject
        const readSubjects = layout.sections.collectionTypes.actions.find(
          (action) => action.actionId === READ
        )!.subjects;
        const everyOtherSubject = readSubjects
          .filter((subject) => subject !== CATEGORY)
          .map((subject) => permission(READ, subject));

        const { user } = render(
          <Permissions
            ref={ref}
            layout={layoutWithDescriptionAndFrench}
            userPermissions={[...userPermissions, ...everyOtherSubject]}
            isFormDisabled={false}
          />
        );

        await user.click(screen.getByRole('checkbox', { name: 'Select all Read permissions' }));
        await user.click(screen.getByRole('button', { name: 'Category' }));

        expectOneHeldPermission(ref);
      });
    });

    it('fills in the condition once a field held only with that condition is ticked', async () => {
      const ref = React.createRef<PermissionsAPI>();
      const userPermissions = [
        permission(READ, CATEGORY, { fields: ['name'] }),
        permission(READ, CATEGORY, { fields: ['description'] }, [IS_CREATOR]),
      ];

      const { user } = render(
        <Permissions
          ref={ref}
          layout={layoutWithDescriptionAndFrench}
          userPermissions={userPermissions}
          isFormDisabled={false}
        />
      );

      await user.click(screen.getByRole('button', { name: 'Category' }));

      await user.click(screen.getByRole('checkbox', { name: 'Select name Read permission' }));

      // Held unconditionally: no condition is forced
      expect(findSentRead(ref)?.conditions).toEqual([]);

      await user.click(
        screen.getByRole('checkbox', { name: 'Select description Read permission' })
      );

      // `description` is only held under the condition, so it is applied to the whole permission
      expect(findSentRead(ref)?.properties.fields).toEqual(['name', 'description']);
      expect(findSentRead(ref)?.conditions).toEqual([IS_CREATOR]);
    });
  });

  describe('conditions', () => {
    const IS_CREATOR = 'admin::is-creator';
    const SAME_ROLE = 'admin::has-same-role-as-creator';
    const LOCALE_CREATE = 'plugin::i18n.locale.create';
    const LOCALE_READ = 'plugin::i18n.locale.read';

    const findSent = (ref: React.RefObject<PermissionsAPI>, action: string, subject = null) =>
      ref
        .current!.getPermissions()
        .permissionsToSend.find((perm) => perm.action === action && perm.subject === subject);

    const openConditionOptions = async (user: ReturnType<typeof render>['user']) => {
      await user.click(screen.getByRole('button', { name: 'Settings' }));
      await screen.findByRole('dialog');
      await user.click(screen.getByRole('combobox'));
    };

    it('fills in the user conditions when ticking a permission they only hold with conditions', async () => {
      const ref = React.createRef<PermissionsAPI>();
      const userPermissions = [
        permission(LOCALE_CREATE, null, {}, [IS_CREATOR]),
        permission(LOCALE_CREATE, null, {}, [SAME_ROLE]),
        permission(LOCALE_READ, null, {}, [IS_CREATOR]),
        permission(LOCALE_READ),
      ];

      const { user } = render(
        <Permissions
          ref={ref}
          layout={layout}
          userPermissions={userPermissions}
          isFormDisabled={false}
        />
      );

      await openI18nLocales(user);
      await user.click(screen.getByLabelText('Create'));
      await user.click(screen.getByLabelText('Read'));

      expect(findSent(ref, LOCALE_CREATE)?.conditions).toEqual(
        expect.arrayContaining([IS_CREATOR, SAME_ROLE])
      );
      expect(findSent(ref, LOCALE_CREATE)?.conditions).toHaveLength(2);
      // One of the user's read permissions is unconditional, so no condition is needed
      expect(findSent(ref, LOCALE_READ)?.conditions).toEqual([]);
    });

    it('fills in the user conditions when ticking a content type action', async () => {
      const ref = React.createRef<PermissionsAPI>();
      const userPermissions = [
        permission('plugin::content-manager.explorer.read', 'api::address.address', {}, [
          IS_CREATOR,
        ]),
      ];

      const { user } = render(
        <Permissions
          ref={ref}
          layout={layout}
          userPermissions={userPermissions}
          isFormDisabled={false}
        />
      );

      await user.click(screen.getByRole('checkbox', { name: 'Select Read address permission' }));

      const sent = ref
        .current!.getPermissions()
        .permissionsToSend.find(
          (perm) =>
            perm.action === 'plugin::content-manager.explorer.read' &&
            perm.subject === 'api::address.address'
        );

      expect(sent?.conditions).toEqual([IS_CREATOR]);
    });

    describe('component and nested field groups', () => {
      const READ = 'plugin::content-manager.explorer.read';
      const ADDRESS = 'api::address.address';

      type FieldLayout =
        (typeof layout)['sections']['collectionTypes']['subjects'][number]['properties'][number]['children'][number];

      // Address with a `seo` component holding a `title` field and a nested `meta` group
      const layoutWithSeo: typeof layout = JSON.parse(JSON.stringify(layout));
      layoutWithSeo.sections.collectionTypes.subjects[0].properties[0].children.push({
        label: 'seo',
        value: 'seo',
        required: false,
        children: [
          { label: 'title', value: 'title' },
          {
            label: 'meta',
            value: 'meta',
            children: [
              { label: 'robots', value: 'robots' },
              { label: 'canonical', value: 'canonical' },
            ],
          },
        ],
      } as unknown as FieldLayout);

      const findSentRead = (ref: React.RefObject<PermissionsAPI>) =>
        ref
          .current!.getPermissions()
          .permissionsToSend.find((perm) => perm.action === READ && perm.subject === ADDRESS);

      const renderWithSeo = (userPermissions: AuthPermission[]) => {
        const ref = React.createRef<PermissionsAPI>();
        const result = render(
          <Permissions
            ref={ref}
            layout={layoutWithSeo}
            userPermissions={userPermissions}
            isFormDisabled={false}
          />
        );

        return { ref, ...result };
      };

      it('inherits the user conditions on the action when ticking a component', async () => {
        const { ref, user } = renderWithSeo([
          permission(READ, ADDRESS, { fields: ['seo'] }, [IS_CREATOR]),
        ]);

        await user.click(screen.getByRole('button', { name: 'Address' }));
        await user.click(screen.getByRole('checkbox', { name: 'Select seo Read permission' }));

        expect(screen.getByRole('checkbox', { name: 'Select seo Read permission' })).toBeChecked();

        const sent = findSentRead(ref);
        expect(sent?.properties.fields).toEqual(
          expect.arrayContaining(['seo.title', 'seo.meta.robots', 'seo.meta.canonical'])
        );
        expect(sent?.properties.fields).toHaveLength(3);
        expect(sent?.conditions).toEqual([IS_CREATOR]);
      });

      it('ticks one held permission and its condition when selecting a component row', async () => {
        const userPermissions = [
          permission(READ, ADDRESS, { fields: ['seo.title'] }, [IS_CREATOR]),
          permission(READ, ADDRESS, { fields: ['seo.meta'] }, [SAME_ROLE]),
        ];
        const { ref, user } = renderWithSeo(userPermissions);

        await user.click(screen.getByRole('button', { name: 'Address' }));
        await user.click(screen.getByRole('checkbox', { name: 'Select all seo permissions' }));

        const sent = findSentRead(ref)!;

        // `meta` holds more fields, so it is the anchor
        expect(sent.properties.fields).toEqual(
          expect.arrayContaining(['seo.meta.robots', 'seo.meta.canonical'])
        );
        expect(sent.properties.fields).toHaveLength(2);
        expect(sent.conditions).toEqual([SAME_ROLE]);
        expect(isPermissionWithinCeiling(userPermissions, sent)).toBe(true);
      });

      it('inherits the user conditions on the action when ticking a nested field group', async () => {
        const { ref, user } = renderWithSeo([
          permission(READ, ADDRESS, { fields: ['seo.meta'] }, [IS_CREATOR]),
        ]);

        await user.click(screen.getByRole('button', { name: 'Address' }));
        await user.click(screen.getByText('seo'));
        await user.click(screen.getByRole('checkbox', { name: 'Select seo meta Read permission' }));

        expect(
          screen.getByRole('checkbox', { name: 'Select seo meta Read permission' })
        ).toBeChecked();
        expect(
          screen.getByRole('checkbox', { name: 'Select seo title Read permission' })
        ).not.toBeChecked();

        const sent = findSentRead(ref);
        expect(sent?.properties.fields).toEqual(
          expect.arrayContaining(['seo.meta.robots', 'seo.meta.canonical'])
        );
        expect(sent?.properties.fields).toHaveLength(2);
        expect(sent?.conditions).toEqual([IS_CREATOR]);
      });

      // A role saved in the UI holds the fields of a component, not the component path
      describe('held as the fields under them', () => {
        const SEO_LEAVES = ['seo.title', 'seo.meta.robots', 'seo.meta.canonical'];

        const seoCheckbox = () =>
          screen.getByRole('checkbox', { name: 'Select seo Read permission' });
        const leafCheckbox = (parent: string, label: string) =>
          screen.getByRole('checkbox', { name: `Select ${parent} ${label} Read permission` });

        it('enables the component checkbox and ticks every field under it', async () => {
          const { ref, user } = renderWithSeo([
            permission(READ, ADDRESS, { fields: SEO_LEAVES }, [IS_CREATOR]),
          ]);

          await user.click(screen.getByRole('button', { name: 'Address' }));

          expect(seoCheckbox()).toBeEnabled();

          await user.click(seoCheckbox());
          await user.click(screen.getByText('seo'));
          await user.click(screen.getByText('meta'));

          expect(leafCheckbox('seo', 'title')).toBeChecked();
          expect(leafCheckbox('seo..meta', 'robots')).toBeChecked();
          expect(leafCheckbox('seo..meta', 'canonical')).toBeChecked();

          const sent = findSentRead(ref);
          expect(sent?.properties.fields).toEqual(expect.arrayContaining(SEO_LEAVES));
          expect(sent?.properties.fields).toHaveLength(3);
          expect(sent?.conditions).toEqual([IS_CREATOR]);
        });

        it('enables the component checkbox when one field under it is not held, and ticks only the held ones', async () => {
          const userPermissions = [
            permission(READ, ADDRESS, { fields: ['seo.title', 'seo.meta.robots'] }, [IS_CREATOR]),
          ];
          const { ref, user } = renderWithSeo(userPermissions);

          await user.click(screen.getByRole('button', { name: 'Address' }));

          expect(seoCheckbox()).toBeEnabled();

          await user.click(seoCheckbox());
          await user.click(screen.getByText('seo'));
          await user.click(screen.getByText('meta'));

          expect(leafCheckbox('seo', 'title')).toBeChecked();
          expect(leafCheckbox('seo..meta', 'robots')).toBeChecked();
          expect(leafCheckbox('seo..meta', 'canonical')).not.toBeChecked();
          expect(leafCheckbox('seo..meta', 'canonical')).toBeDisabled();

          const sent = findSentRead(ref)!;
          expect(sent.properties.fields).toEqual(
            expect.arrayContaining(['seo.title', 'seo.meta.robots'])
          );
          expect(sent.properties.fields).toHaveLength(2);
          expect(sent.conditions).toEqual([IS_CREATOR]);
          expect(isPermissionWithinCeiling(userPermissions, sent)).toBe(true);
        });

        it('disables the component checkbox when no field under it is held', async () => {
          const { user } = renderWithSeo([
            permission(READ, ADDRESS, { fields: [ADDRESS_FIELDS[0]] }, [IS_CREATOR]),
          ]);

          await user.click(screen.getByRole('button', { name: 'Address' }));

          expect(seoCheckbox()).toBeDisabled();

          await user.hover(seoCheckbox());

          expect(await screen.findByRole('tooltip')).toHaveTextContent(UNHELD_TOOLTIP);
        });

        it('enables a nested field group checkbox and ticks every field under it', async () => {
          const { ref, user } = renderWithSeo([
            permission(READ, ADDRESS, { fields: ['seo.meta.robots', 'seo.meta.canonical'] }, [
              IS_CREATOR,
            ]),
          ]);

          await user.click(screen.getByRole('button', { name: 'Address' }));
          await user.click(screen.getByText('seo'));

          const metaCheckbox = leafCheckbox('seo', 'meta');
          expect(metaCheckbox).toBeEnabled();

          await user.click(metaCheckbox);

          expect(leafCheckbox('seo', 'meta')).toBeChecked();
          expect(leafCheckbox('seo', 'title')).not.toBeChecked();

          const sent = findSentRead(ref);
          expect(sent?.properties.fields).toEqual(
            expect.arrayContaining(['seo.meta.robots', 'seo.meta.canonical'])
          );
          expect(sent?.properties.fields).toHaveLength(2);
          expect(sent?.conditions).toEqual([IS_CREATOR]);
        });
      });

      // Fields of a component inside a component are checked with a dot path (`seo.meta.robots`)
      describe('component inside a component', () => {
        const leafCheckbox = (parent: string, label: string) =>
          screen.getByRole('checkbox', { name: `Select ${parent} ${label} Read permission` });

        it('enables a held field two levels deep and disables its unheld siblings', async () => {
          const { user } = renderWithSeo([
            permission(READ, ADDRESS, { fields: ['seo.meta.robots'] }),
          ]);

          await user.click(screen.getByRole('button', { name: 'Address' }));
          await user.click(screen.getByText('seo'));
          await user.click(screen.getByText('meta'));

          expect(leafCheckbox('seo..meta', 'robots')).toBeEnabled();
          expect(leafCheckbox('seo..meta', 'canonical')).toBeDisabled();
          expect(leafCheckbox('seo', 'title')).toBeDisabled();

          await user.hover(leafCheckbox('seo..meta', 'canonical'));

          expect(await screen.findByRole('tooltip')).toHaveTextContent(UNHELD_TOOLTIP);
        });

        it('enables a nested group and its fields when the group path is held', async () => {
          const { user } = renderWithSeo([permission(READ, ADDRESS, { fields: ['seo.meta'] })]);

          await user.click(screen.getByRole('button', { name: 'Address' }));
          await user.click(screen.getByText('seo'));

          expect(leafCheckbox('seo', 'meta')).toBeEnabled();

          await user.click(screen.getByText('meta'));

          expect(leafCheckbox('seo..meta', 'robots')).toBeEnabled();
          expect(leafCheckbox('seo..meta', 'canonical')).toBeEnabled();
          expect(leafCheckbox('seo', 'title')).toBeDisabled();
        });
      });
    });

    it('only lets the user select conditions they hold', async () => {
      const userPermissions = [permission(LOCALE_CREATE, null, {}, [IS_CREATOR, SAME_ROLE])];
      const otherUserPermissions = [permission(LOCALE_CREATE, null, {}, [IS_CREATOR])];

      const { user, unmount } = render(
        <Permissions layout={layout} userPermissions={userPermissions} isFormDisabled={false} />
      );

      await openI18nLocales(user);
      await user.click(screen.getByLabelText('Create'));
      await openConditionOptions(user);

      expect(screen.getByRole('option', { name: 'Has same role as creator' })).not.toHaveAttribute(
        'aria-disabled',
        'true'
      );

      unmount();

      const { user: otherUser } = render(
        <Permissions
          layout={layout}
          userPermissions={otherUserPermissions}
          isFormDisabled={false}
        />
      );

      await openI18nLocales(otherUser);
      await otherUser.click(screen.getByLabelText('Create'));
      await openConditionOptions(otherUser);

      expect(screen.getByRole('option', { name: 'Has same role as creator' })).toHaveAttribute(
        'aria-disabled',
        'true'
      );
    });

    it('locks the conditions of a permission carrying a condition the user does not hold', async () => {
      const ref = React.createRef<PermissionsAPI>();
      const userPermissions = [permission(LOCALE_CREATE, null, {}, [IS_CREATOR])];
      const rolePermissions = [
        {
          id: 1,
          createdAt: '',
          updatedAt: '',
          action: LOCALE_CREATE,
          actionParameters: {},
          subject: null,
          properties: {},
          conditions: [SAME_ROLE],
        },
      ];

      const { user } = render(
        <Permissions
          ref={ref}
          layout={layout}
          permissions={rolePermissions}
          userPermissions={userPermissions}
          isFormDisabled={false}
        />
      );

      await openI18nLocales(user);
      await openConditionOptions(user);

      const isCreator = screen.getByRole('option', { name: 'Is creator' });
      const sameRole = screen.getByRole('option', { name: 'Has same role as creator' });

      // Adding a held condition would broaden a permission the user does not hold
      expect(isCreator).toHaveAttribute('aria-disabled', 'true');
      expect(isCreator).not.toBeChecked();
      expect(sameRole).toHaveAttribute('aria-disabled', 'true');
      expect(sameRole).toBeChecked();

      await user.click(isCreator);
      await user.keyboard('[Escape]');
      await user.click(screen.getByRole('button', { name: 'Apply' }));

      expect(findSent(ref, LOCALE_CREATE)?.conditions).toEqual([SAME_ROLE]);
    });

    it('does not let the user remove the last condition they hold', async () => {
      const userPermissions = [permission(LOCALE_CREATE, null, {}, [IS_CREATOR])];

      const { user } = render(
        <Permissions layout={layout} userPermissions={userPermissions} isFormDisabled={false} />
      );

      await openI18nLocales(user);
      await user.click(screen.getByLabelText('Create'));
      await openConditionOptions(user);

      const isCreator = screen.getByRole('option', { name: 'Is creator' });

      expect(isCreator).toBeChecked();
      expect(isCreator).toHaveAttribute('aria-disabled', 'true');
    });

    it('leaves conditions empty and every condition selectable for super admins', async () => {
      const ref = React.createRef<PermissionsAPI>();

      const { user } = render(<Permissions ref={ref} layout={layout} isFormDisabled={false} />);

      await openI18nLocales(user);
      await user.click(screen.getByLabelText('Create'));

      expect(findSent(ref, LOCALE_CREATE)?.conditions).toEqual([]);

      await openConditionOptions(user);

      expect(screen.getByRole('option', { name: 'Is creator' })).not.toHaveAttribute(
        'aria-disabled',
        'true'
      );
      expect(screen.getByRole('option', { name: 'Has same role as creator' })).not.toHaveAttribute(
        'aria-disabled',
        'true'
      );
    });

    it('still copies the user conditions for admin tokens', async () => {
      const ref = React.createRef<PermissionsAPI>();
      const userPermissions = [
        permission(LOCALE_CREATE, null, {}, [IS_CREATOR]),
        permission(LOCALE_READ),
      ];

      const { user } = render(
        <Permissions
          ref={ref}
          layout={layout}
          userPermissions={userPermissions}
          inheritConditions
          isFormDisabled={false}
        />
      );

      await openI18nLocales(user);
      await user.click(screen.getByLabelText('Create'));
      await user.click(screen.getByLabelText('Read'));

      expect(findSent(ref, LOCALE_CREATE)?.conditions).toEqual([IS_CREATOR]);
      expect(findSent(ref, LOCALE_READ)?.conditions).toEqual([]);
    });

    describe('unticking held values on a row that keeps unheld ones', () => {
      const READ = 'plugin::content-manager.explorer.read';
      const ADDRESS = 'api::address.address';
      const CATEGORY = 'api::category.category';
      const HELD_FIELD = 'postal_code';
      // `repeat_req_min` is a component: the role stores the field under it
      const UNHELD_FIELDS = ['city', 'repeat_req_min.name'];

      const rolePermissions = [
        {
          id: 1,
          createdAt: '',
          updatedAt: '',
          action: READ,
          actionParameters: {},
          subject: ADDRESS,
          properties: { fields: [HELD_FIELD, ...UNHELD_FIELDS] },
          conditions: [IS_CREATOR],
        },
        {
          id: 2,
          createdAt: '',
          updatedAt: '',
          action: READ,
          actionParameters: {},
          subject: CATEGORY,
          properties: { fields: ['name'], locales: ['en'] },
          conditions: [],
        },
      ];

      // The column checkbox needs the action on every subject
      const everyOtherSubject = layout.sections.collectionTypes.actions
        .find((action) => action.actionId === READ)!
        .subjects.filter((subject) => subject !== ADDRESS)
        .map((subject) =>
          permission(
            READ,
            subject,
            subject === CATEGORY ? { fields: ['name'], locales: ['en'] } : {}
          )
        );
      const userPermissions = [
        permission(READ, ADDRESS, { fields: [HELD_FIELD] }, [IS_CREATOR]),
        ...everyOtherSubject,
      ];

      const renderRole = (withUserPermissions: AuthPermission[] | undefined) => {
        const ref = React.createRef<PermissionsAPI>();
        const result = render(
          <Permissions
            ref={ref}
            layout={layout}
            permissions={rolePermissions}
            userPermissions={withUserPermissions}
            isFormDisabled={false}
          />
        );

        return { ref, ...result };
      };

      const fieldCheckbox = (field: string) =>
        screen.getByRole('checkbox', { name: `Select ${field} Read permission` });

      it('keeps the conditions when unticking an action column leaves unheld fields ticked', async () => {
        const { ref, user } = renderRole(userPermissions);

        await user.click(screen.getByRole('checkbox', { name: 'Select all Read permissions' }));
        await user.click(screen.getByRole('button', { name: 'Address' }));

        expect(fieldCheckbox(HELD_FIELD)).not.toBeChecked();
        ['city', 'repeat_req_min'].forEach((field) => {
          expect(fieldCheckbox(field)).toBeChecked();
          expect(fieldCheckbox(field)).toBeDisabled();
        });

        expect(findSent(ref, READ, ADDRESS as never)).toEqual({
          action: READ,
          subject: ADDRESS,
          properties: { fields: UNHELD_FIELDS },
          conditions: [IS_CREATOR],
        });
        expect(findSent(ref, READ, CATEGORY as never)).toBeUndefined();
      });

      it('clears every value and condition when a super admin unticks an action column', async () => {
        const { ref, user } = renderRole(undefined);

        await user.click(screen.getByRole('checkbox', { name: 'Select all Read permissions' }));
        await user.click(screen.getByRole('button', { name: 'Address' }));

        ADDRESS_FIELDS.forEach((field) => expect(fieldCheckbox(field)).not.toBeChecked());
        expect(findSent(ref, READ, ADDRESS as never)).toBeUndefined();
        expect(findSent(ref, READ, CATEGORY as never)).toBeUndefined();
      });

      it('sends the narrowed permission when unticking a single held field', async () => {
        const { ref, user } = renderRole(userPermissions);

        await user.click(screen.getByRole('button', { name: 'Address' }));
        await user.click(fieldCheckbox(HELD_FIELD));

        // A subset of the role's own permission: the server accepts it as no grant
        expect(findSent(ref, READ, ADDRESS as never)).toEqual({
          action: READ,
          subject: ADDRESS,
          properties: { fields: UNHELD_FIELDS },
          conditions: [IS_CREATOR],
        });
      });
    });

    describe('ticking held values on a row that keeps unheld ones', () => {
      const READ = 'plugin::content-manager.explorer.read';
      const CATEGORY = 'api::category.category';

      // Category with the fields `name`, `slug`, `authorName` and the locales `en`, `fr`
      const categoryLayout: typeof layout = JSON.parse(JSON.stringify(layout));
      categoryLayout.sections.collectionTypes.subjects[1].properties[0].children.push(
        { label: 'slug', value: 'slug', required: false },
        { label: 'authorName', value: 'authorName', required: false }
      );
      categoryLayout.sections.collectionTypes.subjects[1].properties[1].children.push({
        label: 'French (fr)',
        value: 'fr',
      });

      // The editor holds `name, authorName @en` and `slug @fr`, not `slug @en`
      const userPermissions = [
        permission(READ, CATEGORY, { fields: ['name', 'authorName'], locales: ['en'] }),
        permission(READ, CATEGORY, { fields: ['slug'], locales: ['fr'] }),
      ];

      const storedRead = (fields: string[]) => ({
        id: 1,
        createdAt: '',
        updatedAt: '',
        action: READ,
        actionParameters: {},
        subject: CATEGORY,
        properties: { fields, locales: ['en'] },
        conditions: [],
      });

      const renderRole = ({
        stored = ['name', 'slug'],
        held = userPermissions,
        permissionsAreStored = true,
      }: { stored?: string[]; held?: AuthPermission[]; permissionsAreStored?: boolean } = {}) => {
        const ref = React.createRef<PermissionsAPI>();
        const result = render(
          <Permissions
            ref={ref}
            layout={categoryLayout}
            permissions={[storedRead(stored)]}
            userPermissions={held}
            permissionsAreStored={permissionsAreStored}
            isFormDisabled={false}
          />
        );

        return { ref, ...result };
      };

      const openCategory = (user: ReturnType<typeof render>['user']) =>
        user.click(screen.getByRole('button', { name: 'Category' }));

      // The checkbox is re-mounted when its tooltip wrapper comes and goes, so query it each time
      const readCheckbox = (label: string) =>
        screen.getByRole('checkbox', { name: `Select ${label} Read permission` });

      const findSentRead = (ref: React.RefObject<PermissionsAPI>) =>
        ref
          .current!.getPermissions()
          .permissionsToSend.find((perm) => perm.action === READ && perm.subject === CATEGORY);

      it('disables a held field while an unheld one is ticked on the same row', async () => {
        const { user } = renderRole();

        await openCategory(user);

        expect(readCheckbox('slug')).toBeChecked();
        expect(readCheckbox('authorName')).toBeDisabled();

        await user.hover(readCheckbox('authorName'));
        expect(await screen.findByRole('tooltip')).toHaveTextContent(UNHELD_TOOLTIP);
      });

      it('enables the held field once the unheld one is unticked', async () => {
        const { ref, user } = renderRole();

        await openCategory(user);
        // `slug` is held on `fr`, so it can be unticked: the row only narrows
        await user.click(readCheckbox('slug'));

        expect(readCheckbox('authorName')).toBeEnabled();

        await user.click(readCheckbox('authorName'));

        expect(findSentRead(ref)?.properties).toEqual({
          fields: ['name', 'authorName'],
          locales: ['en'],
        });
        expect(isPermissionWithinCeiling(userPermissions, findSentRead(ref)!)).toBe(true);
      });

      it('lets the user tick back a value of the stored row', async () => {
        const { ref, user } = renderRole();

        await openCategory(user);
        await user.click(readCheckbox('name'));

        expect(readCheckbox('name')).not.toBeChecked();
        expect(readCheckbox('name')).toBeEnabled();

        await user.click(readCheckbox('name'));

        expect(findSentRead(ref)?.properties).toEqual({
          fields: ['name', 'slug'],
          locales: ['en'],
        });
      });

      it('does not count the copied permissions as stored (create and duplicate)', async () => {
        const { user } = renderRole({ permissionsAreStored: false });

        await openCategory(user);
        await user.click(readCheckbox('name'));

        expect(readCheckbox('name')).toBeDisabled();
      });

      it('disables a held locale that would widen the unheld field to it', async () => {
        const { user } = renderRole({
          held: [
            ...userPermissions,
            permission(READ, CATEGORY, { fields: ['name'], locales: ['fr'] }),
          ],
        });

        await openCategory(user);

        expect(readCheckbox('fr')).toBeDisabled();
      });

      it('adds nothing to the row when bulk ticking', async () => {
        const held = [
          ...userPermissions,
          permission(READ, CATEGORY, { fields: ['name'], locales: ['fr'] }),
        ];
        const { ref, user } = renderRole({ held });
        const stored = { fields: ['name', 'slug'], locales: ['en'] };

        await openCategory(user);

        await user.click(screen.getByRole('checkbox', { name: 'Select all Category permissions' }));
        expect(findSentRead(ref)?.properties).toEqual(stored);

        await user.click(screen.getByRole('checkbox', { name: 'Select Read category permission' }));
        expect(findSentRead(ref)?.properties).toEqual(stored);

        await user.click(
          screen.getByRole('checkbox', { name: 'Select all authorName permissions' })
        );
        expect(findSentRead(ref)?.properties).toEqual(stored);

        await user.click(
          screen.getByRole('checkbox', { name: 'Select all French (fr) permissions' })
        );
        expect(findSentRead(ref)?.properties).toEqual(stored);
      });

      it('still ticks held values on a row with only held values', async () => {
        const { ref, user } = renderRole({ stored: ['name'] });

        await openCategory(user);

        expect(readCheckbox('authorName')).toBeEnabled();

        await user.click(screen.getByRole('checkbox', { name: 'Select Read category permission' }));

        expect(findSentRead(ref)?.properties).toEqual({
          fields: ['name', 'authorName'],
          locales: ['en'],
        });
      });
    });
  });
});

describe('Permissions — bulk selection of fields named conditions', () => {
  const UPDATE_ACTION = 'plugin::content-manager.explorer.update';
  const IS_CREATOR = 'admin::is-creator';
  const TERMS_FIELDS = ['details.terms.conditions.status', 'details.terms.conditions.description'];
  const ALL_FIELDS = ['details.conditions', ...TERMS_FIELDS];
  const DETAILS_CHECKBOX = 'Select details Update permission';
  const TERMS_CHECKBOX = 'Select details terms Update permission';

  const field = (value: string, children?: SubjectProperty[]): SubjectProperty => ({
    value,
    label: value,
    children,
  });

  const nestedLayout: React.ComponentProps<typeof Permissions>['layout'] = {
    conditions: [{ id: IS_CREATOR, displayName: 'Is creator', category: 'default' }],
    sections: {
      collectionTypes: {
        actions: [
          {
            actionId: UPDATE_ACTION,
            label: 'Update',
            applyToProperties: ['fields'],
            subjects: [ARTICLE_UID],
          },
        ],
        subjects: [
          {
            uid: ARTICLE_UID,
            label: 'article',
            properties: [
              field('fields', [
                field('details', [
                  field('conditions'),
                  field('terms', [field('conditions', [field('status'), field('description')])]),
                ]),
              ]),
            ],
          },
        ],
      },
      singleTypes: { actions: [], subjects: [] },
      plugins: [],
      settings: [],
    },
  };

  const permission = (fields: string[]): AuthPermission => ({
    action: UPDATE_ACTION,
    subject: ARTICLE_UID,
    properties: { fields },
    conditions: [IS_CREATOR],
  });

  const expectSentPermission = (
    ref: React.RefObject<PermissionsAPI>,
    fields: string[],
    conditions: string[]
  ) => {
    const { permissionsToSend } = ref.current!.getPermissions();
    expect(permissionsToSend).toEqual([
      {
        action: UPDATE_ACTION,
        subject: ARTICLE_UID,
        properties: { fields: expect.arrayContaining(fields) },
        conditions,
      },
    ]);
    expect(permissionsToSend[0].properties.fields).toHaveLength(fields.length);
  };

  describe.each([
    { mode: 'Role', userPermissions: undefined, inheritConditions: false, conditions: [] },
    {
      mode: 'Admin token',
      userPermissions: [permission(['details'])],
      inheritConditions: true,
      conditions: [IS_CREATOR],
    },
  ])('$mode', ({ userPermissions, inheritConditions, conditions }) => {
    const renderWithGroups = async (groups: string[], heldPermissions = userPermissions) => {
      const ref = React.createRef<PermissionsAPI>();
      const { user } = render(
        <Permissions
          ref={ref}
          layout={nestedLayout}
          userPermissions={heldPermissions}
          inheritConditions={inheritConditions}
        />
      );

      for (const group of groups) {
        await user.click(screen.getByRole('button', { name: group }));
      }

      return { ref, user };
    };

    it.each([
      { name: 'Select all Update permissions', groups: [] },
      { name: 'Select all Article permissions', groups: [] },
      { name: 'Select Update article permission', groups: [] },
      { name: 'Select all details permissions', groups: ['Article'] },
      { name: DETAILS_CHECKBOX, groups: ['Article'] },
    ])('$name selects and clears all nested fields', async ({ name, groups }) => {
      const { ref, user } = await renderWithGroups(groups);
      const checkbox = screen.getByRole('checkbox', { name });
      await user.click(checkbox);

      expect(checkbox).toBeChecked();
      expectSentPermission(ref, ALL_FIELDS, conditions);

      await user.click(checkbox);

      expect(checkbox).not.toBeChecked();
      expect(ref.current!.getPermissions().permissionsToSend).toEqual([]);
    });

    it('leaves details partially checked when only the terms group is selected', async () => {
      const { ref, user } = await renderWithGroups(['Article', 'details']);
      const terms = screen.getByRole('checkbox', { name: TERMS_CHECKBOX });
      await user.click(terms);

      expect(terms).toBeChecked();
      expect(screen.getByRole('checkbox', { name: DETAILS_CHECKBOX })).toBePartiallyChecked();
      expectSentPermission(ref, TERMS_FIELDS, conditions);

      await user.click(terms);

      expect(terms).not.toBeChecked();
      expect(ref.current!.getPermissions().permissionsToSend).toEqual([]);
    });

    it('keeps the group partially checked when only one descendant can be granted', async () => {
      const fields = [TERMS_FIELDS[0]];
      const { ref, user } = await renderWithGroups(['Article', 'details'], [permission(fields)]);
      const terms = screen.getByRole('checkbox', { name: TERMS_CHECKBOX });
      await user.click(terms);

      expect(terms).toBePartiallyChecked();
      expectSentPermission(ref, fields, [IS_CREATOR]);
    });
  });
});
