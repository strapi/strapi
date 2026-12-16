import { yup, validateYupSchema } from '@strapi/utils';

import { RELEASE_ACTION_FILTERS } from '../../../../shared/constants';

const RELEASE_ACTION_SCHEMA = yup.object().shape({
  contentType: yup.string().required(),
  entryDocumentId: yup.strapiID(),
  locale: yup.string(),
  type: yup.string().oneOf(['publish', 'unpublish']).required(),
});

const RELEASE_ACTION_UPDATE_SCHEMA = yup.object().shape({
  type: yup.string().oneOf(['publish', 'unpublish']).required(),
});

// `groupBy` takes core's values and the ones plugins added
const getFindManyActionsParamsSchema = (groupByValues: string[]) =>
  yup.object().shape({
    groupBy: yup.string().oneOf(groupByValues),
    filter: yup.string().oneOf([...RELEASE_ACTION_FILTERS]),
  });

export const validateReleaseAction = validateYupSchema(RELEASE_ACTION_SCHEMA);
export const validateReleaseActionUpdateSchema = validateYupSchema(RELEASE_ACTION_UPDATE_SCHEMA);
export const validateFindManyActionsParams = (query: unknown, groupByValues: string[]) =>
  validateYupSchema(getFindManyActionsParamsSchema(groupByValues))(query);
