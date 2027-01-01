# HieriesCode for Windows

An Electron window around the same engine (`../src`) and front end (`../web`) as `h-chat web`.

```
src/main      window, tray, notifications, encrypted keys, engine lifecycle
src/preload   window.hieries: the few things the page may ask the shell for
src/engine    runs ../src/server.js in a utility process
test          Playwright on the real app, with a stand-in model provider
store         listing text and notes for Partner Center
```

## Build and test

From the repo root: `pnpm install` and `pnpm web:build`. Then in `desktop/`:

| Command | What it does |
| --- | --- |
| `pnpm install` | Install Electron and the build tools |
| `pnpm fire` | Download the pinned `fire.exe` and check its SHA-256 |
| `pnpm start` | Run the app from source |
| `pnpm test` | Build and run the app's tests |
| `pnpm icons` | Redraw the tray icons, app icon and Store tiles from `../assets` |
| `pnpm appx` / `pnpm appx:arm64` | Build the Store package into `release/` |
| `pnpm installer` | Build the backup installer for the website |

To try the Store package before submitting (Windows Developer Mode on, no certificate needed), unpack the `.appx` with `makeappx unpack` into a folder **outside this repo** and run `Add-AppxPackage -Register <folder>\AppxManifest.xml`. Inside the repo, a file missing from the package would go unnoticed, because Node finds the repo's own.

To run the tests against a packaged app, set `HIERIES_TEST_APP` to its `HieriesCode.exe` and run `node --test test/*.test.mjs`.

## Good to know

- Raise `version` in `package.json` for every submission. The Store refuses a version it has seen.
- `skills.json` lists the skills that ship. Only add one whose licence allows it.
- Nothing may go to an online provider before the user agrees: `../src/online.js` checks every request.
- Fire exists for x64 only. The ARM64 app works without it.
- In the Store package, new files under `AppData` are only visible to the app. The agent is told so (`engine.ts`).
