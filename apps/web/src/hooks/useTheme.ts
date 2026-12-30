import { useCallback, useEffect, useState } from 'react';

export type WorkspaceTheme = 'light' | 'dark';

const STORAGE_KEY = 'yastr_workspace_theme';

function readStoredTheme(): WorkspaceTheme {
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (saved === 'dark' || saved === 'light') return saved;
  } catch {
    // ignore storage errors in restricted contexts
  }
  return 'light';
}

export function applyWorkspaceTheme(theme: WorkspaceTheme): void {
  document.documentElement.dataset.yastrTheme = theme;
}

export function useWorkspaceTheme(): {
  theme: WorkspaceTheme;
  setTheme: (next: WorkspaceTheme) => void;
  toggleTheme: () => void;
} {
  const [theme, setThemeState] = useState<WorkspaceTheme>(() => {
    const initial = readStoredTheme();
    applyWorkspaceTheme(initial);
    return initial;
  });

  useEffect(() => {
    applyWorkspaceTheme(theme);
    try {
      window.localStorage.setItem(STORAGE_KEY, theme);
    } catch {
      // ignore storage errors
    }
  }, [theme]);

  const setTheme = useCallback((next: WorkspaceTheme) => {
    setThemeState(next);
  }, []);

  const toggleTheme = useCallback(() => {
    setThemeState((prev) => (prev === 'light' ? 'dark' : 'light'));
  }, []);

  return { theme, setTheme, toggleTheme };
}
