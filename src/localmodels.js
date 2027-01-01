// Finds models running on this computer, for the desktop app's "Choose a model". Ollama and LM Studio
// each have their own list that says what a model can do; the agent needs one that can call tools.
import axios from 'axios';
import { staysLocal } from './online.js';

const TIMEOUT_MS = 2500;
const MAX_MODELS = 40;
const http = axios.create({ timeout: TIMEOUT_MS, proxy: false });

/** [{ id, tools: true | false | null (unknown), context: the most it supports, or null }] */
async function ollama(root) {
  const { data } = await http.get(`${root}/api/tags`);
  return Promise.all((data?.models ?? []).slice(0, MAX_MODELS).map(async ({ name }) => {
    try {
      const { data: d } = await http.post(`${root}/api/show`, { model: name });
      const context = Object.entries(d?.model_info ?? {}).find(([k]) => k.endsWith('.context_length'))?.[1];
      return { id: name, tools: Array.isArray(d?.capabilities) ? d.capabilities.includes('tools') : null, context: Number(context) || null };
    } catch { return { id: name, tools: null, context: null }; }
  }));
}

async function lmstudio(root) {
  const { data } = await http.get(`${root}/api/v0/models`);
  return (data?.data ?? []).filter((m) => m.type !== 'embeddings').slice(0, MAX_MODELS).map((m) => ({
    id: m.id,
    tools: Array.isArray(m.capabilities) ? m.capabilities.includes('tool_use') : null,
    context: Number(m.loaded_context_length ?? m.max_context_length) || null,
  }));
}

const LISTS = { ollama, lmstudio };

/** What runs here now: [{ id, name, running, models }], with models that can call tools first. */
export function findLocal(providers) {
  return Promise.all(Object.keys(LISTS).filter((id) => staysLocal(providers[id])).map(async (id) => {
    const p = providers[id];
    const row = { id, name: p.name.replace(/ \(local\)$/, '') };
    try {
      const models = (await LISTS[id](new URL(p.baseUrl).origin)).filter((m) => staysLocal(p, m.id));
      const rank = (m) => (m.tools ? 0 : m.tools === null ? 1 : 2);
      models.sort((a, b) => rank(a) - rank(b) || a.id.localeCompare(b.id));
      return { ...row, running: true, models: models.map((m) => ({ ...m, spec: `${id}:${m.id}` })) };
    } catch { return { ...row, running: false, models: [] }; }
  }));
}
