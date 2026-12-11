import { isPlainObject } from 'lodash';
import type { Struct } from '@strapi/types';
import { async } from '@strapi/utils';

type TransformOptions = {
  contentType?: Struct.ContentTypeSchema | Struct.ComponentSchema;
  encodeSourceMaps?: boolean;
};

const transformResponse = async (
  resource: any,
  meta: unknown = {},
  opts: TransformOptions = {
    encodeSourceMaps: false,
  }
) => {
  if (resource == null) {
    return resource;
  }

  if (!isPlainObject(resource) && !Array.isArray(resource)) {
    throw new Error('Entry must be an object or an array of objects');
  }

  // Transform pipeline functions
  const applySourceMapEncoding = async (data: any) =>
    opts.encodeSourceMaps === true && opts.contentType !== undefined
      ? strapi.get('content-source-maps').encodeSourceMaps({ data, schema: opts.contentType })
      : data;

  // Process data through transformation pipeline
  const data = await async.pipe(applySourceMapEncoding)(resource);

  return {
    data,
    meta,
  };
};

export { transformResponse };
