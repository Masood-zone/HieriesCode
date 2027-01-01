// Settings (09): Models & providers (default and fallback model, provider keys, web search keys),
// Permissions & thinking, Skills. Keys are pasted once, checked by the server with the provider and
// saved in ~/.hierieschat/config.json; the page only ever sees the masked form.
import { useEffect, useRef, useState } from 'react';
import { ExternalLink, Eye, EyeOff, Keyboard, Loader2, Lock, Monitor, Moon, Pencil, Plus, Sparkles, Sun, Trash2, X } from 'lucide-react';
import { desktop, type DesktopPrefs } from '../platform';
import { notificationsSupported, notifyEnabled, setNotify } from '../attention';
import { getTheme, onThemeChange, setTheme, type Theme } from '../theme';
import { api, ApiError, type ModelGroup, type ProviderInfo, type SkillInfo, type UserSettings } from '../api';
import { modelLabel } from './ModelPicker';
import { CYCLE, ModeSlider } from './ModePill';
import { RankIcon } from './Agents';
import { BUILD_VERSION } from '../changelog';
import { CommandsTab, HooksTab, McpTab } from './ManageTabs';

type Tab = 'general' | 'models' | 'permissions' | 'agents' | 'skills' | 'commands' | 'mcp' | 'hooks' | 'appearance';
const TABS: { id: Tab; label: string }[] = [
  ...(desktop ? [{ id: 'general', label: 'General' } as const] : []),
  { id: 'models', label: 'Models & providers' }, { id: 'permissions', label: 'Permissions & thinking' }, { id: 'agents', label: 'Cavalry & Infantry' }, { id: 'skills', label: 'Skills' }, { id: 'commands', label: 'Commands' }, { id: 'mcp', label: 'MCP servers' }, { id: 'hooks', label: 'Hooks' }, { id: 'appearance', label: 'Appearance' },
];

export function SettingsPage({ sessionId, onKeysChanged, onShortcuts, onChangelog }: { sessionId: string | null; onKeysChanged: () => void; onShortcuts?: () => void; onChangelog?: () => void }) {
  const [tab, setTab] = useState<Tab>('models');
  const [settings, setSettings] = useState<UserSettings | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.settings().then(setSettings).catch((e) => setErr(String(e?.message ?? e))); }, []);
  const save = async (patch: Partial<Omit<UserSettings, 'file'>>) => {
    setErr(null);
    try { setSettings(await api.saveSettings(patch)); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
  };
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto max-w-[1040px] px-10 py-10">
        <h1 className="font-display text-[30px] font-semibold tracking-tight">Settings</h1>
        <p className="mt-1 text-[15px] text-muted">Your defaults, provider keys, skills, commands, MCP servers and hooks. {desktop ? 'Except for keys and the General page, h-chat in the terminal uses them too.' : 'They apply to HieriesCode and to h-chat in the terminal.'}</p>
        <div className="mt-8 flex gap-10">
          <nav aria-label="Settings sections" className="w-[220px] shrink-0">
            <ul className="space-y-1">
              {TABS.map((t) => (
                <li key={t.id}>
                  <button type="button" aria-current={tab === t.id ? 'page' : undefined} onClick={() => setTab(t.id)}
                    className={`w-full rounded-control px-4 py-2.5 text-left text-[15px] ${tab === t.id ? 'bg-gold-tint font-medium' : 'text-muted hover:bg-sidebar hover:text-text'}`}>{t.label}</button>
                </li>
              ))}
            </ul>
            {onShortcuts && (
              <button type="button" onClick={onShortcuts} className="mt-4 flex w-full items-center gap-2 border-t border-border px-4 pt-4 text-left text-[14px] text-muted hover:text-text">
                <Keyboard size={15} />Keyboard shortcuts<kbd className="ml-auto rounded border border-border bg-surface px-1.5 font-mono text-[12px]">?</kbd>
              </button>
            )}
            {onChangelog && (
              <button type="button" onClick={onChangelog} className="mt-2 flex w-full items-center gap-2 px-4 text-left text-[14px] text-muted hover:text-text">
                <Sparkles size={15} />What’s new{BUILD_VERSION && <span className="ml-auto font-mono text-[12px] text-faint">v{BUILD_VERSION}</span>}
              </button>
            )}
          </nav>
          <div className="min-w-0 flex-1">
            {err && <p role="alert" className="mb-4 rounded-card bg-danger-tint px-4 py-3 text-[14px] text-danger">{err}</p>}
            {tab === 'general' && <GeneralTab />}
            {tab === 'models' && <ModelsTab sessionId={sessionId} settings={settings} save={save} onKeysChanged={onKeysChanged} />}
            {tab === 'permissions' && settings && <PermissionsTab settings={settings} save={save} />}
            {tab === 'agents' && <AgentsTab sessionId={sessionId} />}
            {tab === 'skills' && <SkillsTab sessionId={sessionId} />}
            {tab === 'commands' && <CommandsTab sessionId={sessionId} />}
            {tab === 'mcp' && <McpTab sessionId={sessionId} />}
            {tab === 'hooks' && <HooksTab sessionId={sessionId} />}
            {tab === 'appearance' && <AppearanceTab />}
            {settings && <p className="mt-8 text-[12px] text-faint">Saved in <span className="font-mono">{settings.file}</span></p>}
          </div>
        </div>
      </div>
    </div>
  );
}

