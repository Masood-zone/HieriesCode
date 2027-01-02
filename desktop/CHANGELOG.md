# HieriesCode desktop app: changes

Newest first. The release workflow copies a version's section into its GitHub release, and the website's
changelog page reads it from there. Keep to `### Added` / `### Updated` and one line per `- ` item.

## 1.1.1

A fix for the Windows installer.

### Updated

- Choose any disk or folder when installing on Windows. The installer makes its own HieriesCode folder there, so you no longer create one first.

## 1.1.0

HieriesCode now runs on Mac and Linux as well as Windows.

### Added

- A Mac version, for Apple Silicon and Intel. It stays in the menu bar while replies run.
- A Linux version for Debian and Ubuntu, as a .deb package.
- API keys you add are encrypted with the Keychain on a Mac and the system keyring on Linux.
- On Mac and Linux, the agent finds the tools your terminal finds, such as git and Node.js.

## 1.0.0

The first release: the HieriesChat coding agent in its own window, with no terminal needed.

### Added

- Open a project folder, describe what you want, and see every edit as a diff. Undo a reply's file changes, even several messages back.
- Use a model on your own computer with Ollama or LM Studio, with no account or key. Online providers are optional, and the app asks before anything is sent to one.
- Close the window and running replies continue in the notification area. Windows notifies you when one finishes or needs your approval.
- API keys you add are encrypted with your Windows account.
- Report any AI reply, and delete everything the app has saved, from inside the app.
- The website version tells you when a new version is on GitHub. The Microsoft Store updates its own version.
