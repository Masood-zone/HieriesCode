# Brief for Opus: build HieriesCode, the web app and the desktop app

Give Opus this file, the Stitch screens in `docs/design/screens/`, the logo
(`docs/HieriesChat logo concepts.pdf`, concept A "Line wings") and access to this repo.

---

## What we are building

HieriesChat (`h-chat`) is an AI coding agent. Its engine and terminal interface are about 80%
done in this repo. We now want one light-mode app that drives the same agent, so people work
with it in a calm, well-designed window instead of a terminal. That app is **HieriesCode**:

| Build | Name | How it runs |
|---|---|---|
| CLI (exists) | **HieriesChat** (`h-chat`) | in the terminal; unchanged |
| Web app | **HieriesCode** | `h-chat web` starts a local server and opens the browser |
| Desktop app | **HieriesCode** | Electron app with its own installer, window and icon |

The web app and the desktop app are the **same front end** with the same name and wordmark
("Hieries" navy + "Code" gold). Only the window frame differs (browser tab vs. screen 12).
The CLI keeps its own name and commands; do not rename `h-chat`, the npm package or
`~/.hierieschat`.

- **Web app first.** The agent must run locally because it reads files and runs commands in the
  project, so even the web app is served from the user's own machine.
- **Desktop second, with Electron** (see "HieriesCode desktop (Electron)"). Electron is chosen
  because the engine is Node.js: it runs inside Electron unchanged, in one language, with
  identical rendering on Windows, macOS and Linux.
- **Light mode is the main look**, branded with the halo H logo. Dark mode is out of scope for now,
  but keep all colours in tokens so it can be added later.
- **Simple, but well thought out.** Fewer features done properly beats many done roughly.
  The Stitch screens are the reference for layout and hierarchy; this brief wins where they disagree.

## Do not rebuild the agent

The engine is already event-based. Reuse it; do not copy its logic into the web app.

- `runTurn(session, text, io, signal)` in `src/agent.js` reports everything through
  `io.emit(event)`. The event types are listed at the top of that file: `request_start`,
  `thinking_delta`, `text_delta`, `tool_delta`, `reply_end`, `assistant`, `tool_use`,
  `tool_result`, `retry`, `notice`, `compacted`, `mode`.
- Sessions: `createSession`, `setModel`, `setPermissionMode`, `prepareInput` (handles `@path`)
  and `expandSlash` in `src/session.js`; `listSessions`, `loadSession`, `saveSession` in
  `src/sessions.js`.
- Providers and models: `src/providers.js`. Suggestions for `@` files: `fileSuggestions()` in
  `src/suggest.js`. Custom commands: `src/commands.js`. Skills: `src/skills.js`.
- `sdk.js` already wraps the agent for programmatic use; read it before designing the server.

### The one refactor you need

Approvals currently draw themselves in the terminal. `permit()` in `src/tools.js` (around line
226–270) prints a box with ANSI colours and calls `ctx.select` / `ctx.ask`, and
`exit_plan_mode` (around line 500–560) does the same for plan approval. For the web app:

1. Make both emit a structured request instead, e.g.
   `{ type: 'permission_request', id, tool, title, preview, question, options }` and
   `{ type: 'plan_request', id, planMarkdown, file, options }`, and wait for a structured answer
   `{ id, choice, feedback }`.
2. Keep the terminal working exactly as it does now: the CLI renderer turns those requests into
   today's boxes and menus. No change in behaviour, and `pnpm test` stays green.
3. Do not change the permission rules themselves (`src/permissions.js`, `decide()`, the
   "don't ask again for this session" set). The web app only asks; the engine decides.
4. Previews (diffs, commands, paths) go in the request as data, not pre-coloured strings.

## Architecture

```
browser (web/)  ──HTTP + Server-Sent Events──▶  src/server.js  ──▶  src/agent.js, session.js…
                  127.0.0.1 only, token                                   (unchanged engine)
```

