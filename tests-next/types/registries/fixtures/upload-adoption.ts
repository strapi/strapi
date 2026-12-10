// @program settings.d.ts
import { expectTypeOf } from 'expect-type';
import type { Core } from '@strapi/strapi';
import type {
  AIMetadataJobRow,
  AIMetadataJobsService,
  File,
  FileFormat,
  FilesQuery,
  Folder,
  FolderService,
  FolderStructureNode,
  MetricsService,
  ProviderService,
  UploadService,
} from '@strapi/upload/strapi-server';

declare const app: Core.Strapi;
declare const context: Parameters<Core.ControllerHandler>[0];
declare const next: Parameters<Core.ControllerHandler>[1];

const metrics = app.plugin('upload').service('metrics');
expectTypeOf(metrics).branded.toEqualTypeOf<MetricsService>();
const tracked = metrics.trackUsage('didUploadImage', { eventProperties: { totalAssetNumber: 1 } });
expectTypeOf(tracked).branded.toEqualTypeOf<Promise<boolean>>();
// @ts-expect-error Event properties are an object.
app.service('plugin::upload.metrics').trackUsage('didUploadImage', 'properties');
// @ts-expect-error Registered services have no arbitrary members.
metrics.missing();

const fileName = app.service('plugin::upload.image-manipulation').generateFileName('cover.png');
expectTypeOf(fileName).branded.toEqualTypeOf<string>();
const schedule = app.plugin('upload').service('weeklyMetrics').ensureWeeklyStoredCronSchedule();
expectTypeOf(schedule).branded.toEqualTypeOf<Promise<string>>();
// @ts-expect-error Registered services have no arbitrary members.
app.plugin('upload').service('provider').missing();

const jobs = app.plugin('upload').service('aiMetadataJobs');
expectTypeOf(jobs).branded.toEqualTypeOf<AIMetadataJobsService>();
const latestJob = jobs.getLatestActiveJob();
expectTypeOf(latestJob).branded.toEqualTypeOf<Promise<AIMetadataJobRow | null>>();
// @ts-expect-error A job is looked up by its numeric ID.
app.service('plugin::upload.aiMetadataJobs').getJob('1');
const hasProvider = app.plugin('upload').service('aiMetadataProvider').hasProvider();
expectTypeOf(hasProvider).branded.toEqualTypeOf<boolean>();
// @ts-expect-error Registered services have no arbitrary members.
app.service('plugin::upload.aiMetadata').missing();

const folders = app.plugin('upload').service('folder');
expectTypeOf(folders).branded.toEqualTypeOf<FolderService>();
const structure = folders.getStructure();
expectTypeOf(structure).branded.toEqualTypeOf<Promise<FolderStructureNode[]>>();
// @ts-expect-error The structure holds folders, not IDs.
app.service('plugin::upload.folder').getStructure() satisfies Promise<number[]>;
const apiFolder = app.plugin('upload').service('api-upload-folder').getAPIUploadFolder();
expectTypeOf(apiFolder).branded.toEqualTypeOf<Promise<Folder>>();
const folderPath = app.service('plugin::upload.file').getFolderPath(1);
expectTypeOf(folderPath).branded.toEqualTypeOf<Promise<string>>();

const uploadService = app.plugin('upload').service('upload');
expectTypeOf(uploadService).branded.toEqualTypeOf<UploadService>();
const settings = uploadService.getSettings();
expectTypeOf(settings).branded.toEqualTypeOf<
  Promise<{
    sizeOptimization: boolean;
    responsiveDimensions: boolean;
    autoOrientation?: boolean | undefined;
    aiMetadata?: boolean | undefined;
  } | null>
>();
const configuration = app.service('plugin::upload.upload').getConfiguration();
expectTypeOf(configuration).branded.toEqualTypeOf<
  Promise<{ pageSize: number; sort?: string | undefined } | null>
