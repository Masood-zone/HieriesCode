import fs from 'node:fs';
import { httpClient } from './src/http.js';
import { dbPool } from './src/db.js';

const config = JSON.parse(fs.readFileSync(new URL('./config.json', import.meta.url), 'utf8'));
console.log(JSON.stringify({ http: httpClient(config), db: dbPool(config) }));
