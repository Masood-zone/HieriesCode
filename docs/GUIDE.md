# HieriesChat: maintainer notes

This repository is private. Users never clone it: they install the published package with
`npm install -g @hieriestechcompany/hierieschat-cli` and log in with `h-chat login`.
The user guide is [README.md](../README.md); it is the page shown on npmjs.com, so keep it
written for people who only have the installed package (no repo paths, no clone steps).

## Run from source

```bash
pnpm install
pnpm test          # offline tests
node cli.js        # run this checkout
```

A git checkout reads `.env` files (in the folder you run it in, next to `cli.js`, and in
`~/.hierieschat/`), so `hvault pull` here still provides your keys. The published package never
reads `.env` files: it only uses keys saved by `h-chat login` and real environment variables.
`.env` files are never published (only the paths in `"files"` in `package.json` are).

Don't link this checkout globally (`pnpm add -g "link:…"`) on a machine that also has the
published package installed: whichever comes first on PATH wins, and it is easy to end up testing
the wrong one. Use `node cli.js` instead.

## Evals

`pnpm eval` runs real coding tasks against a model and records pass rate, tokens, requests and
failure modes (see `test/evals/README.md`). It makes real API calls. Before a release that touches
the prompt, skills or the agent loop:

```bash
pnpm eval --validate                                   # no model: every check fails on its fixture, passes on its solution
pnpm eval -m nvidia:qwen/qwen4-35b-a3b --runs 3 --compare test/evals/results/<baseline>.json
```

Ship only if the pass rate holds or improves and tokens per passing task don't grow by more than
about 10%. If a rule in the system prompt's judgment block (`JUDGMENT` in `src/agent.js`) costs
more than it gives on small models, move it into a skill.

## Publish a new version

1. Commit everything. `pnpm publish` refuses to run with uncommitted changes.
2. Bump the version in `package.json` (and the version in the README's sample banner).
   npm never accepts the same version twice:
   - `2.0.0` → `2.0.1` for fixes and docs
   - `2.0.0` → `2.1.0` for new features
   - `2.0.0` → `3.0.0` for breaking changes
3. Check what will be published (no `.env`, no tests, no `scripts/`):

   ```bash
   pnpm publish --dry-run
   ```

4. Publish (you must be logged in to npm as a member of the `hieriestechcompany` org; check with `pnpm whoami`):

   ```bash
   pnpm publish
   ```

5. Update your own install: `h-chat update` (or `npm install -g @hieriestechcompany/hierieschat-cli@latest`).
   If npm says the new version doesn't exist yet, add `--prefer-online`: its cached version list is out of date.

Use `pnpm`, not `npm`, inside this folder: `devEngines` in `package.json` makes npm refuse to run here.