function ModelsTab({ sessionId, settings, save, onKeysChanged }: { sessionId: string | null; settings: UserSettings | null; save: (p: Partial<UserSettings>) => Promise<void>; onKeysChanged: () => void }) {
  const [providers, setProviders] = useState<ProviderInfo[]>([]);
  const [groups, setGroups] = useState<ModelGroup[]>([]);
  const load = () => {
    api.providers().then((r) => setProviders(r.providers)).catch(() => {});
    if (sessionId) api.models(sessionId).then((r) => setGroups(r.groups)).catch(() => {});
  };
  useEffect(load, [sessionId]);
  const changed = () => { load(); onKeysChanged(); };
  const options = groups.flatMap((g) => g.models.map((m) => ({ spec: m.spec, label: `${modelLabel(m.id)} · ${g.name}` })));
  const withCurrent = (spec: string | null) => (spec && !options.some((o) => o.spec === spec) ? [{ spec, label: spec }, ...options] : options);
  return (
    <div className="space-y-10">
      <section>
        <h2 className="mb-3 font-display text-[18px] font-semibold">Default model</h2>
        <Select label="Default model" value={settings?.model ?? ''} onChange={(v) => save({ model: v })}
          options={[...(settings?.model ? [] : [{ spec: '', label: 'Provider default' }]), ...withCurrent(settings?.model ?? null)]} />
        <p className="mt-5 mb-2 text-[14px] text-muted">Fallback model, used when the main model is busy or down</p>
        <Select label="Fallback model" value={settings?.fallbackModel ?? ''} onChange={(v) => save({ fallbackModel: v || null })}
          options={[{ spec: '', label: 'None' }, ...withCurrent(settings?.fallbackModel ?? null)]} />
        <p className="mt-2 text-[12px] text-faint">Only models of providers with a key are listed.</p>
      </section>
      <section>
        <h2 className="mb-3 font-display text-[18px] font-semibold">Providers</h2>
        <ul className="divide-y divide-border overflow-hidden rounded-card border border-border bg-surface">
          {providers.filter((p) => !p.search).map((p) => <ProviderRow key={p.id} p={p} onChanged={changed} />)}
        </ul>
        <p className="mt-3 flex gap-2 text-[13px] text-muted"><Lock size={14} className="mt-0.5 shrink-0" /><span>Keys are checked with the provider, then {desktop ? 'encrypted with your Windows account and kept on this computer' : <>saved on this computer in <span className="font-mono">~/.hierieschat/config.json</span></>}. They are never shown again and only ever sent to that provider.</span></p>
      </section>
      <section>
        <h2 className="mb-3 font-display text-[18px] font-semibold">Web search</h2>
        <ul className="divide-y divide-border overflow-hidden rounded-card border border-border bg-surface">
          {providers.filter((p) => p.search).map((p) => <ProviderRow key={p.id} p={p} onChanged={changed} />)}
        </ul>
        <p className="mt-3 text-[13px] text-muted">Without a key HieriesCode uses DuckDuckGo, which often refuses requests.</p>
      </section>
    </div>
  );
}

