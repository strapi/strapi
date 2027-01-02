import { z } from '@strapi/utils';

import { makeMcpToolDefinition } from '../tool-registry';

const inputSchema = z.object({
  message: z.string().describe('Message to log'),
  level: z
    .enum(['info', 'http', 'warn', 'error', 'log'])
    .default('info')
    .describe('Log level (default: info)'),
});

const outputSchema = z.object({
  status: z.string(),
  message: z.string(),
  level: z.string(),
  timestamp: z.string(),
});

export const logToolDefinition = makeMcpToolDefinition({
  name: 'log',
  title: 'Strapi Log',
  description: 'Logs a message to the Strapi logger with specified level',
  resolveInputSchema: () => inputSchema,
  resolveOutputSchema: () => outputSchema,
  telemetry: { source: 'core', name: 'log' },
  devModeOnly: true,
  createHandler:
    (strapi) =>
    async ({ args }) => {
      const { message, level } = args;

      // Security: Sanitize message to prevent log injection
      // 1. Limit length to prevent log spam (10KB max)
      const MAX_MESSAGE_LENGTH = 10 * 1024;
      let sanitizedMessage =
        message.length > MAX_MESSAGE_LENGTH
          ? `${message.substring(0, MAX_MESSAGE_LENGTH)}...[truncated]`
          : message;

      // 2. Remove control characters (including ANSI escape codes), keeping a space where a
      // whitespace control was so the words around it stay apart.
      // The first pass drops the non-whitespace controls (\x00-\x08, \x0E-\x1F, \x7F-\x9F) and the
      // ANSI escape sequences (\x1B[ followed by parameters and command); the second collapses the
      // whitespace controls (tab, newline, vertical tab, form feed, carriage return) into one space.
      sanitizedMessage = sanitizedMessage
        // eslint-disable-next-line no-control-regex
        .replace(/\x1B\[[0-9;]*[A-Za-z]/g, '') // Remove ANSI escape sequences
        // eslint-disable-next-line no-control-regex
        .replace(/[\x00-\x08\x0E-\x1F\x7F-\x9F]/g, '') // Remove the non-whitespace control characters
        // eslint-disable-next-line no-control-regex
        .replace(/[\t\n\v\f\r]+/g, ' '); // Collapse the whitespace controls into one space

      // 3. Trim whitespace
      sanitizedMessage = sanitizedMessage.trim();

      // Map level to appropriate logger method
      switch (level) {
        case 'http':
          strapi.log.http(`[MCP] ${sanitizedMessage}`);
          break;
        case 'warn':
          strapi.log.warn(`[MCP] ${sanitizedMessage}`);
          break;
        case 'error':
          strapi.log.error(`[MCP] ${sanitizedMessage}`);
          break;
        case 'log':
          strapi.log.info(`[MCP] ${sanitizedMessage}`);
          break;
        case 'info':
        default:
          strapi.log.info(`[MCP] ${sanitizedMessage}`);
          break;
      }

      const result = {
        status: 'logged',
        message: sanitizedMessage,
        level,
        timestamp: new Date().toISOString(),
      };
      return {
        content: [
          {
            type: 'text' as const,
            text: JSON.stringify(result, null, 2),
          },
        ],
        structuredContent: result,
      };
    },
});
