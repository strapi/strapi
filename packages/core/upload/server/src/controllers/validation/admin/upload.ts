import { yup, validateYupSchema } from '@strapi/utils';
import { getService } from '../../../utils';
import { FILE_MODEL_UID } from '../../../constants';
import { isIntegerId } from '../../../utils/integer-id';

const focalPointSchema = yup
  .object({
    x: yup.number().min(0).max(100).required(),
    y: yup.number().min(0).max(100).required(),
  })
  .nullable()
  .default(null);

const fileInfoSchema = yup.object({
  name: yup.string().nullable(),
  alternativeText: yup.string().nullable(),
  caption: yup.string().nullable(),
  focalPoint: focalPointSchema,
  folder: yup
    .strapiID()
    .nullable()
    .test('folder-exists', 'the folder does not exist', async (folderId) => {
      if (folderId == null) {
        return true;
      }

      const exists = await getService('folder').exists({ id: folderId });

      return exists;
    }),
});

const uploadSchema = yup.object({
  fileInfo: fileInfoSchema,
});

const multiUploadSchema = yup.object({
  fileInfo: yup.array().of(fileInfoSchema),
});

const validateUploadBody = (data = {}, isMulti = false) => {
  const schema = isMulti ? multiUploadSchema : uploadSchema;

  return validateYupSchema(schema, { strict: false })(data);
};

// Not saved: plugins read it from the request, for example to give the copy the original's settings
const uploadFileSchema = yup.object({
  fileInfo: fileInfoSchema.shape({
    copyOf: yup
      .strapiID()
      .nullable()
      .test('file-exists', 'the file to copy does not exist', async (fileId) => {
        if (fileId == null) {
          return true;
        }

        // Postgres refuses a query on an id that is not an integer
        if (!isIntegerId(fileId)) {
          return false;
        }

        const count = await strapi.db.query(FILE_MODEL_UID).count({ where: { id: fileId } });

        return count > 0;
      }),
  }),
});

/** For a new file from `POST /upload/files`, which can say which file it copies */
const validateUploadFileBody = (data = {}) =>
  validateYupSchema(uploadFileSchema, { strict: false })(data);

export { validateUploadBody, validateUploadFileBody };

export type UploadBody =
  yup.InferType<typeof uploadSchema> | yup.InferType<typeof multiUploadSchema>;

const bulkUpdatesSchema = yup.object({
  updates: yup
    .array()
    .of(
      yup.object({
        id: yup.number().required(),
        fileInfo: fileInfoSchema.required(),
      })
    )
    .min(1)
    .required(),
});

export const validateBulkUpdateBody = validateYupSchema(bulkUpdatesSchema);
