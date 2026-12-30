import * as React from 'react';

import sortBy from 'lodash/sortBy';
import { useSelector } from 'react-redux';

import { useIsAuditLogsDisabledByConfig } from '../../../ee/admin/src/hooks/useIsAuditLogsDisabledByConfig';
import { SETTINGS_LINKS_CE, SettingsMenuLink } from '../constants';
import { useAppInfo } from '../features/AppInfo';
import { getAdminUserId, useAuth } from '../features/Auth';
import { useStrapiApp } from '../features/StrapiApp';
import { selectAdminPermissions } from '../selectors';
import { PermissionMap } from '../types/permissions';

import { useEnterprise } from './useEnterprise';
import { useFetchClient } from './useFetchClient';

import type {
  StrapiAppSetting,
  StrapiAppSettingLink as IStrapiAppSettingLink,
} from '../core/apis/router';

const formatLinks = (menu: SettingsMenuSection[]): SettingsMenuSectionWithDisplayedLinks[] =>
  menu.map((menuSection) => {
    const formattedLinks = menuSection.links.map((link) => ({
      ...link,
      isDisplayed: false,
    }));

    return { ...menuSection, links: formattedLinks };
  });

interface SettingsMenuLinkWithPermissions extends SettingsMenuLink {
  permissions: IStrapiAppSettingLink['permissions'];
  hasNotification?: boolean;
}

interface StrapiAppSettingsLink extends IStrapiAppSettingLink {
  licenseOnly?: never;
  hasNotification?: never;
}

interface SettingsMenuSection extends Omit<StrapiAppSetting, 'links'> {
  links: Array<SettingsMenuLinkWithPermissions | StrapiAppSettingsLink>;
}

interface SettingsMenuLinkWithPermissionsAndDisplayed extends SettingsMenuLinkWithPermissions {
  isDisplayed: boolean;
}

interface StrapiAppSettingLinkWithDisplayed extends StrapiAppSettingsLink {
  isDisplayed: boolean;
}

interface SettingsMenuSectionWithDisplayedLinks extends Omit<SettingsMenuSection, 'links'> {
  links: Array<SettingsMenuLinkWithPermissionsAndDisplayed | StrapiAppSettingLinkWithDisplayed>;
}

type SettingsMenu = SettingsMenuSectionWithDisplayedLinks[];

const useSettingsMenu = (): {
  isLoading: boolean;
  menu: SettingsMenu;
} => {
  const [{ isLoading, menu }, setData] = React.useState<{
    isLoading: boolean;
    menu: SettingsMenu;
  }>({
    isLoading: true,
    menu: [],
  });
  const { get } = useFetchClient();
  const isLoadingAuth = useAuth('useSettingsMenu', (state) => state.isLoading);
  const checkUserHasPermission = useAuth(
    'useSettingsMenu',
    (state) => state.checkUserHasPermissions
  );
  const adminUserId = useAuth('useSettingsMenu', (state) => getAdminUserId(state.user));
  const shouldUpdateStrapi = useAppInfo('useSettingsMenu', (state) => state.shouldUpdateStrapi);
  const rawSettings = useStrapiApp('useSettingsMenu', (state) => state.settings);
  const settings = React.useMemo(() => normalizeSettings(rawSettings), [rawSettings]);
  const permissions = useSelector(selectAdminPermissions);
  const resolvedAdminUserIdRef = React.useRef<typeof adminUserId>();
  const resolvedPermissionsRef = React.useRef(permissions);

  /**
   * memoize the return value of this function to avoid re-computing it on every render
   * because it's used in an effect it ends up re-running recursively.
   */
  const ceLinks = React.useMemo(() => SETTINGS_LINKS_CE(), []);

  const { admin: adminLinks, global: globalLinks } = useEnterprise(
    ceLinks,
    async () => (await import('../../../ee/admin/src/constants')).SETTINGS_LINKS_EE(),
    {
      combine(ceLinks, eeLinks) {
        return {
          admin: [...eeLinks.admin, ...ceLinks.admin],
          global: [...ceLinks.global, ...eeLinks.global],
        };
      },
      defaultValue: {
        admin: [],
        global: [],
      },
    }
  );

  const { isDisabledByConfig: isAuditLogsDisabledByConfig } = useIsAuditLogsDisabledByConfig();

  const addPermissions = React.useCallback(
    (link: SettingsMenuLink) => {
      if (!link.id) {
        throw new Error('The settings menu item must have an id attribute.');
      }

      return {
        ...link,
        permissions: permissions.settings?.[link.id as keyof PermissionMap['settings']]?.main ?? [],
      } satisfies SettingsMenuLinkWithPermissions;
    },
    [permissions.settings]
  );

  React.useEffect(() => {
    if (isLoadingAuth) {
      return undefined;
    }

    let cancelled = false;

    const getData = async () => {
      interface MenuLinkPermission {
        hasPermission: boolean;
        sectionIndex: number;
        linkIndex: number;
      }

      const shouldDisplay = async (link: {
        shouldDisplay?: IStrapiAppSettingLink['shouldDisplay'];
      }) => {
        try {
          return (await link.shouldDisplay?.({ get })) ?? true;
        } catch {
          return true;
        }
      };

      const buildMenuPermissions = (sections: SettingsMenuSectionWithDisplayedLinks[]) =>
        Promise.all(
          sections.reduce<Promise<MenuLinkPermission>[]>((acc, section, sectionIndex) => {
            const linksWithPermissions = section.links.map(async (link, linkIndex) => ({
              hasPermission:
                (await checkUserHasPermission(link.permissions)).length > 0 &&
                (await shouldDisplay(link)),
              sectionIndex,
              linkIndex,
            }));

            return [...acc, ...linksWithPermissions];
          }, [])
        );

      const menuPermissions = await buildMenuPermissions(sections);

      if (!cancelled) {
        resolvedAdminUserIdRef.current = adminUserId;
        resolvedPermissionsRef.current = permissions;
        setData((prev) => {
          return {
            ...prev,
            isLoading: false,
            menu: sections.map((section, sectionIndex) => ({
              ...section,
              links: section.links.map((link, linkIndex) => {
                const permission = menuPermissions.find(
                  (permission) =>
                    permission.sectionIndex === sectionIndex && permission.linkIndex === linkIndex
                );

                return {
                  ...link,
                  isDisplayed: Boolean(permission?.hasPermission),
                };
              }),
            })),
          };
        });
      }
    };

    const { global, ...otherSections } = settings;
    const sections = formatLinks([
      {
        ...global,
        links: sortBy([...global.links, ...globalLinks.map(addPermissions)], (link) => link.id).map(
          (link) => ({
            ...link,
            hasNotification: link.id === '000-application-infos' && shouldUpdateStrapi,
          })
        ),
      },
      {
        id: 'permissions',
        intlLabel: { id: 'Settings.permissions', defaultMessage: 'Administration Panel' },
        links: adminLinks
          .filter((link) => isAuditLogsDisabledByConfig === false || link.id !== 'auditLogs')
          .map(addPermissions),
      },
      ...Object.values(otherSections),
    ]);

    void getData();

    return () => {
      cancelled = true;
    };
  }, [
    adminLinks,
    globalLinks,
    isAuditLogsDisabledByConfig,
    settings,
    shouldUpdateStrapi,
    addPermissions,
    checkUserHasPermission,
    get,
    adminUserId,
    isLoadingAuth,
    permissions,
  ]);

  if (
    isLoadingAuth ||
    resolvedAdminUserIdRef.current !== adminUserId ||
    resolvedPermissionsRef.current !== permissions
  ) {
    return {
      isLoading: true,
      menu: [],
    };
  }

  return {
    isLoading,
    menu: menu.map((menuItem) => ({
      ...menuItem,
      links: menuItem.links.filter((link) => link.isDisplayed),
    })),
  };
};

