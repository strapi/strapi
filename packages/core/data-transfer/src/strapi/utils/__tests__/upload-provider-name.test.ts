import { getUploadProviderName, isUploadProviderFile } from '../upload-provider-name';

const strapiWithProvider = (provider: unknown) => ({ plugins: { upload: { provider } } }) as any;

describe('upload provider name', () => {
  test('a file stores the provider module name', () => {
    const strapi = strapiWithProvider({ name: 'aws-s3' });

    expect(getUploadProviderName(strapi, 'AWS-S3')).toBe('aws-s3');
  });

  test('a module without a name keeps the configured string', () => {
    expect(getUploadProviderName(strapiWithProvider({}), 'my-provider')).toBe('my-provider');
    expect(getUploadProviderName(strapiWithProvider({ name: '' }), 'my-provider')).toBe(
      'my-provider'
    );
  });

  test('files that store the module name or the configured string belong to the provider', () => {
    const strapi = strapiWithProvider({ name: 'aws-s3' });

    expect(isUploadProviderFile(strapi, 'aws-s3', 'AWS-S3')).toBe(true);
    expect(isUploadProviderFile(strapi, 'AWS-S3', 'AWS-S3')).toBe(true);
    expect(isUploadProviderFile(strapi, 'local', 'AWS-S3')).toBe(false);
    expect(isUploadProviderFile(strapi, undefined, undefined)).toBe(false);
    expect(isUploadProviderFile(strapi, null, 'AWS-S3')).toBe(false);
  });
});
