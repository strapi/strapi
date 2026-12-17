import { Writable } from 'stream';
import { omit } from 'lodash';
import chalk from 'chalk';
import type { Core } from '@strapi/types';
import { ProviderTransferError } from '../../../../../errors/providers';
import { IConfiguration, Transaction } from '../../../../../types';
import { restoreProjectSettingsRow } from '../../../../utils/project-settings-logos';
import { isProtectedCoreStoreKey } from '../../../../transfer-policy';

const omitInvalidCreationAttributes = <T extends object>(data: T) => omit(data, ['id']);

const restoreCoreStore = async <T extends { value: unknown }>(strapi: Core.Strapi, values: T) => {
  const data = omitInvalidCreationAttributes(values);

  // The destination's own row stays; see `getProtectedCoreStoreKeys`. Rows are only ever created
  // here, never looked up by key, and a key that differs only in case or padding is skipped too.
  const { key } = data as { key?: unknown };
  if (isProtectedCoreStoreKey(strapi, key)) {
    return undefined;
  }

  const row = await restoreProjectSettingsRow(
    strapi,
    data as unknown as { key: string; value: unknown }
  );

  return strapi.db.query('strapi::core-store').create({
    data: {
      ...row,
      value: JSON.stringify(row.value),
    },
  });
};

const restoreWebhooks = async <T extends { value: unknown }>(strapi: Core.Strapi, values: T) => {
  const data = omitInvalidCreationAttributes(values);
  return strapi.db.query('strapi::webhook').create({ data });
};

export const restoreConfigs = async (strapi: Core.Strapi, config: IConfiguration) => {
  if (config.type === 'core-store') {
    return restoreCoreStore(strapi, config.value as { value: unknown });
  }

  if (config.type === 'webhook') {
    return restoreWebhooks(strapi, config.value as { value: unknown });
  }
};

export const createConfigurationWriteStream = async (
  strapi: Core.Strapi,
  transaction?: Transaction
) => {
  return new Writable({
    objectMode: true,
    async write<T extends { id: number }>(
      config: IConfiguration<T>,
      _encoding: BufferEncoding,
      callback: (error?: Error | null) => void
    ) {
      await transaction?.attach(async () => {
        try {
          await restoreConfigs(strapi, config);
        } catch (error) {
          return callback(
            new ProviderTransferError(
              `Failed to import ${chalk.yellowBright(config.type)} (${chalk.greenBright(
                config.value.id
              )}): ${error instanceof Error ? error.message : String(error)}`
            )
          );
        }
        callback();
      });
    },
  });
};
