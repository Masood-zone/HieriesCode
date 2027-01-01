// Public pages the app points to.
export const LINKS = {
  privacy: 'https://hieriescodesite.vercel.app/privacy',
  issues: 'https://github.com/Masood-zone/HieriesCode/issues',
  ollama: 'https://ollama.com/download',
  lmstudio: 'https://lmstudio.ai/download',
};

/** Open a page in a new tab; the desktop app hands it to the user's browser. */
export const openLink = (url: string) => { window.open(url, '_blank', 'noopener,noreferrer'); };
