import type { Core } from '@strapi/types';

import type { UploadProvider } from '../types';

import type upload from '../services/upload';
import type imageManipulation from '../services/image-manipulation';
import type apiUploadFolder from '../services/api-upload-folder';
import type provider from '../services/provider';
import type folder from '../services/folder';
import type file from '../services/file';
import type weeklyMetrics from '../services/weekly-metrics';
import type metrics from '../services/metrics';
import type extensions from '../services/extensions';
import type { createAIMetadataService } from '../services/ai-metadata';
import type { createAIMetadataJobsService } from '../services/ai-metadata-jobs';
import type { createAIMetadataProviderService } from '../services/ai-metadata-provider';
import type { createAssetReferencesService } from '../services/asset-references';

type Services = {
  upload: ReturnType<typeof upload>;
  'image-manipulation': typeof imageManipulation;
  provider: ReturnType<typeof provider>;
  folder: typeof folder;
  file: typeof file;
  weeklyMetrics: ReturnType<typeof weeklyMetrics>;
  metrics: ReturnType<typeof metrics>;
  'api-upload-folder': typeof apiUploadFolder;
  extensions: typeof extensions;
  aiMetadata: ReturnType<typeof createAIMetadataService>;
  aiMetadataJobs: ReturnType<typeof createAIMetadataJobsService>;
  aiMetadataProvider: ReturnType<typeof createAIMetadataProviderService>;
  assetReferences: ReturnType<typeof createAssetReferencesService>;
};

export const getService = <TName extends keyof Services>(
  name: TName,
  strapiInstance: Core.Strapi = strapi
): Services[TName] => {
  return strapiInstance.plugin('upload').service<Services[TName]>(name);
};

export const getProvider = (strapiInstance: Core.Strapi = strapi): UploadProvider => {
  return strapiInstance.plugin('upload').provider;
};
