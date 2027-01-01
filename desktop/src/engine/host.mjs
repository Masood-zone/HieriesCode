// The engine process. Electron's main process starts this file in a utilityProcess; it hosts the
// same server `h-chat web` uses (src/server.js), so a long turn or a crash never freezes the window.
//
//   main → host   { type: 'start', engineDir, webDir, port, token, cwd }
//                 { type: 'stop' }
//   host → main   { type: 'ready', port } | { type: 'failed', message } | { type: 'log', text }
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const main = process.parentPort;
const post = (m) => main.postMessage(m);
let server = null;

async function start({ engineDir, webDir, port, token, cwd }) {
  const load = (file) => import(pathToFileURL(path.join(engineDir, 'src', file)).href);
  const { applyCredentials } = await load('auth.js');
  applyCredentials();
  const { startServer } = await load('server.js');
  const opts = { cwd, token, distDir: webDir, log: (text) => post({ type: 'log', text: String(text) }) };
  try { server = await startServer({ ...opts, port }); } catch (e) {
    if (e?.code !== 'EADDRINUSE' && e?.code !== 'EACCES') throw e;
    server = await startServer({ ...opts, port: 0 }); // the usual port is taken: use any free one
  }
  post({ type: 'ready', port: server.port });
}

main.on('message', ({ data }) => {
  if (data?.type === 'start') start(data).catch((e) => post({ type: 'failed', message: String(e?.message ?? e) }));
  if (data?.type === 'stop') Promise.resolve(server?.close()).finally(() => process.exit(0));
});
