import { describe, test, expect, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport, McpServer } from '@modelcontextprotocol/server';
import type { Core, Modules } from '@strapi/types';
import { z } from '@strapi/utils';
import { McpCapabilityDefinitionRegistry } from '../McpCapabilityDefinitionRegistry';
import { createMcpServerWithRegistries } from '../McpServerFactory';
import type { McpToolSchemaScope } from '../resolveToolSchemaScope';

const AUTH: Modules.MCP.McpCapabilityAuth = { policies: [{ action: 'test.read' }] };

const createStrapi = () =>
  ({
    log: { error: vi.fn(), info: vi.fn(), debug: vi.fn() },
    telemetry: { send: vi.fn().mockResolvedValue(true) },
  }) as unknown as Core.Strapi;

type ToolRegistry = McpCapabilityDefinitionRegistry<'tool', Modules.MCP.McpToolDefinition>;

const createTools = (): ToolRegistry => new McpCapabilityDefinitionRegistry('tool');

const defineTool = (
  tools: ToolRegistry,
  name: string,
  schemas: { input?: () => unknown; output?: () => unknown } = {}
) =>
  tools.define({
    name,
    title: name,
    description: `${name} description`,
    auth: AUTH,
    // Unconvertible schemas are outside the typed contract; plugins written in JavaScript can
    // still return them.
    resolveInputSchema: (schemas.input ??
      (() =>
        z.object({ topic: z.string() }))) as Modules.MCP.McpToolDefinition['resolveInputSchema'],
    resolveOutputSchema: (schemas.output ??
      (() =>
        z.object({ ok: z.boolean() }))) as Modules.MCP.McpToolDefinition['resolveOutputSchema'],
    createHandler: () => async () => ({ content: [], structuredContent: { ok: true } }),
  });

