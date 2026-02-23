// ── Theme management ──────────────────────────────────────────────────────────
// Persists preference to localStorage. Applies 'dark' class to <html>.
// Reads system preference as the default.

type Theme = 'light' | 'dark';

function getSystemPreference(): Theme {
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function getStoredTheme(): Theme {
  const stored = localStorage.getItem('theme') as Theme | null;
  return stored ?? getSystemPreference();
}

export function applyTheme(theme: Theme) {
  const root = document.documentElement;
  if (theme === 'dark') {
    root.classList.add('dark');
  } else {
    root.classList.remove('dark');
  }
  localStorage.setItem('theme', theme);
}

export function toggleTheme(): Theme {
  const current = document.documentElement.classList.contains('dark') ? 'dark' : 'light';
  const next: Theme = current === 'dark' ? 'light' : 'dark';
  applyTheme(next);
  return next;
}
