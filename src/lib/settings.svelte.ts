/**
 * Settings that actually change behaviour.
 *
 * Every entry here is wired to something the app really does; nothing is a
 * placeholder. Kept in localStorage so the shape stays cheap to read on boot.
 */

import { DEFAULT_PERIODS, sanitizePeriods, type PeriodGroup } from './schedule-core';

const KEY = 'tk.settings.v2';

export type Theme = 'light' | 'dark';
export type FontScale = 'small' | 'std' | 'large';

/** 惯性任务模板：每天固定要做的事；只存在本机设置里，批量写入时才生成真正任务。 */
export type HabitTask = {
  id: string;
  title: string;
  startMin: number;
  estMin: number;
  note?: string;
  /** 每周哪几天加：1=周一 … 7=周日；老模板没有这个字段时按每天处理。 */
  weekdays: number[];
  /** 法定节假日（休）是否也加；false 时只跳过 holidayInfo.kind==='holiday' 的日期。 */
  includeHolidays: boolean;
};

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
  /** 课表微信分享链接；只存本机 localStorage，不写死在代码里。 */
  scheduleUrl: string;
  /** 节次/固定时间段，可由用户在设置里手动改。 */
  periods: PeriodGroup[];
  /** 最近一次课表同步完成时间（ISO），用于 04:00/16:00 补同步判断。 */
  lastScheduleSync: string;
  /** 惯性任务：设置页维护，按日期范围批量加到每天。 */
  habits: HabitTask[];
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
  scheduleUrl: '',
  periods: DEFAULT_PERIODS.map((p) => ({ ...p })),
  lastScheduleSync: '',
  habits: [],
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
    if (typeof p.scheduleUrl === 'string') settings.scheduleUrl = p.scheduleUrl;
    settings.periods = sanitizePeriods(p.periods);
    if (typeof p.lastScheduleSync === 'string') settings.lastScheduleSync = p.lastScheduleSync;
    if (Array.isArray(p.habits)) settings.habits = sanitizeHabits(p.habits);
  } catch {
    // a corrupt key falls back to the defaults
  }
}

function sanitizeHabits(raw: unknown[]): HabitTask[] {
  const out: HabitTask[] = [];
  raw.forEach((v, i) => {
    const h = v as Partial<HabitTask> | null;
    if (!h || typeof h.title !== 'string' || !h.title.trim()) return;
    const est = Math.max(5, Math.min(24 * 60, Math.round((Number(h.estMin) || 30) / 5) * 5));
    const start = Math.max(0, Math.min(24 * 60 - est, Math.round((Number(h.startMin) || 0) / 5) * 5));
    const title = h.title.trim().slice(0, 200);
    const weekdays = Array.isArray(h.weekdays)
      ? [...new Set(h.weekdays.map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= 7))].sort((a, b) => a - b)
      : [1, 2, 3, 4, 5, 6, 7];
    out.push({
      id: typeof h.id === 'string' && h.id ? h.id : `habit-${Date.now()}-${i}`,
      title,
      startMin: start,
      estMin: est,
      weekdays: weekdays.length ? weekdays : [1, 2, 3, 4, 5, 6, 7],
      includeHolidays: h.includeHolidays !== false,
      ...(typeof h.note === 'string' && h.note.trim() ? { note: h.note.trim() } : {}),
    });
  });
  return out;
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

export function setScheduleUrl(url: string): void {
  settings.scheduleUrl = url.trim();
  save();
}

export function setLastScheduleSync(iso: string): void {
  settings.lastScheduleSync = iso;
  save();
}

export function setHabits(list: HabitTask[]): void {
  settings.habits = sanitizeHabits(list);
  save();
}

export function setPeriodTime(id: string, field: 'startMin' | 'endMin', minutes: number): void {
  const v = Math.max(0, Math.min(24 * 60, Math.round(minutes)));
  settings.periods = settings.periods.map((p) => {
    if (p.id !== id) return p;
    const next = { ...p };
    if (field === 'startMin') next.startMin = v;
    else next.endMin = v;
    return next;
  });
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
