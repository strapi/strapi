import path from 'node:path';
import * as ts from 'typescript';

import {
  collectAppSources,
  emitRegistryDefinitions,
  filterRegisteredSources,
  hasModuleType,
  moduleTypeOf,
  omitSourcesWithoutDefault,
  scanSources,
  withDocComment,
} from '../common/sources';
import type { GeneratorOptions } from '../utils';

const { factory } = ts;

const REGISTRY = 'AppPolicies';
const CONFIG_HELPER = 'PolicyConfig';
const HANDLER_CONFIG_HELPER = 'PolicyHandlerConfig';

const NO_POLICY_PLACEHOLDER_COMMENT = `/*
 * The app doesn't have any policies yet.
 */

export {};
`;

/**
 * type PolicyHandlerConfig<THandler> = THandler extends (...args: infer TArgs) => unknown
 *   ? TArgs['length'] extends 0 | 1 ? undefined : 0 extends 1 & TArgs[1] ? unknown : TArgs[1]
 *   : unknown;
 *
 * type PolicyConfig<TModule> = TModule extends { default: infer TExport }
 *   ? PolicyHandlerConfig<TExport extends { handler: infer THandler } ? THandler : TExport>
 *   : unknown;
 *
 * Emitted in the file so that policies.ts stands alone, like the services and controllers helpers,
 * and only when a policy registers the type of its module (see `hasModuleType`).
 *
 * Resolves the config a policy accepts from the type of its module: the second parameter of its
 * handler, for both runtime forms (a bare handler, or `{ handler, validator }`). A handler without
 * a config parameter takes none: `undefined`, as in PackagePolicies. An untyped (`any`) config
 * resolves to `unknown`: one `any` entry would turn every policy reference into `any`. So does a
 * module without a default export, which only a source that could not be read brings here (see
 * `omitSourcesWithoutDefault`).
 */
const generateConfigHelpersDefinition = () => {
  const args = factory.createTypeReferenceNode('TArgs');
  const configArg = factory.createIndexedAccessTypeNode(
    args,
    factory.createLiteralTypeNode(factory.createNumericLiteral(1))
  );

  const handlerConfig = factory.createConditionalTypeNode(
    factory.createTypeReferenceNode('THandler'),
    factory.createFunctionTypeNode(
      undefined,
      [
        factory.createParameterDeclaration(
          undefined,
          factory.createToken(ts.SyntaxKind.DotDotDotToken),
          'args',
          undefined,
          factory.createInferTypeNode(factory.createTypeParameterDeclaration(undefined, 'TArgs'))
        ),
      ],
      factory.createKeywordTypeNode(ts.SyntaxKind.UnknownKeyword)
    ),
    factory.createConditionalTypeNode(
      factory.createIndexedAccessTypeNode(
        args,
        factory.createLiteralTypeNode(factory.createStringLiteral('length', true))
      ),
      factory.createUnionTypeNode([
        factory.createLiteralTypeNode(factory.createNumericLiteral(0)),
        factory.createLiteralTypeNode(factory.createNumericLiteral(1)),
      ]),
      factory.createKeywordTypeNode(ts.SyntaxKind.UndefinedKeyword),
      // 0 extends 1 & TArgs[1], true only when the config is `any`
      factory.createConditionalTypeNode(
        factory.createLiteralTypeNode(factory.createNumericLiteral(0)),
        factory.createIntersectionTypeNode([
          factory.createLiteralTypeNode(factory.createNumericLiteral(1)),
          configArg,
        ]),
        factory.createKeywordTypeNode(ts.SyntaxKind.UnknownKeyword),
        configArg
      )
    ),
    factory.createKeywordTypeNode(ts.SyntaxKind.UnknownKeyword)
  );

  const unwrapHandler = factory.createConditionalTypeNode(
    factory.createTypeReferenceNode('TExport'),
    factory.createTypeLiteralNode([
      factory.createPropertySignature(
        undefined,
        'handler',
        undefined,
        factory.createInferTypeNode(factory.createTypeParameterDeclaration(undefined, 'THandler'))
      ),
    ]),
    factory.createTypeReferenceNode('THandler'),
    factory.createTypeReferenceNode('TExport')
  );

  const moduleConfig = factory.createConditionalTypeNode(
    factory.createTypeReferenceNode('TModule'),
    factory.createTypeLiteralNode([
      factory.createPropertySignature(
        undefined,
        'default',
        undefined,
        factory.createInferTypeNode(factory.createTypeParameterDeclaration(undefined, 'TExport'))
      ),
    ]),
    factory.createTypeReferenceNode(HANDLER_CONFIG_HELPER, [unwrapHandler]),
    factory.createKeywordTypeNode(ts.SyntaxKind.UnknownKeyword)
  );

  return [
    withDocComment(
      factory.createTypeAliasDeclaration(
        undefined,
        factory.createIdentifier(HANDLER_CONFIG_HELPER),
        [factory.createTypeParameterDeclaration(undefined, 'THandler')],
        handlerConfig
      ),
      '*\n * Config a policy handler accepts: its second parameter, `undefined` when it has none, `unknown`\n * when it is untyped.\n '
    ),
    withDocComment(
      factory.createTypeAliasDeclaration(
        undefined,
        factory.createIdentifier(CONFIG_HELPER),
        [factory.createTypeParameterDeclaration(undefined, 'TModule')],
        moduleConfig
      ),
      '*\n * Config accepted by the policy a policy module exports, as a bare handler or as\n * `{ handler, validator }`.\n '
    ),
  ];
};

