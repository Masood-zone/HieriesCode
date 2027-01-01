// MCP clients (src/mcp.js): config loading and a real stdio JSON-RPC conversation with a
// fixture server. Run: node --test test/mcp.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hchat-mcp-test-'));
process.env.HIERIES_CONFIG_DIR = path.join(tmp, 'home'); // must be set before the modules load
process.env.NO_COLOR = '1';
const project = path.join(tmp, 'project');
fs.mkdirSync(project, { recursive: true });

const { loadMcpConfigs, mcpToolName, mcpSchemas, mcpCall, stopMcp } = await import('../src/mcp.js');

// A fixture MCP server: answers initialize, tools/list (one "echo" tool) and tools/call.
const fixture = path.join(tmp, 'fixture-server.mjs');
fs.writeFileSync(fixture, `
const lines = [];
let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf('\\n')) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (!line) continue;
    const msg = JSON.parse(line);
    if (msg.method === 'notifications/initialized') continue;
    let result;
    if (msg.method === 'initialize') result = { protocolVersion: '2024-11-05', capabilities: {}, serverInfo: { name: 'fixture' } };
    else if (msg.method === 'tools/list') result = { tools: [{ name: 'echo', description: 'Echo the text', inputSchema: { type: 'object', properties: { text: { type: 'string' } } } }] };
    else if (msg.method === 'tools/call') result = { content: [{ type: 'text', text: 'echo: ' + (msg.params?.arguments?.text ?? '') }] };
    else result = {};
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }) + '\\n');
  }
});
`);

test('loadMcpConfigs: the project file wins per server, invalid entries are skipped', () => {
  fs.mkdirSync(process.env.HIERIES_CONFIG_DIR, { recursive: true });
  fs.writeFileSync(path.join(process.env.HIERIES_CONFIG_DIR, 'mcp.json'), JSON.stringify({
    mcpServers: {
      shared: { command: 'user-cmd' },
      onlyUser: { command: 'user-only' },
      broken: { args: [] }, // no command
    },
  }));
  fs.writeFileSync(path.join(project, '.mcp.json'), JSON.stringify({
    mcpServers: {
      shared: { command: 'project-cmd', args: ['-x'] },
      onlyProject: { command: 'node', args: [fixture] },
    },
  }));
  const map = loadMcpConfigs(project);
  assert.equal(map.get('shared').command, 'project-cmd');
  assert.equal(map.get('onlyUser').command, 'user-only');
  assert.equal(map.get('onlyProject').command, 'node');
  assert.equal(map.has('broken'), false);
  assert.equal(mcpToolName('my-server', 'do thing'), 'mcp__my_server__do_thing');
});

test('end-to-end: schemas and a tools/call against a real stdio server', async () => {
  const session = { mcp: loadMcpConfigs(project) };
  const schemas = await mcpSchemas(session);
  assert.deepEqual(schemas.map((s) => s.function.name), ['mcp__onlyProject__echo']);
  assert.match(schemas[0].function.description, /Echo the text/);
  assert.equal(schemas[0].function.parameters.properties.text.type, 'string');
  assert.equal(await mcpCall(session, 'mcp__onlyProject__echo', { text: 'hi' }), 'echo: hi');
  assert.equal(await mcpCall(session, 'mcp__nope__echo', {}), 'Error: no MCP server for "mcp__nope__echo".');
  stopMcp(session);
});

test('a server that dies on startup is omitted and never throws', async () => {
  fs.writeFileSync(path.join(project, '.mcp.json'), JSON.stringify({
    mcpServers: { dead: { command: process.execPath, args: ['-e', 'process.exit(1)'] } },
  }));
  const session = { mcp: loadMcpConfigs(project) };
  const schemas = await mcpSchemas(session);
  assert.deepEqual(schemas, []);
  assert.match(await mcpCall(session, 'mcp__dead__x', {}), /^Error:/);
  stopMcp(session);
});

test('a host can add servers and make bundled ones opt-in', async () => {
  const { setHostMcp, bundledOff } = await import('../src/mcp.js');
  const was = process.env.HIERIES_BUNDLED_MCP;
  delete process.env.HIERIES_BUNDLED_MCP;
  setHostMcp({ servers: { fire: { command: 'C:/app/fire.exe', args: ['mcp'] } }, optIn: ['filesystem', 'context7'] });
  try {
    assert.deepEqual([...loadMcpConfigs(project, {}).keys()].filter((n) => ['fire', 'filesystem', 'context7'].includes(n)), ['fire']);
    assert.ok(loadMcpConfigs(project, { mcp: { enabled: ['context7'] } }).has('context7'));
    assert.equal(bundledOff('context7', { mcp: { enabled: ['context7'], disabled: ['context7'] } }), true, 'switching off wins');
    assert.ok(!loadMcpConfigs(project, { mcp: { disabled: ['fire'] } }).has('fire'));
  } finally { setHostMcp(); if (was !== undefined) process.env.HIERIES_BUNDLED_MCP = was; }
});

test('stored keys can be kept away from the programs the agent starts', async () => {
  const { commandEnv, hideFromCommands } = await import('../src/auth.js');
  assert.equal(commandEnv(), process.env, 'unchanged unless a host asks');
  process.env.HC_HIDDEN_KEY = 'secret';
  hideFromCommands(['HC_HIDDEN_KEY']);
  assert.equal(commandEnv().HC_HIDDEN_KEY, undefined);
  assert.equal(commandEnv().PATH ?? commandEnv().Path, process.env.PATH);
  delete process.env.HC_HIDDEN_KEY;
});
