// Dark mode before first paint: theme.ts owns the choice afterwards. Must match its KEY. A file of
// its own because the page's security policy (script-src 'self') refuses inline scripts.
try {
  var t = localStorage.getItem('hieries.theme') || 'system';
  var dark = t === 'dark' || (t === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.classList.toggle('dark', dark);
  document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
} catch (e) { /* private mode: stay light until React loads */ }