const connectClient = async (
  strapi: Core.Strapi,
  tools: ToolRegistry,
  toolSchemaScope: McpToolSchemaScope = 'all'
) => {
  const { mcpServer, registries } = createMcpServerWithRegistries({
    strapi,
    definitions: {
      tools,
      prompts: new McpCapabilityDefinitionRegistry<'prompt', Modules.MCP.McpPromptDefinition>(
        'prompt'
      ),
      resources: new McpCapabilityDefinitionRegistry<'resource', Modules.MCP.McpResourceDefinition>(
        'resource'
      ),
    },
    isDevMode: false,
    ability: { can: vi.fn(() => true) },
    user: { id: 1 },
    toolSchemaScope,
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'tool-schema-test', version: '1.0.0' });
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

describe('MCP tool schema fault isolation', () => {
  test.each([
    [
      'inputSchema with z.date()',
      { input: () => z.object({ at: z.date() }) },
      'inputSchema cannot be converted to JSON Schema: Date cannot be represented in JSON Schema',
    ],
    [
      'inputSchema with z.bigint()',
      { input: () => z.object({ n: z.bigint() }) },
      'inputSchema cannot be converted to JSON Schema: BigInt cannot be represented in JSON Schema',
    ],
    [
      'a non-object inputSchema',
      { input: () => z.string() },
      'inputSchema cannot be converted to JSON Schema: schema must describe an object (got type: "string")',
    ],
    [
      'outputSchema with a transform',
      { output: () => z.object({ size: z.string().transform((value) => value.length) }) },
      'outputSchema cannot be converted to JSON Schema: Transforms cannot be represented in JSON Schema',
    ],
    [
      'outputSchema with z.date()',
      { output: () => z.object({ at: z.date() }) },
      'outputSchema cannot be converted to JSON Schema: Date cannot be represented in JSON Schema',
    ],
  ])('a tool with %s is left out without failing tools/list', async (_label, schemas, reason) => {
    const strapi = createStrapi();
    const tools = createTools();
    defineTool(tools, 'healthy-before');
    defineTool(tools, 'broken', schemas);
    defineTool(tools, 'healthy-after');

    const { client, registries, close } = await connectClient(strapi, tools);

    try {
      const { tools: advertisedTools } = await client.listTools();

      expect(advertisedTools.map((tool) => tool.name)).toEqual(['healthy-before', 'healthy-after']);
      expect(strapi.log.error).toHaveBeenCalledTimes(1);
      expect(strapi.log.error).toHaveBeenCalledWith(
        `[MCP] Failed to register tool "broken" with MCP server: ${reason}`
      );
      expect(registries.tools.status('broken')).toBe('disabled');
      expect(registries.tools.status('healthy-before')).toBe('enabled');

      await expect(
        client.callTool({ name: 'healthy-after', arguments: { topic: 'strapi' } })
      ).resolves.toMatchObject({ structuredContent: { ok: true } });
    } finally {
      await close();
    }
  });

  test.each([
    ['a tools/call request', new Set(['broken']) as McpToolSchemaScope],
    ['a tools/list request', 'all' as McpToolSchemaScope],
  ])('calling a rejected tool in %s answers not found', async (_label, scope) => {
    const strapi = createStrapi();
    const tools = createTools();
    defineTool(tools, 'broken', { input: () => z.object({ at: z.date() }) });
    defineTool(tools, 'healthy');

    const { client, close } = await connectClient(strapi, tools, scope);

    try {
      // The rejected tool never reaches the SDK, so the call answers `not found`, not `disabled`.
      await expect(
        client.callTool({ name: 'broken', arguments: { at: '2026-09-17' } })
      ).rejects.toThrow(/Tool broken not found/);
      expect(strapi.log.error).toHaveBeenCalledTimes(1);
    } finally {
      await close();
    }
  });

  test('a raw Zod shape is probed the way the SDK lists it', async () => {
    const strapi = createStrapi();
    const tools = createTools();
    // The SDK wraps raw shapes with z.object() at registration and lists the wrapped schema.
    defineTool(tools, 'raw-broken', { input: () => ({ at: z.date() }) });
    defineTool(tools, 'raw-healthy', { input: () => ({ topic: z.string() }) });

    const { client, close } = await connectClient(strapi, tools);

    try {
      const { tools: advertisedTools } = await client.listTools();

      expect(advertisedTools).toMatchObject([
        {
          name: 'raw-healthy',
          inputSchema: { type: 'object', properties: { topic: { type: 'string' } } },
        },
      ]);
      expect(strapi.log.error).toHaveBeenCalledTimes(1);
    } finally {
      await close();
    }
  });

  test('a broken tool is logged once per distinct failure, not on every request', async () => {
    const strapi = createStrapi();
    const tools = createTools();
    let field: () => z.ZodTypeAny = () => z.date();
    defineTool(tools, 'broken', { input: () => z.object({ at: field() }) });
    defineTool(tools, 'healthy');

    const listToolNames = async () => {
      const { client, close } = await connectClient(strapi, tools);
      try {
        return (await client.listTools()).tools.map((tool) => tool.name);
      } finally {
        await close();
      }
    };

    // A new MCP server, and so a new registration, is built for every request.
    for (let request = 0; request < 3; request += 1) {
      await expect(listToolNames()).resolves.toEqual(['healthy']);
    }
    expect(strapi.log.error).toHaveBeenCalledTimes(1);

    // Schemas are resolved per request, so a different failure is still reported.
    field = () => z.bigint();
    await expect(listToolNames()).resolves.toEqual(['healthy']);
    expect(strapi.log.error).toHaveBeenCalledTimes(2);
    expect(strapi.log.error).toHaveBeenLastCalledWith(
      '[MCP] Failed to register tool "broken" with MCP server: inputSchema cannot be converted to JSON Schema: BigInt cannot be represented in JSON Schema'
    );
  });

  test('a resolver error is logged on every request and not remembered', async () => {
    const strapi = createStrapi();
    const tools = createTools();
    let request = 0;
    defineTool(tools, 'flaky', {
      input() {
        request += 1;
        throw new Error(`upstream lookup failed for request ${request}`);
      },
    });
    defineTool(tools, 'healthy');

    for (let i = 0; i < 3; i += 1) {
      const { client, close } = await connectClient(strapi, tools);
      try {
        await expect(client.listTools()).resolves.toMatchObject({ tools: [{ name: 'healthy' }] });
      } finally {
        await close();
      }
    }

    // Same as before the probe: the message can differ per request, so each one is logged.
    expect(strapi.log.error).toHaveBeenCalledTimes(3);
    expect(strapi.log.error).toHaveBeenLastCalledWith(
      '[MCP] Failed to register tool "flaky" with MCP server: upstream lookup failed for request 3'
    );
  });

  test('probe failures are remembered for up to 16 distinct messages per tool', async () => {
    const strapi = createStrapi();
    const tools = createTools();
    let failure = 0;
    // A schema whose conversion fails with a new message every time it is probed.
    const unconvertible = {
      '~standard': {
        version: 1,
        vendor: 'test',
        validate: (value: unknown) => ({ value }),
        jsonSchema: {
          input() {
            throw new Error(`failure ${failure}`);
          },
          output: () => ({ type: 'object' }),
        },
      },
    };
    defineTool(tools, 'broken', { input: () => unconvertible });

    const listOnce = async () => {
      const { client, close } = await connectClient(strapi, tools);
      try {
        await client.listTools();
      } finally {
        await close();
      }
    };

    // 16 distinct failures, each probed twice: each is logged once.
    for (failure = 1; failure <= 16; failure += 1) {
      await listOnce();
      await listOnce();
    }
    expect(strapi.log.error).toHaveBeenCalledTimes(16);

    // Past the cap a failure is not remembered, so it is logged on every request.
    failure = 17;
    await listOnce();
    await listOnce();
    expect(strapi.log.error).toHaveBeenCalledTimes(18);

    // Failures remembered before the cap stay de-duplicated.
    failure = 1;
    await listOnce();
    expect(strapi.log.error).toHaveBeenCalledTimes(18);
  });

  test('tools outside the request scope are not probed', async () => {
    const strapi = createStrapi();
    const tools = createTools();
    const resolveBroken = vi.fn(() => z.object({ at: z.date() }));
    defineTool(tools, 'broken', { input: resolveBroken });
    defineTool(tools, 'healthy');

    const { client, close } = await connectClient(strapi, tools, new Set(['healthy']));

    try {
      await expect(
        client.callTool({ name: 'healthy', arguments: { topic: 'strapi' } })
      ).resolves.toMatchObject({ structuredContent: { ok: true } });
      expect(resolveBroken).not.toHaveBeenCalled();
      expect(strapi.log.error).not.toHaveBeenCalled();
    } finally {
      await close();
    }
  });

  test('tools/list returns an empty list when every tool fails registration', async () => {
    const strapi = createStrapi();
    const tools = createTools();
    defineTool(tools, 'broken', { input: () => z.object({ at: z.date() }) });

    const { client, close } = await connectClient(strapi, tools);

    try {
      await expect(client.listTools()).resolves.toMatchObject({ tools: [] });
    } finally {
      await close();
    }
  });

  test('schemas that convert on the side the SDK lists stay registered', async () => {
    const strapi = createStrapi();
    const tools = createTools();
    defineTool(tools, 'convertible', {
      // Transforms are unrepresentable on the output side only; the SDK lists inputSchema as input.
      input: () => z.object({ due: z.string().transform((value) => new Date(value)) }),
      output: () => z.object({ ok: z.boolean() }),
    });

    const { client, close } = await connectClient(strapi, tools);

    try {
      const { tools: advertisedTools } = await client.listTools();

      expect(advertisedTools.map((tool) => tool.name)).toEqual(['convertible']);
      expect(strapi.log.error).not.toHaveBeenCalled();
    } finally {
      await close();
    }
  });
});

/**
 * Whether the SDK alone lists a tool registered with `schema` on side `io`. Registration itself may
 * throw for a value the SDK does not accept; the tool is then not listed either.
 */
const sdkListsTool = async (io: 'input' | 'output', schema: unknown) => {
  const server = new McpServer({ name: 'parity-server', version: '1.0.0' });
  const config =
    io === 'input'
      ? { inputSchema: schema, outputSchema: z.object({ ok: z.boolean() }) }
      : { inputSchema: z.object({ topic: z.string() }), outputSchema: schema };

  try {
    server.registerTool('probe', config as never, (async () => ({ content: [] })) as never);
  } catch {
    return false;
  }

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'parity-client', version: '1.0.0' });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

  try {
    const { tools } = await client.listTools();
    return tools.some((tool) => tool.name === 'probe');
  } catch {
    return false;
  } finally {
    await client.close();
    await server.close();
  }
};

