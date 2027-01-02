import { describe, expect, it, vi } from 'vitest';

import { logToolDefinition } from './log';

const createHandler = () => {
  const strapi = {
    log: { info: vi.fn(), http: vi.fn(), warn: vi.fn(), error: vi.fn() },
  };

  const handler = logToolDefinition.createHandler(strapi as never);

  return { strapi, handler };
};

const loggedMessage = async (message: string) => {
  const { handler } = createHandler();
  const result = await handler({ args: { message, level: 'info' } });

  return result.structuredContent.message;
};

describe('mcp log tool', () => {
  it('keeps the words around a newline apart', async () => {
    expect(await loggedMessage('first line\nsecond line')).toBe(
      'first line second line'
    );
  });

  it('collapses a run of newlines and tabs into one space', async () => {
    expect(await loggedMessage('first\n\n\tsecond')).toBe('first second');
  });

  it('removes ansi escape sequences without joining the words around them', async () => {
    expect(await loggedMessage('\u001b[31mfirst\u001b[0m\nsecond')).toBe(
      'first second'
    );
  });

  it('keeps the words apart around a vertical tab and a form feed', async () => {
    expect(await loggedMessage('first\u000bsecond')).toBe('first second');
    expect(await loggedMessage('first\u000csecond')).toBe('first second');
  });

  it('does not leave a double space when a removed control sits between newlines', async () => {
    expect(await loggedMessage('first\n\u0000\nsecond')).toBe('first second');
  });

  it('trims the message', async () => {
    expect(await loggedMessage('  padded  ')).toBe('padded');
  });
});
