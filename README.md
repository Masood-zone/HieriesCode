<p align="center">
  <a href="https://hieriescodesite.vercel.app"><img src="assets/banner.svg" alt="HieriesCode: an AI coding agent that asks before it acts. For the terminal, the browser and Windows." width="100%"></a>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@hieriestechcompany/hierieschat-cli"><img src="https://img.shields.io/npm/v/@hieriestechcompany/hierieschat-cli?label=npm&labelColor=14213d&color=b8963e" alt="npm version"></a>
  <a href="https://github.com/Masood-zone/HieriesCode/releases"><img src="https://img.shields.io/github/v/release/Masood-zone/HieriesCode?filter=desktop-v*&label=Windows&labelColor=14213d&color=b8963e" alt="Latest Windows release"></a>
  <a href="https://github.com/Masood-zone/HieriesCode/actions/workflows/desktop.yml"><img src="https://github.com/Masood-zone/HieriesCode/actions/workflows/desktop.yml/badge.svg?branch=main" alt="Desktop tests"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-b8963e?labelColor=14213d" alt="MIT license"></a>
</p>

<p align="center">
  <a href="https://hieriescodesite.vercel.app"><b>Website</b></a> ·
  <a href="https://hieriescodesite.vercel.app/docs"><b>Docs</b></a> ·
  <a href="https://hieriescodesite.vercel.app/desktop"><b>Windows app</b></a> ·
  <a href="https://hieriescodesite.vercel.app/changelog"><b>Changelog</b></a> ·
  <a href="https://hieriescodesite.vercel.app/support"><b>Support</b></a>
</p>

# HieriesCode

Describe what you want in plain language. HieriesCode reads your project, edits and creates files, runs commands, and asks before anything risky. Use it in your **terminal**, in your **browser** or as a **Windows app**. All three run the same agent, called HieriesChat; its command is `h-chat`.

