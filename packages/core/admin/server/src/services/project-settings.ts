import fs from 'fs';
import { pick } from 'lodash';
import { emitAudit, file as fileUtils } from '@strapi/utils';
import { GetProjectSettings, UpdateProjectSettings } from '../../../shared/contracts/admin';
import { AUDITED_EVENTS, getProjectSettingsChanges } from '../audit-logs/project-settings';

const PROJECT_SETTINGS_FILE_INPUTS = ['menuLogo', 'authLogo'] as const;

interface UploadFile {
  name: string;
  path: string;
  type: string;
  size: number;
  stream: fs.ReadStream;
  buffer: Buffer;
  tmpPath: string;
  hash: string;
  url: string;
  width: number;
  height: number;
  ext: string;
  provider: unknown;
}

/**
 * The upload provider's names, as the upload plugin uses them: a new file stores `name`, the
 * provider module's `name` or the configured `provider` string when the module has none. Files
 * that store either value belong to the configured provider.
 */
const getUploadProviderNames = () => {
  const configured = strapi.config.get<{ provider: string }>('plugin::upload').provider;
  const { name } = strapi.plugin('upload').provider ?? {};

  return { configured, name: typeof name === 'string' && name !== '' ? name : configured };
};

type FormattedFiles = Partial<
  Record<keyof UpdateProjectSettings.Request['files'], Partial<UploadFile>>
>;

const parseFilesData = async (files: UpdateProjectSettings.Request['files']) => {
  const formatedFilesData: FormattedFiles = {};

  await Promise.all(
    PROJECT_SETTINGS_FILE_INPUTS.map(async (inputName) => {
      const file = files[inputName];

      // Skip empty file inputs
      if (!file) {
        return;
      }

      const getStream = () => fs.createReadStream(file.filepath);

      // Add formated data for the upload provider
      formatedFilesData[inputName] = await strapi
        .plugin('upload')
        .service('upload')
        .formatFileInfo({
          filename: file.originalFilename,
          type: file.mimetype,
          size: file.size,
        });

      // Add image dimensions
      Object.assign(
        formatedFilesData[inputName]!,
        await strapi.plugin('upload').service('image-manipulation').getDimensions({ getStream })
      );

      // Add file path, and stream
      Object.assign(formatedFilesData[inputName]!, {
        stream: getStream(),
        tmpPath: file.filepath,
        provider: getUploadProviderNames().name,
      });
    })
  );

  return formatedFilesData;
};

const getProjectSettings = async (): Promise<GetProjectSettings.Response> => {
  const store = strapi.store({ type: 'core', name: 'admin' });

  // Returns an object with file inputs names as key and null as value
  const defaultProjectSettings = PROJECT_SETTINGS_FILE_INPUTS.reduce((prev: any, cur: any) => {
    prev[cur] = null;
    return prev;
  }, {});

  const projectSettings = {
    ...defaultProjectSettings,
    // @ts-expect-error spread can be applied to return value
    ...(await store.get({ key: 'project-settings' })),
  };

  // Filter file input fields
  PROJECT_SETTINGS_FILE_INPUTS.forEach((inputName) => {
    if (!projectSettings[inputName]) {
      return;
    }

    projectSettings[inputName] = pick(projectSettings[inputName], [
      'name',
      'url',
      'width',
      'height',
      'ext',
      'size',
    ]);
  });

  return projectSettings;
};

type NewLogoFile = Partial<UploadFile> & Pick<UploadFile, 'stream'>;

const uploadFile = async (file: NewLogoFile) => {
  const provider = strapi.plugin('upload').provider;

  if (typeof provider.uploadStream === 'function') {
    return provider.uploadStream(file);
  }

  // A provider can implement only `upload`, which reads a buffer (same fallback as the upload plugin).
  // Remove the consumed stream so the provider does not read it instead of the buffer.
  const bufferedFile: Partial<UploadFile> = file;
  bufferedFile.buffer = await fileUtils.streamToBuffer(file.stream);
  delete bufferedFile.stream;

  return provider.upload(bufferedFile);
};

const uploadFiles = async (files: LogoFiles = {}) => {
  // Call the provider upload function for each file
  return Promise.all(
    Object.values(files)
      .filter((file): file is NewLogoFile => file?.stream instanceof fs.ReadStream)
      .map(uploadFile)
  );
};

const deleteOldFiles = async ({ previousSettings, newSettings }: any) => {
  return Promise.all(
    PROJECT_SETTINGS_FILE_INPUTS.map(async (inputName) => {
      // Skip if the store doesn't contain project settings
      if (!previousSettings) {
        return;
      }

      // Skip if there was no previous file
      if (!previousSettings[inputName]) {
        return;
      }

      // Skip if the file was not changed
      if (
        newSettings[inputName] &&
        previousSettings[inputName].hash === newSettings[inputName].hash
      ) {
        return;
      }

      // Skip if the file was not uploaded with the current provider
      const { configured, name } = getUploadProviderNames();
      const previousProvider = previousSettings[inputName].provider;
      if (previousProvider !== name && previousProvider !== configured) {
        return;
      }

      // There was a previous file and an new file was uploaded
      // Remove the previous file. A failed delete only leaves an orphan file in the storage:
      // log it rather than failing the settings update or leaving an unhandled rejection.
      try {
        await strapi.plugin('upload').provider.delete(previousSettings[inputName]);
      } catch (error) {
        strapi.log.warn(`Could not delete the previous ${inputName} file`, { error });
      }
    })
  );
};

type LogoFiles = { [K in keyof FormattedFiles]: FormattedFiles[K] | null };

const updateProjectSettings = async (
  newSettings: Omit<UpdateProjectSettings.Request['body'], 'menuLogo' | 'authLogo'> & LogoFiles
) => {
  const store = strapi.store({ type: 'core', name: 'admin' });
  const previousSettings = (await store.get({ key: 'project-settings' })) as any;
  const files = pick(newSettings, PROJECT_SETTINGS_FILE_INPUTS);

  await uploadFiles(files);

  PROJECT_SETTINGS_FILE_INPUTS.forEach((inputName) => {
    // If the user input exists but is not a formdata "file" remove it
    if (newSettings[inputName] !== undefined && !(typeof newSettings[inputName] === 'object')) {
      newSettings[inputName] = null;
      return;
    }

    // If the user input is undefined reuse previous setting (do not update field)
    if (!newSettings[inputName] && previousSettings) {
      newSettings[inputName] = previousSettings[inputName];
      return;
    }

    // Update the file
    newSettings[inputName] = pick(newSettings[inputName], [
      'name',
      'hash',
      'url',
      'width',
      'height',
      'ext',
      'size',
      'provider',
    ]);
  });

  await store.set({
    key: 'project-settings',
    value: { ...previousSettings, ...newSettings },
  });

  // Delete the replaced files once the new settings are saved
  await deleteOldFiles({ previousSettings, newSettings });

  const changes = getProjectSettingsChanges(previousSettings, newSettings);

  if (Object.keys(changes).length > 0) {
    await emitAudit({ strapi }, AUDITED_EVENTS.PROJECT_SETTINGS_UPDATE, { changes });
  }

  return getProjectSettings();
};

export { deleteOldFiles, parseFilesData, getProjectSettings, updateProjectSettings };
