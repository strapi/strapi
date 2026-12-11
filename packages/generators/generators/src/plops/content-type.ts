import { join } from 'path';
import type { NodePlopAPI, ActionType } from 'plop';
import slugify from '@sindresorhus/slugify';
import handlebars from 'handlebars';
import fs from 'fs-extra';
import { strings } from '@strapi/utils';

import getDestinationPrompts from './prompts/get-destination-prompts';
import getFilePath from './utils/get-file-path';
import getGeneratorLanguage from './utils/get-generator-language';
import ctNamesPrompts from './prompts/ct-names-prompts';
import kindPrompts from './prompts/kind-prompts';
import getAttributesPrompts from './prompts/get-attributes-prompts';
import bootstrapApiPrompts from './prompts/bootstrap-api-prompts';
import getFolderPrompts from './prompts/get-folder-prompts';
import { appendToFile } from './utils/extend-plugin-index-files';
import { getContentStructureFilePath, planContentTypeToFolder } from './utils/content-structure';
import { GeneratorError, type Prefill } from '../non-interactive';

export default (plop: NodePlopAPI) => {
  // Model generator
  plop.setGenerator('content-type', {
    description: 'Generate a content type for an API',
    // `prefill` holds the answers given as flags with `--interactive`. Plop gives no prefill.
    async prompts(inquirer, prefill?: Prefill) {
      const given = prefill?.answers ?? {};

      // Inquirer skips a question whose answer it is given.
      const config = await inquirer.prompt([...ctNamesPrompts, ...kindPrompts], { ...given });

      // With --plural-name, the singular name prompt cannot compare the two names.
      if (config.singularName === config.pluralName) {
        throw new GeneratorError(
          `The singular and plural names are both "${config.singularName}". Set a different --plural-name.`,
          { flag: '--plural-name' }
        );
      }

      const attributes =
        given.attributes !== undefined ? given.attributes : await getAttributesPrompts(inquirer);

      const api = await inquirer.prompt(
        [
          ...getDestinationPrompts('model', plop.getDestBasePath()),
          {
            when: (answers) => answers.destination === 'new',
            type: 'input',
            name: 'id',
            default: config.singularName,
            message: 'Name of the new API?',
            async validate(input) {
              if (!strings.isKebabCase(input)) {
                return 'Value must be in kebab-case';
              }

              const apiPath = join(plop.getDestBasePath(), 'api');
              const exists = await fs.pathExists(apiPath);

              if (!exists) {
                return true;
              }

              const apiDir = await fs.readdir(apiPath, { withFileTypes: true });
              const apiDirContent = apiDir.filter((fd) => fd.isDirectory());

              if (apiDirContent.findIndex((dir) => dir.name === input) !== -1) {
                throw new Error('This name is already taken.');
              }

              return true;
            },
          },
          ...bootstrapApiPrompts,
        ],
        { ...given, ...config }
      );

      const folder = prefill?.folder
        ? { folder: prefill.folder({ kind: config.kind, destination: api.destination }) }
        : await getFolderPrompts(inquirer, plop, {
            destination: api.destination,
            kind: config.kind,
          });

      return {
        ...config,
        ...api,
        ...folder,
        attributes,
      };
    },
    actions(answers) {
      if (!answers) {
        return [];
      }

      // An object without a prototype, so an attribute name such as "__proto__" stays a key.
      const attributes = answers.attributes.reduce((object: any, answer: any) => {
        const val: any = { type: answer.attributeType };

        if (answer.attributeType === 'enumeration') {
          val.enum = answer.enum.split(',').map((item: string) => item.trim());
        }

        if (answer.attributeType === 'media') {
          val.allowedTypes = ['images', 'files', 'videos', 'audios'];
          val.multiple = answer.multiple;
        }

        object[answer.attributeName] = val;

        return object;
      }, Object.create(null));

      const filePath = getFilePath(answers.destination);
      const language = getGeneratorLanguage({ plugin: answers.plugin, filePath }, plop);

      const { singularName } = answers;

      const schemaActionPath = `${filePath}/content-types/{{ singularName }}/schema.json`;

      let uid;
      if (answers.destination === 'new') {
        uid = `api::${answers.id}.${singularName}`;
      } else if (answers.api) {
        uid = `api::${answers.api}.${singularName}`;
      } else if (answers.plugin) {
        uid = `plugin::${answers.plugin}.${singularName}`;
      }

      const baseActions: Array<ActionType> = [
        {
          type: 'add',
          path: schemaActionPath,
          templateFile: `templates/${language}/content-type.schema.json.hbs`,
          data: {
            collectionName: slugify(answers.pluralName, { separator: '_' }),
          },
        },
      ];

      if (Object.entries(attributes).length > 0) {
        baseActions.push({
          type: 'modify',
          path: schemaActionPath,
          transform(template: string) {
            const parsedTemplate = JSON.parse(template);
            parsedTemplate.attributes = attributes;
            return JSON.stringify(parsedTemplate, null, 2);
          },
        });
      }

      if (answers.plugin) {
        const indexPath = join(
          plop.getDestBasePath(),
          `${filePath}/content-types/index.${language}`
        );
        const exists = fs.existsSync(indexPath);

        if (!exists) {
          // Create index file if it doesn't exist
          baseActions.push({
            type: 'add',
            path: `${filePath}/content-types/index.${language}`,
            templateFile: `templates/${language}/plugin/plugin.index.${language}.hbs`,
            skipIfExists: true,
          });
        }

        // Append the new content type to the index.ts file
        baseActions.push({
          type: 'modify',
          path: `${filePath}/content-types/index.${language}`,
          transform(template: string) {
            return appendToFile(template, {
              type: 'content-type',
              singularName: answers.singularName,
            });
          },
        });
      }

      if (answers.bootstrapApi) {
        baseActions.push(
          {
            type: 'add',
            path: `${filePath}/controllers/{{ singularName }}.${language}`,
            templateFile: `templates/${language}/core-controller.${language}.hbs`,
            data: { uid },
          },
          {
            type: 'add',
            path: `${filePath}/services/{{ singularName }}.${language}`,
            templateFile: `templates/${language}/core-service.${language}.hbs`,
            data: { uid },
          },
          {
            type: 'add',
            path: `${filePath}/routes/${answers.plugin ? 'content-api/' : ''}{{ singularName }}.${language}`,
            templateFile: `templates/${language}/core-router.${language}.hbs`,
            data: { uid },
          }
        );

        if (answers.plugin) {
          const indexFiles = ['controllers', 'services', 'routes'];

          indexFiles.forEach((type) => {
            const indexPath = join(plop.getDestBasePath(), `${filePath}/${type}/index.${language}`);
            const exists = fs.existsSync(indexPath);

            if (!exists && type !== 'routes') {
              baseActions.push({
                type: 'add',
                path: `${filePath}/${type}/index.${language}`,
                templateFile: `templates/${language}/plugin/plugin.index.${language}.hbs`,
                skipIfExists: true,
              });
            }

            if (type === 'routes') {
              const indexPath = join(
                plop.getDestBasePath(),
                `${filePath}/${type}/index.${language}`
              );
              const exists = fs.existsSync(indexPath);

              if (!exists) {
                baseActions.push({
                  type: 'add',
                  path: `${filePath}/${type}/index.${language}`,
                  templateFile: `templates/${language}/plugin/plugin.routes.index.${language}.hbs`,
                  skipIfExists: true,
                });
              }

              const routeIndexFiles = ['content-api', 'admin'];

              routeIndexFiles.forEach((routeType) => {
                const routeTypeIndexPath = join(
                  plop.getDestBasePath(),
                  `${filePath}/${type}/${routeType}/index.${language}`
                );
                const routeTypeExists = fs.existsSync(routeTypeIndexPath);

                if (!routeTypeExists) {
                  baseActions.push({
                    type: 'add',
                    path: `${filePath}/${type}/${routeType}/index.${language}`,
                    templateFile: `templates/${language}/plugin/plugin.routes.type.index.${language}.hbs`,
                    data: { type: routeType },
                    skipIfExists: true,
                  });
                }
              });
            }

            baseActions.push({
              type: 'modify',
              path: `${filePath}/${type}/${type === 'routes' ? 'content-api/' : ''}index.${language}`,
              transform(template: string) {
                if (type === 'routes') {
                  return appendToFile(template, {
                    type: 'routes',
                    singularName: answers.singularName,
                  });
                }

                return appendToFile(template, {
                  type: 'index',
                  singularName: answers.singularName,
                });
              },
            });
          });
        }
      }

      if (answers.folder) {
        if (!uid) {
          throw new Error(
            'Cannot assign a folder: could not determine the content type uid from the given destination.'
          );
        }

        const contentTypeAlreadyExists = fs.existsSync(
          join(plop.getDestBasePath(), handlebars.compile(schemaActionPath)(answers))
        );

        if (contentTypeAlreadyExists) {
          throw new Error(
            `Content type "${uid}" already exists — refusing to reassign its folder from the generator.`
          );
        }

        const assignedUid = uid;

        const commitFolderAssignment = planContentTypeToFolder({
          destBasePath: plop.getDestBasePath(),
          folder: answers.folder,
          kind: answers.kind,
          uid: assignedUid,
        });

        const assignToFolder = () => {
          commitFolderAssignment();

          return `assigned "${assignedUid}" to folder`;
        };

        // `generate()` reads `files` to report the files a function action writes.
        baseActions.push(
          Object.assign(assignToFolder, {
            files: [getContentStructureFilePath(plop.getDestBasePath())],
          })
        );
      }

      return baseActions;
    },
  });
};
