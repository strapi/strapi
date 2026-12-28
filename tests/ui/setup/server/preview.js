/**
 * The preview config of the legacy test app (`tests/app-template/config/admin.js`): preview on,
 * with a URL for every content type but `product`, so the Content Manager shows `Open preview`
 * on the others. Scaffolded config is JSON and can't hold the handler function, so this server
 * script sets it in the register phase. Strapi reads it on each preview request.
 */
module.exports = {
  register({ strapi }) {
    strapi.config.set('admin.preview', {
      enabled: true,
      config: {
        handler(uid, { documentId, locale, status }) {
          if (uid === 'api::product.product') {
            return null;
          }

          return `https://strapi.io/preview/${uid}/${documentId}/${locale}/${status}`;
        },
      },
    });
  },
};
