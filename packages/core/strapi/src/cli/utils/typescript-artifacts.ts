import { errors } from '@strapi/utils';
import type { Core } from '@strapi/types';

/**
 * Reads and validates the `typescript.strictTypes` flag.
 * false/undefined => legacy behaviour (only content-type and component definitions are generated),
 * true => also generate the application service, controller, policy and middleware contracts, the
 * bundled plugins opt-in and the optional plugins contracts.
 * Mirrors the validation of `api.documents.strictRelations` (see document-service/entries.ts).
 */
export const isStrictTypesEnabled = (strapi: Core.Strapi): boolean => {
  const rawStrictTypes: unknown = strapi.config.get('typescript.strictTypes', undefined);

  if (rawStrictTypes !== undefined && rawStrictTypes !== false && rawStrictTypes !== true) {
    throw new errors.ValidationError(
      `Invalid config.typescript.strictTypes value: ${JSON.stringify(rawStrictTypes)}. Expected boolean (true or false).`
    );
  }

  return rawStrictTypes === true;
};

/**
 * Type artifacts to generate for the application.
 *
 * With the flag off, the output equals the legacy one: only content-type and component definitions.
 * `plugins` loads the contracts of enabled optional plugins, so it is generated with the strict
 * artifacts. They are passed as `false` rather than left out when the flag is off, so the generator
 * removes a stale `plugins.d.ts` / `services.ts` / `controllers.ts` / `policies.ts` /
 * `middlewares.ts` / `strict.d.ts` left by a run with the flag on.
 */
export const getTypeArtifacts = (strapi: Core.Strapi) => {
  const strict = isStrictTypesEnabled(strapi);

  return {
    contentTypes: true,
    components: true,
    plugins: strict,
    services: strict,
    controllers: strict,
    policies: strict,
    middlewares: strict,
    strict,
  };
};

type TypeGenerators = Pick<(typeof import('@strapi/typescript-utils'))['generators'], 'generate'>;

export type SilentTypeGenerationResult = {
  /**
   * With `typescript.strictTypes` on, why the generation failed and that strict types are not active
   */
  error: string | undefined;
  /**
   * With `typescript.strictTypes` on, every warning of the generation, in the order it logged them:
   * a license that `typescript.licensedFeatures` disagrees with, the strict files that the
   * application program leaves out, and the other warnings `strapi ts:generate-types` prints
   */
  warnings: string[];
};

const formatStrictGenerationError = (reason: string) =>
  `Strict type generation failed: ${reason}. Strict types are not active: the strict files under ` +
  'types/generated were not written, or are left from an earlier generation. Run ' +
  '`strapi ts:generate-types --debug` for details.';

/**
 * Generates the application types without the generator's own output, as `strapi develop` does
 * behind its spinner, and returns, for the caller to print with its own logger, what the generator
 * would have reported with `typescript.strictTypes` on: the failure of the generation, and its
 * warnings. Neither throws.
 *
 * With `typescript.strictTypes` off, nothing is returned, as before strict types.
 */
export const generateTypesSilently = async ({
  strapi,
  cwd,
  tsUtils,
}: {
  strapi: Core.Strapi;
  cwd: string;
  tsUtils: { generators: TypeGenerators };
}): Promise<SilentTypeGenerationResult> => {
  const artifacts = getTypeArtifacts(strapi);
  let failure: string | undefined;
  const warnings: string[] = [];

  await tsUtils.generators.generate({
    strapi,
    pwd: cwd,
    rootDir: undefined,
    logger: { silent: true, debug: false },
    artifacts,
    onFailure(reason) {
      failure = reason;
    },
    onWarning(message) {
      warnings.push(message);
    },
  });

  if (artifacts.strict === false) {
    return { error: undefined, warnings: [] };
  }

  return {
    error: failure === undefined ? undefined : formatStrictGenerationError(failure),
    warnings,
  };
};
