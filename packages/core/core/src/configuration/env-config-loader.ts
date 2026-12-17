import { RESTRICTED_FILENAMES } from './config-loader';
import {
  CONFIG_SCHEMA,
  type ConfigSchemaBranch,
  type ConfigSchemaNode,
  type ScalarParserType,
} from './config-schema';

const ENV_PREFIX = 'STRAPI__';

const NORMALIZED_RESTRICTED_NAMES = new Set(
  RESTRICTED_FILENAMES.map((name) => name.toLowerCase().replace(/[_-]/g, ''))
);

const logWarning = (message: string) => {
  console.warn(message);
};

const normalizeForMatch = (segment: string) => segment.toLowerCase().replace(/[_-]/g, '');

const segmentToCamelCase = (segment: string): string => {
  const parts = segment.toLowerCase().split('_').filter(Boolean);
  if (parts.length === 0) return '';

  return (
    parts[0] +
    parts
      .slice(1)
      .map((part) => part[0].toUpperCase() + part.slice(1))
      .join('')
  );
};

const segmentToKebabCase = (segment: string): string => {
  return segment.toLowerCase().split('_').filter(Boolean).join('-');
};

const parseBoolean = (raw: string, envKey: string): boolean => {
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'true' || normalized === '1') return true;
  if (normalized === 'false' || normalized === '0') return false;

  throw new Error(
    `Invalid boolean value for environment variable ${envKey}: "${raw}". Expected true, false, 1, or 0.`
  );
};

const parseNumber = (raw: string, envKey: string): number => {
  const trimmed = raw.trim();
  if (trimmed === '') {
    throw new Error(`Invalid number value for environment variable ${envKey}: "${raw}".`);
  }

  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) {
    throw new Error(`Invalid number value for environment variable ${envKey}: "${raw}".`);
  }

  return parsed;
};

const parseInteger = (raw: string, envKey: string): number => {
  const parsed = parseNumber(raw, envKey);
  if (!Number.isInteger(parsed)) {
    throw new Error(`Invalid integer value for environment variable ${envKey}: "${raw}".`);
  }

  return parsed;
};

const parseStringArray = (raw: string, envKey: string): string[] => {
  const trimmed = raw.trim();
  if (trimmed === '') return [];

  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return parsed.map((item) => String(item));
      }
    } catch {
      // Fall back to Strapi's env.array bracket-stripped comma splitting
      const inner = trimmed.slice(1, -1).trim();
      if (inner === '') return [];
      return inner.split(',').map((v) => v.trim().replace(/^"+|"+$/g, ''));
    }

    throw new Error(
      `Invalid array value for environment variable ${envKey}: "${raw}". Expected a JSON array or comma-separated list.`
    );
  }

  return trimmed.split(',').map((v) => v.trim().replace(/^"+|"+$/g, ''));
};

const parseScalar = (raw: string, parser: ScalarParserType, envKey: string): unknown => {
  switch (parser) {
    case 'string':
      return raw;
    case 'number':
      return parseNumber(raw, envKey);
    case 'integer':
      return parseInteger(raw, envKey);
    case 'boolean':
      return parseBoolean(raw, envKey);
    case 'stringArray':
      return parseStringArray(raw, envKey);
    case 'numberArray':
      return parseStringArray(raw, envKey).map((item) => parseNumber(item, envKey));
    case 'booleanArray':
      return parseStringArray(raw, envKey).map((item) => parseBoolean(item, envKey));
    case 'json': {
      try {
        return JSON.parse(raw);
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unknown error';
        throw new Error(`Invalid JSON value for environment variable ${envKey}: ${message}`);
      }
    }
    case 'stringOrNumber': {
      const trimmed = raw.trim();
      if (trimmed !== '' && /^-?\d+(\.\d+)?$/.test(trimmed)) {
        const parsed = Number(trimmed);
        if (Number.isFinite(parsed)) {
          return parsed;
        }
      }
      return raw;
    }
    case 'sameSite': {
      const normalized = raw.trim().toLowerCase();
      if (normalized === 'strict' || normalized === 'lax' || normalized === 'none') {
        return normalized;
      }
      if (normalized === 'null') return null;
      if (normalized === 'true' || normalized === '1') return true;
      if (normalized === 'false' || normalized === '0') return false;
      throw new Error(
        `Invalid sameSite value for environment variable ${envKey}: "${raw}". Expected strict, lax, none, true, false, or null.`
      );
    }
    default: {
      const exhaustiveCheck: never = parser;
      throw new Error(`Unsupported config parser "${String(exhaustiveCheck)}" for ${envKey}.`);
    }
  }
};

