import * as React from 'react';

import { useQueryClient } from 'react-query';

import { useTypedDispatch } from '../core/store/hooks';
import { clearAdminApiCache } from '../services/admin';

/**
 * Returns a function that clears the data the admin cached for its current context, for a plugin
 * that changes that context without a page reload (a space, for example). The page stays mounted:
 * the init, information, current user and permissions queries keep their last value while they
 * refetch, every other admin query starts again, and the react-query cache is reset (its queries
 * on screen refetch).
 *
 * The user stays the same. Until their permissions come back, the admin checks the previous ones.
 *
 * @example
 * ```tsx
 * const clearAdminCache = unstable_useClearAdminCache();
 *
 * const onSpaceChange = (space: string) => {
 *   sessionStorage.setItem('my-plugin:space', space);
 *   clearAdminCache();
 * };
 * ```
 */
const useClearAdminCache = (): (() => void) => {
  const dispatch = useTypedDispatch();
  const queryClient = useQueryClient();

  return React.useCallback(() => {
    clearAdminApiCache(dispatch);
    void queryClient.resetQueries();
  }, [dispatch, queryClient]);
};

export { useClearAdminCache };