>();
// @ts-expect-error The sort is a string.
app.service('plugin::upload.upload').setConfiguration({ pageSize: 10, sort: 1 });
const filesQuery = {
  filters: { name: { $containsi: 'cover' } },
  pagination: { page: 1, pageSize: 10 },
} satisfies FilesQuery;
uploadService.findAndCountPage(filesQuery);
app.service('plugin::upload.upload').findMany({ sort: 'name:asc', start: 0, limit: 10 });
app.plugin('upload').service('upload').findOne(1, ['folder']);
// @ts-expect-error `findPage` pages from flat `page` and `pageSize`.
app.service('plugin::upload.upload').findPage({ pagination: { page: 1 } });
const foundFile = uploadService.findOne(1);
expectTypeOf(foundFile).branded.toEqualTypeOf<Promise<File | null>>();
// @ts-expect-error No file may have this ID.
app.plugin('upload').service('upload').findOne(1) satisfies Promise<File>;
const files = app.service('plugin::upload.upload').findMany();
expectTypeOf(files).branded.toEqualTypeOf<Promise<File[]>>();
const filesPage = uploadService.findAndCountPage(filesQuery);
// Loose on purpose: the fixture checks the members it reads from the counted page.
expectTypeOf(filesPage).not.toBeAny();
expectTypeOf(filesPage).toExtend<Promise<{ results: File[] }>>();
declare const fileRow: File;
const removed = uploadService.remove(fileRow);
expectTypeOf(removed).branded.toEqualTypeOf<Promise<File | null>>();
const deletedFiles = app.service('plugin::upload.file').deleteByIds([1]);
expectTypeOf(deletedFiles).branded.toEqualTypeOf<Promise<File[]>>();
const provider = app.plugin('upload').service('provider');
expectTypeOf(provider).branded.toEqualTypeOf<ProviderService>();
declare const fileFormat: FileFormat;
declare const newFile: Parameters<ProviderService['replace']>[0];
provider.replace(newFile, fileFormat);

app.plugin('upload').controller('admin-file').findOne(context, next);
app.controller('plugin::upload.admin-upload').bulkUpdateFileInfo(context, next);
// @ts-expect-error Registry controller actions do not accept misspelled names.
app.plugin('upload').controller('admin-upload').uploadFromUrl(context, next);
app.plugin('upload').controller('admin-folder').create(context, next);
app.controller('plugin::upload.admin-folder-file').deleteMany(context, next);
app.plugin('upload').controller('admin-settings').getSettings(context, next);
// @ts-expect-error Registry controller actions do not accept misspelled names.
app.controller('plugin::upload.admin-folder').getStructures(context, next);
app.plugin('upload').controller('content-api').findPage(context, next);
app.controller('plugin::upload.view-configuration').findViewConfiguration(context, next);
// @ts-expect-error Registry controller actions do not accept misspelled names.
app.controller('plugin::upload.content-api').uploadFile(context, next);

type Controllers = {
  'admin-file': Strapi.Registries.PackageControllers['plugin::upload.admin-file'];
  'admin-folder': Strapi.Registries.PackageControllers['plugin::upload.admin-folder'];
  'admin-folder-file': Strapi.Registries.PackageControllers['plugin::upload.admin-folder-file'];
  'admin-settings': Strapi.Registries.PackageControllers['plugin::upload.admin-settings'];
  'admin-upload': Strapi.Registries.PackageControllers['plugin::upload.admin-upload'];
  'content-api': Strapi.Registries.PackageControllers['plugin::upload.content-api'];
  'view-configuration': Strapi.Registries.PackageControllers['plugin::upload.view-configuration'];
};
[
  { method: 'DELETE', path: '/files/:id', handler: 'admin-file.destroy' },
  { method: 'GET', path: '/folders/:id', handler: 'admin-folder.findOne' },
  { method: 'POST', path: '/actions/bulk-delete', handler: 'admin-folder-file.deleteMany' },
  { method: 'GET', path: '/settings', handler: 'admin-settings.getSettings' },
  { method: 'DELETE', path: '/files/:id', handler: 'content-api.destroy' },
  { method: 'GET', path: '/configuration', handler: 'view-configuration.findViewConfiguration' },
] satisfies Core.RouteInputFor<Controllers, 'plugin::upload'>[];
[
  // @ts-expect-error Route actions are checked against the controller contracts.
  { method: 'DELETE', path: '/files/:id', handler: 'admin-file.delete' },
] satisfies Core.RouteInputFor<Controllers, 'plugin::upload'>[];
[
  // @ts-expect-error Route actions are checked against the controller contracts.
  { method: 'PUT', path: '/settings', handler: 'admin-settings.setSettings' },
] satisfies Core.RouteInputFor<Controllers, 'plugin::upload'>[];
[
  // @ts-expect-error Route actions are checked against the controller contracts.
  { method: 'GET', path: '/configuration', handler: 'view-configuration.getViewConfiguration' },
] satisfies Core.RouteInputFor<Controllers, 'plugin::upload'>[];
