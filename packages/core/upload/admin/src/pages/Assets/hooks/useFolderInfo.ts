import { useIntl } from 'react-intl';

import { useGetAssetsQuery } from '../../../services/assets';
import { useGetFolderQuery } from '../../../services/folders';
import { getTranslationKey } from '../../../utils/translations';

export interface FolderInfo {
  title: string;
  itemCount: number;
  /** The open folder is read-only: nothing can be uploaded or created in it */
  isReadOnly: boolean;
  /** Why the open folder is read-only, from the server */
  readOnlyReason?: string;
}

export const useFolderInfo = (currentFolderId: number | null): FolderInfo => {
  const { formatMessage } = useIntl();
  const { data: currentFolder, isLoading } = useGetFolderQuery(
    { id: currentFolderId! },
    { skip: currentFolderId === null }
  );
  const { data: rootAssetsData, isLoading: isRootAssetsLoading } = useGetAssetsQuery(
    { folder: null, pageSize: 1 },
    { skip: currentFolderId !== null }
  );

  const homeLabel = formatMessage({
    id: getTranslationKey('plugin.home'),
    defaultMessage: 'Home',
  });

  if (currentFolderId === null) {
    if (isRootAssetsLoading) {
      return { title: homeLabel, itemCount: 0, isReadOnly: false };
    }

    return {
      title: homeLabel,
      itemCount: rootAssetsData?.pagination?.total ?? 0,
      isReadOnly: false,
    };
  }

  if (isLoading || !currentFolder) {
    return { title: '', itemCount: 0, isReadOnly: false };
  }

  return {
    title: currentFolder.name,
    itemCount: currentFolder.files?.count ?? 0,
    isReadOnly: Boolean(currentFolder.readOnly),
    readOnlyReason: currentFolder.readOnlyReason,
  };
};
