import type { Context } from 'koa';
import type { Core, UID, Modules } from '@strapi/types';
import { setCreatorFields, async, errors } from '@strapi/utils';

import { getDocumentLocaleAndStatus } from './validation/dimensions';
import { getService } from '../utils';
import { formatDocumentWithMetadata } from './utils/metadata';
import { getPopulateForLocalizations } from '../services/utils/populate';
import { EMPTY_DRAFT_RELATION_COUNTS } from '../services/utils/draft-relations';
import type { SingleTypesController } from '../types/controllers';

type OptionsWithPopulate = Modules.Documents.Params.Pick<UID.ContentType, 'populate:object'>;

const buildPopulateFromQuery = async (query: any, model: any) => {
  return getService('populate-builder')(model)
    .populateFromQuery(query)
    .populateDeep(Infinity)
    .countRelations()
    .withPopulateOverride(getPopulateForLocalizations(model))
    .build();
};

const findDocument = async (query: any, uid: UID.SingleType, opts: any = {}) => {
  const documentManager = getService('document-manager');
  const populate = await buildPopulateFromQuery(query, uid);

  return (
    documentManager
      .findMany({ ...opts, populate }, uid)
      // Return the first document found
      .then((documents: any) => documents[0])
  );
};

const createOrUpdateDocument = async (ctx: Context, opts?: OptionsWithPopulate) => {
  const { user, userAbility } = ctx.state;
  const { model } = ctx.params;
  const { body, query } = ctx.request;

  const documentManager = getService('document-manager');
  const permissionChecker = getService('permission-checker').create({ userAbility, model });

  if (permissionChecker.cannot.create() && permissionChecker.cannot.update()) {
    throw new errors.ForbiddenError();
  }

  const sanitizedQuery = await permissionChecker.sanitizedQuery.update(query);

  const { locale } = await getDocumentLocaleAndStatus(body, model);

  // Load document version to update
  const [documentVersion, otherDocumentVersion] = await Promise.all([
    findDocument(sanitizedQuery, model, { locale, status: 'draft' }),
    // Find the first document to check if it exists
    strapi.db.query(model).findOne({ select: ['documentId'] }),
  ]);

  const documentId = otherDocumentVersion?.documentId;

  const pickPermittedFields = documentVersion
    ? permissionChecker.sanitizeUpdateInput(documentVersion)
    : permissionChecker.sanitizeCreateInput;

  const setCreator = documentVersion
    ? setCreatorFields({ user, isEdition: true })
    : setCreatorFields({ user });

  const sanitizeFn = async.pipe(pickPermittedFields, setCreator as any);

  // If version is not found, but document exists,
  // the intent is to create a new document locale
  if (documentVersion) {
    if (permissionChecker.cannot.update(documentVersion)) {
      throw new errors.ForbiddenError();
    }
  } else if (permissionChecker.cannot.create()) {
    throw new errors.ForbiddenError();
  }

  const sanitizedBody = await sanitizeFn(body);

  // Build the params explicitly: the sanitized query keeps keys it doesn't handle
  // (e.g. `status`, `plugins`), so spreading it into write params would let the request query
  // change the write. Never rely on the sanitizer to drop them.
  if (!documentId) {
    return documentManager.create(model, {
      // `async.pipe` types its result as its first stage's, here the request body as `unknown`.
      data: sanitizedBody as Modules.Documents.Params.Data.Input<UID.ContentType>,
      populate: opts?.populate,
      locale,
    });
  }

  return documentManager.update(documentId, model, {
    data: sanitizedBody as any,
    populate: opts?.populate,
    locale,
  });
};

