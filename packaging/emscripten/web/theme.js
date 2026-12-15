// theme.js - Light / Dark / System theme persistence & toggle (synced across tabs).
// Runs immediately on load to avoid a flash of the wrong color scheme.

const STORAGE_KEY = 'self-wasm.theme';
const MODES = ['auto', 'light', 'dark'];
const LABELS = { auto: 'System', light: 'Light', dark: 'Dark' };
const TITLES = {
  auto: 'Theme: follow the system (click for Light)',
  light: 'Theme: Light (click for Dark)',
  dark: 'Theme: Dark (click for System)',
};

export function readTheme() {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    return v === 'light' || v === 'dark' ? v : 'auto';
  } catch {
    return 'auto';
  }
}

export function applyTheme(mode) {
  const m = mode === 'light' || mode === 'dark' ? mode : 'auto';
  const root = typeof document !== 'undefined' ? document.documentElement : null;
  if (root) {
    if (m === 'auto') root.removeAttribute('data-theme');
    else root.dataset.theme = m;
  }
  return m;
}

export function saveTheme(mode) {
  const m = applyTheme(mode);
  try {
    if (m === 'auto') localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, m);
  } catch {
    // storage unavailable (private mode)
  }
  return m;
}

export function bindThemeButton(button, labelEl = null) {
  if (!button) return () => {};

  const sync = (mode) => {
    const m = applyTheme(mode);
    const label = LABELS[m];
    if (labelEl) labelEl.textContent = label;
    button.setAttribute('aria-label', `Theme: ${label}`);
    button.title = TITLES[m];
  };

  sync(readTheme());

  const onClick = () => {
    const cur = readTheme();
    const next = MODES[(MODES.indexOf(cur) + 1) % MODES.length];
    sync(saveTheme(next));
  };
  button.addEventListener('click', onClick);

  const onStorage = (ev) => {
    if (ev.key === STORAGE_KEY || ev.key === null) {
      sync(readTheme());
    }
  };
  if (typeof window !== 'undefined') {
    window.addEventListener('storage', onStorage);
  }

  return () => {
    button.removeEventListener('click', onClick);
    if (typeof window !== 'undefined') {
      window.removeEventListener('storage', onStorage);
    }
  };
}

// Apply stored theme immediately upon module load
applyTheme(readTheme());
