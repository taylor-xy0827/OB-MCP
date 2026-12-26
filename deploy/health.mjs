import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const client = new Client({ name: 'deployment-check', version: '1' });
const transport = new StreamableHTTPClientTransport(new URL('http://127.0.0.1:3000/mcp'));
await client.connect(transport);
try {
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map(tool => tool.name).sort(), [
    'create_note', 'edit_note', 'get_vault_instructions', 'list_directory', 'read_note', 'search_notes',
  ]);
  const call = (name, args) => client.callTool({ name, arguments: args });
  assert.equal((await call('get_vault_instructions', {})).structuredContent.source, 'AGENTS.md');
  assert.equal((await call('list_directory', { directory: '03-Resources' })).isError, true);
  assert.equal((await call('read_note', { path: 'AGENTS.md' })).isError, true);
  console.log('PASS: six MCP tools, rules and excluded directory');
} finally {
  await client.close();
}
