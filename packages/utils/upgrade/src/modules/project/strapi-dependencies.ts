import semver from 'semver';

import { isLiteralSemVer, semVerFactory } from '../version';
import * as constants from './constants';

import type { Version } from '../version';
import type { AppProject } from './project';
import type { MinimalPackageJSON } from './types';

export type StrapiDependencySection = 'dependencies' | 'devDependencies';

export type UnpinnedStrapiDependency = {
  name: string;
  declaredVersion: string;
  section: StrapiDependencySection;
};

const asDependencyRecord = (value: unknown): Record<string, string> | undefined => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined;
  }

  return value as Record<string, string>;
};

export const getPackageDependencyRecords = (packageJSON: MinimalPackageJSON) => {
  return {
    dependencies: asDependencyRecord(packageJSON.dependencies),
    devDependencies: asDependencyRecord(packageJSON.devDependencies),
  };
};

export const isPinnedSemVer = (version: string): boolean => {
  return isLiteralSemVer(version) && semver.valid(version) === version;
};

export const findUnpinnedStrapiDependencies = (
  dependencies: Record<string, string> | undefined,
  devDependencies: Record<string, string> | undefined
): UnpinnedStrapiDependency[] => {
  const unpinned: UnpinnedStrapiDependency[] = [];

  const sections: Array<[StrapiDependencySection, Record<string, string> | undefined]> = [
    ['dependencies', dependencies],
    ['devDependencies', devDependencies],
  ];

  for (const [section, deps] of sections) {
    if (!deps) {
      continue;
    }

    for (const [name, version] of Object.entries(deps)) {
      const isScopedStrapiPackage = name.startsWith(constants.SCOPED_STRAPI_PACKAGE_PREFIX);

      if (isScopedStrapiPackage && !isPinnedSemVer(version)) {
        unpinned.push({ name, declaredVersion: version, section });
      }
    }
  }

  return unpinned;
};

/**
 * semver 7.8 rejects an X-range followed by more parts, such as `5.x.0`, `v5.x.0` or
 * `5.x.0-beta.1`, which earlier versions read as `5.x`. Rewriting each such comparator as
 * `5.x` restores the old reading without accepting anything else that is not a range.
 *
 * The range is split on `||` and whitespace first so that every pattern is anchored and runs in
 * linear time.

 *
 * Keep in sync with the copy in `packages/core/strapi/src/node/core/dependencies.ts`.
 */
const X_RANGE_COMPARATOR =
  /^([<>=~^]*)v?(\d+\.)?[xX*]((?:\.(?:\d+|[xX*]))*)(?:[-+][0-9A-Za-z.+-]*)?$/;

const normalizeXRangeComparator = (comparator: string) => {
  const match = X_RANGE_COMPARATOR.exec(comparator);

  if (!match) {
    return comparator;
  }

  const [, operator, major = '', rest] = match;
  // `x.1.0` may carry a minor and a patch after the X, `5.x.0` only a patch
  const extraParts = rest.split('.').length - 1;

  return extraParts <= (major ? 1 : 2) ? `${operator}${major}x` : comparator;
};

const normalizeXRanges = (range: string) =>
  range
    .split('||')
    .map((set) => set.trim().split(/\s+/).map(normalizeXRangeComparator).join(' '))
    .join(' || ');

const tryMinVersion = (range: string) => {
  try {
    return semver.minVersion(range);
  } catch {
    return null;
  }
};

export const getStrapiPinTargetVersion = (project: AppProject): Version.SemVer => {
  const declared = project.packageJSON.dependencies?.[constants.STRAPI_DEPENDENCY_NAME];

  if (!declared) {
    throw new Error(
      `No version of ${constants.STRAPI_DEPENDENCY_NAME} was found in ${project.packageJSON.name}`
    );
  }

  if (isPinnedSemVer(declared)) {
    return semVerFactory(declared);
  }

  const minVersion = tryMinVersion(declared) ?? tryMinVersion(normalizeXRanges(declared));

  if (minVersion) {
    return semVerFactory(minVersion.version);
  }

  return project.getInstalledStrapiVersion();
};

export const pinStrapiDependencies = (
  packageJSON: MinimalPackageJSON,
  pinVersion: string,
  unpinned: UnpinnedStrapiDependency[]
): MinimalPackageJSON => {
  const dependencies: Record<string, string> = {
    ...asDependencyRecord(packageJSON.dependencies),
  };
  const devDependencies: Record<string, string> = {
    ...asDependencyRecord(packageJSON.devDependencies),
  };

  for (const { name, section } of unpinned) {
    if (section === 'dependencies') {
      dependencies[name] = pinVersion;
    } else {
      devDependencies[name] = pinVersion;
    }
  }

  return {
    ...packageJSON,
    dependencies,
    devDependencies,
  };
};
