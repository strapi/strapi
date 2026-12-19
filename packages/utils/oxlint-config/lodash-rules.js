const isStringLiteral = (node) => node?.type === 'Literal' && typeof node.value === 'string';

const isRequireCall = (node) =>
  node?.type === 'CallExpression' &&
  node.callee.type === 'Identifier' &&
  node.callee.name === 'require' &&
  node.arguments.length === 1;

const isRequireLodash = (node) =>
  isRequireCall(node) && isStringLiteral(node.arguments[0]) && node.arguments[0].value === 'lodash';

const getPropertyName = (node) => {
  if (!node.computed && node.property.type === 'Identifier') return node.property.name;
  if (node.computed && isStringLiteral(node.property)) return node.property.value;
  return undefined;
};

// Key of a destructuring property: `{ map }`, `{ map: m }`, `{ 'map': m }`, `{ ['map']: m }`.
const getKeyName = (property) => {
  if (property.type !== 'Property') return undefined;
  if (!property.computed && property.key.type === 'Identifier') return property.key.name;
  if (isStringLiteral(property.key)) return property.key.value;
  return undefined;
};

const findVariable = (scope, name) => {
  for (let current = scope; current; current = current.upper) {
    const variable = current.set.get(name);
    if (variable) return variable;
  }
  return undefined;
};

// Whether a variable is bound to the whole lodash module: `import _ from 'lodash'`,
// `import * as _ from 'lodash'` or `const _ = require('lodash')`.
const isLodashVariable = (variable) =>
  variable?.defs.some(
    (def) =>
      (def.type === 'ImportBinding' &&
        def.parent?.source.value === 'lodash' &&
        (def.node.type === 'ImportDefaultSpecifier' ||
          def.node.type === 'ImportNamespaceSpecifier')) ||
      (def.type === 'Variable' &&
        def.node.id.type === 'Identifier' &&
        isRequireLodash(def.node.init))
  ) ?? false;

export default {
  meta: { name: 'strapi' },
  rules: {
    'no-lodash-fp-calls': {
      meta: {
        type: 'problem',
        schema: [],
        messages: {
          restricted: 'Use regular lodash methods or a focused helper instead of lodash/fp.',
        },
      },
      create(context) {
        const checkSource = (source) => {
          if (
            isStringLiteral(source) &&
            (source.value === 'lodash/fp' ||
              source.value === 'lodash/fp.js' ||
              source.value.startsWith('lodash/fp/'))
          ) {
            context.report({ node: source, messageId: 'restricted' });
          }
        };

        return {
          CallExpression(node) {
            if (isRequireCall(node)) {
              checkSource(node.arguments[0]);
            }
          },
          ImportExpression(node) {
            checkSource(node.source);
          },
        };
      },
    },

    // The native no-restricted-imports rule only sees import specifiers, so it
    // misses `_.map(...)` on a default/namespace/require binding and `require()`.
    'no-restricted-lodash-calls': {
      meta: {
        type: 'problem',
        // One `{ names, message }` option per group of restricted methods.
        schema: {
          type: 'array',
          minItems: 1,
          items: {
            type: 'object',
            properties: {
              names: { type: 'array', items: { type: 'string' } },
              message: { type: 'string' },
            },
            required: ['names', 'message'],
            additionalProperties: false,
          },
        },
        messages: {
          restricted: 'Lodash `{{name}}` is restricted. {{message}}',
        },
      },
      create(context) {
        // Method name -> message of the group that restricts it.
        const restricted = new Map(
          context.options.flatMap(({ names, message }) => names.map((name) => [name, message]))
        );
        // Resolves `_` in `_.map` against its scope, so a shadowing parameter or local is ignored.
        const isLodashIdentifier = (node) =>
          node?.type === 'Identifier' &&
          isLodashVariable(findVariable(context.sourceCode.getScope(node), node.name));

        const report = (node, name) =>
          context.report({
            node,
            messageId: 'restricted',
            data: { name, message: restricted.get(name) },
          });

        const checkPath = (source) => {
          if (!isStringLiteral(source) || !source.value.startsWith('lodash/')) return;
          const name = source.value.slice('lodash/'.length).replace(/\.js$/, '');
          if (restricted.has(name)) report(source, name);
        };

        return {
          VariableDeclarator(node) {
            if (node.id.type !== 'ObjectPattern') return;
            if (!isRequireLodash(node.init) && !isLodashIdentifier(node.init)) return;
            node.id.properties.forEach((property) => {
              const name = getKeyName(property);
              if (restricted.has(name)) report(property, name);
            });
          },
          MemberExpression(node) {
            const name = getPropertyName(node);
            if (!restricted.has(name)) return;
            if (isRequireLodash(node.object) || isLodashIdentifier(node.object)) report(node, name);
          },
          CallExpression(node) {
            if (isRequireCall(node)) checkPath(node.arguments[0]);
          },
          ImportExpression(node) {
            checkPath(node.source);
          },
        };
      },
    },
  },
};
