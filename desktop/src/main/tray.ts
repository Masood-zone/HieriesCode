// The tray icon: what HieriesCode is doing while its window is closed, and how to get back to it.
// Approvals are never answered here: the user has to see the command or the change first.
import path from 'node:path';
import { Menu, nativeImage, nativeTheme, Tray } from 'electron';
import type { Activity, Command, RecentSession } from '../shared/types.js';
import { show as notify } from './notify.js';
import { paths } from './paths.js';
import type { Release } from './update.js';

export interface TrayActions {
  toggle: () => void;
  show: () => void;
  command: (c: Command) => void;
  openRelease: (r: Release) => void;
  stopTurn: (id: string) => void;
  quit: () => void;
}

type Look = 'idle' | 'working' | 'needs-you';
const MAX_TITLE = 48;
const { platform } = process;
const label = (title: string | null): string => {
  const t = (title || 'Untitled session').replace(/&/g, '&&'); // a single & marks a shortcut letter in a menu
  return t.length > MAX_TITLE ? `${t.slice(0, MAX_TITLE - 1)}…` : t;
};

export class AppTray {
  private readonly tray: Tray;
  private sessions: Activity[] = [];
  private recent: RecentSession[] = [];
  private release: Release | null = null;

  constructor(private readonly actions: TrayActions) {
    this.tray = new Tray(this.icon('idle'));
    if (platform !== 'darwin') this.tray.on('click', actions.toggle); // on a Mac a click opens the menu
    nativeTheme.on('updated', this.update);
    this.update();
  }

  setActivity(sessions: Activity[]): void { this.sessions = sessions; this.update(); }
  setRecent(recent: RecentSession[]): void { this.recent = recent; this.update(); }

  setRelease(release: Release): void { this.release = release; this.update(); }

  /** The first time the window closes to the tray, say where it went. */
  explain(): void {
    if (platform !== 'win32') { // only Windows has balloons
      const body = platform === 'darwin'
        ? 'It keeps working in the menu bar. To close it fully, click its icon there and choose Quit.'
        : 'It keeps working in the background. Open HieriesCode again to bring the window back, or choose Quit in its tray menu.';
      notify({ id: 'tray', cwd: '', title: 'HieriesCode is still running', body }, this.actions.show);
      return;
    }
    this.tray.displayBalloon({ title: 'HieriesCode is still running', content: 'It keeps working here in the tray. To close it fully, right-click this icon and choose Quit.', iconType: 'info' });
  }

  destroy(): void {
    nativeTheme.off('updated', this.update);
    this.tray.destroy();
  }

  private look(): Look {
    if (this.sessions.some((s) => s.waiting)) return 'needs-you';
    return this.sessions.some((s) => s.running) ? 'working' : 'idle';
  }

  private icon(look: Look): Electron.NativeImage {
    // macOS colours "template" images itself, to suit the menu bar.
    if (platform === 'darwin') return nativeImage.createFromPath(path.join(paths.trayIcons, `${look}Template.png`));
    // Linux doesn't say how its panel looks; Ubuntu's and GNOME's are dark in both themes.
    const taskbar = platform === 'linux' || nativeTheme.shouldUseDarkColorsForSystemIntegratedUI ? 'dark' : 'light';
    return nativeImage.createFromPath(path.join(paths.trayIcons, `${look}-${taskbar}.png`));
  }

  private readonly update = (): void => {
    const look = this.look();
    this.tray.setImage(this.icon(look));
    const waiting = this.sessions.find((s) => s.waiting);
    const running = this.sessions.filter((s) => s.running);
    this.tray.setToolTip(look === 'needs-you' ? 'HieriesCode: needs your answer' : look === 'working' ? 'HieriesCode: working' : 'HieriesCode');

    const { show, command, openRelease, stopTurn, quit } = this.actions;
    const release = this.release;
    const open = (s: { id: string; cwd: string }) => () => command({ type: 'open-session', id: s.id, cwd: s.cwd });
    const items: Electron.MenuItemConstructorOptions[] = [
      { label: 'Open HieriesCode', click: show },
      { label: 'New session', click: () => command({ type: 'new-session' }) },
    ];
    if (release) items.push({ label: `Get version ${release.version}…`, click: () => openRelease(release) });
    if (waiting) items.push({ type: 'separator' }, { label: `Needs your answer: ${label(waiting.title)}`, click: open(waiting) });
    if (this.recent.length) {
      items.push({ type: 'separator' }, { label: 'Recent sessions', enabled: false });
      for (const s of this.recent) items.push({ label: label(s.title), click: open(s) });
    }
    if (running.length) {
      items.push({ type: 'separator' });
      for (const s of running) items.push({ label: running.length === 1 ? 'Stop current reply' : `Stop: ${label(s.title)}`, click: () => stopTurn(s.id) });
    }
    items.push({ type: 'separator' }, { label: 'Settings', click: () => command({ type: 'settings' }) }, { type: 'separator' }, { label: 'Quit HieriesCode', click: quit });
    this.tray.setContextMenu(Menu.buildFromTemplate(items));
  };
}
