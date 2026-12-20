// A fake install: a bare "remote", a clone that acts as the install folder, and a way to publish a new version.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execSync } from 'node:child_process';

const sh = (cmd, cwd) => execSync(cmd, { cwd, stdio: 'pipe', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).toString();

export function fakeRepo(version = '1.0.0') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hchat-upd-'));
  const origin = path.join(root, 'origin.git'), work = path.join(root, 'work'), install = path.join(root, 'install');
  sh(`git init -q --bare -b main "${origin}"`);
  fs.mkdirSync(work);
  sh('git init -q -b main', work);
  fs.writeFileSync(path.join(work, 'package.json'), JSON.stringify({ name: 'fake-hchat', version }));
  sh('git add -A && git commit -qm init', work);
  sh(`git remote add origin "${origin}" && git push -q origin main`, work);
  sh(`git clone -q "${origin}" "${install}"`, root);
  const publish = (v) => {
    fs.writeFileSync(path.join(work, 'package.json'), JSON.stringify({ name: 'fake-hchat', version: v }));
    sh(`git add -A && git commit -qm v${v} && git push -q origin main`, work);
  };
  return { root, install, publish, sh };
}
