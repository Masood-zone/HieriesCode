// "Delete my HieriesCode data": removes what HieriesCode recorded about the user's work. What they
// wrote themselves (settings, skills, commands, agents, MCP servers, memory) stays.
import fs from 'node:fs';
import path from 'node:path';
import { HOME } from './config.js';

/** Inside ~/.hierieschat: conversations, attached files, pictures and screenshots, saved plans, request counts. */
export const RECORDED = ['sessions', 'uploads', 'images', 'plans', 'rate'];

/** Deletes them for good. Returns the names that could not be removed (a file still in use). */
export function eraseRecorded() {
  const left = [];
  for (const name of RECORDED) {
    try { fs.rmSync(path.join(HOME, name), { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); } catch { left.push(name); }
  }
  return left;
}
