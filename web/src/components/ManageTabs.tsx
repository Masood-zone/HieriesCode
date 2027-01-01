// Settings tabs for Commands, MCP servers and Hooks: list everything HieriesCode has loaded (from
// your folders and from .claude ones) and create, edit and delete the ones in "your" and "project"
// scope. Same pattern as the Skills tab: an inline form above the list, and a confirm before delete.
import { useEffect, useState, type ReactNode } from 'react';
import { Loader2, Pencil, Plus, Terminal, Trash2, X } from 'lucide-react';
import { api, type CommandRow, type HookRow, type ManageScope, type McpRow } from '../api';
import { desktop } from '../platform';

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const scopeLabel = (s: string) => (s === 'user' ? 'yours' : s);
const inputCls = 'mt-1 w-full rounded-control border border-border bg-surface px-3 py-2 text-[14px] outline-none focus:border-gold';

function Header({ title, onNew, newLabel, children }: { title: string; onNew: () => void; newLabel: string; children: ReactNode }) {
  return (
    <>
      <div className="mb-1 flex items-center">
        <h2 className="font-display text-[18px] font-semibold">{title}</h2>
        <button type="button" onClick={onNew} className="ml-auto inline-flex items-center gap-1.5 rounded-control border border-border bg-surface px-3 py-1.5 text-[13px] font-medium hover:border-gold">
          <Plus size={14} />{newLabel}
        </button>
      </div>
      <p className="mb-3 text-[14px] text-muted">{children}</p>
    </>
  );
}