- **You stay in control.** See every edit as a diff, undo a reply's file changes, and choose [how much it may do on its own](#permission-modes).
- **It checks its work.** After a change it runs your tests or type-check, and fixes what fails.
- **It can delegate.** [Cavalry and Infantry](#cavalry-and-infantry-agents-that-delegate) agents take on parts of a large task, each in its own context.
- **Your choice of model.** NVIDIA NIM by default, [other online providers](#providers-and-models), or a model on your own computer with Ollama or LM Studio.

## Get started

| | How | You need |
|---|---|---|
| **Windows app** | [Download the installer](https://hieriescodesite.vercel.app/desktop), open it and pick a folder | 64-bit Windows 10 (version 1809) or newer |
| **Terminal** | Install the package, then run `h-chat` | Node.js 20.12 or newer |
| **Browser** | Install the same package, then run `h-chat web` | Node.js 20.12 or newer |

For the terminal and the browser:

```bash
npm install -g @hieriestechcompany/hierieschat-cli
h-chat login    # paste a free NVIDIA key, or: h-chat login <provider>
cd your-project
h-chat          # in the terminal
h-chat web      # or in your browser
```

## What's new

- **HieriesCode for Windows 1.0.0**: the agent in its own window, with no terminal needed. [More below](#use-it-as-a-windows-app).
- **A website**: docs, downloads, changelog and support at [hieriescodesite.vercel.app](https://hieriescodesite.vercel.app).
- **2.14**: pasted images are scaled down before sending, and described in text for models that can't read them.
- **2.13**: reads the code around a change, keeps edits small, checks its own work, and opens the pages it builds in a browser to look at them.

Every release is in the [changelog](https://hieriescodesite.vercel.app/changelog).

## Contents

- **Use it**: [Install the package](#install-the-package) · [Log in](#log-in-once) · [Terminal](#use-it-in-the-terminal) · [Browser](#use-it-in-the-browser) · [Windows app](#use-it-as-a-windows-app)
- **The agent**: [What it can do](#what-it-can-do) · [Permission modes](#permission-modes) · [Cavalry and Infantry](#cavalry-and-infantry-agents-that-delegate) · [Attaching files](#attaching-files) · [Saved conversations](#conversations-are-saved)
- **Set it up**: [Rate limits](#rate-limits) · [Providers and models](#providers-and-models) · [Configuration](#configuration) · [Customizing](#customizing)
- **Build on it**: [Scripting](#scripting-print-mode-json-piping) · [Agent SDK](#agent-sdk) · [IDE integrations](#ide-integrations) · [Development](#development)

## Install the package

For the terminal and the browser. The [Windows app](#use-it-as-a-windows-app) has its own installer.

You need **Node.js 20.12 or newer** (<https://nodejs.org>). Check with `node -v`.

Install it **globally**. Keep the `-g`:

```bash
npm install -g @hieriestechcompany/hierieschat-cli
```

The `-g` (global) flag installs the `h-chat` command (`hieries` is an alias) on your PATH, so you can run it from **any folder** on your machine, in any terminal. Without `-g`, npm only adds the package to the `node_modules` of the folder you happen to be in, and typing `h-chat` gives "command not found".

Other package managers, also global:

```bash
pnpm add -g @hieriestechcompany/hierieschat-cli
yarn global add @hieriestechcompany/hierieschat-cli
```

Check that it worked:

```bash
h-chat --version
```

**If `h-chat` is not found after installing:**

- Open a new terminal window, so it picks up the updated PATH.
- Run `npm prefix -g`. The `bin` folder inside it (on Windows, that folder itself) must be on your PATH.
- **macOS/Linux: `EACCES` permission error?** Don't use `sudo`. Point npm at a folder you own, then install again:

  ```bash
  mkdir -p ~/.npm-global && npm config set prefix ~/.npm-global
  echo 'export PATH="$HOME/.npm-global/bin:$PATH"' >> ~/.bashrc   # or ~/.zshrc
  source ~/.bashrc
  npm install -g @hieriestechcompany/hierieschat-cli
  ```

  A Node version manager such as [nvm](https://github.com/nvm-sh/nvm) avoids this problem altogether.
- **pnpm: "Unable to find the global bin directory"?** Run `pnpm setup` once, open a new terminal, and install again.

## Log in (once)

`h-chat` won't start until you log in with an API key. Every user brings their own free NVIDIA key:

1. Sign in at <https://build.nvidia.com>.
2. Open any model page and click **Get API Key**. Keys start with `nvapi-`.
3. Run:

```bash
h-chat login
```

Paste the key when asked (it shows as `***`). It is checked with NVIDIA and saved to `~/.hierieschat/config.json`, readable only by you. It is never stored in your projects, and `.env` files are not read.

| Command | What it does |
|---|---|
| `h-chat login` | Log in to NVIDIA NIM (paste your key) |
| `h-chat login <provider>` | Log in to another provider or web search, e.g. `h-chat login groq`, `h-chat login tavily` |
| `h-chat login nvidia-<name>` | Add an extra NVIDIA key, used as provider `nvidia-<name>` |
| `h-chat login --token <key>` | Log in without a prompt (also: `echo $KEY \| h-chat login`) |
| `h-chat whoami` | Show which providers you are logged in to |
| `h-chat logout [provider]` | Forget a saved key (all of them without a provider) |

On CI or in containers, set the key as an environment variable instead (`NVIDIA_API_KEY`, `GROQ_API_KEY`, …). An environment variable overrides the saved key.

## Use it in the terminal

Run `h-chat` inside the project folder you want to work on. The agent can only touch files inside that folder.

```bash
cd my-project
h-chat
```

| Command | What it does |
|---|---|
| `h-chat` | Start a new conversation in the current folder |
| `h-chat "fix the failing test"` | Start with a first prompt |
| `h-chat -c` | Continue the most recent conversation here |
| `h-chat resume` | List saved conversations and pick one |
| `h-chat resume <id>` | Continue a conversation by ID (the last 6 characters are enough) |
| `h-chat sessions` | List saved conversations with their IDs |
| `h-chat providers` | Show providers and whether you are logged in to each |
| `h-chat models [provider] [all] [filter]` | List a provider's models |
| `h-chat keys` / `h-chat keys test <a> <b>` | Show your NVIDIA keys and the key pool; check whether two keys have separate rate limits |
| `h-chat skills list \| add \| remove` | Manage skills (see [Skills](#skills)) |
| `h-chat update` | Update to the newest version |
| `/update` (in a session) | Install the newest version without leaving; then exit and start h-chat again. `h-chat web` offers an "Update now" button and restarts itself (set `HIERIES_NO_SUPERVISOR=1` to run without the restart wrapper) |
| `h-chat --help` / `--version` | Show all options / the version |

### Inside a session

| Input | What it does |
|---|---|
| `/help` | All commands and shortcuts |
| `/resume [id]` | Switch to an earlier conversation |
| `/clear` | Start a new conversation (the old one stays saved) |
| `/home` | Back to the home screen; your next message carries on the same conversation |
| `/compact [focus]` | Summarize the conversation to free up context; optional text says what the summary should focus on |
| `/think` | Show or hide the model's reasoning. `/think auto` turns automatic skipping on or off (see below) |
| `/undo` | Put back every file the last reply changed (files it created are removed) |
| `/rewind` | Pick an earlier message and put the files back to how they were before it. `Esc` `Esc` on an empty prompt opens it |
| `/model [name]` | Pick or switch the model (saved as your default). A model not in your list yet is added to it |
| `/models [provider] [filter]` | Browse a provider's live model list |
| `/providers` | Show providers and login status |
| `/plan [task]` | Turn on plan mode (and start planning a task); `/plan` again shows the plan, `/plan off` leaves |
| `/mode [name]` | Switch permission mode |
| `/status` | Model, context used, requests used this minute |
| `/stats` | Tokens, cached input, time to first token, tokens per second, retries and fallbacks this session |
| `/agents` | The Cavalry and Infantry sent this session, the requests this minute by who made them, and the agent types you can send |
| `/effort low\|medium\|high` | How hard the model thinks, for models that have a setting (Anthropic also takes `xhigh`, `max`); `/effort off` goes back to the model's default |
| `/config` | Show the settings in effect |
| `/id` | Show this conversation's ID |
| `/btw <question>` | A quick side question, answered without tools and kept out of the conversation. Works while a reply is running |
| `Esc` or `Ctrl+C` | Interrupt the current answer; `Ctrl+C` twice at the prompt to quit |
| `Shift+Enter` | New line in your message. `Ctrl+J` and `\` at the end of a line do the same in any terminal; run `/terminal-setup` if Shift+Enter sends instead |
| `@` | List the files and folders here: ↑ ↓ to choose, Tab or Enter to insert (a folder opens it) |
| `/` in the middle of a message | List your skills and custom commands, so you can name one in a request ("build a pricing page with /frontend-design"). Works while a reply is running too |
| Paste or drag a file in | Images become `[Image #1]` and are sent to the model as pictures; other files become `[File #2 name]` (files inside the project become `@path`), and PDF, Word, Excel, PowerPoint and zip files are read as text ([Attaching files](#attaching-files)); text of 2+ lines becomes `[Pasted text #3 +40 lines]`. Delete a chip to drop it |
| `Alt+V` (or `Ctrl+V` where the terminal passes it on) | Attach the image (or the files) on the clipboard, e.g. a screenshot |
| Typing while a reply runs | **Enter** queues your message; queued messages are sent together when the reply finishes. **Backspace** on an empty line takes the last one back to edit; **Esc** still interrupts |
| `Shift+Tab` | Cycle modes: Auto → Manual → Plan |

**Full screen.** `h-chat` opens full screen: a home screen with the input in the middle, then, once you send a message, the conversation with the input pinned to the bottom and a sidebar on the right (title, context used, mode and model, changed files, todos). **Ctrl+B** shows or hides the sidebar (it hides itself in windows under about 110 columns); the **mouse wheel** or **PgUp/PgDn** scrolls back. Because the mouse is used for scrolling, hold **Shift** while dragging to select text. `h-chat --inline` (or `"tui": false` in settings) keeps the classic scrollback mode, where `/btw` and taking back a queued message with Backspace also work.

Menus (permission prompts, plan approval, `/mode`, `/model`, `/theme`, `/resume`) work with the arrow keys: **↑ ↓** to move, **Enter** to pick, a number to pick at once, **Esc** to cancel.

The prompt grows with what you type: long lines wrap, the frame and status line stay under the last row, and the message shows in full in the transcript.

**Images and files.** Every model is sent images as pictures (PNG, JPEG, GIF, WebP). Before sending, big images are scaled down to at most 1568 px on the longer side and re-encoded (the copy goes in `~/.hierieschat/images/sent/`; your file is not changed), and only the 8 most recent images go as pictures, older ones as a note with their path. A model with `"vision": false` in its `modelOptions` gets a text description of each image instead, written once by the `"visionModel"`. If a request with images fails (for example a 503 from NVIDIA NIM), it is retried once, then sent with descriptions instead, and that model gets descriptions for the rest of the session. Videos are attached by path only: the model can use its tools on them. The attachments in one message can add up to 16 GB. Clipboard images are saved to `~/.hierieschat/images/`.

**Quick edits skip thinking.** A short, clear edit such as "make the submit button blue" runs with extended thinking off and low effort, so it is done in seconds. Questions, bugs, refactors, multi-step or project-wide work keep your normal setting, and "think hard" (or "ultrathink") in a message asks for more. Turn this off with `/think auto` or `"autoThinking": false`.

**Undo.** Every file the agent writes, edits, appends to or moves is recorded per reply. `/undo` puts back the last reply's changes; `/rewind` (or `Esc` `Esc`) lets you pick how far back. If you changed one of those files yourself since, it asks before overwriting your changes. The model is told what was undone. Checkpoints last for the running session (not after `/resume` in a new process), and changes made by shell commands are not undone.

## Use it in the browser

The web app ships with the package. There is nothing else to install: after `npm install -g`, run this in the project you want to work on:

```bash
cd your-project
h-chat web
```

It starts HieriesCode on your own computer and opens it in your browser. It runs the same agent as the terminal and uses the same keys, settings and saved conversations, so you can start a task in one and continue it in the other.

What you get:

- **Conversation view** with streamed replies, tool calls, diffs of every edit, and approval prompts you answer with a click (including plan approval in Plan mode).
- **Cavalry and Infantry cards**: when the model delegates, each agent appears where it was sent, with its live state (queued, working, waiting for the rate limit or for your approval, done), the files it owns, its work, its report and a Stop button. Infantry cards sit inside the Cavalry card that sent them.
- **Sessions sidebar**: your saved conversations grouped by Today / Yesterday / Earlier, a project picker, and **Open another folder…** to switch projects without restarting.
- **Side panel** with four tabs: **Session** (context used, mode and model, the **Forces** tree of running agents, tasks, tokens, speed, cache use, and requests this minute split by you, Cavalry and Infantry), **Changes** (every changed file, with a button to put them all back), **Plan** and **Files**.
- **Composer** with `@` file mentions, `/` commands and skills, files of any kind by paste, drag-and-drop or the paperclip (each uploads at once, with progress), a mode switch (Auto, Manual, Plan, and UltraCode after a confirmation) and a model picker.
- **Rewind** to an earlier message, putting the files back the way they were before it.
- **Settings**: Models & providers, Permissions & thinking, Cavalry & Infantry (the agent types you can send, and how to add your own), and Skills.
- **First run**: if you haven't logged in yet, it asks for an API key in the page and checks and saves it the same way `h-chat login` does. Keys are only ever shown masked.

| Command | What it does |
|---|---|
| `h-chat web` | Start HieriesCode for the current folder and open it in your browser |
| `h-chat web --port 5000` | Use another port (default 4517; if that is busy, any free port is used) |
| `h-chat web --no-open` | Print the link instead of opening the browser |

**Privacy and safety.** The server listens on `127.0.0.1` only, so no other machine can reach it. The link carries a one-time token, so open the tab it launches (or the printed link) and keep that link private, because it can run commands on your computer. Press **Ctrl+C** in the terminal to stop it.

Run `h-chat web` again in another folder and it opens the HieriesCode that is already running on that folder, instead of starting a second one. In the app, press `?` for the keyboard shortcuts; Ctrl/Cmd+K searches your sessions, and Settings can turn on a notification for when a reply finishes or needs approval while you're in another tab.

## Use it as a Windows app

<p align="center">
  <img src="docs/images/windows-app.png" alt="HieriesCode for Windows: a conversation with its edits shown as diffs, and the Changes panel listing two changed files" width="100%">
</p>

The same app in its own window. You don't need Node.js or a terminal to start it.

1. Download the installer from the [website](https://hieriescodesite.vercel.app/desktop) or from [GitHub Releases](https://github.com/Masood-zone/HieriesCode/releases), and run it. It isn't code-signed yet, so Windows may warn about an unknown publisher; each release has a `SHA256SUMS.txt` to check your download against.
2. Pick a project folder.
3. Choose a model: one on your computer through [Ollama](https://ollama.com/download) or [LM Studio](https://lmstudio.ai/download), with no account or key, or an online provider.

What the window adds:

- **Keeps working when you close it.** Running replies continue in the notification area, and Windows tells you when one finishes or needs your approval.
- **Asks before anything goes online.** No message goes to an online provider until you agree, and you can take that back in Settings > General.
- **Encrypted keys.** API keys you add are encrypted with your Windows account.
- **Report and delete.** Report any AI reply, or delete the data the app has saved, from inside the app.
- **Fire built in.** The agent can run small programs in the Fire language, with no access to your files or the network.
- **Tells you about new versions.** It looks on GitHub at start and once a day, and opens the release page. It never installs anything by itself.

It is being prepared for the Microsoft Store and isn't there yet. macOS and Linux versions are planned; until then, use `h-chat web`.

## What it can do

It reads, lists and searches files; creates, overwrites, appends to, edits and moves files; runs shell commands (PowerShell on Windows, bash elsewhere); fetches web pages and searches the web; and renders web pages in a browser to look at them (`render_page`: screenshots at 375, 768 and 1280px plus console errors, failed requests, sideways scrolling and an accessibility scan; it needs [Playwright](https://playwright.dev) in the project or installed globally, and says so when it isn't). Whether it asks first depends on the permission mode.

After it changes files it checks its work: your `verifyCommand` if you set one, otherwise what applies to the files it touched (the type-check for TypeScript, your test script for code, `cargo check` / `go vet` / `pytest` where they apply, nothing for docs). Failures go back to it to fix. For bigger changes it also reviews its own work against your request before it answers.

### Permission modes

| | **Auto** (default) | **Manual** | **Plan** | **UltraCode** |
|---|---|---|---|---|
| Read, list, search files | runs | asks | runs | runs, anywhere on disk |
| Create or edit files in the project | runs | asks | **refused** | runs, anywhere on disk |
| Safe commands (`git status`, `npm test`, `ls`, `tsc`…) | runs | asks | read-only ones run (`git status/diff/log`, `ls`, `cat`, `grep`…); the rest are refused | runs |
| Risky or unknown commands (`rm -rf`, `git push`, `npm publish`, `-g` installs, `curl … \| sh`, `sudo`…) | **asks** | asks | refused | runs |
| Web search and fetch | runs | asks | runs | runs |
| `.env` files | blocked | blocked | blocked | **allowed** |

- Start in a mode: `h-chat --mode manual` (or `auto`, `plan`, `ultracode`). `--dangerously-skip-permissions` is the same as `--mode ultracode`.
- Change it in a session: `/mode` (picker) or `/mode manual`. **Shift+Tab** cycles Auto → Manual → Plan. UltraCode is only reachable with `/mode ultracode` or `--mode`, and `/mode` makes you type `yes` first.
- `/mode` saves your choice as the default (`"permissions": { "mode": "auto" }` in `~/.hierieschat/settings.json`), except Plan, which is for one task at a time. A team can set a default per project in `.hierieschat/settings.json`.
- At each prompt you can choose **yes**, **yes for the rest of this session**, or **no, and tell it what to do instead**.
- In Auto mode a command runs on its own only if every part of it (split on `&&`, `;`, `|`) is on the safe list and nothing in it looks destructive. Anything it doesn't recognise asks.

### Plan mode

Use it for bigger changes, when you want to agree on the approach before any file is touched.

1. `/plan add a login page` (or Shift+Tab to **⏸ plan mode on**, then describe the task).
2. HieriesChat explores the project read-only and may ask you questions.
3. It shows the plan and asks **Would you like to proceed?**
   - **Yes, and auto-accept edits** switches to Auto and it starts building.
   - **Yes, and manually approve edits** switches to Manual.
   - **No, keep planning** lets you say what to change; it revises the plan and asks again.
4. Plans are saved to `~/.hierieschat/plans/`. `/plan show` prints the current one; `/plan off` leaves plan mode.

### Safety

- In Auto and Manual, file tools are confined to the folder you started `h-chat` in, and `.env` and `.env.*` files are never read, written or searched.
- **UltraCode turns those guards off.** Use it only in a folder you can afford to lose, or one under git with everything committed.
- Commands time out after 2 minutes, and their output is capped.

## Cavalry and Infantry: agents that delegate

HieriesChat can hand work to agents of its own. Each one works in its own context and returns only a short report, so your conversation stays small however much reading and editing they do.

- **Cavalry** (agents, the generals) take a large objective, such as a feature across many files, a refactor or a migration. A general looks at the project, splits the objective into tasks, sends Infantry for the parts that can be done separately, does tightly connected parts itself, checks the soldiers' work, and reports back.
- **Infantry** (sub-agents, the soldiers) carry out one concrete task. A **scout** (read-only) explores and answers a question. A soldier sent to **write** may change only the files it was given, and nobody else may change them while it works.

The chain of command: **your conversation** can send Cavalry and Infantry, **Cavalry** can send only Infantry, and **Infantry** sends no one. The model decides when to delegate; small edits it still does itself. Several agents sent in one reply work at the same time.

What you see:

- **Terminal**: one line per agent when it starts and when it finishes, indented under whoever sent it, a line when one has to wait (for a free slot, the rate limit or your approval), and a spinner that counts who is working. `/agents` lists them with their state, the requests each made and the files they changed. Approval prompts say which soldier is asking.
- **HieriesCode**: a card per agent, the Forces tree in the side panel, and a Stop button on each running agent (stopping one leaves the others working).

Safety: agents follow your permission mode. In Plan mode only read-only scouts can be sent. `/undo` and Rewind also put back what agents changed. While a soldier works, its files are claimed: a write to them from anyone else is refused with a message naming the soldier.

**Your own agent types.** Besides the built-in `cavalry`, `infantry` (can write) and `infantry-scout` (read-only), you can add types as Markdown files in `.hierieschat/agents/` (per project) or `~/.hierieschat/agents/` (yours). Claude-style agent files in `.claude/agents/` and `~/.claude/agents/` are read too (turn off with `"agents": { "readClaudeDirs": false }`): their `tools:` names (Read, Write, Edit, Bash, Glob, Grep, …) are mapped to HieriesChat's, and an agent whose tools include Write or Edit gets write access. The model sees each type's description and picks one by name:

```markdown
---
name: reviewer
rank: infantry            # cavalry or infantry
access: read              # read or write (Infantry only)
description: Reviews a change for bugs and missing tests.
tools: read_file, search  # optional: only these tools
model: nvidia:z-ai/glm-5.3-flash   # optional: run on this model
---
You review code. Look for bugs, unhandled errors and missing tests, and report them with file paths and line numbers.
```

Every custom type can also be called directly with a slash command: `/reviewer fix the login bug` delegates the task to that agent (it appears in the `/` list tagged *agent*).

| Setting | What it does | Default |
|---|---|---|
| `"maxCavalry"` / `"maxInfantry"` | How many work at the same time; more wait in a queue | 2 / 3 |
| `"maxAgentsPerTurn"` | Agents sent in one message, a guard against runaway delegation | 12 |
| `"cavalryMaxSteps"` / `"subagentMaxSteps"` | Model requests one general / one soldier may make | 60 / 30 |
| `"cavalryModel"` / `"infantryModel"` | Models for each rank (then `"auxModel"`, then your main model) | your main model |
| `"agents": { "disabled": ["reviewer"] }` | Hide custom types | none |
| `"agents": { "readClaudeDirs": false }` | Don't read `.claude/agents` folders | true |

## Attaching files

You can attach a file of any kind. HieriesChat works out what it is and gives the model what it can use:

| File | What the model gets |
|---|---|
| Text and code (including CSV, JSON, SVG) | The text. Over about 100,000 characters, the start, and it reads the rest with `read_file` |
| Images (PNG, JPEG, GIF, WebP) | The picture, for models that read images |
| PDF | Claude: the PDF itself (up to 100 pages and 32 MB). Other models: the text, page by page. A scanned PDF with no text gets a note saying so |
| Word (`.docx`), Excel (`.xlsx`), PowerPoint (`.pptx`) | The text: headings and paragraphs; each sheet as a table (first 200 rows); the text of each slide |
| Zip archives | A list of what is inside |
| Audio, video, anything else | Its name, type, size and where it is saved, so the agent can work on it with its tools (for example a command-line converter) |

In **HieriesCode**, drop files on the page, paste them, or use the paperclip. Each one uploads straight away with a progress bar, and its chip then shows what was found (pages, sheets, slides). A file can be up to 8 GB (`"maxUploadBytes"` in settings), and the files in one message up to 16 GB together. Big files are read only as far as needed: a large text file goes in by its start and the model reads on from the file; PDF, Office and zip files over 512 MB are kept and passed by path, without their text. If you press Enter before the uploads finish, the message is sent as soon as they do. Uploads are kept in `~/.hierieschat/uploads/` and deleted with their conversation.

In the **terminal**, drag or paste a file in (or `@path` for project files); PDFs and Office files are read the same way.

## Conversations are saved

Every conversation is saved as you go to `~/.hierieschat/sessions/`, grouped by project folder (the 30 most recent per folder are kept). If you close the terminal or interrupt a task, run `h-chat -c` and type `continue`. Saved conversations contain the files the agent read, and they stay on your machine.

## Rate limits

NVIDIA's free tier allows **40 requests per minute per key**. Every agent step (each tool call round) is one request, for your conversation and for every Cavalry and Infantry agent alike.

All of them share **one request queue per key**, so together they never go over the limit:

- A request takes its slot before it is sent. Requests that have to wait are let through one at a time as the minute frees up, never in a burst.
- **Your conversation goes first.** Infantry can't use the last 4 slots of each minute and Cavalry the last 2, so the conversation you're watching never freezes behind agents working in the background.
- The count is **shared between h-chat processes** (a small file per key in `~/.hierieschat/rate/`), so the terminal, HieriesCode and several terminals together stay under 40 too.
- If the server still says to wait (another tool using the same key), h-chat waits as long as it says and retries.

`/agents` in the terminal and the side panel in HieriesCode show the requests this minute, how many are waiting, and who made them.

**More keys for your agents (optional).** If you have more than one NVIDIA key (`h-chat login nvidia-work`), you can let Cavalry and Infantry spread their requests over them. Your conversation keeps its own key, and each agent request goes to the pooled key with the most room left that minute. List the keys in `.hierieschat/settings.local.json` (or your user settings):

```json
{ "keyPool": ["nvidia", "nvidia-work"] }
```

Several keys from one NVIDIA account may share one limit, so check first: `h-chat keys test nvidia nvidia-work` fills the first key's minute with tiny requests (about 42 in all) and sends one on the second. If the second is refused too, the keys share a limit and the pool is turned off for you. `h-chat keys` shows your keys, their use this minute and the pool. Before using keys from several accounts to get more requests, check that NVIDIA's terms allow it.

## Providers and models

Any OpenAI-compatible provider works. Log in with `h-chat login <provider>`, then pick a model with `-m <provider>:<model>` or `/model`:

| Provider | Log in with | Example model spec |
|---|---|---|
| NVIDIA NIM (default) | `h-chat login` | `nvidia:qwen/qwen4-35b-a3b` |
| Extra NVIDIA keys | `h-chat login nvidia-work` | `nvidia-work:deepseek-ai/…` |
| OpenAI / Anthropic | `h-chat login openai` / `anthropic` | `anthropic:claude-sonnet-5-5` |
| OpenRouter / Groq / Together | `h-chat login openrouter` / `groq` / `together` | `groq:<model>` |
| DeepSeek / Mistral / Gemini | `h-chat login deepseek` / `mistral` / `gemini` | `deepseek` (its default) |
| Ollama / LM Studio (local) | no login needed | `ollama:llama3:8b` |

- `h-chat providers` shows where you are logged in; `h-chat models nvidia llama` lists matching models.
- If an NVIDIA key is refused for a model (401/403), your other NVIDIA keys are tried automatically. Turn this off with `"keyFailover": false` in settings.
- The model must support tool calling. `/model <name>` warns you if it doesn't.
- Set a backup with `"fallbackModel": "nvidia:z-ai/glm-5.3-flash"` in settings. When the main model is busy (429/503), down, unreachable, stalls or refuses your key, h-chat switches to the backup for the rest of that task and goes back to the main model on your next message.
- If a model writes a tool call as `<tool_call>…</tool_call>` text instead of a real call, h-chat runs it anyway. Turn this off per model with `"textToolCalls": false` in that provider's `modelOptions`.

## Configuration

| Setting | How to set | Default |
|---|---|---|
| API keys | `h-chat login`, or environment variables | — |
| Model | `/model`, `-m`, `"model"` in settings, or `HIERIES_MODEL` | `qwen/qwen4-35b-a3b` |
| Max tokens per reply | `HIERIES_MAX_TOKENS` | 65536 |
| Stream idle timeout | `"streamIdleTimeout"` (seconds) or `HIERIES_STREAM_IDLE_MS` | 120 s. A reply that sends nothing for this long is retried (up to 3 times) if nothing has been shown yet |
| Fallback model | `"fallbackModel"` in settings | none |
| Vision model | `"visionModel"`: describes images in text for models that can't read them (see [Images and files](#attaching-files)) | `nvidia:nvidia/nemotron-3.5-super-vl-120b-a12b` when an NVIDIA key is set |
| Helper model | `"auxModel"`: a cheaper model for compaction summaries, and for Cavalry and Infantry unless `"cavalryModel"` / `"infantryModel"` are set | the main model |
| Agents | `"maxCavalry"`, `"maxInfantry"`, `"maxAgentsPerTurn"` and more ([Cavalry and Infantry](#cavalry-and-infantry-agents-that-delegate)) | 2, 3, 12 |
| MCP servers | `.mcp.json` in the project or `~/.hierieschat/mcp.json` ([MCP](#mcp-servers)) | none |
| Claude-style files | `~/.claude/agents`, `~/.claude/commands`, `~/.claude/settings*.json` and the project equivalents are read too; `"commands": { "readClaudeDirs": false }` / `"agents": { "readClaudeDirs": false }` turn that off | on |
| Key pool | `"keyPool": ["nvidia", "nvidia-work"]`: NVIDIA keys Cavalry and Infantry may share ([Rate limits](#rate-limits)) | off |
| Biggest upload | `"maxUploadBytes"` in HieriesCode, per file | 8 GB |
| Planning model | `"planModel"`: used while the mode is Plan | the main model |
| Check after edits | `"verifyCommand"`, e.g. `"pnpm test"`: runs when the model has changed files and says it's done; failures go back to it (`"verifyMaxAttempts"`, default 2). Unset: a check is picked from the files changed (type-check, test script, `cargo check`, `go vet`, `pytest`; nothing for docs), only when the mode would run it without asking, with 1 fix attempt. `false` turns checking off | picked per change |
| Self-review | Before finishing a turn that changed files (not quick edits), the model checks its work against the request. `"selfReview": false` turns it off | on |
| Clearing old tool output | At 50% of the context window, old file reads and command output are replaced by a short note (the last 8 stay). `"pruneToolResults": false` turns it off; `"pruneThreshold": 0.5` tunes it. Anthropic does this on its server instead | on |
| Prompt style | `"promptStyle": "compact"` gives smaller models shorter rules (or `promptStyle` in a model's `modelOptions`) | `full` |
| Project snapshot | Git branch, package manager, scripts and the top of the folder tree go into the system prompt. `"projectSnapshot": false` turns it off | on |
| Effort | `"effort"` in settings, or `/effort` | model default |
| Thinking shown | `/think`, `--thinking` / `--no-thinking` | on |
| Skip thinking on quick edits | `/think auto`, `"autoThinking": false` | on |
| Models that read images | `"vision": false` in a model's `modelOptions` turns images off for it; it gets descriptions from `"visionModel"` instead | all models |
| Full screen | `"tui": false`, `--inline` or `HIERIES_INLINE=1` for the classic scrollback mode | on |
| Data folder | `HIERIES_CONFIG_DIR` | `~/.hierieschat` |

Settings files: `~/.hierieschat/settings.json` (yours), `.hierieschat/settings.json` (per project, commit it) and `.hierieschat/settings.local.json` (per project, personal). Later files win; `/config` shows what is in effect.

## Scripting: print mode, JSON, piping

```bash
h-chat -p "summarize src/api.js"                        # answer once, print it, exit
h-chat -p --output-format json "list the TODOs"          # one JSON object: result, session_id, usage…
h-chat -p --output-format stream-json "fix the tests"    # NDJSON events as they happen
cat error.log | h-chat -p "why does this fail?"          # piped input is added to the prompt
h-chat -c -p "and now add a test for it"                 # continue the last conversation
```

In print mode nobody can answer permission prompts, so whatever the mode would ask about is refused. In Auto that is only risky commands; in Manual it is everything. Allow more with `--allowedTools "run_command"` or `--mode ultracode`. `-r <id>`, `-m <model>`, `--max-turns <n>` and `--append-system-prompt <text>` work in both modes. With `--mode plan` the plan is printed and nothing is changed.

## Customizing

| Feature | How |
|---|---|
| Themes | `/theme` (dark, light, halo, halo-light, ocean, forest, purple, high-contrast, mono), or `--theme` |
| Project memory | `/init` writes `HIERIES.md`; `/memory add <note>`. Also reads `~/.hierieschat/HIERIES.md` and `HIERIES.local.md`, and falls back to `AGENTS.md` / `CLAUDE.md` |
| Custom commands | Markdown files in `.hierieschat/commands/` or `~/.hierieschat/commands/`; `/name args`, with `$ARGUMENTS` and `$1…$9` in the file |
| Skills | Folders with a `SKILL.md` (see below); `/skills`, `/skills new <name>`, `/skills add <list>`, `/<skill> <task>` |
| Hooks | `hooks` in settings (see below); `/hooks` lists them |
| File mentions | `@src/app.js` or `@src/app.js#L10-40` attaches a file to your message |
| Update notices | A line over the input says when an update is available (checked at most every 12 hours). Turn it off with `"autoUpdateCheck": false` or `HIERIES_NO_UPDATE_CHECK=1` |
| Long tasks | No limit on steps per task: the agent keeps going until it's done (Esc / Ctrl+C stops it). `--max-turns <n>` or `"maxTurns"` in settings sets a cap |
| Auto-compact | At 80% of the model's context window, the older part of the conversation is summarized so the task can continue. Turn off with `"autoCompact": false` (or `HIERIES_AUTO_COMPACT=0`); tune with `"autoCompactThreshold": 0.8` and `"contextWindow"` |

Model requests are built to make good use of the providers' prompt caches: the system prompt and tool list stay the same for the whole conversation (the permission mode is told in a note on your message instead), and old output is cleared in one go rather than bit by bit. `/stats` shows how much input was served from cache.

`search` uses [ripgrep](https://github.com/BurntSushi/ripgrep) when `rg` is installed (faster, and it skips what `.gitignore` lists), otherwise its built-in search. `HIERIES_NO_RIPGREP=1` forces the built-in one.

The `anthropic` provider talks to the Messages API directly through `@anthropic-ai/sdk`: prompt caching, adaptive thinking (shown when `/think` is on), effort, server-side clearing of old tool results, and server-side fallbacks when a request is declined on safety grounds (`"anthropicFallbacks": false` turns those off).

Web search uses Brave (`h-chat login brave`) or Tavily (`h-chat login tavily`) when you are logged in to one, otherwise DuckDuckGo, which often rejects automated requests.

### Skills

A skill is a playbook the model loads when a task matches it. HieriesChat ships with its own skills (`project-architecture`, `frontend-design`, `web-app-scaffold`, `debugging`, `testing`, `code-review`, `git-workflow`, `api-design`, `skill-creator`) plus a set from [claude-code-templates](https://www.aitmpl.com) (senior-backend/frontend/fullstack/security, typescript-expert, nextjs-best-practices, postgres-best-practices, docker-expert, mcp-builder and more). `h-chat skills list` shows them all. Add your own:

```
.hierieschat/skills/<name>/SKILL.md     project skills (win over the rest)
~/.hierieschat/skills/<name>/SKILL.md   your skills
.claude/skills, ~/.claude/skills         read too, so existing Claude-style skills work
```

A `SKILL.md` looks like this:

```markdown
---
name: deploy-checklist
description: Use when deploying or releasing this app.
---
1. Run the tests…
```

Install skills from claude-code-templates by pasting the catalog's install command, or only its skill list:

```bash
h-chat skills add "npx claude-code-templates@latest --skill development/senior-backend,productivity/humanizer"
h-chat skills add development/docker-expert,development/mcp-builder --project   # into .hierieschat/skills
h-chat skills remove docker-expert
```

Without a flag, skills go to `~/.hierieschat/skills`. Nothing in a skill is run during install. Skills whose licence forbids redistribution are skipped. The catalog downloads through GitHub's API (60 anonymous requests an hour); if a long list hits the limit, run the same command again later and only the missing skills are fetched.

Settings: `"skills": { "readClaudeDirs": false, "disabled": ["git-workflow"], "paths": ["../shared-skills"] }`.

The same catalog installs the other component kinds. `h-chat add "<npx line>"` (or `/add <npx line>` in a session) works out the kind from the flag and puts it where HieriesChat reads it:

```
h-chat add "npx claude-code-templates@latest --command git-workflow/commit"   → commands (invoked as /commit)
h-chat add "npx claude-code-templates@latest --agent data-ai/reviewer"       → agent types (sent with send_infantry/send_cavalry, or /reviewer)
h-chat add "npx claude-code-templates@latest --mcp filesystem/filesystem-access" → .mcp.json (see below)
h-chat add "npx claude-code-templates@latest --hook git-workflow/smart-commit"  → hooks in settings.json
h-chat add "npx claude-code-templates@latest --setting common/…"                → settings merged in
```

Add `--project` to install into the project instead of your home folder. Claude Code **mods** (TypeScript function-hook plugins) are not supported: they run inside Claude Code's own engine, not here — use hooks for the same automation.

### MCP servers

Servers in `<project>/.mcp.json` or `~/.hierieschat/mcp.json` (`{ "mcpServers": { "name": { "command", "args", "env"?, "cwd"? } } }`) are spawned on first use and speak MCP over stdio. Their tools appear to the model as `mcp__<server>__<tool>` and follow your permission mode and deny list like any other tool. A server that fails to start is skipped with a warning — it never blocks the conversation. `/mcp` lists the configured servers.

### Hooks and permissions

```json
{
  "permissions": { "allow": ["read_file", "web_fetch"], "deny": ["run_command"] },
  "hooks": {
    "PreToolUse":  [{ "matcher": "run_command|Bash", "command": "node scripts/check-command.js" }],
    "PostToolUse": [{ "matcher": "write_file|edit_file", "command": "npx prettier --write ." }],
    "SessionStart": [{ "command": "git status --short" }]
  }
}
```

Events: `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse` and `Stop`. Each hook gets the event as JSON on stdin. Exit code `2` blocks the action, and stderr is passed to the model. For `SessionStart` and `UserPromptSubmit`, stdout is added to the context.

## Agent SDK

The package can also be used from code. It uses the same logins as the CLI.

```js
import { query } from '@hieriestechcompany/hierieschat-cli';

for await (const event of query({
  prompt: 'Find unused exports in src/',
  cwd: '/path/to/project',
  model: 'nvidia:moonshotai/kimi-k3.1-pro',
  permissionMode: 'auto',                                      // 'auto' | 'manual' | 'plan' | 'ultracode'
  allowedTools: ['read_file', 'search'],
  canUseTool: async (name, input) => name !== 'run_command',   // optional approval callback
})) {
  if (event.type === 'result') console.log(event.result);
}
```

The events are the same as `--output-format stream-json`, including `agent_start`, `agent_status` and `agent_end` for Cavalry and Infantry (events from inside an agent carry `agent: { id, rank, parent_id }`). Also exported: `run(options)` (returns only the final result), `providers()`, `listModels(provider)`.

## IDE integrations

Set-up notes for VS Code (a task plus a `Ctrl+Esc` keybinding) and JetBrains (a terminal run configuration) are in the package's `integrations/` folder. Find it with:

```bash
npm root -g     # then open @hieriestechcompany/hierieschat-cli/integrations
```

## Update

```bash
h-chat update
```

or reinstall the latest version globally (keep the `-g`):

```bash
npm install -g @hieriestechcompany/hierieschat-cli@latest
```

Your logins, settings and conversations are kept. `h-chat web` picks up the new web app the next time you start it.

**Windows app:** download the new installer and run it over the old version. Your conversations and settings stay.

## Development

| Folder | What is in it |
|---|---|
| `cli.js`, `src/` | The command line and the agent: models, tools, permissions, sessions, and the local server for the browser |
| `sdk.js` | The [Agent SDK](#agent-sdk) |
| `web/` | The app you see in the browser and in the Windows window |
| `desktop/` | The Windows app around it ([how to build, test and release it](desktop/README.md)) |
| `skills/`, `agents/`, `commands/` | The skills, agent types and commands that ship with it |
| `test/` | Tests for the command line and the agent |

With Node.js and [pnpm](https://pnpm.io) installed:

```bash
pnpm install
pnpm web:build    # build the web app
pnpm test         # test the command line and the agent
pnpm web:test     # test the web app
node cli.js       # run it from source
```

Pushing a `desktop-v<version>` tag builds and tests the Windows app and drafts its GitHub release. The website picks up the download and the changes once the release is published.

## Help

See the [support page](https://hieriescodesite.vercel.app/support) for common problems, or [open an issue](https://github.com/Masood-zone/HieriesCode/issues). Issues are public, so leave out private code and keys. Read the [privacy policy](https://hieriescodesite.vercel.app/privacy).

## License

[MIT](LICENSE)
