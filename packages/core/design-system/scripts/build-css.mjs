/**
 * Compiles css/entry.css, the HeroUI component styles, to dist/heroui.css.
 *
 * Three things differ from the CSS that HeroUI ships:
 * - `rem` values are multiplied by 1.6, because the admin sets 1rem to 10px. Media queries keep
 *   theirs, as they always use the browser's 16px.
 * - Each custom property gets a `--hero-` prefix, so that it cannot change the tokens of the same
 *   name in the original design system, or those of a plugin.
 * - The cascade layers are removed. The admin has global element styles outside any layer, and those
 *   would win over anything in a layer.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { compile } from '@tailwindcss/node';
import postcss from 'postcss';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const entry = path.join(root, 'css/entry.css');
const output = path.join(root, 'dist/heroui.css');

const REM_RATIO = 1.6;

/** Set by Tailwind itself, or by a library at run time. */
const KEPT_PROPERTY = /^--(tw-|radix-|hero-)/;

const scaleRem = (value) =>
  value.replace(
    /(-?\d*\.?\d+)rem\b/g,
    (_, number) => `${Number((Number(number) * REM_RATIO).toFixed(4))}rem`
  );

const prefixProperties = (value) =>
  value.replace(/--[a-z][\w-]*/gi, (name, offset) => {
    // `.button--sm` and `.a__b--c` are class names, not custom properties
    const isPartOfName = offset > 0 && /[\w-]/.test(value[offset - 1]);

    return isPartOfName || KEPT_PROPERTY.test(name) ? name : `--hero-${name.slice(2)}`;
  });

const adaptToAdmin = {
  postcssPlugin: 'adapt-to-admin',
  Once(css) {
    const layers = [];
    css.walkAtRules('layer', (rule) => {
      layers.push(rule);
    });
    // From the inside out, as a layer can hold another one
    layers.reverse().forEach((rule) => rule.replaceWith(rule.nodes ?? []));

    css.walkDecls((declaration) => {
      declaration.prop = prefixProperties(declaration.prop);
      declaration.value = scaleRem(prefixProperties(declaration.value));
    });
  },
};

// The package exports only its whole stylesheet, so its parts are imported by their path
const heroStyles = path.dirname(createRequire(import.meta.url).resolve('@heroui/styles'));
const source = (await readFile(entry, 'utf8')).replaceAll('@heroui/styles/dist', heroStyles);

const compiler = await compile(source, { base: path.dirname(entry), onDependency() {} });
const { css } = await postcss([adaptToAdmin]).process(compiler.build([]), { from: undefined });

await mkdir(path.dirname(output), { recursive: true });
await writeFile(output, css);

console.log(`dist/heroui.css: ${Math.round(css.length / 1024)} kB`);
