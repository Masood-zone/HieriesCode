import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { setToken, takeTokenFromUrl } from './api';
import { desktop } from './platform';
import { applyTheme, watchSystemTheme } from './theme';
import App from './App';
import '@fontsource-variable/inter';
import '@fontsource-variable/space-grotesk';
import '@fontsource-variable/jetbrains-mono';
import './index.css';

if (desktop) setToken(desktop.token, desktop.folder);
else takeTokenFromUrl(); // before anything renders, so the token leaves the address bar at once
applyTheme(); // the .dark class is already on <html> from theme-boot.js; this keeps it in sync
watchSystemTheme(); // follow the OS while the choice is "system"

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