/**
 * Generate type definitions for the application's policies (global::* and api::*)
 *
 * Policies are typed from their source file, so only the ones with a source in src/policies or
 * src/api are emitted. Plugin and admin policies are left to the packages themselves
 * (Strapi.Registries.PackagePolicies), so registering application policies keeps them accepted.
 *
 * declare global {
 *   namespace Strapi {
 *     namespace Registries {
 *       interface AppPolicies {
 *         'global::<policy>': PolicyConfig<typeof import('<relative path to the source>')>;
 *         'api::<api>.<policy>': PolicyConfig<typeof import('<relative path to the source>')>;
 *         'global::<export = policy>': PolicyConfig<{ default: typeof import('<relative path to the source>') }>;
 *         'global::<js commonjs policy>': PolicyConfig<{ default: typeof import('<relative path to the source>') }>;
 *         'global::<js policy without types, or commonjs policy>': unknown;
 *       }
 *     }
 *   }
 * }
 *
 * A JS policy registers its config like a TypeScript one, read from its sibling `<name>.d.ts`, else
 * from the JS file itself (JSDoc included) when the application's tsconfig enables `allowJs` (see
 * `typesFileOf`). Without either, its import is an error type, and one such entry turns every policy
 * reference into `any`: the policy is registered as `unknown` without an import. So are
 * CommonJS-style TypeScript policies (`module.exports = …`), whose import fails (see
 * `moduleTypeOf`). A policy without a default export is left out, with an info message (see
 * `omitSourcesWithoutDefault`).
 */
export const generatePoliciesDefinitions = async (
  options: GeneratorOptions = {} as GeneratorOptions
) => {
  const { strapi, logger, pwd: outDir, appDir = process.cwd(), allowJs } = options;

  if (!outDir) {
    throw new Error('The policies generator needs the output directory to resolve source imports');
  }

  const sources = await collectAppSources(
    'policies',
    { global: strapi.dirs.app.policies, api: strapi.dirs.app.api },
    outDir,
    logger
  );
  const policiesDefinitions = omitSourcesWithoutDefault(
    await scanSources(filterRegisteredSources(sources, strapi.policies, logger), logger, {
      allowJs,
    }),
    'policies',
    logger
  );

  logger.debug(`Found ${policiesDefinitions.length} policies.`);

  if (policiesDefinitions.length === 0) {
    return { output: NO_POLICY_PLACEHOLDER_COMMENT, stats: {}, formatted: true };
  }

  // The helpers are only emitted when an entry reads them: `noUnusedLocals` reports unused ones
  const { output, formatted } = await emitRegistryDefinitions(
    REGISTRY,
    policiesDefinitions.some(hasModuleType) === true ? generateConfigHelpersDefinition() : [],
    policiesDefinitions,
    (source) => {
      const moduleType = moduleTypeOf(source);

      return moduleType === undefined
        ? factory.createKeywordTypeNode(ts.SyntaxKind.UnknownKeyword)
        : factory.createTypeReferenceNode(CONFIG_HELPER, [moduleType]);
    },
    { filePath: path.join(outDir, 'policies.ts'), appDir, logger }
  );

  return { output, stats: {}, formatted };
};