- **Server:** `src/server.js`, started by a new `h-chat web [--port n] [--no-open]` subcommand
  (add it to `COMMANDS` in `cli.js`). Use `node:http` only: **no new runtime dependencies for the
  CLI package** (the only one today is `axios`).
  - `GET /` serves the built front end from `web/dist`.
  - `GET /api/events?session=…` is a Server-Sent Events stream of agent events.
  - `POST /api/sessions`, `GET /api/sessions`, `POST /api/sessions/:id/prompt`,
    `POST /api/sessions/:id/answer` (permission/plan answers), `POST /api/sessions/:id/interrupt`,
    `POST /api/sessions/:id/mode`, `POST /api/sessions/:id/model`, `GET /api/files?q=` (for `@`),
    `GET /api/commands`, `GET /api/providers` (key set or not, plus the masked form from
    `maskKey()` such as `nvapi-…7f3a`; never the key itself),
    `PUT /api/providers/:id/key` (check with `verifyKey()` in `src/api.js`, then save with
    `saveKey()` in `src/auth.js`, exactly as `h-chat login` does) and
    `DELETE /api/providers/:id/key` (`removeKeys()`).
- **Security (this server can run commands on the user's machine, so this is not optional):**
  - Bind to `127.0.0.1` only.
  - Generate a random token at start; the opened URL carries it once, the front end keeps it in
    memory and sends it as a header. Reject any request without it.
  - Check `Host` and `Origin` on every request to block DNS rebinding and cross-site requests.
  - API keys travel one way only: the user pastes a key, the browser sends it once to
    `PUT /api/providers/:id/key`, and the server checks and saves it. No response ever contains
    a key (only `maskKey()` output) or `.env` contents. Do not log request bodies for that route,
    and do not keep the key in front-end state after the request. Keep the existing path guards.
- **Front end:** `web/`, its own `package.json`, React + TypeScript + Vite + Tailwind (dev
  dependencies of `web/` only). `pnpm --dir web build` outputs `web/dist`, which is added to the
  CLI package's `files`. Use pnpm, as the repo does.
  - Put every colour, radius and font in Tailwind theme tokens taken from the table below.
  - One `api` module owns all server calls and the event stream. Components never call `fetch`
    directly. This is what the desktop shell will swap out later.
  - Render Markdown safely (no raw HTML from the model). Highlight code with a small library.

## Ready for desktop (rules for the web phases)

- No browser-only assumptions outside the `api` module: no `localStorage` for anything important
  (the server owns state), no reliance on browser tabs or URL routing for core flows.
- Leave room in the top bar for a draggable title area and native window buttons (screen 12).
- The server must be startable from another process: export `startServer({ host, port, cwd, token })`
  that resolves to `{ port, token, close() }`, and never calls `process.exit`.
- Native-only features (folder picker, open in editor) go behind a `platform` module in the
  front end with a web fallback (a path field, a copy-path button).

## HieriesCode desktop (Electron)

Build this after the web app works end to end. It wraps the same front end and server.

**Built (January 2027), with these changes to the plan below.** See `desktop/README.md`.
- Windows first, through the Microsoft Store (x64 and ARM64), with the NSIS installer as a backup. No macOS or Linux yet.
- Tray mode and Windows notifications are in scope.
- Keys added in the app are encrypted with the Windows account, not written to `config.json`. Keys from `h-chat login` are still read; a key added in the app does not appear in the CLI.
- No key is needed to open the app. It offers a local model first, and asks before anything goes to an online provider.
- The Store updates the app, so self-update is off.

**Layout and tooling**
- `desktop/`, its own `package.json`: Electron, electron-builder and TypeScript as dev
  dependencies of `desktop/` only. The CLI package's runtime dependencies stay as they are.
- Pick an Electron release whose bundled Node is ≥ 20.12 (the engine's minimum).
- `pnpm --dir desktop dev` runs against the Vite dev server; `pnpm --dir desktop dist` builds installers.

**Processes**
- **Main process:** windows, menus, native dialogs, single-instance lock, window state.
- **Engine in a `utilityProcess`:** it calls `startServer({ host: '127.0.0.1', port: 0, token })`
  and reports the port back. A long turn or a crash in the agent must never freeze the window;
  if the engine process dies, show the "disconnected" state (screen 10d) and restart it.
- **Renderer:** loads the same built `web/dist` as the web app. It keeps talking to
  the engine over the same HTTP + SSE `api` module as the web app, so the front end has one
  transport. (IPC can replace it later behind the `api` module if needed.)

**Security (required)**
- `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, `webSecurity: true`.
- A minimal `preload` exposing only a typed `window.hieries` object via `contextBridge`:
  `pickFolder()`, `openInEditor(path, line?)`, `revealInFolder(path)`, `appVersion()`,
  `onUpdateStatus(cb)`. No generic `ipcRenderer` passthrough.
- Block navigation away from the app and `window.open`; open http(s) links in the default
  browser with `shell.openExternal`, and nothing else (no `file:`, no custom schemes).
- A strict Content-Security-Policy that only allows the app itself and the local engine.
- The token and port reach the renderer through the preload, never through the URL.

**Desktop-specific behaviour**
- Title bar: `titleBarStyle: 'hidden'` with `titleBarOverlay` on Windows (ivory `#F5F1E6`,
  navy symbols) and traffic lights on macOS, as in screen 12.
- "Open another folder" uses the native folder picker; recent projects come from the engine.
- **Environment:** an app started from the Start menu, Dock or Finder does not inherit the
  terminal's PATH (especially on macOS), so `run_command` would not find `git`, `npm` or `node`.
  At start, read the user's login-shell environment once (`$SHELL -ilc env` on macOS/Linux;
  the user's PATH from the registry-backed environment on Windows) and pass it to the engine.
- **API keys:** the same as the web app and the CLI: pasted on the first-run screen (13) or in
  Settings (9), checked with the provider, saved by `saveKey()` in `~/.hierieschat/config.json`
  (readable only by the user) and loaded by `applyCredentials()`. Real environment variables
  still win. A key saved by `h-chat login` works in the app, and the other way round.
- Settings and sessions stay in `~/.hierieschat`, shared with the CLI, so a session started in
  the terminal can be resumed in the desktop app and back.

**Packaging**
- electron-builder: `appId` `com.hieriestech.hieriescode`, `productName` `HieriesCode`.
- Targets: Windows NSIS installer (x64 and arm64), macOS dmg (universal), Linux AppImage and deb.
- Icons from the halo H, concept A, on an ivory rounded square: 1024 px master, then `.ico`,
  `.icns` and PNG sizes; small sizes drop the wings (as the logo sheet says).
- Code signing (Windows certificate or Azure Trusted Signing; Apple Developer ID plus
  notarization) and auto-update (electron-updater from GitHub Releases) are wired up but
  switched off until the certificates exist. Unsigned builds are fine for internal testing.

## Design tokens (light)

| Token | Value | Use |
|---|---|---|
| `bg` | `#FBF9F4` | app background |
| `sidebar` | `#F5F1E6` | sidebar, user message blocks, chips |
| `surface` | `#FFFFFF` | cards, composer, popovers |
| `border` | `#E6E0D0` | 1 px hairlines |
| `text` | `#14213D` | headings and body (Deep Navy) |
| `muted` | `#5B6478` | secondary text, icons |
| `faint` | `#646C82` | hints, timestamps (darkened from `#8A93A8` to meet 4.5:1 on every background) |
| `gold` | `#B8963E` | logo, icons, focus ring |
| `goldText` | `#806423` | gold text and links (darkened from `#8A6C22` to meet 4.5:1 on the sidebar and `goldTint` too) |
| `goldTint` | `#FBF3DC` | selected rows, highlighted items |
| `primary` | `#14213D` on `#F5F1E6` | primary buttons, send button |
| `success` / tint | `#3E7A2A` / `#E8F3E1` | success, Auto mode, added diff rows |
| `danger` / tint | `#B03030` / `#F8E3E1` | errors, UltraCode, removed diff rows |
| `plan` / tint | `#1F6F6F` / `#E3F1F0` | plan mode only |
| `code` | `#F7F4EC` | code blocks and inline code |

Fonts: Inter (UI), Space Grotesk (headings, wordmark), JetBrains Mono (code, paths, commands).
8 px grid; radius 12 cards, 8 controls, 16 composer; one soft shadow, on the composer only.
Logo on light: navy bars, `#B8963E` halo and wings; below 32 px drop the wings. Make it an SVG
component (the existing `assets/logo.svg` / `assets/icon.svg` may be reused if they match concept A).

## Screens and what each needs

| # | Screen | Built from |
|---|---|---|
| 01 | Home / new session, recent projects | `listSessions`, server's cwd; "Open another folder" may just take a path for now |
| 02 | Session: user block, folded tool rows, diffs, answer, turn footer | the event stream; group consecutive `read_file`/`search`/`list_dir` into "Explored…" |
| 03 | Working: status strip, tasks card, queue a message, stop | `request_start`/`reply_end`, `todo_write` results, `/interrupt`; queue on the client and send when the turn ends |
| 04 | Permission card | `permission_request` → `/answer` |
| 05 | Plan mode banner and plan card | `mode` event, `plan_request` → `/answer` |
| 06 | `/` command popover | `/api/commands` (built-in, custom and skills); keyboard first |
| 07 | `@` file popover and attachment chips | `/api/files`, then `prepareInput` on the server |
| 08 | Changes panel | collect `edit_file`/`write_file`/`move_file` results per turn; revert can wait (show disabled) |
| 09 | Settings: models and providers, permissions, thinking | `/api/providers`, `setModel`, `setPermissionMode`; paste, replace and remove keys via `PUT`/`DELETE /api/providers/:id/key`; fallback model |
| 10 | States: tool failure, retry countdown, interrupted, disconnected, UltraCode, update | `tool_result.isError`, `retry`, `notice`, SSE reconnect |
| 11 | Narrow window (1024 px): icon rail, overlay panel | responsive layout |
| 12 | HieriesCode desktop window and title bar | Electron shell (phase 6) |
| 13 | First run: connect NVIDIA (checking, refused), "use a different provider" | shown when no provider has a key; `PUT /api/providers/:id/key` |
| 14 | Drag and drop, pasted images, pasted text, file chips | `src/attachments.js`; images go to the model only if it has vision |
| 15 | Rewind to an earlier message | `listTurns`/`undoFrom` in `src/checkpoint.js`, incl. the "changed outside h-chat" conflict |
| 16 | Side question (`/btw`) while a turn runs | `src/btw.js`; not added to the conversation |
| 17 | Model picker: grouped by provider, context/vision/tools badges, effort, show thinking, fallback notice | `src/providers.js`, `setModel`; the fallback line comes from a `notice` event |
| 18 | Session panel: context meter, compact now, mode and model, tasks, changed files, usage | session state, `src/compact.js`, `todo_write` results |
| 19 | Skills in the `/` popover and skill chips; "Loaded skill" row | `src/skills.js`, `expandSlash` |
| 20 | More states: queued messages, context compacted, changes undone, check after edits, no key for this model, empty project | client queue, `compacted` event, `undoLast`, `notice`, missing key in `/api/providers` |

### Where the screens disagree with each other

The screens were made one at a time and drift in places. Build to these rules, not to the
screen that differs:

- **Names:** the app is **HieriesCode** everywhere (sidebar, top bar, title bar, first run).
  Never "HieriesChat Code" (screens 14, 19, 20). The assistant is also called **HieriesCode**
  in the app: message headers, "Allow HieriesCode to run this command?", "Ask HieriesCode…"
  placeholders. "h-chat" and "HieriesChat" are the CLI's names (screens 01, 03, 04, 06–08, 10, 13).
- **Logo:** the halo H with wings (screens 01, 02, 12, 13), not a plain "H" in a navy square.
- **Modes:** Auto, Manual, Plan, UltraCode only. Not "Agent" (08) or "Code" (11). Every
  composer shows the mode pill and the model (17 lacks the mode pill).
- **Colours:** added diff rows are green `#E8F3E1`, never cyan (11, 17). Teal is for plan mode
  only, so branch chips are neutral (14, 17). Selected rows use `goldTint` `#FBF3DC`, not the
  saturated yellow `#FDD676` (sidebar "Today" rows, the 14 drop zone).
- **Sidebar:** as in 01, 02 and 12: New session, project picker, sessions under small
  Today / Yesterday / Earlier headings, Settings at the bottom. No account avatar ("AK").
- **Top bar:** session title, folder and branch chips on the left; Changes / Plan / Files (and
  Session, from 18) tabs belong to the side panel only, not repeated in the top bar (05, 08).
  Settings has no panel tabs (09). Never the wordmark in place of the session title (04, 06–09).
- **Tasks:** a card at the top of the turn while it runs (03) and in the Session panel (18), not
  a floating card over the conversation (16).
- **Changes:** no checkboxes, "Accept all" (11) or "Ready to apply" (06): edits are already on
  disk. The panel offers Revert (undo) only.

Keyboard: Enter sends, Shift+Enter new line, Shift+Tab cycles Auto → Manual → Plan (as in the
CLI; UltraCode only from the mode menu, with a confirm), Esc stops the turn or closes a popover,
1/2/3 answer an approval card. Every control reachable by keyboard, visible focus ring in `gold`.

## Build order

Ship each phase working end to end before starting the next.

1. **Engine bridge:** the approval refactor (terminal unchanged), `src/server.js`, `h-chat web`,
   token and origin checks, a bare page that sends a prompt and shows streamed text.
2. **Conversation:** screens 02, 03 and 20a–b: message blocks, Markdown, tool rows, diffs,
   status strip, stop, queue, compaction.
3. **Decisions:** screens 04 and 05: permission and plan cards, mode pill, plan banner.
4. **Composer and navigation:** screens 01, 06, 07, 13, 14, 17, 19: first run, home, sidebar
   sessions, resume, `/` and `@`, skills, attachments, model picker.
5. **Panels and settings:** screens 08, 09, 10, 11, 15, 16, 18, 20c–f.
6. **HieriesCode desktop:** Electron shell, engine in a utility process, preload, title bar
   (screen 12), native folder picker, PATH fix, installers for all three platforms.
7. **Release plumbing (when certificates exist):** signing, notarization, auto-update.

## Testing

- Server (`node --test`, in `test/`): token required, wrong `Origin`/`Host` rejected, bound to
  127.0.0.1, SSE delivers events in order, a permission request waits for `/answer` and resumes,
  interrupt aborts the turn, API keys never appear in any response, a key the provider refuses
  is not saved, and a saved key is written to `config.json` and shown only masked afterwards.
- The approval refactor: existing `test/tty.test.js` and `test/core.test.js` still pass, plus a
  test that the terminal renderer turns a `permission_request` into the same box as before.
- Front end (Vitest + Testing Library in `web/`): tool-row grouping, diff rendering, composer
  keyboard behaviour, approval card answers.
- One end-to-end smoke test is welcome but optional.
- Desktop: a Playwright-for-Electron smoke test that launches the app, waits for the engine,
  sends a prompt to a stubbed provider and sees the reply; plus checks that the renderer has no
  `require`/`process`, that navigation to an outside URL is blocked, and that the wordmark reads
  "HieriesCode".
- Run `pnpm test` and the web tests and report the results.

## Out of scope for now

- Dark mode, accounts, cloud hosting, multi-user, mobile layouts below 1024 px.
- Showing a saved key in full, or storing keys anywhere other than `~/.hierieschat/config.json` (the desktop app: its encrypted vault).
- Project templates (the "empty project" state in 20f only offers to start a session), redo after
  an undo, and accepting or staging changes: the agent writes files directly, so the only
  actions on changes are revert (undo) and rewind.
- Changing permission rules, provider code, CLI commands, flags or settings names.
- A Rust/Tauri shell, Mac App Store builds.

## Deliver

Small commits, one per phase step, each with tests. At the end: what works per screen, what you
left out or simplified and why, and how to run each build: the web app (`pnpm --dir web build`,
then `h-chat web`) and HieriesCode (`pnpm --dir desktop start`, `pnpm --dir desktop appx`).
