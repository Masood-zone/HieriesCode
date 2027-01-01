// The engine process. Electron's main process starts this file in a utilityProcess; it hosts the
// same server `h-chat web` uses (src/server.js), so a long turn or a crash never freezes the window.
//
//   main → host   { type: 'start', engineDir, webDir, port, token, cwd }
//                 { type: 'stop' } | { type: 'stop-turn', id }
//   host → main   { type: 'ready', port } | { type: 'failed', message } | { type: 'log', text }
//                 { type: 'activity', sessions } | { type: 'recent', sessions }   (for the tray)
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

async function start({ engineDir, webDir, port, token, cwd }) {
  const load = (file) => import(pathToFileURL(path.join(engineDir, 'src', file)).href);
  const { applyCredentials } = await load('auth.js');
  applyCredentials();
  const [{ startServer }, saved] = await Promise.all([load('server.js'), load('sessions.js')]);
  const sendRecent = () => { try { post({ type: 'recent', sessions: recentSessions(saved) }); } catch (e) { post({ type: 'log', text: `recent sessions: ${e?.message ?? e}` }); } };
  let running = 0;
  const onActivity = (sessions) => {
    post({ type: 'activity', sessions });
    const now = sessions.filter((s) => s.running).length;
    if (now !== running) sendRecent(); // a reply started or ended: the order changed
    running = now;
  };
  const opts = { cwd, token, distDir: webDir, listOwnFolder: false, onActivity, log: (text) => post({ type: 'log', text: String(text) }) };
  try { server = await startServer({ ...opts, port }); } catch (e) {
    if (e?.code !== 'EADDRINUSE' && e?.code !== 'EACCES') throw e;
    server = await startServer({ ...opts, port: 0 }); // the usual port is taken: use any free one
  }
  post({ type: 'ready', port: server.port });
  sendRecent();
}

main.on('message', ({ data }) => {
  if (data?.type === 'start') start(data).catch((e) => post({ type: 'failed', message: String(e?.message ?? e) }));
  if (data?.type === 'stop-turn') server?.stopTurn(data.id);
  if (data?.type === 'stop') Promise.resolve(server?.close()).finally(() => process.exit(0));
});