/** Whether the Strapi tool registry lists a tool whose schema on side `io` is `schema`. */
const registryListsTool = async (io: 'input' | 'output', schema: unknown) => {
  const tools = createTools();
  defineTool(tools, 'probe', { [io]: () => schema });

  const { client, close } = await connectClient(createStrapi(), tools);

  try {
    const { tools: advertisedTools } = await client.listTools();
    return advertisedTools.some((tool) => tool.name === 'probe');
  } finally {
    await close();
  }
};

// The probe copies the SDK's `isStandardSchema`, its raw Zod shape check and its converter. If an
// SDK upgrade changes what it lists, these cases fail instead of the probe silently dropping tools.
describe('MCP tool schema probe parity with the SDK tools/list', () => {
  // [label, schema, listed as inputSchema, listed as outputSchema], as SDK 2.3.1 lists them.
  const cases: Array<[string, () => unknown, boolean, boolean]> = [
    ['an object schema', () => z.object({ topic: z.string() }), true, true],
    ['an object schema with z.date()', () => z.object({ at: z.date() }), false, false],
    ['an object schema with z.bigint()', () => z.object({ n: z.bigint() }), false, false],
    // Transforms convert on the input side only.
    [
      'an object schema with a transform',
      () => z.object({ n: z.string().transform(Number) }),
      true,
      false,
    ],
    // Only inputSchema must describe an object.
    ['a non-object schema', () => z.string(), false, true],
    ['a raw Zod shape', () => ({ topic: z.string() }), true, true],
    ['a raw Zod shape with z.date()', () => ({ at: z.date() }), false, false],
    ['an empty raw shape', () => ({}), true, true],
    ['a plain object that is not a schema', () => ({ due: 'date' }), false, false],
    [
      'a class instance with Zod fields',
      () => Object.assign(new (class Shape {})(), { topic: z.string() }),
      false,
      false,
    ],
  ];

  describe.each(['input', 'output'] as const)('%sSchema', (io) => {
    test.each(cases)('%s', async (_label, schema, listedAsInput, listedAsOutput) => {
      const listed = io === 'input' ? listedAsInput : listedAsOutput;

      await expect(sdkListsTool(io, schema())).resolves.toBe(listed);
      await expect(registryListsTool(io, schema())).resolves.toBe(listed);
    });
  });
});
