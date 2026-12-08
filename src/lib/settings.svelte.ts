/**
 * Settings that actually change behaviour.
 *
 * Every entry here is wired to something the app really does; nothing is a
 * placeholder. Kept in localStorage so the shape stays cheap to read on boot.
 */

const KEY = 'tk.settings.v2';

export type Theme = 'light' | 'dark';
export type FontScale = 'small' | 'std' | 'large';

export type Settings = {
  defaultEst: number;
  dayBudget: number;
  leadMin: number;
  theme: Theme;
  fontScale: FontScale;
  /** Work window, minutes from midnight. Drawn faintly on the timeline. */
  workStart: number;
  workEnd: number;
  /** Learn from finished tasks instead of asking after every session. */
  autoAdapt: boolean;
};

export const DEFAULT_SETTINGS: Settings = {
  defaultEst: 30,
  dayBudget: 480,
  leadMin: 5,
  theme: 'light',
  fontScale: 'std',
  workStart: 9 * 60,
  workEnd: 18 * 60,
  autoAdapt: true,
};

export const settings = $state<Settings>({ ...DEFAULT_SETTINGS });

export const FONT_PX: Record<FontScale, number> = { small: 14, std: 15, large: 17 };

export function loadSettings(): void {
  try {
    const raw = localStorage.getItem(KEY) ?? localStorage.getItem('tk.settings.v1');
    if (!raw) return;
    const p = JSON.parse(raw) as Partial<Settings>;
    if (typeof p.defaultEst === 'number' && p.defaultEst >= 5) {
      settings.defaultEst = Math.round(p.defaultEst);
    }
    if (typeof p.dayBudget === 'number' && p.dayBudget >= 60) {
      settings.dayBudget = Math.round(p.dayBudget);
    }
    if (typeof p.leadMin === 'number' && p.leadMin >= 0) {
      settings.leadMin = Math.round(p.leadMin);
    }
    if (p.theme === 'light' || p.theme === 'dark') settings.theme = p.theme;
    if (p.fontScale === 'small' || p.fontScale === 'std' || p.fontScale === 'large') {
      settings.fontScale = p.fontScale;
    }
    if (typeof p.workStart === 'number' && p.workStart >= 0 && p.workStart < 24 * 60) {
      settings.workStart = Math.round(p.workStart / 30) * 30;
    }
    if (typeof p.workEnd === 'number' && p.workEnd > 0 && p.workEnd <= 24 * 60) {
      settings.workEnd = Math.round(p.workEnd / 30) * 30;
    }
    if (settings.workEnd <= settings.workStart) settings.workEnd = settings.workStart + 60;
    if (typeof p.autoAdapt === 'boolean') settings.autoAdapt = p.autoAdapt;
  } catch {
    // a corrupt key falls back to the defaults
  }
}

function save(): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...settings }));
  } catch {
    // private mode: the values still hold for this session
  }
}

export function setDefaultEst(minutes: number): void {
  settings.defaultEst = Math.min(24 * 60, Math.max(5, Math.round(minutes / 5) * 5));
  save();
}

export function setLeadMin(minutes: number): void {
  settings.leadMin = Math.min(240, Math.max(0, Math.round(minutes / 5) * 5));
  save();
}

export function setDayBudget(minutes: number): void {
  settings.dayBudget = Math.min(24 * 60, Math.max(60, Math.round(minutes / 30) * 30));
  save();
}

export function setTheme(theme: Theme): void {
  settings.theme = theme;
  save();
}

export function setFontScale(scale: FontScale): void {
  settings.fontScale = scale;
  save();
}

export function setWorkWindow(start: number, end: number): void {
  const s = Math.min(23 * 60, Math.max(0, Math.round(start / 30) * 30));
  const e = Math.min(24 * 60, Math.max(s + 30, Math.round(end / 30) * 30));
  settings.workStart = s;
  settings.workEnd = e;
  save();
}

export function setAutoAdapt(on: boolean): void {
  settings.autoAdapt = on;
  save();
}

export const fmtDur = (min: number): string => {
  const h = Math.floor(min / 60);
  const m = Math.round(min % 60);
  if (!h) return `${m} 分钟`;
  return m ? `${h} 小时 ${m} 分` : `${h} 小时`;
};

/** 570 → "09:30" */
export const fmtClock = (min: number): string =>
  `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
