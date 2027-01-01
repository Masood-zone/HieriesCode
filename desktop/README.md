# HieriesCode desktop app

For Windows, macOS and Debian/Ubuntu.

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
| `pnpm installer` | Build the Windows installer for the website |
| `pnpm dmg` / `pnpm dmg:x64` | On a Mac: build the app for Apple Silicon / Intel |
| `pnpm deb` | On Linux: build the package for Debian and Ubuntu |

To try the Store package before submitting (Windows Developer Mode on, no certificate needed), unpack the `.appx` with `makeappx unpack` into a folder **outside this repo** and run `Add-AppxPackage -Register <folder>\AppxManifest.xml`. Inside the repo, a file missing from the package would go unnoticed, because Node finds the repo's own.

To run the tests against a packaged app, set `HIERIES_TEST_APP` to its program (`HieriesCode.exe`, `HieriesCode.app/Contents/MacOS/HieriesCode` or `/opt/HieriesCode/hieriescode`) and run `node --test test/*.test.mjs`.

## Release a version

1. Raise `version` in `package.json` and add a section for it at the top of `CHANGELOG.md`. Merge to `main`.
2. Tag that commit and push the tag: `git tag desktop-v1.0.0`, then `git push origin desktop-v1.0.0`.
3. The Desktop release workflow tests and builds it on all three systems, then drafts one GitHub release with the downloads, their SHA-256 and the changelog section. If one system fails, there is no draft. Read the draft and press **Publish release**.

The website shows the new download and changes within about 10 minutes of publishing. Apps installed from the website look for new releases at start and once a day (`src/main/update.ts`); they open the release page and never install anything themselves. The Store updates its own copies: upload the run's `store-package-x64` in Partner Center.

## Good to know

- Raise `version` in `package.json` for every submission. The Store refuses a version it has seen.
- `skills.json` lists the skills that ship. Only add one whose licence allows it.
- Nothing may go to an online provider before the user agrees: `../src/online.js` checks every request.
- Fire exists for Windows x64 only. The other apps work without it.
- The Mac app has no Apple certificate yet, so macOS blocks its first start (System Settings > Privacy & Security > Open Anyway) and may ask for the Keychain again after an update. `electron-builder.yml` says what to change once there is one.
- On Linux without a system keyring the app refuses to store API keys (`vault.ts`). Local models need none.
- In the Store package, new files under `AppData` are only visible to the app. The agent is told so (`engine.ts`).
