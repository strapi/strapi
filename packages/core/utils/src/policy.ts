interface Options {
  name: string;
  validator?(config: unknown): void;
  handler(...args: any[]): any;
}

const createPolicy = (options: Options) => {
  const { name = 'unnamed', validator, handler } = options;

  const wrappedValidator = (config: unknown) => {
    if (validator) {
      try {
        validator(config);
      } catch {
        throw new Error(`Invalid config passed to "${name}" policy.`);
      }
    }
  };

  return {
    name,
    validator: wrappedValidator,
    handler,
  };
};

const createPolicyContext = (type: string, ctx: object) => {
  const acceptedTypes =
    type === 'http' || type === 'koa' ? new Set(['http', 'koa']) : new Set([type]);

  return Object.create(ctx, {
    is: {
      value: (otherType: unknown) => typeof otherType === 'string' && acceptedTypes.has(otherType),
      enumerable: true,
      configurable: true,
    },
    type: {
      get: () => type,
      enumerable: true,
      configurable: true,
    },
  });
};

export { createPolicy, createPolicyContext };