const findChildInBranch = (
  node: ConfigSchemaBranch,
  rawSegment: string
): { key: string; child: ConfigSchemaNode } | null => {
  if (node.children) {
    const normalizedSegment = normalizeForMatch(rawSegment);
    for (const [canonicalKey, childNode] of Object.entries(node.children)) {
      if (normalizeForMatch(canonicalKey) === normalizedSegment) {
        return { key: canonicalKey, child: childNode };
      }
    }
  }

  if (node.wildcard) {
    const key =
      node.wildcardKeyFormat === 'kebabCase'
        ? segmentToKebabCase(rawSegment)
        : segmentToCamelCase(rawSegment);
    return { key, child: node.wildcard };
  }

  return null;
};

const resolvePathAndParser = (
  rawSegments: string[]
): { path: string[]; parser?: ScalarParserType } => {
  const [rootRaw, ...rest] = rawSegments;
  const rootNormalized = normalizeForMatch(rootRaw);

  let currentNode: ConfigSchemaNode | undefined;
  let rootKey = segmentToCamelCase(rootRaw);

  for (const [canonicalRoot, rootSchema] of Object.entries(CONFIG_SCHEMA)) {
    if (normalizeForMatch(canonicalRoot) === rootNormalized) {
      rootKey = canonicalRoot;
      currentNode = rootSchema;
      break;
    }
  }

  const resolvedPath = [rootKey];

  for (const segment of rest) {
    if (currentNode?.kind === 'branch') {
      const match = findChildInBranch(currentNode, segment);
      if (match) {
        resolvedPath.push(match.key);
        currentNode = match.child;
        continue;
      }
    }

    resolvedPath.push(segmentToCamelCase(segment));
    currentNode = undefined;
  }

  if (currentNode?.kind === 'leaf') {
    return { path: resolvedPath, parser: currentNode.parser };
  }

  if (currentNode?.kind === 'branch' && currentNode.leafParser) {
    return { path: resolvedPath, parser: currentNode.leafParser };
  }

  return { path: resolvedPath };
};

const setNestedValue = (
  target: Record<string, unknown>,
  pathSegments: string[],
  value: unknown,
  envKey: string
) => {
  let cursor: Record<string, unknown> = target;

  for (let i = 0; i < pathSegments.length - 1; i += 1) {
    const segment = pathSegments[i];
    const existing = cursor[segment];

    if (existing === undefined) {
      const next: Record<string, unknown> = {};
      cursor[segment] = next;
      cursor = next;
    } else if (typeof existing === 'object' && existing !== null && !Array.isArray(existing)) {
      cursor = existing as Record<string, unknown>;
    } else {
      throw new Error(
        `Conflicting environment variable ${envKey}: "${pathSegments.slice(0, i + 1).join('.')}" is already set as a scalar value.`
      );
    }
  }

  const leafKey = pathSegments[pathSegments.length - 1];
  const existingLeaf = cursor[leafKey];
  if (typeof existingLeaf === 'object' && existingLeaf !== null && !Array.isArray(existingLeaf)) {
    throw new Error(
      `Conflicting environment variable ${envKey}: "${pathSegments.join('.')}" is already set as an object.`
    );
  }

  cursor[leafKey] = value;
};

/**
 * Load configuration fallbacks from `STRAPI__*` environment variables.
 *
 * Naming rules:
 * - Prefix: `STRAPI__`
 * - Object nesting separator: `__` (double underscore)
 * - Known Strapi configs (`server`, `admin`, `api`, `database`, `features`, `plugins`) are matched
 *   against `CONFIG_SCHEMA` to preserve exact key casing and parse values into their runtime types.
 * - Unknown keys convert single `_` to `camelCase` and keep string values.
 */
export const loadEnvConfig = (env: NodeJS.ProcessEnv = process.env): Record<string, unknown> => {
  const result: Record<string, unknown> = {};

  const entries = Object.entries(env)
    .filter(
      (entry): entry is [string, string] =>
        entry[0].startsWith(ENV_PREFIX) && entry[1] !== undefined
    )
    .sort(([a], [b]) => a.localeCompare(b));

  for (const [envKey, rawValue] of entries) {
    const remainder = envKey.slice(ENV_PREFIX.length);
    const rawSegments = remainder.split('__');

    if (rawSegments.length < 2 || rawSegments.some((segment) => segment.length === 0)) {
      logWarning(
        `Ignoring malformed Strapi config environment variable "${envKey}". Expected format: STRAPI__<CONFIG>__<KEY>.`
      );
      continue;
    }

    const rootNormalized = normalizeForMatch(rawSegments[0]);
    if (NORMALIZED_RESTRICTED_NAMES.has(rootNormalized)) {
      logWarning(`Config environment variable not loaded, restricted namespace: ${envKey}`);
      continue;
    }

    const { path: resolvedPath, parser } = resolvePathAndParser(rawSegments);
    const parsedValue = parser ? parseScalar(rawValue, parser, envKey) : rawValue;

    setNestedValue(result, resolvedPath, parsedValue, envKey);
  }

  return result;
};