function ScopePicker({ value, onChange, files }: { value: ManageScope; onChange: (s: ManageScope) => void; files: Record<ManageScope, string> }) {
  return (
    <fieldset className="mt-4">
      <legend className="text-[13px] font-medium">Where to save it</legend>
      <div className="mt-1 space-y-1">
        {(['user', 'project'] as const).map((s) => (
          <label key={s} className="flex cursor-pointer items-start gap-2 text-[13px]">
            <input type="radio" name="scope" checked={value === s} onChange={() => onChange(s)} className="mt-1 accent-gold" />
            <span><span className="font-medium">{s === 'user' ? 'For me, in every project' : 'This project only'}</span>
              <span className="ml-1 font-mono text-[12px] text-faint">{files[s]}</span>{s === 'project' && <span className="text-faint"> (share it by committing it)</span>}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function FormActions({ busy, err, onCancel }: { busy: boolean; err: string | null; onCancel: () => void }) {
  return (
    <>
      {err && <p role="alert" className="mt-2 text-[13px] text-danger">{err}</p>}
      <div className="mt-3 flex items-center gap-3">
        <span className="ml-auto" />
        <button type="button" onClick={onCancel} className="px-3 py-2 text-[14px]">Cancel</button>
        <button type="submit" disabled={busy} className="inline-flex items-center gap-2 rounded-control bg-primary px-4 py-2 text-[14px] font-medium text-on-primary disabled:opacity-40">
          {busy && <Loader2 size={14} className="animate-spin" />}{busy ? 'Saving…' : 'Save'}
        </button>
      </div>
    </>
  );
}

/** Edit / Delete buttons with an inline "are you sure" row, shared by the three lists. */
function RowActions({ what, detail, canEdit = true, canDelete, onEdit, onDelete }: { what: string; detail: string; canEdit?: boolean; canDelete: boolean; onEdit: () => void; onDelete: () => Promise<void> }) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const remove = async () => {
    setBusy(true); setErr(null);
    try { await onDelete(); } catch (e) { setErr(errText(e)); setConfirming(false); } finally { setBusy(false); }
  };
  return (
    <>
      {(canEdit || canDelete) && (
        <span className="flex shrink-0 items-center gap-3 text-[13px]">
          {canEdit && <button type="button" onClick={onEdit} className="inline-flex items-center gap-1 font-medium hover:underline"><Pencil size={12} />Edit</button>}
          {canDelete && <button type="button" disabled={busy} onClick={() => setConfirming(true)} className="inline-flex items-center gap-1 font-medium text-danger hover:underline disabled:opacity-40"><Trash2 size={12} />Delete</button>}
        </span>
      )}
      {(confirming || err) && (
        <div className="basis-full">
          {err && <p role="alert" className="mt-1 text-[13px] text-danger">{err}</p>}
          {confirming && (
            <div role="alertdialog" aria-label={`Delete ${what}`} className="mt-2 rounded-card border border-border bg-sidebar p-2.5">
              <p className="text-[13px]">Delete “{what}”? {detail}</p>
              <div className="mt-2 flex justify-end gap-1.5">
                <button type="button" disabled={busy} onClick={() => setConfirming(false)} className="inline-flex items-center gap-1 rounded-control border border-border bg-surface px-2.5 py-1 text-[13px] hover:border-gold"><X size={12} />Cancel</button>
                <button type="button" disabled={busy} onClick={() => void remove()} className="inline-flex items-center gap-1 rounded-control bg-danger px-2.5 py-1 text-[13px] font-medium text-white disabled:opacity-40"><Trash2 size={12} />Delete</button>
              </div>
            </div>
          )}
        </div>
      )}
    </>
  );
}

function Empty({ children }: { children: ReactNode }) {
  return <p className="rounded-card border border-dashed border-border px-5 py-6 text-center text-[14px] text-muted">{children}</p>;
}

// ── Commands ───────────────────────────────────────────────────────────────
export function CommandsTab({ sessionId }: { sessionId: string | null }) {
  const sid = sessionId ?? undefined;
  const [rows, setRows] = useState<CommandRow[] | null>(null);
  const [editing, setEditing] = useState<{ name: string } | 'new' | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = () => { api.customCommands(sid).then((r) => { setRows(r.commands); setErr(null); }).catch((e) => { setRows([]); setErr(errText(e)); }); };
  useEffect(load, [sessionId]);
  return (
    <section>
      <Header title="Commands" newLabel="New command" onNew={() => setEditing('new')}>
        Reusable prompts you run by typing <span className="font-mono">/name</span>. Use <span className="font-mono">$ARGUMENTS</span> for what you type after it.
        A name like <span className="font-mono">git:commit</span> keeps it in a folder. Commands in your <span className="font-mono">.claude</span> folders show here too, read-only.
      </Header>
      {err && <p role="alert" className="mb-3 text-[13px] text-danger">{err}</p>}
      {editing && <CommandEditor key={editing === 'new' ? 'new' : editing.name} name={editing === 'new' ? null : editing.name} sid={sid} onDone={() => { setEditing(null); load(); }} />}
      {rows === null ? <p className="text-muted">Loading…</p> : rows.length === 0 ? <Empty>No custom commands yet. Create one to save a prompt you use often.</Empty> : (
        <ul className="divide-y divide-border overflow-hidden rounded-card border border-border bg-surface">
          {rows.map((c) => (
            <li key={`${c.scope}:${c.name}`} className="flex flex-wrap items-start gap-3 px-5 py-3.5">
              <Terminal size={16} className="mt-1 shrink-0 text-gold-text" />
              <div className="min-w-0 flex-1">
                <p className="font-mono text-[14px] font-medium">/{c.name}</p>
                <p className="line-clamp-2 text-[13px] text-muted">{c.description}</p>
              </div>
              <RowActions what={`/${c.name}`} detail="Its file is removed." canDelete={c.editable} canEdit={c.editable} onEdit={() => setEditing({ name: c.name })}
                onDelete={async () => { await api.deleteCommand(c.name, sid); load(); }} />
              <span className="shrink-0 text-[12px] text-faint" title={c.file}>{scopeLabel(c.scope)}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function CommandEditor({ name, sid, onDone }: { name: string | null; sid?: string; onDone: () => void }) {
  const [newName, setNewName] = useState('');
  const [desc, setDesc] = useState('');
  const [body, setBody] = useState('');
  const [scope, setScope] = useState<ManageScope>('user');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const files = { user: '~/.hierieschat/commands', project: '.hierieschat/commands' };
  useEffect(() => {
    if (name) api.customCommand(name, sid).then((r) => { setDesc(r.command.description); setBody(r.command.body); }).catch((e) => setErr(errText(e)));
  }, [name]);
  const save = async () => {
    setBusy(true); setErr(null);
    try {
      if (name) await api.updateCommand(name, { description: desc.trim(), body }, sid);
      else await api.createCommand({ name: newName.trim(), description: desc.trim(), body, scope }, sid);
      onDone();
    } catch (e) { setErr(errText(e)); setBusy(false); }
  };
  return (
    <form className="mb-4 rounded-card border border-border bg-surface p-5" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <h3 className="mb-3 font-display text-[15px] font-semibold">{name ? `Edit /${name}` : 'New command'}</h3>
      <label htmlFor="cmd-name" className="block text-[13px] font-medium">Name</label>
      <input id="cmd-name" required autoFocus={!name} disabled={!!name} value={name ?? newName} onChange={(e) => setNewName(e.target.value)} placeholder="e.g. review or git:commit"
        className={`${inputCls} font-mono ${name ? 'bg-sidebar text-muted' : ''}`} />
      <label htmlFor="cmd-desc" className="mt-4 block text-[13px] font-medium">Description</label>
      <input id="cmd-desc" value={desc} onChange={(e) => setDesc(e.target.value)} placeholder="Shown in the / list" className={inputCls} />
      <label htmlFor="cmd-body" className="mt-4 block text-[13px] font-medium">Prompt</label>
      <textarea id="cmd-body" required rows={10} value={body} onChange={(e) => setBody(e.target.value)} placeholder={'Review $ARGUMENTS for bugs and missing tests.'}
        className={`${inputCls} font-mono text-[13px]`} />
      {!name && <ScopePicker value={scope} onChange={setScope} files={files} />}
      <FormActions busy={busy} err={err} onCancel={onDone} />
    </form>
  );
}

// ── MCP servers ────────────────────────────────────────────────────────────
const envToText = (env: Record<string, string>) => Object.entries(env).map(([k, v]) => `${k}=${v}`).join('\n');
function textToEnv(text: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const t = line.trim();
    if (!t) continue;
    const i = t.indexOf('=');
    if (i < 1) throw new Error(`"${t}" should look like NAME=value.`);
    env[t.slice(0, i).trim()] = t.slice(i + 1).trim();
  }
  return env;
}
/** Split a command line into arguments, keeping "quoted words" together. */
function splitArgs(text: string): string[] {
  return [...text.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3]);
}
const joinArgs = (args: string[]) => args.map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(' ');

export function McpTab({ sessionId }: { sessionId: string | null }) {
  const sid = sessionId ?? undefined;
  const [data, setData] = useState<{ servers: McpRow[]; files: Record<ManageScope, string> } | null>(null);
  const [editing, setEditing] = useState<McpRow | 'new' | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = () => { api.mcpServers(sid).then((r) => { setData(r); setErr(null); }).catch((e) => setErr(errText(e))); };
  useEffect(load, [sessionId]);
  return (
    <section>
      <Header title="MCP servers" newLabel="Add server" onNew={() => setEditing('new')}>
        MCP servers give HieriesCode extra tools (a database, a browser, an issue tracker). Each runs as a program on this computer and starts the first time a conversation needs it.
        Changes apply to the next message. {desktop
          ? 'The built-in fire server runs small programs for exact calculations; they can’t reach your files or the network. The other built-in servers download a package from npm when they start, so they stay off until you turn them on.'
          : 'The built-in filesystem server lets it read and write the project folder; turn it off if you don’t want it.'}
      </Header>
      {err && <p role="alert" className="mb-3 text-[13px] text-danger">{err}</p>}
      {data && editing && <McpEditor key={editing === 'new' ? 'new' : `${editing.scope}:${editing.name}`} row={editing === 'new' ? null : editing} files={data.files} sid={sid} onDone={() => { setEditing(null); load(); }} />}
      {!data ? (!err && <p className="text-muted">Loading…</p>) : data.servers.length === 0 ? <Empty>No MCP servers yet. Add one, for example <span className="font-mono">npx -y @modelcontextprotocol/server-filesystem .</span></Empty> : (
        <ul className="divide-y divide-border overflow-hidden rounded-card border border-border bg-surface">
          {data.servers.map((s) => (
            <li key={`${s.scope}:${s.name}`} className={`flex flex-wrap items-start gap-3 px-5 py-3.5 ${s.overridden || s.disabled ? 'opacity-60' : ''}`}>
              <div className="min-w-0 flex-1">
                <p className="flex items-center gap-2 font-mono text-[14px] font-medium">{s.name}
                  {s.status && (
                    <span className={`rounded-full px-2 py-0.5 font-sans text-[11px] font-normal ${s.status.state === 'ready' ? 'bg-success-tint text-success' : s.status.state === 'failed' ? 'bg-danger-tint text-danger' : 'bg-sidebar text-muted'}`}
                      title={s.status.error ?? undefined}>{s.status.state === 'ready' ? `${s.status.tools} tools` : s.status.state}</span>
                  )}
                  {s.overridden && <span className="rounded-full bg-sidebar px-2 py-0.5 font-sans text-[11px] font-normal text-muted">replaced by the project’s</span>}
                </p>
                <p className="truncate font-mono text-[12px] text-muted">{s.command} {joinArgs(s.args)}</p>
                {Object.keys(s.env).length > 0 && <p className="font-mono text-[12px] text-faint">env: {Object.keys(s.env).join(', ')}</p>}
              </div>
              {s.scope === 'bundled'
                ? <button type="button" role="switch" aria-checked={!s.disabled} aria-label={`${s.name} server`} onClick={() => { api.setBundledMcp(s.name, !!s.disabled, sid).then(load).catch((e) => setErr(errText(e))); }}
                    className={`rounded-control border border-border px-3 py-1 text-[13px] font-medium ${s.disabled ? 'bg-sidebar text-muted' : 'bg-success-tint text-success'}`}>{s.disabled ? 'Off' : 'On'}</button>
                : <RowActions what={s.name} detail={`It is removed from ${s.file}.`} canDelete onEdit={() => setEditing(s)} onDelete={async () => { await api.deleteMcp(s.name, s.scope as ManageScope, sid); load(); }} />}
              <span className="shrink-0 text-[12px] text-faint" title={s.scope === 'bundled' ? 'Ships with HieriesCode. Make a server with the same name to change it.' : s.file}>{scopeLabel(s.scope)}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function McpEditor({ row, files, sid, onDone }: { row: McpRow | null; files: Record<ManageScope, string>; sid?: string; onDone: () => void }) {
  const [name, setName] = useState(row?.name ?? '');
  const [command, setCommand] = useState(row?.command ?? '');
  const [args, setArgs] = useState(row ? joinArgs(row.args) : '');
  const [env, setEnv] = useState(row ? envToText(row.env) : '');
  const [scope, setScope] = useState<ManageScope>(row && row.scope !== 'bundled' ? row.scope : 'user');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const save = async () => {
    setBusy(true); setErr(null);
    try {
      const cfg = { scope, command: command.trim(), args: splitArgs(args), env: textToEnv(env) };
      if (row) await api.updateMcp(row.name, cfg, sid); else await api.createMcp({ name: name.trim(), ...cfg }, sid);
      onDone();
    } catch (e) { setErr(errText(e)); setBusy(false); }
  };
  return (
    <form className="mb-4 rounded-card border border-border bg-surface p-5" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <h3 className="mb-3 font-display text-[15px] font-semibold">{row ? `Edit ${row.name}` : 'Add an MCP server'}</h3>
      <label htmlFor="mcp-name" className="block text-[13px] font-medium">Name</label>
      <input id="mcp-name" required autoFocus={!row} disabled={!!row} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. filesystem" className={`${inputCls} font-mono ${row ? 'bg-sidebar text-muted' : ''}`} />
      <p className="mt-1 text-[12px] text-faint">Letters, numbers and underscores. The model sees its tools as <span className="font-mono">mcp__{name || 'name'}__tool</span>.</p>
      <label htmlFor="mcp-cmd" className="mt-4 block text-[13px] font-medium">Command</label>
      <input id="mcp-cmd" required value={command} onChange={(e) => setCommand(e.target.value)} placeholder="npx" className={`${inputCls} font-mono`} />
      <label htmlFor="mcp-args" className="mt-4 block text-[13px] font-medium">Arguments</label>
      <input id="mcp-args" value={args} onChange={(e) => setArgs(e.target.value)} placeholder="-y @modelcontextprotocol/server-filesystem ." className={`${inputCls} font-mono`} />
      <p className="mt-1 text-[12px] text-faint">Separated by spaces. Put “quotes” around one that contains a space.</p>
      <label htmlFor="mcp-env" className="mt-4 block text-[13px] font-medium">Environment variables</label>
      <textarea id="mcp-env" rows={3} value={env} onChange={(e) => setEnv(e.target.value)} placeholder={'API_TOKEN=…'} className={`${inputCls} font-mono text-[13px]`} spellCheck={false} />
      <p className="mt-1 text-[12px] text-faint">One NAME=value per line. {row ? 'Saved values are hidden; leave a hidden one as it is to keep it.' : 'Saved on this computer in the file below.'}</p>
      {row ? <p className="mt-4 text-[12px] text-faint">Saved in <span className="font-mono">{row.file}</span></p> : <ScopePicker value={scope} onChange={setScope} files={files} />}
      <FormActions busy={busy} err={err} onCancel={onDone} />
    </form>
  );
}

// ── Hooks ──────────────────────────────────────────────────────────────────
const EVENT_NOTE: Record<string, string> = {
  SessionStart: 'when a conversation starts; its output is added to the context',
  UserPromptSubmit: 'when you send a message; its output is added to the context',
  PreToolUse: 'before a tool runs; exit code 2 blocks it',
  PostToolUse: 'after a tool ran',
  Stop: 'when HieriesCode finishes replying',
};

export function HooksTab({ sessionId }: { sessionId: string | null }) {
  const sid = sessionId ?? undefined;
  const [data, setData] = useState<{ hooks: HookRow[]; events: string[]; files: Record<ManageScope, string> } | null>(null);
  const [editing, setEditing] = useState<HookRow | 'new' | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = () => { api.hooks(sid).then((r) => { setData(r); setErr(null); }).catch((e) => setErr(errText(e))); };
  useEffect(load, [sessionId]);
  return (
    <section>
      <Header title="Hooks" newLabel="New hook" onNew={() => setEditing('new')}>
        Shell commands that run automatically at points in a conversation, for example to format a file after it is written or to block a risky command.
        Each gets the event as JSON on its input; exit code 2 blocks the action.
      </Header>
      {err && <p role="alert" className="mb-3 text-[13px] text-danger">{err}</p>}
      {data && editing && <HookEditor key={editing === 'new' ? 'new' : editing.id} row={editing === 'new' ? null : editing} events={data.events} files={data.files} sid={sid} onDone={() => { setEditing(null); load(); }} />}
      {!data ? (!err && <p className="text-muted">Loading…</p>) : data.hooks.length === 0 ? <Empty>No hooks yet.</Empty> : (
        <ul className="divide-y divide-border overflow-hidden rounded-card border border-border bg-surface">
          {data.hooks.map((h) => (
            <li key={h.id} className="flex flex-wrap items-start gap-3 px-5 py-3.5">
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-2 text-[14px] font-medium">{h.event}
                  {h.matcher && <span className="rounded-[6px] border border-border px-1.5 font-mono text-[11px] font-normal text-muted" title="Only for tools matching this">{h.matcher}</span>}
                  {h.timeout && <span className="text-[12px] font-normal text-faint">{h.timeout}s limit</span>}
                  {!h.known && <span className="text-[12px] font-normal text-danger">unknown event, never runs</span>}
                </p>
                <p className="whitespace-pre-wrap break-all font-mono text-[12px] text-muted">{h.command || '(no command)'}</p>
              </div>
              <RowActions what={`${h.event} hook`} detail={`It is removed from ${h.file}.`} canEdit={h.editable} canDelete={h.deletable} onEdit={() => setEditing(h)}
                onDelete={async () => { await api.deleteHook(h.id, sid); load(); }} />
              <span className="shrink-0 text-[12px] text-faint" title={h.file}>{scopeLabel(h.scope)}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function HookEditor({ row, events, files, sid, onDone }: { row: HookRow | null; events: string[]; files: Record<ManageScope, string>; sid?: string; onDone: () => void }) {
  const [event, setEvent] = useState(row?.event ?? 'PostToolUse');
  const [matcher, setMatcher] = useState(row?.matcher ?? '');
  const [command, setCommand] = useState(row?.command ?? '');
  const [timeout, setTimeoutS] = useState(row?.timeout ? String(row.timeout) : '');
  const [scope, setScope] = useState<ManageScope>('user');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const toolEvent = event === 'PreToolUse' || event === 'PostToolUse';
  const save = async () => {
    setBusy(true); setErr(null);
    try {
      const t = timeout.trim() ? Number(timeout) : null;
      if (row) await api.updateHook(row.id, { matcher: toolEvent ? matcher : '', command, timeout: t }, sid);
      else await api.createHook({ event, matcher: toolEvent ? matcher : '', command, timeout: t, scope }, sid);
      onDone();
    } catch (e) { setErr(errText(e)); setBusy(false); }
  };
  return (
    <form className="mb-4 rounded-card border border-border bg-surface p-5" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <h3 className="mb-3 font-display text-[15px] font-semibold">{row ? `Edit ${row.event} hook` : 'New hook'}</h3>
      <label htmlFor="hook-event" className="block text-[13px] font-medium">Runs</label>
      <select id="hook-event" value={event} disabled={!!row} onChange={(e) => setEvent(e.target.value)} className={`${inputCls} ${row ? 'bg-sidebar text-muted' : ''}`}>
        {events.map((e) => <option key={e} value={e}>{e}: {EVENT_NOTE[e] ?? ''}</option>)}
      </select>
      {toolEvent && (
        <>
          <label htmlFor="hook-matcher" className="mt-4 block text-[13px] font-medium">Only for tools <span className="font-normal text-faint">(optional)</span></label>
          <input id="hook-matcher" value={matcher} onChange={(e) => setMatcher(e.target.value)} placeholder="write_file|edit_file" className={`${inputCls} font-mono`} />
          <p className="mt-1 text-[12px] text-faint">Tool names separated by <span className="font-mono">|</span>. Leave empty for every tool.</p>
        </>
      )}
      <label htmlFor="hook-cmd" className="mt-4 block text-[13px] font-medium">Command</label>
      <input id="hook-cmd" required value={command} onChange={(e) => setCommand(e.target.value)} placeholder="npx prettier --write ." className={`${inputCls} font-mono`} />
      <label htmlFor="hook-timeout" className="mt-4 block text-[13px] font-medium">Time limit in seconds <span className="font-normal text-faint">(optional, 60 if empty)</span></label>
      <input id="hook-timeout" type="number" min={1} max={3600} value={timeout} onChange={(e) => setTimeoutS(e.target.value)} className={`${inputCls} w-32`} />
      {row ? <p className="mt-4 text-[12px] text-faint">Saved in <span className="font-mono">{row.file}</span></p> : <ScopePicker value={scope} onChange={setScope} files={files} />}
      <FormActions busy={busy} err={err} onCancel={onDone} />
    </form>
  );
}
