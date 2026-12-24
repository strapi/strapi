import { errors } from '@strapi/utils';
import type { Core } from '@strapi/types';

export const REFUSED_FILE_ACCESS_MESSAGE =
  'Listing, reading, replacing, updating or deleting existing files is not allowed for this caller. Uploading new files is.';

/**
 * Files have no owner and no data rule of their own: the upload plugin does not record which end
 * user uploaded a file. A signed-in end user (a caller whose Content API permissions carry data
 * rules and who has credentials) therefore can't be limited to the files they uploaded, and a
 * grant of the file routes would be a grant on every file there is. The routes that act on a file
 * that already exists are refused for them instead: the lists (`find`, `findPage`), `findOne`, replacing
 * or updating one by id (`POST /api/upload?id=`) and deleting one, and their GraphQL counterparts.
 * Uploading a new file stays allowed. API tokens, Users & Permissions and the admin have no active
 * checker and keep what they have today. So does a request with no credentials at all (the Public
 * role): what the Public role is granted is an explicit decision that anyone may do it, and it is
 * left to the role's permissions. REST and GraphQL share this so both refuse the same way.
 */
export const refuseFileById = (strapi: Core.Strapi, auth: unknown) => {
  const signedIn = (auth as { credentials?: unknown } | undefined)?.credentials != null;

  if (strapi.contentAPI.permissions.checker.isActive(auth as any) && signedIn) {
    throw new errors.ForbiddenError(REFUSED_FILE_ACCESS_MESSAGE);
  }
};
