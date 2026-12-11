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

const uploadFileSchema = yup.object({
  fileInfo: fileInfoSchema.shape({
    copyOf: yup
      .strapiID()
      .nullable()
      // A code the admin translates, as for `FileTooBig`
      .test('file-exists', 'FileToCopyNotFound', async (fileId) => {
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
