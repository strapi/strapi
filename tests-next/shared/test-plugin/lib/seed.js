'use strict';

/**
 * Seeders: apply a seed plan to a loaded Strapi instance, through its services and the Document
 * Service. The plan is plain JSON (see `SeedPlan` in tests-next/shared/src/seed/types.ts), so the
 * same code runs before boot (seed-app.cjs) and in a running server (POST /api/tests/seed).
 *
 * Steps run in a fixed order, so a step can use what an earlier one created: locales, admin roles,
 * admin users, end users, media, review workflows (EE), entries, API tokens.
 *
 * Media and entries can have a `ref`, a name unique in the plan. Entry data points to them with
 * `{ $ref: '<name>' }`: a media ref becomes the file id, an entry ref its documentId. Entries are
 * created in order, so an entry can only point to entries before it.
 */

const fs = require('node:fs');
const path = require('node:path');

const MIME_TYPES = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain',
  '.json': 'application/json',
  '.mp4': 'video/mp4',
};

const fail = (message) => {
  const error = new Error(message);
  error.name = 'SeedError';
  return error;
};

const findAdminRole = async (strapi, code) => {
  const role = await strapi.db.query('admin::role').findOne({ where: { code } });
  if (!role) {
    throw fail(`Unknown admin role "${code}".`);
  }
  return role;
};

const seedLocales = async (strapi, locales, result) => {
  const service = strapi.plugin('i18n').service('locales');

  for (const { code, name = code, isDefault = false } of locales) {
    const locale = (await service.findByCode(code)) ?? (await service.create({ code, name }));
    if (isDefault) {
      await service.setDefaultLocale({ code });
    }
    result.locales.push({ id: locale.id, code });
  }
};

const seedAdminRoles = async (strapi, roles, result) => {
  const service = strapi.service('admin::role');

  for (const { name, code, description = '', permissions } of roles) {
    const role = await service.create({ name, description, ...(code ? { code } : {}) });
    if (permissions) {
      await service.assignPermissions(role.id, permissions);
    }
    result.adminRoles.push({ id: role.id, name, code: role.code });
  }
};

const seedAdminUsers = async (strapi, users, result) => {
  for (const { email, password, firstname, lastname, roles } of users) {
    const roleIds = [];
    for (const code of roles) {
      roleIds.push((await findAdminRole(strapi, code)).id);
    }

    const user = await strapi.service('admin::user').create({
      email,
      firstname,
      lastname,
      password,
      isActive: true,
      // A registered user: without it, the service leaves an invitation token pending.
      registrationToken: null,
      roles: roleIds,
    });
    result.adminUsers.push({ id: user.id, email });
  }
};

const seedUsers = async (strapi, users, result) => {
  for (const { username, email, password, role = 'authenticated', confirmed = true } of users) {
    const userRole = await strapi.db
      .query('plugin::users-permissions.role')
      .findOne({ where: { type: role } });
    if (!userRole) {
      throw fail(`Unknown users-permissions role type "${role}".`);
    }

    const user = await strapi.plugin('users-permissions').service('user').add({
      username,
      email,
      password,
      provider: 'local',
      confirmed,
      blocked: false,
      role: userRole.id,
    });
    result.users.push({ id: user.id, email });
  }
};

/** Remember what a `ref` names, for the `{ $ref }` of later entries. */
const addRef = (refs, ref, value) => {
  if (ref === undefined) {
    return;
  }
  if (typeof ref !== 'string' || ref === '') {
    throw fail(`A ref is a non-empty string, got ${JSON.stringify(ref)}.`);
  }
  if (refs.has(ref)) {
    throw fail(`Duplicate ref "${ref}".`);
  }
  refs.set(ref, value);
};

const isRef = (value) =>
  typeof value === 'object' &&
  value !== null &&
  !Array.isArray(value) &&
  Object.keys(value).length === 1 &&
  typeof value.$ref === 'string';

/** Replace each `{ $ref }` in entry data with the id or documentId it names. */
const resolveRefs = (value, refs) => {
  if (isRef(value)) {
    if (!refs.has(value.$ref)) {
      throw fail(`Unknown ref "${value.$ref}": refer to media or an earlier entry of the plan.`);
    }
    return refs.get(value.$ref);
  }
  if (Array.isArray(value)) {
    return value.map((item) => resolveRefs(item, refs));
  }
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, resolveRefs(v, refs)]));
  }
  return value;
};

const seedMedia = async (strapi, files, result, refs) => {
  const upload = strapi.plugin('upload').service('upload');

  for (const { file, name = path.basename(file), alternativeText, caption, ref } of files) {
    if (!path.isAbsolute(file)) {
      throw fail(`Media paths must be absolute, got "${file}".`);
    }
    const mimetype = MIME_TYPES[path.extname(file).toLowerCase()];
    if (!mimetype) {
      throw fail(`No known MIME type for "${file}".`);
    }

    const [uploaded] = await upload.upload({
      data: { fileInfo: { name, alternativeText, caption } },
      files: [{ filepath: file, originalFilename: name, mimetype, size: fs.statSync(file).size }],
    });
    addRef(refs, ref, uploaded.id);
    result.media.push({
      id: uploaded.id,
      name: uploaded.name,
      url: uploaded.url,
      ...(ref === undefined ? {} : { ref }),
    });
  }
};