function Select({ label, value, onChange, options }: { label: string; value: string; onChange: (v: string) => void; options: { spec: string; label: string }[] }) {
  return (
    <label className="block">
      <span className="sr-only">{label}</span>
      <select value={value} onChange={(e) => onChange(e.target.value)}
        className="w-full appearance-none rounded-card border border-border bg-surface bg-[length:16px] bg-[right_16px_center] bg-no-repeat px-4 py-3 text-[15px] outline-none focus:border-gold"
        style={{ backgroundImage: "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%235B6478' stroke-width='2'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E\")" }}>
        {options.map((o) => <option key={o.spec} value={o.spec}>{o.label}</option>)}
      </select>
    </label>
  );
}

function ProviderRow({ p, onChanged }: { p: ProviderInfo; onChanged: () => void }) {
  const [editing, setEditing] = useState(false);
  const [key, setKey] = useState('');
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { if (editing) input.current?.focus(); }, [editing]);
  const status = p.local ? 'No key needed' : p.hasKey ? 'Connected' : 'Not connected';
  const save = async () => {
    const k = key.trim();
    if (!k) return;
    setBusy(true); setErr(null);
    try { await api.putKey(p.id, k); setEditing(false); onChanged(); }
    catch (e) { setErr(e instanceof ApiError ? e.message : String(e)); }
    finally { setKey(''); setBusy(false); } // never keep the key after the request
  };
  const remove = async () => {
    setBusy(true); setErr(null);
    try { await api.deleteKey(p.id); onChanged(); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  };
  return (
    <li className={`px-5 py-4 ${editing ? 'bg-bg' : ''}`}>
      <div className="flex flex-wrap items-center gap-3">
        <span className="text-[15px] font-medium">{p.name}</span>
        <span className={`rounded-full px-2.5 py-0.5 text-[12px] ${p.hasKey && !p.local ? 'bg-success-tint text-success' : 'bg-sidebar text-muted'}`}>{status}</span>
        <span className="ml-auto flex items-center gap-4 text-[13px]">
          {p.maskedKey && <span className="font-mono text-muted">{p.maskedKey}</span>}
          {p.needsKey && !editing && (p.hasKey
            ? <>
                <button type="button" onClick={() => setEditing(true)} className="font-medium hover:underline">Replace</button>
                {p.saved
                  ? <button type="button" disabled={busy} onClick={remove} className="font-medium text-danger hover:underline disabled:opacity-40">Remove</button>
                  : <span className="text-faint" title="This key comes from an environment variable">from environment</span>}
              </>
            : <button type="button" onClick={() => setEditing(true)} className="rounded-control border border-border bg-surface px-3 py-1.5 font-medium hover:border-gold">Add key</button>)}
        </span>
      </div>
      {p.id.startsWith('nvidia-') && <p className="mt-1 text-[13px] text-muted">Used automatically if your main NVIDIA key is refused.</p>}
      {editing && (
        <form className="mt-3" onSubmit={(e) => { e.preventDefault(); void save(); }}>
          <label htmlFor={`key-${p.id}`} className="sr-only">{p.name} API key</label>
          <div className="flex items-center rounded-control border border-border bg-surface pr-2 focus-within:border-gold">
            <input id={`key-${p.id}`} ref={input} type={show ? 'text' : 'password'} autoComplete="off" spellCheck={false} value={key} onChange={(e) => setKey(e.target.value)}
              placeholder={`Paste your ${p.name} API key`} disabled={busy}
              onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); setEditing(false); setKey(''); } }}
              className="min-w-0 flex-1 bg-transparent px-4 py-2.5 font-mono text-[14px] outline-none" />
            <button type="button" onClick={() => setShow(!show)} aria-label={show ? 'Hide key' : 'Show key'} className="p-1.5 text-muted">{show ? <EyeOff size={17} /> : <Eye size={17} />}</button>
          </div>
          {err && <p role="alert" className="mt-2 text-[13px] text-danger">{err}</p>}
          <div className="mt-3 flex items-center gap-3">
            {p.site && <a href={p.site} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-[13px] text-gold-text hover:underline">Get a key at {new URL(p.site).host}<ExternalLink size={12} /></a>}
            <span className="ml-auto" />
            <button type="button" onClick={() => { setEditing(false); setKey(''); setErr(null); }} className="px-3 py-2 text-[14px]">Cancel</button>
            <button type="submit" disabled={!key.trim() || busy} className="inline-flex items-center gap-2 rounded-control bg-primary px-4 py-2 text-[14px] font-medium text-on-primary disabled:opacity-40">
              {busy && <Loader2 size={14} className="animate-spin" />}{busy ? 'Checking…' : p.search ? 'Save' : 'Check and save'}
            </button>
          </div>
        </form>
      )}
    </li>
  );
}

