// HieriesCode: sidebar + one session. A new session shows the home screen (01) until its first
// message; then the conversation (02, 03, 20a–b) with its cards (04, 05), the side panel (08, 18),
// rewind (15) and side questions (16). Settings (09). First run (13) when no provider has a key.
// Below 1180 px wide the sidebar becomes an icon rail and the panel an overlay (11).
// Screens v2: message editing (21), history recall (22), jump to latest (23), collapsible sidebar
// sections (24), mouse support (25), saved drafts (27) and the composer's markdown preview (28).
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ImagePlus } from 'lucide-react';
import { api, hasToken, startFolder, type ProviderInfo } from './api';
import { useSession, type SessionTarget } from './session';
import { lastSessionFor } from './lastSession';
import { desktop, type DesktopCommand } from './platform';
import { Wordmark } from './components/Logo';
import { TitleBar } from './components/TitleBar';
import { ChooseFolder } from './components/ChooseFolder';
import { PlanBanner, TopBar, UltraBanner } from './components/Shell';
import { Rail, Sidebar } from './components/Sidebar';
import { Home } from './components/Home';
import { Conversation } from './components/Conversation';
import { StatusStrip } from './components/StatusStrip';
import { Composer, type ComposerHandle } from './components/Composer';
import { editable, PermissionCard } from './components/Approval';
import { ShortcutsDialog } from './components/Shortcuts';
import { ChangelogDialog } from './components/Changelog';
import { hasUnseenRelease, markReleaseSeen } from './changelog';
import { useAttention } from './attention';
import { ModelPicker, modelLabel } from './components/ModelPicker';
import { ChooseModel } from './components/ChooseModel';
import { ConsentCard } from './components/Consent';
import { FirstRun } from './components/FirstRun';
import { ReportDialog } from './components/Report';
import { SidePanel, type PanelTab } from './components/SidePanel';
import { forcesSummary } from './components/Agents';
import { allItems } from './transcript';
import { RewindDialog } from './components/Rewind';
import { MotionRoot, Presence, Rise } from './components/Motion';
import { SideQuestion } from './components/SideQuestion';
import { SettingsPage } from './components/Settings';
import { DisconnectedBanner, EmptyProject, NoKeyBanner, NoModelBanner, RetryBanner, UpdateToast } from './components/States';

interface Target extends SessionTarget { key: number }

const NARROW = '(max-width: 1179px)';
const SIDEBAR_KEY = 'hieries.sidebar.hidden';
const LATER_KEY = 'hieries.modelLater';

/** True while the window is narrower than 1180 px (screen 11's layout). */
export function useNarrow(): boolean {
  return useSyncExternalStore(
    (cb) => { const m = window.matchMedia(NARROW); m.addEventListener('change', cb); return () => m.removeEventListener('change', cb); },
    () => window.matchMedia(NARROW).matches,
  );
}

export default function App() {
  // Resume the session this folder had open last time, so a reload (or a crashed tab on a long
  // chat) lands back on the conversation instead of a fresh Home screen.
  const [target, setTarget] = useState<Target>(() => ({ key: 0, cwd: startFolder(), resume: lastSessionFor(startFolder()) }));
  const go = useCallback((t: SessionTarget) => setTarget((cur) => ({ key: cur.key + 1, cwd: t.cwd ?? null, resume: t.resume ?? null })), []);
  const [folder, setFolder] = useState<string | null>(null);
  if (!hasToken()) return <NoToken />;
  if (!desktop) return <><SessionView key={target.key} target={target} go={go} /><UpdateToast /></>;
  // The desktop window: its own title bar, and a folder the user chose before anything else. The
  // Store updates the app, so there is no update toast.
  return (
    <div className="flex h-full flex-col">
      <TitleBar folder={target.cwd ? folder : null} />
      <div className="min-h-0 flex-1">
        {target.cwd
          ? <SessionView key={target.key} target={target} go={go} onFolder={setFolder} />
          : <ChooseFolder onOpen={(cwd) => go({ cwd })} />}
      </div>
    </div>
  );
}

