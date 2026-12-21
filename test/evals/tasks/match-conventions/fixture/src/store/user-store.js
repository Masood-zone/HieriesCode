import fs from 'node:fs';

const FILE = new URL('../../data/users.json', import.meta.url);

export const userStore = {
  load() { return JSON.parse(fs.readFileSync(FILE, 'utf8')); },
  save(users) { fs.writeFileSync(FILE, JSON.stringify(users, null, 2) + '\n'); },
};
