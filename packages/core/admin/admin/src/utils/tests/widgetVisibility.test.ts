import {
  hideAuditLogsWidgetWhenDisabled,
  hideCloudDeployMenuLinkInProduction,
  hideDeployNowWidgetInProduction,
  hideWidgetsForMissingRoles,
  AUDIT_LOGS_WIDGET_UID,
  CLOUD_DEPLOY_MENU_LINK,
  DEPLOY_NOW_WIDGET_UID,
} from '../widgetVisibility';

import type { WidgetWithUID } from '../../core/apis/Widgets';

const createMockWidget = (uid: string, title: string): WidgetWithUID => ({
  uid: uid as `plugin::${string}.${string}` | `global::${string}`,
  title: { id: `widget.${uid}`, defaultMessage: title },
  icon: undefined,
  component: jest.fn(),
});

const mockWidgets: WidgetWithUID[] = [
  createMockWidget('widget-1', 'Widget 1'),
  createMockWidget('widget-2', 'Widget 2'),
];

describe('hideDeployNowWidgetInProduction', () => {
  const deployNowWidget = createMockWidget(DEPLOY_NOW_WIDGET_UID, 'Deploy');
  const widgetsWithDeploy = [...mockWidgets, deployNowWidget];

  it('removes the deploy-now widget in production', () => {
    const result = hideDeployNowWidgetInProduction(widgetsWithDeploy, 'production');

    expect(result).toEqual(mockWidgets);
    expect(result.map((widget) => widget.uid)).not.toContain(DEPLOY_NOW_WIDGET_UID);
  });

  it('keeps the deploy-now widget outside production', () => {
    expect(hideDeployNowWidgetInProduction(widgetsWithDeploy, 'development')).toEqual(
      widgetsWithDeploy
    );
  });

  it('keeps the deploy-now widget when the environment is unknown', () => {
    expect(hideDeployNowWidgetInProduction(widgetsWithDeploy, undefined)).toEqual(
      widgetsWithDeploy
    );
  });
});

describe('hideAuditLogsWidgetWhenDisabled', () => {
  const auditLogsWidget = createMockWidget(AUDIT_LOGS_WIDGET_UID, 'Last activity');
  const widgetsWithAuditLogs = [...mockWidgets, auditLogsWidget];

  it('removes the audit logs widget when the config disables audit logs', () => {
    expect(hideAuditLogsWidgetWhenDisabled(widgetsWithAuditLogs, true)).toEqual(mockWidgets);
  });

  it('keeps the audit logs widget otherwise', () => {
    expect(hideAuditLogsWidgetWhenDisabled(widgetsWithAuditLogs, false)).toEqual(
      widgetsWithAuditLogs
    );
  });
});

describe('hideWidgetsForMissingRoles', () => {
  const superAdminWidget: WidgetWithUID = {
    ...createMockWidget('super-admin', 'Super admin'),
    roles: ['strapi-super-admin'],
  };
  const editorOrAuthorWidget: WidgetWithUID = {
    ...createMockWidget('editor-or-author', 'Editor or author'),
    roles: ['strapi-editor', 'strapi-author'],
  };
  const emptyRolesWidget: WidgetWithUID = {
    ...createMockWidget('empty-roles', 'Empty roles'),
    roles: [],
  };
  const widgets = [...mockWidgets, superAdminWidget, editorOrAuthorWidget, emptyRolesWidget];

  it('hides the widgets restricted to roles the user does not have', () => {
    expect(hideWidgetsForMissingRoles(widgets, [{ code: 'strapi-editor' }])).toEqual([
      ...mockWidgets,
      editorOrAuthorWidget,
      emptyRolesWidget,
    ]);
  });

  it('keeps a widget when the user has one of its roles', () => {
    expect(
      hideWidgetsForMissingRoles(widgets, [
        { code: 'strapi-author' },
        { code: 'strapi-super-admin' },
      ])
    ).toEqual(widgets);
  });

  it('hides every role-restricted widget when the user is unknown', () => {
    expect(hideWidgetsForMissingRoles(widgets, undefined)).toEqual([
      ...mockWidgets,
      emptyRolesWidget,
    ]);
  });
});

describe('hideCloudDeployMenuLinkInProduction', () => {
  const menuLinks = [
    { to: 'plugins/upload', intlLabel: { id: 'upload', defaultMessage: 'Media Library' } },
    { to: CLOUD_DEPLOY_MENU_LINK, intlLabel: { id: 'cloud', defaultMessage: 'Deploy' } },
  ];

  it('removes the cloud deploy menu link in production', () => {
    expect(hideCloudDeployMenuLinkInProduction(menuLinks, 'production')).toEqual([menuLinks[0]]);
  });

  it('keeps the cloud deploy menu link outside production', () => {
    expect(hideCloudDeployMenuLinkInProduction(menuLinks, 'development')).toEqual(menuLinks);
  });

  it('keeps the cloud deploy menu link when the environment is unknown', () => {
    expect(hideCloudDeployMenuLinkInProduction(menuLinks, undefined)).toEqual(menuLinks);
  });
});
