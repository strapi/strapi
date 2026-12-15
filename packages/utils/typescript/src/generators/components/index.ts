import * as ts from 'typescript';
import { sortBy } from 'lodash';

import { models } from '../common';
import { emitDefinitions, formatOrWarn, generateSharedExtensionDefinition } from '../utils';
import type { GeneratorOptions, GeneratorReport } from '../utils';

const { factory } = ts;

const NO_COMPONENT_PLACEHOLDER_COMMENT = `/*
 * The app doesn't have any components yet.
 */
`;

/**
 * Generate type definitions for Strapi Components
 */
export const generateComponentsDefinitions = async (
  options: GeneratorOptions = {} as GeneratorOptions
): Promise<GeneratorReport> => {
  const { strapi } = options;

  const { components } = strapi;

  const componentsDefinitions = sortBy(
    Object.values<models.utils.Schema>(components ?? {}),
    'uid'
  ).map((component) => ({
    uid: component.uid,
    definition: models.schema.generateSchemaDefinition(component),
  }));

  options.logger.debug(`Found ${componentsDefinitions.length} components.`);

  if (componentsDefinitions.length === 0) {
    return { output: NO_COMPONENT_PLACEHOLDER_COMMENT, stats: {}, formatted: true };
  }

  const formattedSchemasDefinitions = componentsDefinitions.reduce<any[]>((acc, def) => {
    acc.push(
      // Definition
      def.definition,

      // Add a newline between each interface declaration
      factory.createIdentifier('\n')
    );

    return acc;
  }, []);

  const allDefinitions = [
    // Imports
    ...models.imports.generateImportDefinition(),

    // Add a newline after the import statement
    factory.createIdentifier('\n'),

    // Schemas
    ...formattedSchemasDefinitions,

    // Global
    generateSharedExtensionDefinition('ComponentSchemas', componentsDefinitions),
  ];

  const output = emitDefinitions(allDefinitions);
  const { output: formattedOutput, formatted } = await formatOrWarn(output, {
    logger: options.logger,
    filename: 'components.d.ts',
  });

  return { output: formattedOutput, stats: {}, formatted };
};
