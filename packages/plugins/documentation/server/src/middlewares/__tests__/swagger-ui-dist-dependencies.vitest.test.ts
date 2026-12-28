import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

import { describe, expect, test } from 'vitest';

const requireFromHere = createRequire(import.meta.url);

const readJson = (filePath: string) => JSON.parse(fs.readFileSync(filePath, 'utf8'));

describe('Documentation plugin | swagger-ui-dist dependencies', () => {
  // swagger-ui-dist 5 depends on @scarf/scarf, which sends install-time
  // analytics to scarf.sh outside Strapi's telemetry opt-out. Staying on
  // major 4 keeps installs from reporting to a third party by default; any
  // upgrade past 4 needs an explicit product decision first.
  test('pins swagger-ui-dist to major 4', () => {
    const pluginPackageJson = readJson(path.join(__dirname, '../../../..', 'package.json'));

    expect(pluginPackageJson.dependencies['swagger-ui-dist']).toMatch(/^4\./);
  });

  test('installed swagger-ui-dist does not depend on @scarf/scarf', () => {
    const swaggerPackageJsonPath = requireFromHere.resolve('swagger-ui-dist/package.json');
    const swaggerPackageJson = readJson(swaggerPackageJsonPath);

    expect(swaggerPackageJson.version).toMatch(/^4\./);
    expect(swaggerPackageJson.dependencies ?? {}).not.toHaveProperty('@scarf/scarf');
  });
});
