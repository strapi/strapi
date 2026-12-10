import { getService } from '../../utils';

/**
 * A valid transfer token salt must be a non-empty string defined in the Strapi config
 */
const hasValidTokenSalt = (): boolean => {
  const salt = strapi.config.get('admin.transfer.token.salt', null) as string | null;

  return typeof salt === 'string' && salt.length > 0;
};

/**
 * Checks whether data transfer features are enabled
 */
const isRemoteTransferEnabled = (): boolean => {
  const { utils } = getService('transfer');

  return utils.hasValidTokenSalt() && strapi.config.get('server.transfer.remote.enabled');
};

export { isRemoteTransferEnabled, hasValidTokenSalt };