const normalizeSettingsLink = (
  link: unknown
): (SettingsMenuLinkWithPermissions | StrapiAppSettingsLink) | null => {
  if (!link || typeof link !== 'object') {
    return null;
  }

  const candidate = link as Partial<SettingsMenuLinkWithPermissions | StrapiAppSettingsLink>;

  if (
    !candidate.id ||
    typeof candidate.to !== 'string' ||
    !candidate.intlLabel?.id ||
    !candidate.intlLabel.defaultMessage
  ) {
    return null;
  }

  return {
    ...candidate,
    permissions: Array.isArray(candidate.permissions) ? candidate.permissions : [],
  } as SettingsMenuLinkWithPermissions | StrapiAppSettingsLink;
};

const normalizeSettingsSection = (section: unknown): SettingsMenuSection | null => {
  if (!section || typeof section !== 'object') {
    return null;
  }

  const candidate = section as Partial<SettingsMenuSection>;

  if (!candidate.id || !candidate.intlLabel?.id || !candidate.intlLabel.defaultMessage) {
    return null;
  }

  return {
    id: candidate.id,
    intlLabel: candidate.intlLabel,
    links: Array.isArray(candidate.links)
      ? candidate.links.map(normalizeSettingsLink).filter(isSettingsLink)
      : [],
  };
};

const isSettingsLink = (
  link: ReturnType<typeof normalizeSettingsLink>
): link is SettingsMenuLinkWithPermissions | StrapiAppSettingsLink => {
  return link !== null;
};

const normalizeSettings = (settings: unknown): Record<string, SettingsMenuSection> => {
  const defaultGlobal: SettingsMenuSection = {
    id: 'global',
    intlLabel: {
      id: 'Settings.global',
      defaultMessage: 'Global Settings',
    },
    links: [],
  };

  if (!settings || typeof settings !== 'object') {
    return {
      global: defaultGlobal,
    };
  }

  const normalizedSections = Object.entries(settings).reduce<Record<string, SettingsMenuSection>>(
    (acc, [key, section]) => {
      const normalizedSection = normalizeSettingsSection(section);

      if (normalizedSection) {
        acc[key] = normalizedSection;
      }

      return acc;
    },
    {}
  );

  return {
    ...normalizedSections,
    global: normalizedSections.global ?? defaultGlobal,
  };
};

export { useSettingsMenu, normalizeSettings };
export type { SettingsMenu };
