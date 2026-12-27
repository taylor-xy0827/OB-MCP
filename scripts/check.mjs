import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, symlink, unlink } from 'node:fs/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const fullVault = process.argv.includes('--vps');
const url = new URL(fullVault ? 'http://127.0.0.1:38472/mcp' : 'http://127.0.0.1:38471/mcp');
const clients = ['agent-a', 'agent-b'].map(name => new Client({ name, version: '1' }));
const [a, b] = clients;
const call = (client, name, args) => client.callTool({ name, arguments: args });
const ok = async (name, args, client = a) => {
  const result = await call(client, name, args);
  assert.ok(!result.isError, result.content[0].text);
  return result.structuredContent;
};
const fail = async (name, args, code) => {
  const result = await call(a, name, args);
  assert.ok(result.isError, name + ' unexpectedly succeeded');
  if (code) assert.equal(result.structuredContent.code, code);
};
const read = (path, extra = {}) => ok('read_note', { path, ...extra });
const edit = args => ok('edit_note', args);
const testPath = '00-Inbox/验证-' + randomUUID() + '.md';
const sample = '02-Areas/自我记录/自我记录.md';

try {
  const protocolVersion = '2026-07-28';
  const discovery = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      'MCP-Protocol-Version': protocolVersion,
      'MCP-Method': 'server/discover',
    },
    body: JSON.stringify({
      jsonrpc: '2.0', id: 'openai-mcp-discover', method: 'server/discover',
      params: { _meta: {
        'io.modelcontextprotocol/protocolVersion': protocolVersion,
        'io.modelcontextprotocol/clientCapabilities': {},
      } },
    }),
  });
  assert.equal(discovery.status, 200);
  const { result } = await discovery.json();
  assert.ok(result.supportedVersions.includes(protocolVersion));
  assert.ok(result.capabilities.tools);
  assert.match(result.instructions, /get_vault_instructions/);
  console.log('PASS modern server/discover, tools capability and server instructions');

  await Promise.all(clients.map(client => client.connect(new StreamableHTTPClientTransport(url))));
  const { tools } = await a.listTools();
  assert.deepEqual(tools.map(t => t.name).sort(), [
    'create_note', 'edit_note', 'get_vault_instructions', 'list_directory', 'read_note', 'search_notes',
  ]);
  for (const tool of tools) {
    assert.equal(tool.annotations.readOnlyHint, !['edit_note', 'create_note'].includes(tool.name));
  }
  assert.match(a.getInstructions(), /get_vault_instructions/);
  assert.match((await ok('get_vault_instructions', {})).instructions, /模拟 PARA/);
  console.log('PASS six tools, read/write annotations, rules and server instructions');

  const root = await ok('list_directory', {});
  assert.ok(root.results.some(entry => entry.path === '02-Areas'));
  assert.ok(!root.results.some(entry => entry.path === '03-Resources'));
  const first = await ok('list_directory', { limit: 1 });
  assert.equal(first.nextOffset, 1);
  assert.deepEqual((await ok('list_directory', { offset: 1 })).results, root.results.slice(1));
  if (fullVault) {
    const name = randomUUID();
    const rootPath = name + '.md';
    await ok('create_note', { path: rootPath, body: '# Root note' });
    const { version } = await read(rootPath);
    await edit({ path: rootPath, version, operation: 'append', text: 'New line' });
    assert.equal((await read(rootPath)).body, '# Root note\nNew line');
    await mkdir('sandbox/para/' + name);
    await ok('create_note', { path: name + '/new.md', body: '# New folder' });
    assert.equal((await ok('search_notes', { query: name })).results.length, 2);
    await fail('list_directory', { directory: '03-Resources' });
    await fail('read_note', { path: 'agents.md' });
    console.log('PASS root notes, new folders, protected rules and excluded subtree');
  }
  const found = await ok('search_notes', { query: '蓝灯', directory: '02-Areas', date: '2026-12-25' });
  assert.equal(found.results[0].path, sample);
  assert.equal(found.results[0].heading, '2026-12-25');
  assert.equal((await ok('search_notes', { query: '散步.md' })).results.length, 2);
  assert.equal((await ok('search_notes', { query: '沿河', tag: '日常' })).results.length, 1);
  assert.equal((await ok('search_notes', { query: '沿河', tag: '#观察' })).results.length, 1);
  const original = await read(sample);
  const section = await read(sample, { heading: '2026-12-25' });
  assert.equal(section.version, original.version);
  assert.doesNotMatch(section.body, /2026-12-26/);
  assert.equal((await read(sample, { mode: 'outline' })).headings[2].title, '2026-12-25');
  assert.match((await read('02-Areas/自我记录/散步.md', { block_id: 'river' })).body, /沿河/);
  console.log('PASS recursive search, same-name candidates, filters, pagination and partial reads');

  assert.equal((await ok('search_notes', { query: 'TEST_EXCLUDED_ONLY' })).results.length, 0);
  for (const path of ['03-Resources/排除样本.md', '../越界.md', 'AGENTS.md', '/rules/AGENTS.md',
    '00-Inbox/../越界.md', '00-Inbox/.obsidian/a.md', '00-Inbox/a.pdf']) {
    await fail('read_note', { path });
    await fail('create_note', { path, body: '拒绝' });
    await fail('edit_note', { path, version: original.version, operation: 'append', text: '拒绝' });
  }
  const alias = '00-Inbox/' + randomUUID();
  await symlink('../03-Resources', 'sandbox/para/' + alias);
  try {
    await fail('list_directory', { directory: alias });
    await fail('create_note', { path: alias + '/越界.md', body: '拒绝' });
  } finally {
    await unlink('sandbox/para/' + alias);
  }
  console.log('PASS excluded folder, unmounted paths, rules protection and symlink rejection');

  const body = '# 日志\r\n\r\n## 今天\r\n- 甲\r\n\r\n## 昨天\r\n- 晴\r\n';
  const create = { path: testPath, body };
  const created = await Promise.all(clients.map(c => call(c, 'create_note', create)));
  assert.equal(created.filter(r => !r.isError).length, 1);
  await fail('create_note', { ...create, body: '覆盖' }, 'ALREADY_EXISTS');
  assert.equal((await read(testPath)).body, body);
  const { version } = await read(testPath, { heading: '今天' });
  const changes = { path: testPath, version, operation: 'append', heading: '今天', text: '- 新记录' };
  await fail('edit_note', { ...changes, version: undefined });
  await fail('edit_note', { ...changes, version: original.version }, 'VERSION_CONFLICT');
  await edit({ path: testPath, version, operation: 'replace', anchor: '晴', text: '雨' });
  await fail('edit_note', changes, 'VERSION_CONFLICT');
  const newer = await read(testPath);
  assert.equal(newer.body, body.replace('晴', '雨'));
  assert.equal(newer.body.length, body.length);
  console.log('PASS exclusive create, missing version, equal-length stale edit rejection');

  const contenders = ['- 乙', '- 丙'].map(text => ({ ...changes, version: newer.version, text }));
  const results = await Promise.all(clients.map((c, i) => call(c, 'edit_note', contenders[i])));
  assert.equal(results.filter(r => !r.isError).length, 1);
  assert.equal(results.find(r => r.isError).structuredContent.code, 'VERSION_CONFLICT');
  const winner = contenders[results.findIndex(r => !r.isError)];
  const after = await read(testPath);
  assert.equal(after.body, newer.body.replace('- 甲', '- 甲\r\n' + winner.text));
  await fail('edit_note', winner, 'VERSION_CONFLICT');
  await fail('edit_note', { ...winner, version: after.version }, 'ALREADY_EXISTS');
  await fail('edit_note', { ...changes, version: after.version, heading: '不存在' }, 'TARGET_NOT_FOUND');
  await edit({ ...changes, version: after.version, operation: 'insert_after', anchor: '- 甲', text: '\n- 插入' });
  const final = await read(testPath);
  assert.equal(final.body, after.body.replace('- 甲', '- 甲\r\n- 插入'));
  assert.equal(await readFile('sandbox/para/' + testPath, 'utf8'), final.body);
  console.log('PASS concurrent edits, duplicate retry, failure recovery and exact CRLF insertion');
  console.log('Persistence check:', testPath, final.version);

  const nestedPath = '01-Projects/验证-' + randomUUID() + '.md';
  const nested = '# 甲\n## 记录\n重复\n# 乙\n## 记录\n重复\n\n~~~md\n## 伪标题\n~~~\n';
  await ok('create_note', { path: nestedPath, body: nested });
  const { version: v } = await read(nestedPath);
  const target = { path: nestedPath, version: v, operation: 'replace', anchor: '重复', text: '更新' };
  await fail('edit_note', target, 'AMBIGUOUS_TARGET');
  await fail('edit_note', { ...target, heading: '记录' }, 'AMBIGUOUS_TARGET');
  await fail('read_note', { path: nestedPath, heading: '伪标题' }, 'TARGET_NOT_FOUND');
  await edit({ ...target, heading: ['甲', '记录'] });
  const updated = await read(nestedPath);
  assert.equal(updated.body, nested.replace('重复', '更新'));
  await edit({ ...target, version: updated.version, operation: 'insert_before', text: '插入\n' });
  assert.equal((await read(nestedPath)).body, updated.body.replace('重复', '插入\n重复'));
  await fail('create_note', { path: '00-Inbox/空白.md', body: '  ' }, 'INVALID_TEXT');
  console.log('PASS heading ambiguity, nested headings, fenced code and insert_before');
} finally {
  await Promise.all(clients.map(c => c.close()));
}
