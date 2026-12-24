import { extendType, nonNull } from 'nexus';
import { errors } from '@strapi/utils';
import type * as Nexus from 'nexus';
import type { Struct } from '@strapi/types';
import type { Context } from '../../types';
import { createWriteGuard, isSubjectAware, requestedStatus, stringArg } from '../permissions';
import { respondToWrite } from '../nested-output';

const { NotFoundError } = errors;

export default ({ strapi }: Context) => {
  const { service: getService } = strapi.plugin('graphql');

  const { naming } = getService('utils');
  const { args } = getService('internals');

  const {
    getUpdateMutationTypeName,
    getTypeName,
    getContentTypeInputName,
    getDeleteMutationTypeName,
  } = naming;

  const addUpdateMutation = (
    t: Nexus.blocks.ObjectDefinitionBlock<'Mutation'>,
    contentType: Struct.SingleTypeSchema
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
        // Update payload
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

          const document = await strapi.db?.query(uid).findOne();

          if (document) {
            return strapi.documents!(uid).update({
              ...args,
              documentId: document.documentId,
              data: sanitizedInputData,
            });
          }

          return strapi.documents!(uid).create({
            ...args,
            data: sanitizedInputData,
          });
        }

        const guard = createWriteGuard(strapi, contentType);
        const locale = stringArg(args.locale);
        let status: 'draft' | 'published' | undefined;

        const { data: _data, status: _status, locale: _locale, ...rest } = args;

        // The checks of the write are `permissions.write`'s: the document is the one of the type
        // (with none yet, the first update creates it, for the owner and the rows that say who may)
        const entity = await guard.write(auth, {
          action: 'update',
          locale,
          status: requestedStatus(args.status, info),
          params: rest,

          async prepareInput(step) {
            status = step.status;

            // The relations the response selects are read in that status: judged before the write
            await guard.assertSelectionDrafts(auth, step.status, info);

            const options = {
              auth,
              action: 'update',
              ...(step.documentId === undefined ? {} : { documentId: step.documentId }),
              ...(locale === undefined ? {} : { locale }),
              ...(step.creates ? { creates: true } : {}),
            };

            await strapi.contentAPI.validate.input(args.data, contentType, options as never);

            return (await strapi.contentAPI.sanitize.input(
              args.data,
              contentType,
              options as never
            )) as Record<string, unknown>;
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
    contentType: Struct.SingleTypeSchema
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

      args: {},

      async resolve(parent, args, context) {
        const document = await strapi.db?.query(uid).findOne();

        if (!document) {
          throw new NotFoundError('Document not found');
        }

        if (isSubjectAware(strapi, context)) {
          const locale = stringArg(args.locale);

          // The Document Service's `delete` ignores filters: every version it removes must be the
          // caller's, in the locale it removes (the one asked for, or the default locale). Not
          // theirs is a 404, as a missing document is
          await createWriteGuard(strapi, contentType).write(context.state.auth, {
            action: 'delete',
            locale,
          });

          return document;
        }

        await strapi.documents!(uid).delete({ ...args, documentId: document.documentId });

        return document;
      },
    });
  };

  return {
    buildSingleTypeMutations(contentType: Struct.SingleTypeSchema) {
      const updateMutationName = `Mutation.${getUpdateMutationTypeName(contentType)}`;
      const deleteMutationName = `Mutation.${getDeleteMutationTypeName(contentType)}`;

      const extension = getService('extension');

      const registerAuthConfig = (action: string, auth: any) => {
        return extension.use({ resolversConfig: { [action]: { auth } } });
      };

      const isActionEnabled = (action: string) => {
        return extension.shadowCRUD(contentType.uid).isActionEnabled(action);
      };

      const isUpdateEnabled = isActionEnabled('update');
      const isDeleteEnabled = isActionEnabled('delete');

      if (isUpdateEnabled) {
        registerAuthConfig(updateMutationName, { scope: [`${contentType.uid}.update`] });
      }

      if (isDeleteEnabled) {
        registerAuthConfig(deleteMutationName, { scope: [`${contentType.uid}.delete`] });
      }

      return extendType({
        type: 'Mutation',

        definition(t) {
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