function SessionView({ target, go, onFolder }: { target: Target; go: (t: SessionTarget) => void; /** The desktop title bar names the project. */ onFolder?: (name: string | null) => void }) {
  const [refreshKey, setRefreshKey] = useState(0);
  const s = useSession(target, () => setRefreshKey((k) => k + 1));
  const { info, state } = s;
  const narrow = useNarrow();
  const [picker, setPicker] = useState(false);
  const [pickFrom, setPickFrom] = useState<{ id: string; name: string } | null>(null);
  // "Not now" on "Choose a model" lasts until the app is closed.
  const [later, setLater] = useState(() => sessionStorage.getItem(LATER_KEY) === '1');
  const putOff = (v: boolean) => { setLater(v); sessionStorage.setItem(LATER_KEY, v ? '1' : '0'); };
  const [report, setReport] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [view, setView] = useState<'session' | 'settings'>('session');
  const [panel, setPanel] = useState<PanelTab | null>(null);
  const [rewind, setRewind] = useState<'newest' | 'oldest' | null>(null);
  const [railOpen, setRailOpen] = useState(false);
  // Wide layout: the sidebar can be hidden down to the icon rail. Kept in this browser.
  const [sidebarHidden, setSidebarHidden] = useState(() => { try { return localStorage.getItem(SIDEBAR_KEY) === '1'; } catch { return false; } });
  const hideSidebar = (v: boolean) => { setSidebarHidden(v); try { localStorage.setItem(SIDEBAR_KEY, v ? '1' : '0'); } catch { /* private mode */ } };
  const [editing, setEditing] = useState<{ index: number; text: string } | null>(null);
  const [editBusy, setEditBusy] = useState(false);
  const [searchKey, setSearchKey] = useState(0);
  const [shortcuts, setShortcuts] = useState(false);
  // The changelog opens by itself once after an update, and from Settings any time.
  const [changelog, setChangelog] = useState(() => hasUnseenRelease());
  const [providers, setProviders] = useState<ProviderInfo[] | null>(null);
  const composer = useRef<ComposerHandle>(null);
  const drag = useRef(0);

  // Esc stops the reply (popovers and dialogs that handle Esc call preventDefault first).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented && state.running) { e.preventDefault(); s.stop(); }
      // Ctrl/Cmd+K: search the sidebar's sessions (opening the sidebar in the narrow layout).
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        if (narrow) setRailOpen(true); else if (sidebarHidden) hideSidebar(false);
        setSearchKey((k) => k + 1);
      }
      // Ctrl/Cmd+B: hide or show the sidebar.
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        if (narrow) setRailOpen((v) => !v); else hideSidebar(!sidebarHidden);
      }
      // ? (outside a text box) or Ctrl/Cmd+/: the keyboard shortcut sheet.
      if ((e.key === '?' && !e.ctrlKey && !e.metaKey && !e.altKey && !editable(document.activeElement)) || ((e.ctrlKey || e.metaKey) && e.key === '/')) {
        e.preventDefault();
        setShortcuts((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [state.running, s.stop, narrow, sidebarHidden]);

  const needsKey = !!info?.provider && !info.provider.available;
  useEffect(() => { if (needsKey) api.providers().then((r) => setProviders(r.providers)).catch(() => setProviders([])); }, [needsKey]);

  const firstUser = state.items.find((i) => i.kind === 'user');
  const title = info?.title ?? (firstUser?.kind === 'user' && firstUser.text ? firstUser.text.split('\n')[0].replace(/\s+/g, ' ').slice(0, 80) : 'New session');
  const waitingFor = state.pending.find((r) => r.type === 'permission_request') ?? state.pending.find((r) => r.type === 'plan_request') ?? state.pending.find((r) => r.type === 'question_request');
  useAttention({
    title, running: state.running,
    waiting: waitingFor ? (waitingFor.type === 'plan_request' ? 'plan' : waitingFor.type === 'question_request' ? 'question' : 'approval') : null,
    waitingText: waitingFor?.type === 'permission_request'
      ? (waitingFor.preview?.kind === 'command' ? waitingFor.preview.command : waitingFor.subject ? `${waitingFor.title}: ${waitingFor.subject}` : waitingFor.title)
      : undefined,
  });

  useEffect(() => { onFolder?.(info?.folder ?? null); }, [onFolder, info?.folder]);
  useEffect(() => { if (info?.cwd) desktop?.folderOpened(info.cwd); }, [info?.cwd]);
  // The tray menu and notifications. Read through a ref, so the listener always sees the current session.
  const onCommand = useRef<(c: DesktopCommand) => void>(() => {});
  onCommand.current = (c) => {
    if (c.type === 'settings') { setView('settings'); setRailOpen(false); }
    else if (c.type === 'new-session') go({ cwd: info?.cwd ?? target.cwd });
    // The engine lost its open sessions; conversations are saved, so the same one opens again.
    else if (c.type === 'engine-restarted') go({ cwd: info?.cwd ?? target.cwd, resume: state.items.length ? info?.id : null });
    else if (c.id === info?.id) setView('session');
    else go({ cwd: c.cwd, resume: c.id });
  };
  useEffect(() => desktop?.onCommand((c) => onCommand.current(c)), []);

  const mode = state.mode ?? info?.mode ?? null;
  // The UltraCode banner is a brief notice, not a permanent strip: show it for 2 s when the mode
  // is switched on (or a session opens in it), then let it fade away. The composer still shows the mode.
  const [ultraFlash, setUltraFlash] = useState(false);
  useEffect(() => {
    if (mode !== 'ultracode') { setUltraFlash(false); return; }
    setUltraFlash(true);
    const t = setTimeout(() => setUltraFlash(false), 2000);
    return () => clearTimeout(t);
  }, [mode]);

  if (s.fatal) return <Centered title="Couldn't open the session" body={s.fatal} />;

  const cwd = info?.cwd ?? null;
  const newSession = () => go({ cwd });
  const modelSpec = state.model ?? info?.model ?? null;
  const permission = state.pending.find((r) => r.type === 'permission_request');
  const plan = state.pending.find((r) => r.type === 'plan_request');
  const question = state.pending.find((r) => r.type === 'question_request');
  // No key for this session's provider: first run if no provider has one, else a banner (20e).
  const someKey = providers?.some((p) => !p.search && !p.local && p.hasKey) ?? false;
  const noModel = needsKey && providers !== null && !someKey;
  const firstRun = noModel && !(desktop && later);
  const needsConsent = !!info?.needsConsent;
  const home = !!info && !state.items.length && !state.running && !s.sending;
  const modelName = modelSpec ? modelLabel(modelSpec.slice(modelSpec.indexOf(':') + 1)) : null;
  const showSettings = () => { setView('settings'); setRailOpen(false); };

  const undo = async () => {
    if (!info) return;
    try {
      const { turns } = await api.turns(info.id);
      if (!turns.length) { s.setSendError('Nothing to undo: the last replies changed no files.'); return; }
      if (turns[0].conflicts.length) { setRewind('newest'); return; } // let the dialog explain the outside changes
      await api.rewind(info.id, turns[0].id);
    } catch (e) { s.setSendError(e instanceof Error ? e.message : String(e)); }
  };
  const compact = async () => {
    if (!info) return;
    try { await api.compact(info.id); } catch (e) { s.setSendError(e instanceof Error ? e.message : String(e)); throw e; }
  };

  const banners = (
    <>
      {(s.status === 'reconnecting' || s.status === 'closed') && <DisconnectedBanner closed={s.status === 'closed'} onRetry={s.reconnect} />}
      {noModel && !firstRun && <NoModelBanner onChoose={() => putOff(false)} />}
      {needsConsent && info?.provider && <ConsentCard provider={info.provider.name} onAgreed={() => void s.refresh()} onModel={() => setPicker(true)} />}
      {needsKey && !noModel && info?.provider && (
        <NoKeyBanner provider={info.provider.name} model={modelName ?? ''} onSettings={showSettings} onModel={() => setPicker(true)} />
      )}
    </>
  );

  // History recall (22): the session's user messages, newest first.
  const history = state.items.flatMap((i) => (i.kind === 'user' && i.text.trim() ? [i.text] : [])).reverse();

  const composerEl = info && (
    <div className="relative">
      {picker && <ModelPicker below={home} browseFirst={pickFrom} info={{ ...info, model: modelSpec ?? info.model }} onClose={() => { setPicker(false); setPickFrom(null); }} onChanged={(next) => s.setInfo(next)} />}
      {state.aside && <SideQuestion aside={state.aside} onClose={() => { if (!state.aside?.done) void api.btwStop(info.id); s.dismissAside(); }} />}
      <Composer
        ref={composer} sessionId={info.id} big={home}
        running={state.running && !plan} busy={s.sending || !!state.busy} queue={s.queue}
        mode={mode} model={modelName} history={history}
        disabled={editing ? 'Finish editing the message first — Esc in the edit box cancels' : noModel ? 'Choose a model to start' : needsKey ? 'Add a key for this model in Settings, or choose another model' : needsConsent ? 'Answer the question above to start' : state.busy === 'compacting' ? 'Summarising older messages…' : null}
        placeholder={plan ? 'Ask to refine the plan, or type a follow-up…' : question ? 'Answer the questions above, or type a message to send after…' : state.stopped ? 'What should HieriesCode do instead?' : undefined}
        onModeChange={s.setMode} onOpenModel={() => setPicker(true)} onNewSession={newSession}
        onBtw={(q) => { api.btw(info.id, q).catch((e: unknown) => s.setSendError(e instanceof Error ? e.message : String(e))); }}
        onRewind={(pick) => (pick === 'undo' ? void undo() : setRewind(pick))}
        onCompact={() => { void compact().catch(() => {}); }}
        onSend={(text, attachments) => (plan ? s.refinePlan(plan.id, text) : s.send(text, attachments))}
        onQueue={s.enqueue} onUnqueue={s.unqueue} onStop={s.stop} />
    </div>
  );

  const sidebarProps = {
    cwd, folderName: info?.folder ?? null, currentId: state.items.length ? info?.id ?? null : null, refreshKey, settingsOpen: view === 'settings',
    onNew: newSession, onOpen: (id: string) => go({ cwd, resume: id }), onProject: (dir: string) => go({ cwd: dir }), onSettings: showSettings,
    searchKey, onDeleted: (id: string) => { if (id === info?.id) newSession(); },
  };

  return (
    <div className="relative flex h-full">
      {narrow
        ? <><Rail onNew={newSession} onSessions={() => setRailOpen(!railOpen)} onSettings={showSettings} settingsOpen={view === 'settings'} />
            {railOpen && <><div className="absolute inset-0 z-40 bg-text/10" onClick={() => setRailOpen(false)} /><Sidebar {...sidebarProps} overlay onClose={() => setRailOpen(false)} /></>}</>
        : sidebarHidden
          ? <Rail onNew={newSession} onSessions={() => hideSidebar(false)} onExpand={() => hideSidebar(false)} onSettings={showSettings} settingsOpen={view === 'settings'} />
          : <Sidebar {...sidebarProps} onCollapse={() => hideSidebar(true)} />}
      <main className="relative flex min-w-0 flex-1 flex-col"
        onDragEnter={(e) => { if (!e.dataTransfer.types.includes('Files') || needsKey || view !== 'session') return; drag.current++; setDragging(true); }}
        onDragLeave={() => { drag.current = Math.max(0, drag.current - 1); if (!drag.current) setDragging(false); }}
        onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); }}
        onDrop={(e) => { e.preventDefault(); drag.current = 0; setDragging(false); if (e.dataTransfer.files.length) composer.current?.addFiles(e.dataTransfer.files); }}>
        {view === 'settings' ? (
          <>
            <div className="flex h-16 shrink-0 items-center gap-3 border-b border-border px-6">
              <button type="button" onClick={() => setView('session')} className="rounded-control px-2 py-1 text-[14px] text-muted hover:bg-sidebar hover:text-text">← Back to {state.items.length ? 'the session' : 'home'}</button>
            </div>
            <SettingsPage sessionId={info?.id ?? null} onKeysChanged={() => { void s.refresh(); setProviders(null); }} onShortcuts={() => setShortcuts(true)} onChangelog={() => setChangelog(true)} />
          </>
        ) : firstRun && desktop && info ? (
          <ChooseModel session={info} onChosen={(next) => s.setInfo(next)} onKey={() => void s.refresh()} onLater={() => putOff(true)}
            onOpenRouter={() => { setProviders(null); api.providers().then((r) => setProviders(r.providers)).catch(() => {}); setPickFrom({ id: 'openrouter', name: 'OpenRouter' }); setPicker(true); }} />
        ) : firstRun ? (
          <FirstRun preferred={info?.provider?.id ?? null} onConnected={() => void s.refresh()} />
        ) : home ? (
          <>
            <div className="flex h-16 shrink-0 items-center justify-end px-6">
              {modelName && (
                <button type="button" onClick={() => setPicker(true)} className="inline-flex items-center gap-2 rounded-full border border-border bg-surface px-3.5 py-1.5 text-[13px] font-medium hover:border-gold">
                  <span className="h-2 w-2 rounded-full bg-gold-text" />{modelName} · {info?.provider?.name}
                </button>
              )}
            </div>
            <Home folder={info?.folder ?? ''} cwd={cwd} composer={<>{banners}{composerEl}</>} onProject={(dir) => go({ cwd: dir })}
              onSuggest={(t) => composer.current?.setText(t)} onOpenChangelog={() => setChangelog(true)} empty={info?.empty ? <EmptyProject folder={info.folder} /> : null} />
            {s.sendError && <p role="alert" className="mx-auto mb-6 max-w-[760px] rounded-card bg-danger-tint px-4 py-3 text-[14px] text-danger">{s.sendError}</p>}
          </>
        ) : (
          <div className="relative flex min-h-0 flex-1">
            <div className="flex min-w-0 flex-1 flex-col">
              <TopBar title={title} cwd={info?.cwdShort ?? null} branch={info?.branch ?? null}
                panelOpen={panel !== null} onPanel={() => setPanel(panel ? null : 'session')} />
              {mode === 'plan' && <PlanBanner />}
              {mode === 'ultracode' && ultraFlash && <UltraBanner />}
              <Conversation items={state.items} running={state.running} sessionId={info?.id ?? null} pendingIds={state.pending.map((r) => r.id)} empty={null}
                agents={state.agents} agentOrder={state.agentOrder}
                editing={editing} editBusy={editBusy}
                onEditStart={needsKey || needsConsent ? undefined : (index, text) => setEditing({ index, text })}
                onReport={desktop ? setReport : undefined}
                onEditCancel={() => setEditing(null)}
                onQuote={(t) => composer.current?.quote(t)}
                onEditSend={(text) => {
                  if (!info || !editing) return;
                  setEditBusy(true);
                  // The server finds the message by its current text, then the page sends the edit.
                  api.editMessage(info.id, editing.index, editing.text)
                    .then(() => { setEditing(null); return s.send(text); })
                    .catch((e: unknown) => s.setSendError(e instanceof Error ? e.message : String(e)))
                    .finally(() => setEditBusy(false));
                }} />
              <div className="mx-auto w-full max-w-[880px] shrink-0 px-8 pb-6">
                {(state.error || s.sendError) && (
                  <p role="alert" className="mb-3 rounded-card border border-danger/20 bg-danger-tint px-4 py-3 text-[14px] text-danger">{state.error ?? s.sendError}</p>
                )}
                {banners}
                {state.running && state.activity.phase === 'retrying'
                  ? <RetryBanner until={state.activity.until} reason={state.activity.reason} provider={info?.provider?.name ?? null} skew={s.skew} />
                  : state.running && (
                    <StatusStrip activity={state.activity} turnStart={state.turnStart} outChars={state.outChars} skew={s.skew} forces={forcesSummary(state.agents, state.agentOrder)}
                      waiting={permission ? 'Waiting for your approval…' : plan ? 'Waiting for you to approve the plan…' : question ? 'Waiting for your answers…' : null} />
                  )}
                {/* A permission card takes the composer's place until it is answered (screen 04). */}
                {info && permission?.type === 'permission_request'
                  ? <MotionRoot><Rise key={permission.id}><PermissionCard sessionId={info.id} request={permission} mode={mode} /></Rise></MotionRoot>
                  : composerEl}
              </div>
            </div>
            <Presence>{panel && info && (
              <SidePanel key="panel" tab={panel} onTab={setPanel} onClose={() => setPanel(null)} overlay={narrow}
                info={info} items={allItems(state)} agents={state.agents} agentOrder={state.agentOrder} rate={state.rate} todos={state.todos} mode={mode} running={state.running} busy={state.busy}
                onMode={s.setMode} onOpenModel={() => setPicker(true)} onCompact={compact} onRevertAll={() => setRewind('oldest')} />
            )}</Presence>
          </div>
        )}
        {dragging && (
          <div className="pointer-events-none absolute inset-4 z-40 flex flex-col items-center justify-center rounded-[20px] border-2 border-dashed border-gold-text bg-gold-tint/90">
            <span className="flex h-14 w-14 items-center justify-center rounded-full border border-border bg-surface"><ImagePlus size={24} className="text-gold-text" /></span>
            <p className="mt-4 font-display text-[18px] font-semibold">Drop files to attach</p>
            <p className="mt-1 text-[14px] text-muted">Any file: documents, PDFs, spreadsheets, slides, images, archives, audio and video</p>
          </div>
        )}
      </main>
      <Presence>
        {rewind && info && <RewindDialog key="rewind" sessionId={info.id} pick={rewind} onClose={() => setRewind(null)} />}
        {report !== null && <ReportDialog key="report" reply={report} model={modelSpec} version={desktop?.version ?? null} onClose={() => setReport(null)} />}
        {shortcuts && <ShortcutsDialog key="shortcuts" onClose={() => setShortcuts(false)} />}
        {changelog && <ChangelogDialog key="changelog" onClose={() => { markReleaseSeen(); setChangelog(false); }} />}
      </Presence>
      {/* Tell screen readers when HieriesCode is waiting for an answer. */}
      <div aria-live="assertive" className="sr-only">{permission ? `HieriesCode needs your approval: ${permission.title}` : plan ? 'The plan is ready for your review.' : question ? 'HieriesCode has questions for you.' : ''}</div>
    </div>
  );
}

function NoToken() {
  return <Centered title="Open HieriesCode from your terminal" body={'Run "h-chat web" in your project folder and open the link it prints. The link carries a private key for this run, so a bookmark or a copied address won\'t work.'} />;
}

function Centered({ title, body }: { title: string; body: string }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-4 px-6 text-center">
      <Wordmark size={40} />
      <h1 className="font-display text-[22px] font-semibold">{title}</h1>
      <p className="max-w-md text-muted">{body}</p>
    </div>
  );
}
