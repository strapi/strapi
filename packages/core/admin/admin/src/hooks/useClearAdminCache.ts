import * as React from 'react';

import { useQueryClient } from 'react-query';

import { useTypedDispatch } from '../core/store/hooks';
import { clearAdminApiCache } from '../services/admin';

/**
 * Clears the admin's cached data when a plugin changes the tab's context without a reload.
 * Read docs/docs/packages/core/admin/request-headers.md.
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
