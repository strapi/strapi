'use strict';

/**
 * Registers a tool behind `admin::webhooks.read` before the MCP server starts, so `tools/list`
 * shows whether a token holds that permission at the time of the call.
 */

const { z } = require('@strapi/utils');

module.exports = {
  bootstrap({ strapi }) {
    strapi.ai.mcp.registerTool({
      name: 'mcp-refresh-test-tool',
      title: 'MCP Refresh Test Tool',
      description: 'Only used by MCP API integration tests',
      auth: { policies: [{ action: 'admin::webhooks.read' }] },
      resolveInputSchema: () => z.object({}),
      resolveOutputSchema: () => z.object({ ok: z.boolean() }),
      createHandler: () => async () => ({ structuredContent: { ok: true }, content: [] }),
    });
  },
};