function Toggle({ label, note, on, onChange }: { label: string; note: string; on: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="flex items-start justify-between gap-6 px-5 py-4">
      <div><p className="text-[15px] font-medium">{label}</p><p className="mt-0.5 text-[13px] text-muted">{note}</p></div>
      <button type="button" role="switch" aria-checked={on} aria-label={label} onClick={() => onChange(!on)}
        className={`relative mt-1 h-6 w-11 shrink-0 rounded-full transition-colors ${on ? 'bg-primary' : 'bg-border'}`}>
        <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-surface transition-all ${on ? 'left-[22px]' : 'left-0.5'}`} />
      </button>
    </div>
  );
}

/** The desktop window's own settings, kept by the app rather than in the settings file the terminal reads. */
function GeneralTab() {
  const [prefs, setPrefs] = useState<DesktopPrefs | null>(null);
  useEffect(() => { void desktop?.getPrefs().then(setPrefs); }, []);
  const change = (p: Partial<DesktopPrefs>) => { void desktop?.setPrefs(p).then(setPrefs); };
  if (!prefs) return null;
  return (
    <section>
      <h2 className="mb-3 font-display text-[18px] font-semibold">General</h2>
      <div className="divide-y divide-border overflow-hidden rounded-card border border-border bg-surface">
        <Toggle label="Keep running in the tray when I close the window" note="Running replies carry on. To close HieriesCode fully, right-click its tray icon and choose Quit."
          on={prefs.closeToTray} onChange={(closeToTray) => change({ closeToTray })} />
        <Toggle label="Notify me when HieriesCode finishes or needs approval" note="Only while you’re in another window. Clicking a notification opens its session."
          on={prefs.notifications} onChange={(notifications) => change({ notifications })} />
      </div>
      {desktop?.version && <p className="mt-4 text-[13px] text-muted">HieriesCode for Windows {desktop.version}</p>}
    </section>
  );
}

/** Browser notifications: kept in this browser, not in the settings file the terminal reads. */
function NotifySection() {
  const [on, setOn] = useState(notifyEnabled);
  const [note, setNote] = useState<string | null>(null);
  const supported = notificationsSupported();
  const change = async (v: boolean) => {
    setNote(null);
    const now = await setNotify(v);
    setOn(now);
    if (v && !now) setNote('Your browser blocked notifications for this page. Allow them in its site settings, then try again.');
  };
  return (
    <section>
      <h2 className="mb-3 font-display text-[18px] font-semibold">Notifications</h2>
      <div className="overflow-hidden rounded-card border border-border bg-surface">
        <Toggle label="Notify me when HieriesCode finishes or needs approval"
          note={supported ? 'Only while you’re in another tab or window. The tab title also shows when it’s working or waiting.' : 'This browser can’t show notifications. The tab title still shows when HieriesCode is working or waiting.'}
          on={on} onChange={(v) => { if (supported) void change(v); }} />
      </div>
      {note && <p role="alert" className="mt-2 text-[13px] text-danger">{note}</p>}
    </section>
  );
}

function PermissionsTab({ settings, save }: { settings: UserSettings; save: (p: Partial<UserSettings>) => Promise<void> }) {
  return (
    <div className="space-y-10">
      <section>
        <h2 className="mb-1 font-display text-[18px] font-semibold">Default mode</h2>
        <p className="mb-3 text-[14px] text-muted">New sessions start in this mode. UltraCode is never a default: turn it on per session from the mode slider in the composer.</p>
        <div className="rounded-card border border-border bg-surface px-5 py-5">
          <ModeSlider modes={CYCLE} mode={settings.mode} onSelect={(m) => save({ mode: m })} label="Default mode" />
        </div>
      </section>
      <section>
        <h2 className="mb-3 font-display text-[18px] font-semibold">Thinking and context</h2>
        <div className="divide-y divide-border overflow-hidden rounded-card border border-border bg-surface">
          <Toggle label="Show thinking" note="Models that can reason step by step do so, and you can read it." on={settings.thinking} onChange={(v) => save({ thinking: v })} />
          <Toggle label="Skip thinking for quick edits" note="Small, clear changes (a colour, a label) answer straight away." on={settings.autoThinking} onChange={(v) => save({ autoThinking: v })} />
          <Toggle label="Summarise long conversations" note="Older messages are summarised automatically when the context is 80% full." on={settings.autoCompact} onChange={(v) => save({ autoCompact: v })} />
        </div>
      </section>
      {!desktop && <NotifySection />}
    </div>
  );
}

type AgentTypes = Awaited<ReturnType<typeof api.agentTypes>>;

function AgentsTab({ sessionId }: { sessionId: string | null }) {
  const [data, setData] = useState<AgentTypes | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.agentTypes(sessionId ?? undefined).then(setData).catch((e) => setErr(e instanceof Error ? e.message : String(e))); }, [sessionId]);
  const group = (rank: 'cavalry' | 'infantry') => data?.types.filter((t) => t.rank === rank) ?? [];
  const list = (rank: 'cavalry' | 'infantry') => (
    <ul className="divide-y divide-border overflow-hidden rounded-card border border-border bg-surface">
      {group(rank).map((t) => (
        <li key={t.name} className="flex items-start gap-3 px-5 py-3.5">
          <span className={`mt-0.5 shrink-0 ${rank === 'cavalry' ? 'text-gold-text' : 'text-muted'}`}><RankIcon rank={rank} /></span>
          <div className="min-w-0 flex-1">
            <p className="flex items-center gap-2 font-mono text-[14px] font-medium">{t.name}
              {t.access && <span className="rounded-[6px] border border-border px-1.5 font-sans text-[11px] font-normal text-muted">{t.access === 'write' ? 'can change files' : 'read-only'}</span>}
            </p>
            <p className="line-clamp-2 text-[13px] text-muted">{t.description}</p>
            {(t.model || t.tools) && <p className="mt-0.5 font-mono text-[12px] text-faint">{[t.model, t.tools?.join(', ')].filter(Boolean).join(' · ')}</p>}
          </div>
          <span className="shrink-0 text-[12px] text-faint" title={t.file ?? undefined}>{t.scope}</span>
        </li>
      ))}
    </ul>
  );
  return (
    <section>
      <h2 className="mb-1 font-display text-[18px] font-semibold">Cavalry & Infantry</h2>
      <p className="mb-4 text-[14px] text-muted">
        HieriesCode can delegate. A <span className="font-medium text-text">Cavalry</span> general leads a large objective: it plans, sends Infantry, checks their work and reports back.
        An <span className="font-medium text-text">Infantry</span> soldier does one task: it explores and reports, or changes only the files it is given. Your conversation can send both; Cavalry sends only Infantry.
      </p>
      {err && <p role="alert" className="text-[14px] text-danger">{err}</p>}
      {!data && !err && <p className="text-muted">Loading…</p>}
      {data && (
        <>
          <h3 className="mb-2 text-[13px] font-semibold tracking-wide text-muted uppercase">Cavalry types</h3>
          {list('cavalry')}
          <h3 className="mt-5 mb-2 text-[13px] font-semibold tracking-wide text-muted uppercase">Infantry types</h3>
          {list('infantry')}
          <div className="mt-5 rounded-card border border-border bg-sidebar px-5 py-4 text-[13px] text-muted">
            <p className="mb-1 font-medium text-text">Limits</p>
            <p>At most {data.limits.maxCavalry} Cavalry and {data.limits.maxInfantry} Infantry work at once (more wait in a queue), and {data.limits.maxAgentsPerTurn} agents per message.
              Change them with <span className="font-mono">maxCavalry</span>, <span className="font-mono">maxInfantry</span> and <span className="font-mono">maxAgentsPerTurn</span> in settings.
              All agents share your provider's requests-per-minute limit; your own conversation always gets its turn first.</p>
            <p className="mt-3 mb-1 font-medium text-text">Add your own type</p>
            <p>Put a Markdown file in {data.folders.map((f, i) => <span key={f.dir}>{i ? ' or ' : ''}<span className="font-mono text-text">{f.dir}</span> ({f.scope})</span>)}:</p>
            <pre className="mt-2 overflow-x-auto rounded-control border border-border bg-code px-3 py-2 font-mono text-[12px] text-text">{`---
name: reviewer
rank: infantry          # cavalry or infantry
access: read            # read or write
description: Reviews a change for bugs and missing tests.
---
How the agent should work…`}</pre>
          </div>
        </>
      )}
    </section>
  );
}

/** Theme (dark mode): follows the system by default; the choice is kept in this browser only. */
function AppearanceTab() {
  const [theme, setT] = useState<Theme>(getTheme);
  useEffect(() => onThemeChange(setT), []);
  const options: { id: Theme; label: string; note: string; Icon: typeof Monitor }[] = [
    { id: 'system', label: 'System', note: 'Follow your operating system’s light or dark theme, and change with it live.', Icon: Monitor },
    { id: 'light', label: 'Light', note: 'Always use the light theme.', Icon: Sun },
    { id: 'dark', label: 'Dark', note: 'Always use the dark theme.', Icon: Moon },
  ];
  return (
    <section>
      <h2 className="mb-1 font-display text-[18px] font-semibold">Appearance</h2>
      <p className="mb-3 text-[14px] text-muted">{desktop ? 'The theme applies to this app only.' : 'The theme applies to this browser only.'} The button beside Settings in the sidebar cycles through the same three choices.</p>
      <div role="radiogroup" aria-label="Theme" className="divide-y divide-border overflow-hidden rounded-card border border-border bg-surface">
        {options.map(({ id, label, note, Icon }) => (
          <label key={id} className={`flex cursor-pointer items-start gap-3 px-5 py-4 ${theme === id ? 'bg-gold-tint' : 'hover:bg-sidebar'}`}>
            <input type="radio" name="theme" checked={theme === id} onChange={() => setTheme(id)} className="mt-1.5 accent-gold" />
            <span><span className="flex items-center gap-2 text-[15px] font-medium"><Icon size={15} />{label}</span>
              <span className="text-[13px] text-muted">{note}</span></span>
          </label>
        ))}
      </div>
    </section>
  );
}

function SkillsTab({ sessionId }: { sessionId: string | null }) {
  const [skills, setSkills] = useState<SkillInfo[] | null>(null);
  const [editing, setEditing] = useState<{ name: string } | 'new' | null>(null);
  const load = () => { api.skills(sessionId ?? undefined).then((r) => setSkills(r.skills)).catch(() => setSkills([])); };
  useEffect(load, [sessionId]);
  return (
    <section>
      <div className="mb-1 flex items-center">
        <h2 className="font-display text-[18px] font-semibold">Skills</h2>
        <button type="button" onClick={() => setEditing('new')} className="ml-auto inline-flex items-center gap-1.5 rounded-control border border-border bg-surface px-3 py-1.5 text-[13px] font-medium hover:border-gold">
          <Plus size={14} />New skill
        </button>
      </div>
      <p className="mb-3 text-[14px] text-muted">Playbooks HieriesCode loads when a task matches, or when you name one with /skill-name. You can create and edit skills here; new ones are saved in <span className="font-mono">~/.hierieschat/skills</span>.{!desktop && <> Add more with <span className="font-mono">h-chat skills add</span>.</>}</p>
      {editing && <SkillEditor key={editing === 'new' ? 'new' : editing.name} name={editing === 'new' ? null : editing.name} onDone={() => { setEditing(null); load(); }} />}
      {skills === null ? <p className="text-muted">Loading…</p> : (
        <ul className="divide-y divide-border overflow-hidden rounded-card border border-border bg-surface">
          {skills.map((s) => (
            <SkillRow key={s.name} s={s} onEdit={() => setEditing({ name: s.name })} onChanged={load} />
          ))}
        </ul>
      )}
    </section>
  );
}

function SkillRow({ s, onEdit, onChanged }: { s: SkillInfo; onEdit: () => void; onChanged: () => void }) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const remove = async () => {
    setBusy(true); setErr(null);
    try { await api.deleteSkill(s.name); onChanged(); }
    catch (e) { setErr(e instanceof Error ? e.message : String(e)); setConfirming(false); }
    finally { setBusy(false); }
  };
  return (
    <li className="px-5 py-3.5">
      <div className="flex items-start gap-3">
        <Sparkles size={16} className="mt-1 shrink-0 text-gold-text" />
        <div className="min-w-0 flex-1">
          <p className="font-mono text-[14px] font-medium">{s.name}</p>
          <p className="line-clamp-2 text-[13px] text-muted">{s.description}</p>
          {err && <p role="alert" className="mt-1 text-[13px] text-danger">{err}</p>}
        </div>
        {s.editable && (
          <span className="flex shrink-0 items-center gap-3 text-[13px]">
            <button type="button" onClick={onEdit} className="inline-flex items-center gap-1 font-medium hover:underline"><Pencil size={12} />Edit</button>
            <button type="button" disabled={busy} onClick={() => setConfirming(true)} className="inline-flex items-center gap-1 font-medium text-danger hover:underline disabled:opacity-40"><Trash2 size={12} />Delete</button>
          </span>
        )}
        <span className="shrink-0 text-[12px] text-faint">{s.scope === 'user' ? 'your skills' : s.scope === 'bundled' ? 'built-in' : s.scope}</span>
      </div>
      {confirming && (
        <div role="alertdialog" aria-label={`Delete skill ${s.name}`} className="mt-2 rounded-card border border-border bg-sidebar p-2.5">
          <p className="text-[13px]">Delete “{s.name}”? Its folder in <span className="font-mono">{s.dir}</span> is removed.</p>
          <div className="mt-2 flex justify-end gap-1.5">
            <button type="button" disabled={busy} onClick={() => setConfirming(false)} className="inline-flex items-center gap-1 rounded-control border border-border bg-surface px-2.5 py-1 text-[13px] hover:border-gold"><X size={12} />Cancel</button>
            <button type="button" disabled={busy} onClick={() => void remove()} className="inline-flex items-center gap-1 rounded-control bg-danger px-2.5 py-1 text-[13px] font-medium text-white disabled:opacity-40"><Trash2 size={12} />Delete</button>
          </div>
        </div>
      )}
    </li>
  );
}

/** The inline create/edit form for a skill (Settings → Skills). */
function SkillEditor({ name, onDone }: { name: string | null; onDone: () => void }) {
  const [desc, setDesc] = useState('');
  const [body, setBody] = useState('');
  const [newName, setNewName] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (name) {
      api.skill(name).then((r) => { setDesc(r.skill.description === '(no description)' ? '' : r.skill.description); setBody(r.skill.body.replace(/^\n+/, '')); }).catch((e) => setErr(e instanceof Error ? e.message : String(e)));
    } else nameInput.current?.focus();
  }, [name]);
  const save = async () => {
    setBusy(true); setErr(null);
    try {
      if (name) await api.updateSkill(name, { description: desc.trim(), body });
      else await api.createSkill({ name: newName.trim(), description: desc.trim(), body });
      onDone();
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); setBusy(false); }
  };
  return (
    <form className="mb-4 rounded-card border border-border bg-surface p-5" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <h3 className="mb-3 font-display text-[15px] font-semibold">{name ? `Edit ${name}` : 'New skill'}</h3>
      <label htmlFor="skill-name" className="block text-[13px] font-medium">Name</label>
      {name ? (
        <>
          <input id="skill-name" value={name} disabled className="mt-1 w-full rounded-control border border-border bg-sidebar px-3 py-2 font-mono text-[14px] text-muted" />
          <p className="mt-1 text-[12px] text-faint">A skill's name can't change after it's created.</p>
        </>
      ) : (
        <>
          <input id="skill-name" ref={nameInput} required value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="e.g. release-checklist"
            className="mt-1 w-full rounded-control border border-border bg-surface px-3 py-2 font-mono text-[14px] outline-none focus:border-gold" />
          <p className="mt-1 text-[12px] text-faint">Letters, numbers, dots, dashes and underscores. Saved in <span className="font-mono">~/.hierieschat/skills</span>.</p>
        </>
      )}
      <label htmlFor="skill-desc" className="mt-4 block text-[13px] font-medium">Description</label>
      <input id="skill-desc" required value={desc} onChange={(e) => setDesc(e.target.value)} placeholder="When and why to use this skill"
        className="mt-1 w-full rounded-control border border-border bg-surface px-3 py-2 text-[14px] outline-none focus:border-gold" />
      <p className="mt-1 text-[12px] text-faint">The model decides from this line alone when to load the skill.</p>
      <label htmlFor="skill-body" className="mt-4 block text-[13px] font-medium">Playbook</label>
      <textarea id="skill-body" required rows={16} value={body} onChange={(e) => setBody(e.target.value)}
        placeholder={'# What this skill does\n\n## When to use\n- …\n\n## Steps\n1. …'}
        className="mt-1 w-full rounded-control border border-border bg-surface px-3 py-2 font-mono text-[13px] outline-none focus:border-gold" />
      {err && <p role="alert" className="mt-2 text-[13px] text-danger">{err}</p>}
      <div className="mt-3 flex items-center gap-3">
        <span className="ml-auto" />
        <button type="button" onClick={onDone} className="px-3 py-2 text-[14px]">Cancel</button>
        <button type="submit" disabled={busy} className="inline-flex items-center gap-2 rounded-control bg-primary px-4 py-2 text-[14px] font-medium text-on-primary disabled:opacity-40">
          {busy && <Loader2 size={14} className="animate-spin" />}{busy ? 'Saving…' : 'Save'}
        </button>
      </div>
    </form>
  );
}
