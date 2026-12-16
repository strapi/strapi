import { describe, test, expect, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/client';
import { completable, InMemoryTransport } from '@modelcontextprotocol/server';
import type { Core, Modules } from '@strapi/types';
import { z } from '@strapi/utils';
import { McpCapabilityDefinitionRegistry } from '../McpCapabilityDefinitionRegistry';
import { createMcpServerWithRegistries } from '../McpServerFactory';

const ARGS_SCHEMA_HINT =
  'Prompt arguments arrive as strings: declare argsSchema as z.object() with z.string() fields (z.iso.date() for a date, not z.date() or z.coerce.date()).';

const AUTH: Modules.MCP.McpCapabilityAuth = { policies: [{ action: 'test.read' }] };

const createStrapi = () =>
  ({
    log: { error: vi.fn(), info: vi.fn(), debug: vi.fn() },
    telemetry: { send: vi.fn().mockResolvedValue(true) },
  }) as unknown as Core.Strapi;

const createHandler = () => async () => ({
  messages: [{ role: 'user' as const, content: { type: 'text' as const, text: 'ok' } }],
});

const connectClient = async (
  strapi: Core.Strapi,
  prompts: McpCapabilityDefinitionRegistry<'prompt', Modules.MCP.McpPromptDefinition>
) => {
  const { mcpServer, registries } = createMcpServerWithRegistries({
    strapi,
    definitions: {
      tools: new McpCapabilityDefinitionRegistry<'tool', Modules.MCP.McpToolDefinition>('tool'),
      prompts,
      resources: new McpCapabilityDefinitionRegistry<'resource', Modules.MCP.McpResourceDefinition>(
        'resource'
      ),
    },
    isDevMode: false,
    ability: { can: vi.fn(() => true) },
    user: { id: 1 },
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'prompt-discovery-test', version: '1.0.0' });
  await Promise.all([mcpServer.connect(serverTransport), client.connect(clientTransport)]);

  return {
    client,
    registries,
    async close() {
      await client.close();
      await mcpServer.close();
    },
  };
};

const definePrompt = (
  prompts: McpCapabilityDefinitionRegistry<'prompt', Modules.MCP.McpPromptDefinition>,
  name: string,
  argsSchema?: z.ZodTypeAny
) =>
  prompts.define({
    name,
    title: name,
    description: `${name} description`,
    auth: AUTH,
    // Unconvertible and non-object schemas are outside the typed contract; plugins written in
    // JavaScript can still pass them.
    argsSchema: argsSchema as Modules.MCP.McpPromptDefinition['argsSchema'],
    createHandler,
  });

describe('MCP prompt discovery', () => {
  test.each([
    ['z.date()', () => z.date(), 'Date cannot be represented in JSON Schema'],
    ['z.coerce.date()', () => z.coerce.date(), 'Date cannot be represented in JSON Schema'],
    ['z.bigint()', () => z.bigint(), 'BigInt cannot be represented in JSON Schema'],
    ['z.custom()', () => z.custom<string>(), 'Custom types cannot be represented in JSON Schema'],
    [
      'z.instanceof()',
      () => z.instanceof(URL),
      'Custom types cannot be represented in JSON Schema',
    ],
  ])(
    'a prompt whose argsSchema uses %s fails registration without hiding sibling prompts',
    async (_label, createField, reason) => {
      const strapi = createStrapi();
      const prompts = new McpCapabilityDefinitionRegistry<
        'prompt',
        Modules.MCP.McpPromptDefinition
      >('prompt');
      definePrompt(prompts, 'healthy-before', z.object({ topic: z.string().describe('Topic') }));
      definePrompt(prompts, 'unconvertible', z.object({ due: createField().describe('Due') }));
      definePrompt(prompts, 'healthy-after', z.object({ limit: z.number().optional() }));
      definePrompt(prompts, 'healthy-without-args');

      const { client, registries, close } = await connectClient(strapi, prompts);

      try {
        const { prompts: advertisedPrompts } = await client.listPrompts();

        expect(advertisedPrompts.map((prompt) => prompt.name)).toEqual([
          'healthy-before',
          'healthy-after',
          'healthy-without-args',
        ]);
        expect(advertisedPrompts[0].arguments).toEqual([
          { name: 'topic', description: 'Topic', required: true },
        ]);
        expect(advertisedPrompts[1].arguments).toEqual([{ name: 'limit', required: false }]);

        expect(strapi.log.error).toHaveBeenCalledTimes(1);
        expect(strapi.log.error).toHaveBeenCalledWith(
          `[MCP] Failed to register prompt "unconvertible" with MCP server: argsSchema cannot be converted to JSON Schema: ${reason}. ${ARGS_SCHEMA_HINT}`
        );
        expect(registries.prompts.status('unconvertible')).toBe('disabled');
        expect(registries.prompts.status('healthy-before')).toBe('enabled');
        expect(registries.prompts.status('healthy-after')).toBe('enabled');

        await expect(
          client.getPrompt({ name: 'healthy-before', arguments: { topic: 'strapi' } })
        ).resolves.toMatchObject({ messages: [{ role: 'user' }] });
        await expect(
          client.getPrompt({ name: 'unconvertible', arguments: { due: '2026-09-17' } })
        ).rejects.toThrow(/Prompt unconvertible not found/);
      } finally {
        await close();
      }
    }
  );

  test('a prompt whose argsSchema is not an object fails registration without hiding sibling prompts', async () => {
    const strapi = createStrapi();
    const prompts = new McpCapabilityDefinitionRegistry<'prompt', Modules.MCP.McpPromptDefinition>(
      'prompt'
    );
    definePrompt(prompts, 'not-an-object', z.string());
    definePrompt(prompts, 'healthy', z.object({ topic: z.string() }));

    const { client, registries, close } = await connectClient(strapi, prompts);

    try {
      const { prompts: advertisedPrompts } = await client.listPrompts();

      expect(advertisedPrompts.map((prompt) => prompt.name)).toEqual(['healthy']);
      expect(strapi.log.error).toHaveBeenCalledTimes(1);
      expect(strapi.log.error).toHaveBeenCalledWith(
        expect.stringContaining(
          '[MCP] Failed to register prompt "not-an-object" with MCP server: argsSchema cannot be converted to JSON Schema: '
        )
      );
      expect(registries.prompts.status('not-an-object')).toBe('disabled');
      expect(registries.prompts.status('healthy')).toBe('enabled');
    } finally {
      await close();
    }
  });

  test('raw Zod shapes are probed the way the SDK lists them', async () => {
    const strapi = createStrapi();
    const prompts = new McpCapabilityDefinitionRegistry<'prompt', Modules.MCP.McpPromptDefinition>(
      'prompt'
    );
    // The SDK wraps raw shapes with z.object() at registration and lists the wrapped schema.
    definePrompt(prompts, 'raw-unconvertible', { due: z.date() } as unknown as z.ZodTypeAny);
    definePrompt(prompts, 'raw-healthy', { topic: z.string() } as unknown as z.ZodTypeAny);

    const { client, close } = await connectClient(strapi, prompts);

    try {
      const { prompts: advertisedPrompts } = await client.listPrompts();

      expect(advertisedPrompts).toMatchObject([
        { name: 'raw-healthy', arguments: [{ name: 'topic', required: true }] },
      ]);
      expect(strapi.log.error).toHaveBeenCalledTimes(1);
      expect(strapi.log.error).toHaveBeenCalledWith(
        `[MCP] Failed to register prompt "raw-unconvertible" with MCP server: argsSchema cannot be converted to JSON Schema: Date cannot be represented in JSON Schema. ${ARGS_SCHEMA_HINT}`
      );
    } finally {
      await close();
    }
  });

  test('prompts/list returns an empty list when every prompt fails registration', async () => {
    const strapi = createStrapi();
    const prompts = new McpCapabilityDefinitionRegistry<'prompt', Modules.MCP.McpPromptDefinition>(
      'prompt'
    );
    definePrompt(prompts, 'unconvertible', z.object({ due: z.date() }));

    const { client, close } = await connectClient(strapi, prompts);

    try {
      await expect(client.listPrompts()).resolves.toMatchObject({ prompts: [] });
    } finally {
      await close();
    }
  });

  test('schemas that only convert on the input side stay registered', async () => {
    const strapi = createStrapi();
    const prompts = new McpCapabilityDefinitionRegistry<'prompt', Modules.MCP.McpPromptDefinition>(
      'prompt'
    );
    const recursiveNode: z.ZodTypeAny = z.lazy(() =>
      z.object({ label: z.string(), child: recursiveNode.optional() })
    );
    definePrompt(
      prompts,
      'input-convertible',
      z.object({
        // Transforms are unrepresentable on the output side only; prompts/list converts the input.
        due: z.string().transform((value) => new Date(value)),
        node: recursiveNode.optional(),
      })
    );

    const { client, close } = await connectClient(strapi, prompts);

    try {
      const { prompts: advertisedPrompts } = await client.listPrompts();

      expect(advertisedPrompts.map((prompt) => prompt.name)).toEqual(['input-convertible']);
      expect(strapi.log.error).not.toHaveBeenCalled();
    } finally {
      await close();
    }
  });
  test.each([
    [
      'an unconvertible schema',
      () => z.object({ due: z.date() }),
      'argsSchema cannot be converted to JSON Schema: Date cannot be represented in JSON Schema',
    ],
    // Not schemas at all: registerPrompt throws for them, so the probe rejects them up front.
    [
      'a plain object',
      () => ({ due: 'date' }),
      'argsSchema must be a Standard Schema or a raw Zod shape',
    ],
    [
      'zod 3 fields',
      () => ({ due: { _def: { typeName: 'ZodString' } } }),
      'argsSchema fields must be Zod v4 schemas, but a field is a Zod v3 schema: import z from `@strapi/utils` or `zod/v4`',
    ],
    [
      'zod 4 and zod 3 fields mixed',
      () => ({ topic: z.string(), due: { _def: { typeName: 'ZodString' } } }),
      'argsSchema fields must be Zod v4 schemas, but a field is a Zod v3 schema: import z from `@strapi/utils` or `zod/v4`',
    ],
    ['null', () => null, 'argsSchema must be a Standard Schema or a raw Zod shape'],
  ])(
    'a prompt with %s as argsSchema is logged once, not on every request',
    async (_label, argsSchema, reason) => {
      const strapi = createStrapi();
      const prompts = new McpCapabilityDefinitionRegistry<
        'prompt',
        Modules.MCP.McpPromptDefinition
      >('prompt');
      definePrompt(prompts, 'rejected', argsSchema() as unknown as z.ZodTypeAny);
      definePrompt(prompts, 'healthy', z.object({ topic: z.string() }));

      // A new MCP server, and so a new registration, is built for every request.
      for (let request = 0; request < 3; request += 1) {
        const { client, registries, close } = await connectClient(strapi, prompts);

        try {
          const { prompts: advertisedPrompts } = await client.listPrompts();

          expect(advertisedPrompts.map((prompt) => prompt.name)).toEqual(['healthy']);
          expect(registries.prompts.status('rejected')).toBe('disabled');
          await expect(client.getPrompt({ name: 'rejected', arguments: {} })).rejects.toThrow(
            /Prompt rejected not found/
          );
        } finally {
          await close();
        }
      }

      expect(strapi.log.error).toHaveBeenCalledTimes(1);
      expect(strapi.log.error).toHaveBeenCalledWith(
        `[MCP] Failed to register prompt "rejected" with MCP server: ${reason}. ${ARGS_SCHEMA_HINT}`
      );
    }
  );

  test('a rejected prompt does not advertise completions', async () => {
    const strapi = createStrapi();
    const prompts = new McpCapabilityDefinitionRegistry<'prompt', Modules.MCP.McpPromptDefinition>(
      'prompt'
    );
    definePrompt(
      prompts,
      'unconvertible-completable',
      z.object({
        topic: completable(z.string(), () => ['strapi']),
        due: z.date(),
      })
    );
    definePrompt(prompts, 'healthy', z.object({ topic: z.string() }));

    const { client, close } = await connectClient(strapi, prompts);

    try {
      expect(client.getServerCapabilities()?.completions).toBeUndefined();
      await expect(client.listPrompts()).resolves.toMatchObject({ prompts: [{ name: 'healthy' }] });
    } finally {
      await close();
    }
  });

  test('a completable prompt that converts still advertises completions', async () => {
    const strapi = createStrapi();
    const prompts = new McpCapabilityDefinitionRegistry<'prompt', Modules.MCP.McpPromptDefinition>(
      'prompt'
    );
    definePrompt(
      prompts,
      'completable',
      z.object({ topic: completable(z.string(), () => ['strapi']) })
    );

    const { client, close } = await connectClient(strapi, prompts);

    try {
      expect(client.getServerCapabilities()?.completions).toEqual({});
      await expect(
        client.complete({
          ref: { type: 'ref/prompt', name: 'completable' },
          argument: { name: 'topic', value: 'str' },
        })
      ).resolves.toMatchObject({ completion: { values: ['strapi'] } });
    } finally {
      await close();
    }
  });
});
