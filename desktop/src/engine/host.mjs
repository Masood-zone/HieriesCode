// The engine process. Electron's main process starts this file in a utilityProcess; it hosts the
// same server `h-chat web` uses (src/server.js), so a long turn or a crash never freezes the window.
//
//   main → host   { type: 'start', engineDir, webDir, port, token, cwd, keys, online, mcp, note }
//                 { type: 'stop' } | { type: 'stop-turn', id } | { type: 'keys-saved', error? }
//   host → main   { type: 'ready', port } | { type: 'failed', message } | { type: 'log', text }
//                 { type: 'activity', sessions } | { type: 'recent', sessions }   (for the tray)
//                 { type: 'save-keys', keys }   (the main process encrypts them)
//                 { type: 'save-online', online }   (may messages go to online providers?)
//                 { type: 'erased' }   (the user deleted their data)
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const RECENT = 5;
const main = process.parentPort;
const post = (m) => main.postMessage(m);
let server = null;

/** The newest saved sessions over all projects: [{ id, title, cwd }]. */
function recentSessions({ listProjects, listSessions }) {
  return listProjects().slice(0, RECENT)
    .flatMap((p) => listSessions(p.cwd).slice(0, RECENT).map((s) => ({ id: s.id, title: s.title, cwd: p.cwd, updated: String(s.updated) })))
    .sort((a, b) => b.updated.localeCompare(a.updated)).slice(0, RECENT)
    .map(({ id, title, cwd }) => ({ id, title, cwd }));
}

let savedReply = null;
/** Send the keys to the main process and wait until they are stored. */
const storeKeys = (keys) => new Promise((resolve, reject) => {
  savedReply = (error) => { savedReply = null; if (error) reject(new Error(error)); else resolve(); };
  post({ type: 'save-keys', keys });
});

/**
 * Keys added in the app live in the vault; keys from `h-chat login` are still read from its file.
 * Removing a key removes it from both, so "Remove" in Settings means gone.
 */
function vault(keys, file, hide) {
  return {
    load: () => ({ ...file.load(), ...keys }),
    async save(name, key) {
      await storeKeys({ ...keys, [name]: key });
      keys[name] = key;
      hide([name]);
    },
    async remove(name) {
      const removed = new Set(file.remove(name));
      if (name in keys) {
        const { [name]: _gone, ...rest } = keys;
        await storeKeys(rest);
        delete keys[name];
        removed.add(name);
      }
      return [...removed];
    },
  };
}

async function start({ engineDir, webDir, port, token, cwd, keys = {}, online = false, mcp, note }) {
  const load = (file) => import(pathToFileURL(path.join(engineDir, 'src', file)).href);
  const { fileKeyStore, hideFromCommands } = await load('auth.js');
  const keyStore = vault(keys, fileKeyStore, hideFromCommands);
  // A real environment variable wins, as in the CLI. Stored keys stay out of the commands the agent runs.
  for (const [name, key] of Object.entries(keyStore.load())) {
    if (key && !process.env[name]) { process.env[name] = key; hideFromCommands([name]); }
  }
  const [{ startServer }, { setHostMcp }, saved] = await Promise.all([load('server.js'), load('mcp.js'), load('sessions.js')]);
  setHostMcp(mcp);
  const sendRecent = () => { try { post({ type: 'recent', sessions: recentSessions(saved) }); } catch (e) { post({ type: 'log', text: `recent sessions: ${e?.message ?? e}` }); } };
  let running = 0;
  const onActivity = (sessions) => {
    post({ type: 'activity', sessions });
    const now = sessions.filter((s) => s.running).length;
    if (now !== running) sendRecent(); // a reply started or ended: the order changed
    running = now;
  };
  const consent = { get: () => online, set: (yes) => { online = yes; post({ type: 'save-online', online }); } };
  const eraseData = () => { post({ type: 'erased' }); sendRecent(); };
  const opts = { consent, eraseData, cwd, token, distDir: webDir, listOwnFolder: false, updates: false, keyStore, appendSystemPrompt: note, onActivity, log: (text) => post({ type: 'log', text: String(text) }) };
  try { server = await startServer({ ...opts, port }); } catch (e) {
    if (e?.code !== 'EADDRINUSE' && e?.code !== 'EACCES') throw e;
    server = await startServer({ ...opts, port: 0 }); // the usual port is taken: use any free one
  }
  post({ type: 'ready', port: server.port });
  sendRecent();
}

main.on('message', ({ data }) => {
  if (data?.type === 'start') start(data).catch((e) => post({ type: 'failed', message: String(e?.message ?? e) }));
  if (data?.type === 'keys-saved') savedReply?.(data.error);
  if (data?.type === 'stop-turn') server?.stopTurn(data.id);
  if (data?.type === 'stop') Promise.resolve(server?.close()).finally(() => process.exit(0));
});
