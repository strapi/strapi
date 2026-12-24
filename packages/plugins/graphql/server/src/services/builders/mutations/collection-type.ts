import { extendType, nonNull, idArg } from 'nexus';
import type * as Nexus from 'nexus';
import type { Struct } from '@strapi/types';
import type { Context } from '../../types';
import { createWriteGuard, isSubjectAware, requestedStatus, stringArg } from '../permissions';
import { respondToWrite } from '../nested-output';

export default ({ strapi }: Context) => {
  const { service: getService } = strapi.plugin('graphql');

  const { naming } = getService('utils');
  const { args } = getService('internals');

  const {
    getCreateMutationTypeName,
    getUpdateMutationTypeName,
    getDeleteMutationTypeName,
    getContentTypeInputName,
    getTypeName,
  } = naming;

  /** The data of a write for the caller, as the Content API validates and sanitizes it */
  const validateAndSanitize = async (
    contentType: Struct.ContentTypeSchema,
    data: Record<string, unknown>,
    options: Record<string, unknown>
  ) => {
    await strapi.contentAPI.validate.input(data, contentType, options as never);

    return (await strapi.contentAPI.sanitize.input(data, contentType, options as never)) as Record<
      string,
      unknown
    >;
  };

  const addCreateMutation = (
    t: Nexus.blocks.ObjectDefinitionBlock<'Mutation'>,
    contentType: Struct.CollectionTypeSchema
  ) => {
    const { uid } = contentType;

    const createMutationName = getCreateMutationTypeName(contentType);
    const typeName = getTypeName(contentType);

    t.field(createMutationName, {
      type: typeName,

      extensions: {
        strapi: {
          contentType,
        },
      },

      args: {
        // Create payload
        status: args.PublicationStatusArg,
        data: nonNull(getContentTypeInputName(contentType)),
      },

      async resolve(parent, args, context, info) {
        const { auth } = context.state;

        if (!isSubjectAware(strapi, context)) {
          // Sanitize input data
          const sanitizedInputData = await strapi.contentAPI.sanitize.input(
            args.data,
            contentType,
            {
              auth,
            }
          );

          return strapi.documents!(uid).create({
            ...args,
            data: sanitizedInputData,
          });
        }

        const guard = createWriteGuard(strapi, contentType);
        const locale = stringArg(args.locale);
        let status: 'draft' | 'published' | undefined;

        const { data: _data, status: _status, locale: _locale, ...rest } = args;

        // The checks of the write (an empty body would make an entry with no owner, a caller
        // without `publish` writes a draft, the data is judged in the transaction that writes it)
        // are `permissions.write`'s
        const entity = await guard.write(auth, {
          action: 'create',
          locale,
          status: requestedStatus(args.status, info),
          params: rest,

          async prepareInput(step) {
            status = step.status;

            // The relations the response selects are read in that status: judged before the write
            await guard.assertSelectionDrafts(auth, step.status, info);

            return validateAndSanitize(contentType, args.data, {
              auth,
              action: 'create',
              ...(locale === undefined ? {} : { locale }),
            });
          },
        });

        return respondToWrite(strapi, contentType, 'create', entity, {
          status,
          locale,
          context,
          info,
        });
      },
    });
  };

  const addUpdateMutation = (
    t: Nexus.blocks.ObjectDefinitionBlock<'Mutation'>,
    contentType: Struct.CollectionTypeSchema
  ) => {
    const { uid } = contentType;

    const updateMutationName = getUpdateMutationTypeName(contentType);
    const typeName = getTypeName(contentType);

    t.field(updateMutationName, {
      type: typeName,

      extensions: {
        strapi: {
          contentType,
        },
      },

      args: {
        documentId: nonNull(idArg()),
        status: args.PublicationStatusArg,
        data: nonNull(getContentTypeInputName(contentType)),
      },

      async resolve(parent, args, context, info) {
        const { auth } = context.state;

        const { data, ...restParams } = args;

        if (!isSubjectAware(strapi, context)) {
          // Sanitize input data
          const sanitizedInputData = await strapi.contentAPI.sanitize.input(data, contentType, {
            auth,
          });

          return strapi.documents!(uid).update({
            ...restParams,
            data: sanitizedInputData,
          });
        }

        const guard = createWriteGuard(strapi, contentType);
        const { documentId } = args;
        const locale = stringArg(args.locale);
        let status: 'draft' | 'published' | undefined;

        const { status: _status, locale: _locale, ...rest } = restParams;

        const entity = await guard.write(auth, {
          action: 'update',
          documentId,
          locale,
          status: requestedStatus(args.status, info),
          params: rest,

          async prepareInput(step) {
            status = step.status;

            // The relations the response selects are read in that status: judged before the write
            await guard.assertSelectionDrafts(auth, step.status, info);

            return validateAndSanitize(contentType, data, {
              auth,
              action: 'update',
              documentId,
              ...(locale === undefined ? {} : { locale }),
              ...(step.creates ? { creates: true } : {}),
            });
          },
        });

        return respondToWrite(strapi, contentType, 'update', entity, {
          status,
          locale,
          context,
          info,
        });
      },
    });
  };

  const addDeleteMutation = (
    t: Nexus.blocks.ObjectDefinitionBlock<'Mutation'>,
    contentType: Struct.CollectionTypeSchema
  ) => {
    const { uid } = contentType;

    const deleteMutationName = getDeleteMutationTypeName(contentType);

    const { DELETE_MUTATION_RESPONSE_TYPE_NAME } = strapi.plugin('graphql').service('constants');

    t.field(deleteMutationName, {
      type: DELETE_MUTATION_RESPONSE_TYPE_NAME,

      extensions: {
        strapi: {
          contentType,
        },
      },

      args: {
        documentId: nonNull(idArg()),
      },

      async resolve(parent, args, context) {
        const { documentId } = args;

        if (isSubjectAware(strapi, context)) {
          const locale = stringArg(args.locale);

          // The Document Service's `delete` ignores filters: every version it removes must be the
          // caller's, in the locale it removes (the one asked for, or the default locale)
          await createWriteGuard(strapi, contentType).write(context.state.auth, {
            action: 'delete',
            documentId,
            locale,
          });

          return { documentId };
        }

        await strapi.documents!(uid).delete({ documentId });

        return { documentId };
      },
    });
  };

  return {
    buildCollectionTypeMutations(contentType: Struct.CollectionTypeSchema) {
      const createMutationName = `Mutation.${getCreateMutationTypeName(contentType)}`;
      const updateMutationName = `Mutation.${getUpdateMutationTypeName(contentType)}`;
      const deleteMutationName = `Mutation.${getDeleteMutationTypeName(contentType)}`;

      const extension = getService('extension');

      const registerAuthConfig = (action: string, auth: any) => {
        return extension.use({ resolversConfig: { [action]: { auth } } });
      };

      const isActionEnabled = (action: string) => {
        return extension.shadowCRUD(contentType.uid).isActionEnabled(action);
      };

      const isCreateEnabled = isActionEnabled('create');
      const isUpdateEnabled = isActionEnabled('update');
      const isDeleteEnabled = isActionEnabled('delete');

      if (isCreateEnabled) {
        registerAuthConfig(createMutationName, { scope: [`${contentType.uid}.create`] });
      }

      if (isUpdateEnabled) {
        registerAuthConfig(updateMutationName, { scope: [`${contentType.uid}.update`] });
      }

      if (isDeleteEnabled) {
        registerAuthConfig(deleteMutationName, { scope: [`${contentType.uid}.delete`] });
      }

      return extendType({
        type: 'Mutation',

        definition(t) {
          if (isCreateEnabled) {
            addCreateMutation(t, contentType);
          }

          if (isUpdateEnabled) {
            addUpdateMutation(t, contentType);
          }

          if (isDeleteEnabled) {
            addDeleteMutation(t, contentType);
          }
        },
      });
    },
  };
};
