import { describe, test, expect, vi, beforeEach } from 'vitest';
import type { Core, Modules } from '@strapi/types';

import { logToolDefinition } from '../log';

type Level = 'info' | 'http' | 'warn' | 'error' | 'log';

describe('log tool', () => {
  let mockStrapi: Core.Strapi;

  beforeEach(() => {
    mockStrapi = {
      log: {
        info: vi.fn(),
        http: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
      },
    } as unknown as Core.Strapi;
  });

  const callLog = async (message: string, level: Level = 'info') => {
    const handler = logToolDefinition.createHandler(
      mockStrapi,
      {} as Modules.MCP.McpHandlerContext
    );
    const result = await handler({ args: { message, level }, extra: {} });

    return result.structuredContent as { message: string; level: string };
  };

  test.each([
    ['\\n', 'Import finished\nErrors: 2', 'Import finished Errors: 2'],
    ['\\r\\n', 'Import finished\r\nErrors: 2', 'Import finished Errors: 2'],
    ['a lone \\r', 'Import finished\rErrors: 2', 'Import finished Errors: 2'],
    ['a tab', 'Name:\tvalue', 'Name: value'],
    ['a mixed run of breaks and tabs', 'one\r\n\t\n\ttwo', 'one two'],
    ['several separate breaks', 'a\nb\nc', 'a b c'],
  ])('replaces %s with one space', async (_label, input, expected) => {
    const { message } = await callLog(input);

    expect(message).toBe(expected);
    expect(mockStrapi.log.info).toHaveBeenCalledWith(`[MCP] ${expected}`);
  });

  test('strips ANSI escape sequences', async () => {
    const { message } = await callLog('\x1B[31mFailed\x1B[0m import');

    expect(message).toBe('Failed import');
    expect(mockStrapi.log.info).toHaveBeenCalledWith('[MCP] Failed import');
  });

  test('strips other control characters without adding spaces', async () => {
    const { message } = await callLog('a\x00b\x07c\x7Fd\x9Fe');

    expect(message).toBe('abcde');
    expect(mockStrapi.log.info).toHaveBeenCalledWith('[MCP] abcde');
  });

  test('keeps a forged log entry on the same line', async () => {
    const { message } = await callLog('ok\n[2027-01-01 00:00:00.000] error: forged');

    expect(message).not.toMatch(/[\r\n]/);
    expect(message).toBe('ok [2027-01-01 00:00:00.000] error: forged');
  });

  test('trims breaks at the start and end', async () => {
    const { message } = await callLog('\n\tpadded\r\n');

    expect(message).toBe('padded');
    expect(mockStrapi.log.info).toHaveBeenCalledWith('[MCP] padded');
  });

  test('truncates messages over 10KB', async () => {
    const { message } = await callLog('x'.repeat(10 * 1024 + 1));

    expect(message).toBe(`${'x'.repeat(10 * 1024)}...[truncated]`);
  });

  test.each([
    ['info', 'info'],
    ['http', 'http'],
    ['warn', 'warn'],
    ['error', 'error'],
    ['log', 'info'],
  ] as const)('logs level %s with strapi.log.%s', async (level, method) => {
    const { level: returnedLevel } = await callLog('line one\nline two', level);

    expect(returnedLevel).toBe(level);
    expect(mockStrapi.log[method]).toHaveBeenCalledWith('[MCP] line one line two');
  });

  test('returns the sanitized message in the text content', async () => {
    const handler = logToolDefinition.createHandler(
      mockStrapi,
      {} as Modules.MCP.McpHandlerContext
    );
    const result = await handler({
      args: { message: 'Import finished\nErrors: 2', level: 'info' },
      extra: {},
    });

    const [content] = result.content;
    expect(content.type).toBe('text');
    expect(JSON.parse((content as { text: string }).text)).toMatchObject({
      status: 'logged',
      message: 'Import finished Errors: 2',
      level: 'info',
    });
  });
});