export default {
  async find(ctx) {
    const { userAbility } = ctx.state;
    const { model } = ctx.params;
    const { query = {} } = ctx.request;

    const permissionChecker = getService('permission-checker').create({ userAbility, model });

    if (permissionChecker.cannot.read()) {
      return ctx.forbidden();
    }

    const permissionQuery = await permissionChecker.sanitizedQuery.read(query);
    const { locale, status } = await getDocumentLocaleAndStatus(query, model);

    const version = await findDocument(permissionQuery, model, { locale, status });

    if (!version) {
      // Check if document exists
      const document = await strapi.db.query(model).findOne({});

      // Nobody created it yet: a user who can read it may know, so the admin can say so
      if (!document) {
        return ctx.notFound();
      }

      // An entry exists, but none the user can read in this locale and status: only a user who
      // can create it learns that, to create it
      if (permissionChecker.cannot.create()) {
        return ctx.forbidden();
      }

      // If the requested locale doesn't exist, return an empty response
      const { meta } = await formatDocumentWithMetadata(
        permissionChecker,
        model,
        // @ts-expect-error - fix types
        { documentId: document.documentId, locale, publishedAt: null },
        { availableLocales: true, availableStatus: false }
      );
      ctx.body = { data: {}, meta };
      return;
    }

    if (permissionChecker.cannot.read(version)) {
      return ctx.forbidden();
    }

    const sanitizedDocument = await permissionChecker.sanitizeOutput(version);
    ctx.body = await formatDocumentWithMetadata(permissionChecker, model, sanitizedDocument);
  },

  async createOrUpdate(ctx) {
    const { userAbility } = ctx.state;
    const { model } = ctx.params;

    const permissionChecker = getService('permission-checker').create({ userAbility, model });

    const document = await createOrUpdateDocument(ctx);

    // The document can be deleted between the existence check and the update
    if (document === null) {
      return ctx.notFound();
    }

    const sanitizedDocument = await permissionChecker.sanitizeOutput(document);
    ctx.body = await formatDocumentWithMetadata(permissionChecker, model, sanitizedDocument!);
  },

  async delete(ctx) {
    const { userAbility } = ctx.state;
    const { model } = ctx.params;
    const { query = {} } = ctx.request;

    const documentManager = getService('document-manager');
    const permissionChecker = getService('permission-checker').create({ userAbility, model });

    if (permissionChecker.cannot.delete()) {
      return ctx.forbidden();
    }

    const sanitizedQuery = await permissionChecker.sanitizedQuery.delete(query);
    const populate = await buildPopulateFromQuery(sanitizedQuery, model);

    const { locale } = await getDocumentLocaleAndStatus(query, model);
    const documentLocales = await documentManager.findLocales(undefined, model, {
      populate,
      locale,
    });

    if (documentLocales.length === 0) {
      return ctx.notFound();
    }

    for (const document of documentLocales) {
      if (permissionChecker.cannot.delete(document)) {
        return ctx.forbidden();
      }
    }

    // The length check above guarantees a first locale.
    const deletedEntity = await documentManager.delete(documentLocales.at(0)!.documentId, model, {
      locale,
    });

    ctx.body = await permissionChecker.sanitizeOutput(deletedEntity);
  },

  async publish(ctx) {
    const { userAbility } = ctx.state;
    const { model } = ctx.params;
    const { body, query = {} } = ctx.request;

    const documentManager = getService('document-manager');
    const permissionChecker = getService('permission-checker').create({ userAbility, model });

    if (permissionChecker.cannot.publish()) {
      return ctx.forbidden();
    }

    const publishedDocument = await strapi.db.transaction(async () => {
      const sanitizedQuery = await permissionChecker.sanitizedQuery.publish(query);
      const populate = await buildPopulateFromQuery(sanitizedQuery, model);
      const { locale } = await getDocumentLocaleAndStatus(body, model);

      // Find the existing document
      let document = await findDocument(sanitizedQuery, model, { locale, status: 'draft' });

      // If document exists and user can update it, update it before publishing
      const shouldUpdate = document && permissionChecker.can.update(document);
      // If document doesn't exist and user can create it, create it before publishing
      const shouldCreate = !document && permissionChecker.can.create();
      if (shouldUpdate || shouldCreate) {
        document = await createOrUpdateDocument(ctx, { populate });
      } else if (!document) {
        // Document doesn't exist and user can't create it
        throw new errors.ForbiddenError();
      }

      // If document doesn't exist, throw an error
      if (!document) {
        throw new errors.NotFoundError();
      }

      if (permissionChecker.cannot.publish(document)) {
        throw new errors.ForbiddenError();
      }

      const publishResult = await documentManager.publish(document.documentId, model, { locale });
      const publishedVersion = publishResult.at(0);

      // The draft can be deleted between the existence check and the publish
      if (publishedVersion === undefined) {
        throw new errors.NotFoundError();
      }

      return publishedVersion;
    });

    const sanitizedDocument = await permissionChecker.sanitizeOutput(publishedDocument);
    ctx.body = await formatDocumentWithMetadata(permissionChecker, model, sanitizedDocument!);
  },

  async unpublish(ctx) {
    const { userAbility } = ctx.state;
    const { model } = ctx.params;
    const {
      body: { discardDraft, ...body },
      query = {},
    } = ctx.request;

    const documentManager = getService('document-manager');
    const permissionChecker = getService('permission-checker').create({ userAbility, model });

    if (permissionChecker.cannot.unpublish()) {
      return ctx.forbidden();
    }

    if (discardDraft && permissionChecker.cannot.discard()) {
      return ctx.forbidden();
    }

    const sanitizedQuery = await permissionChecker.sanitizedQuery.unpublish(query);
    const { locale } = await getDocumentLocaleAndStatus(body, model);

    // Can not unpublish a document that is not published
    const document = await findDocument(sanitizedQuery, model, { locale, status: 'published' });

    if (!document) {
      return ctx.notFound();
    }

    if (permissionChecker.cannot.unpublish(document)) {
      return ctx.forbidden();
    }

    if (discardDraft && permissionChecker.cannot.discard(document)) {
      return ctx.forbidden();
    }

    await strapi.db.transaction(async () => {
      if (discardDraft) {
        await documentManager.discardDraft(document.documentId, model, { locale });
      }

      ctx.body = await async.pipe(
        (document) => documentManager.unpublish(document.documentId, model, { locale }),
        permissionChecker.sanitizeOutput,
        (document) => formatDocumentWithMetadata(permissionChecker, model, document)
      )(document);
    });
  },

  async discard(ctx) {
    const { userAbility } = ctx.state;
    const { model } = ctx.params;
    const { body, query = {} } = ctx.request;

    const documentManager = getService('document-manager');
    const permissionChecker = getService('permission-checker').create({ userAbility, model });

    if (permissionChecker.cannot.discard()) {
      return ctx.forbidden();
    }

    const sanitizedQuery = await permissionChecker.sanitizedQuery.discard(query);
    const { locale } = await getDocumentLocaleAndStatus(body, model);

    const document = await findDocument(sanitizedQuery, model, { locale, status: 'published' });

    // Can not discard a document that is not published
    if (!document) {
      return ctx.notFound();
    }

    if (permissionChecker.cannot.discard(document)) {
      return ctx.forbidden();
    }

    ctx.body = await async.pipe(
      (document) => documentManager.discardDraft(document.documentId, model, { locale }),
      permissionChecker.sanitizeOutput,
      (document) => formatDocumentWithMetadata(permissionChecker, model, document)
    )(document);
  },

  async countDraftRelations(ctx) {
    const { userAbility } = ctx.state;
    const { model } = ctx.params;
    const { query } = ctx.request;
    const documentManager = getService('document-manager');
    const permissionChecker = getService('permission-checker').create({ userAbility, model });

    if (permissionChecker.cannot.read()) {
      return ctx.forbidden();
    }

    const permissionQuery = await permissionChecker.sanitizedQuery.read(query);
    const { locale } = await getDocumentLocaleAndStatus(query, model);

    const document = await findDocument(permissionQuery, model, { locale });

    if (!document) {
      // The single type may simply not have a version in the requested locale yet.
      // Check every existing locale/status version — findLocales returns one row
      // per locale AND per publication state — before deciding it truly doesn't exist.
      const populate = await buildPopulateFromQuery(permissionQuery, model);
      const versions = await documentManager.findLocales(undefined, model, { populate });

      if (versions.length === 0) {
        return ctx.notFound();
      }

      if (versions.every((version) => permissionChecker.cannot.read(version))) {
        return ctx.forbidden();
      }

      return { data: EMPTY_DRAFT_RELATION_COUNTS };
    }

    if (permissionChecker.cannot.read(document)) {
      return ctx.forbidden();
    }

    const counts = await documentManager.countDraftRelations(document.documentId, model, locale);

    return {
      data: counts,
    };
  },
} satisfies Core.Implements<SingleTypesController>;