const seedEntries = async (strapi, entries, result, refs) => {
  for (const { uid, data, locale, status, ref } of entries) {
    if (!strapi.contentType(uid)) {
      throw fail(`Unknown content type "${uid}": scaffold it before boot.`);
    }
    const entry = await strapi
      .documents(uid)
      .create({ data: resolveRefs(data, refs), locale, status });
    addRef(refs, ref, entry.documentId);
    result.entries.push({
      uid,
      id: entry.id,
      documentId: entry.documentId,
      locale: entry.locale,
      ...(ref === undefined ? {} : { ref }),
    });
  }
};

const seedApiTokens = async (strapi, tokens, result) => {
  for (const token of tokens) {
    const { name, description = '', kind = 'content-api' } = token;

    if (kind === 'content-api') {
      const { type = 'full-access', permissions = [] } = token;
      const created = await strapi.service('admin::api-token-content-api').create({
        name,
        description,
        type,
        lifespan: null,
        ...(type === 'custom' ? { permissions } : {}),
      });
      result.apiTokens.push({ id: created.id, name, kind, accessKey: created.accessKey });
      continue;
    }

    if (kind !== 'admin') {
      throw fail(`Unknown API token kind "${kind}".`);
    }
    // An admin token belongs to an admin user and cannot exceed that user's permissions.
    const owner = await strapi.db
      .query('admin::user')
      .findOne({ where: { email: token.owner }, populate: ['roles'] });
    if (!owner) {
      throw fail(`Admin token "${name}": no admin user "${token.owner}". Seed it first.`);
    }
    const created = await strapi
      .service('admin::api-token-admin')
      .create(
        { name, description, lifespan: null, adminPermissions: token.permissions ?? [] },
        owner
      );
    result.apiTokens.push({ id: created.id, name, kind, accessKey: created.accessKey });
  }
};

/**
 * Review workflows (EE). A workflow the instance already has, by name (the `Default` one an EE app
 * creates on its first boot), gets the content types of the plan; another one is created with its
 * stages. Before entries, so new entries start at the first stage of their workflow; entries that
 * exist already are moved to it too, as when an admin assigns the content type in the settings.
 */
/** The relation the review-workflows plugin adds to every content type it can assign. */
const STAGE_ATTRIBUTE = 'strapi_stage';
/** The stage colors the admin controller accepts (review-workflows `validation`). */
const HEX_COLOR = /^#(?:[0-9a-fA-F]{3}){1,2}$/i;

const seedReviewWorkflows = async (strapi, workflows, result) => {
  if (!strapi.ee?.features?.isEnabled('review-workflows')) {
    throw fail('Review workflows need an EE instance whose license has review-workflows.');
  }
  const service = strapi.plugin('review-workflows').service('workflows');

  for (const { name, contentTypes, stages, stageRequiredToPublish } of workflows) {
    // The service doesn't check the uids (the admin controller does), so check them here.
    for (const uid of contentTypes ?? []) {
      const contentType = strapi.contentType(uid);
      if (!contentType) {
        throw fail(`Workflow "${name}": unknown content type "${uid}": scaffold it before boot.`);
      }
      if (!contentType.attributes?.[STAGE_ATTRIBUTE]) {
        throw fail(`Workflow "${name}": content type "${uid}" has no review workflow stage.`);
      }
    }
    // No populate: the service's default one (stages with their permissions) is the one
    // `update` compares with, to report what changed.
    const [existing] = await service.find({ filters: { name } });
    let workflow;
    if (existing) {
      if (stages || stageRequiredToPublish) {
        throw fail(`Workflow "${name}" exists: the plan can only change its content types.`);
      }
      if (!contentTypes) {
        throw fail(`Workflow "${name}" exists: give its content types ([] to unassign them all).`);
      }
      workflow = await service.update(existing, { data: { contentTypes } });
    } else {
      if (!stages?.length) {
        throw fail(`Workflow "${name}" doesn't exist: give its stages to create it.`);
      }
      // The service doesn't check the colors (the admin controller does), so check them here.
      const badColor = stages.find((stage) => stage.color != null && !HEX_COLOR.test(stage.color));
      if (badColor) {
        throw fail(
          `Workflow "${name}": stage "${badColor.name}" has color "${badColor.color}", not a hex color like #4945FF.`
        );
      }
      workflow = await service.create({
        data: {
          name,
          contentTypes: contentTypes ?? [],
          stages,
          stageRequiredToPublishName: stageRequiredToPublish ?? null,
        },
      });
    }
    result.reviewWorkflows.push({
      id: workflow.id,
      name,
      stages: workflow.stages.map((stage) => ({ id: stage.id, name: stage.name })),
    });
  }
};

const STEPS = [
  ['locales', seedLocales],
  ['adminRoles', seedAdminRoles],
  ['adminUsers', seedAdminUsers],
  ['users', seedUsers],
  ['media', seedMedia],
  ['reviewWorkflows', seedReviewWorkflows],
  ['entries', seedEntries],
  ['apiTokens', seedApiTokens],
];

/** Apply a seed plan. Returns what was created, with ids, documentIds and token access keys. */
const runSeed = async (strapi, plan = {}) => {
  const unknown = Object.keys(plan).filter((key) => !STEPS.some(([step]) => step === key));
  if (unknown.length > 0) {
    throw fail(`Unknown seed steps: ${unknown.join(', ')}.`);
  }

  const result = Object.fromEntries(STEPS.map(([step]) => [step, []]));
  const refs = new Map();
  for (const [step, seed] of STEPS) {
    if (plan[step]?.length) {
      await seed(strapi, plan[step], result, refs);
    }
  }
  return result;
};

module.exports = { runSeed };
