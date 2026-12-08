export type Task = {
  id: string;
  title: string;
  startMin: number; // minutes from midnight
  estMin: number;
  spentMin: number;
  done: boolean;
};

// The whole day is schedulable (0:00-24:00) - the work hours are only a default.
export const DAY_START_MIN = 0;
export const DAY_END_MIN = 24 * 60;

/**
 * The sample day, inserted once on a fresh install. Everything else the app
 * shows is read from IndexedDB; there is no mock data left in this module (the
 * old MONTH / TRAVEL / HOURLY_TEMP tables were never rendered and are gone).
 */
export const todayTasks: Task[] = [
  { id: 't1', title: '站会', startMin: 9 * 60, estMin: 30, spentMin: 25, done: true },
  { id: 't2', title: '写方案', startMin: 9 * 60 + 30, estMin: 90, spentMin: 70, done: false },
  { id: 't3', title: '回邮件', startMin: 11 * 60, estMin: 30, spentMin: 15, done: false },
  { id: 't4', title: '审合同', startMin: 14 * 60, estMin: 60, spentMin: 0, done: false },
  { id: 't5', title: '接孩子', startMin: 15 * 60 + 30, estMin: 45, spentMin: 0, done: false },
  { id: 't6', title: '今日复盘', startMin: 18 * 60, estMin: 30, spentMin: 0, done: false },
];

const pad = (n: number) => String(n).padStart(2, '0');

export const isoOf = (d: Date): string =>
  `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

export const fmt = (min: number): string => {
  const h = Math.floor(min / 60);
  const m = min % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
};

export const dur = (min: number): string => {
  const h = Math.floor(min / 60);
  const m = Math.round(min % 60);
  if (!h) return `${m} 分钟`;
  return m ? `${h} 小时 ${m} 分` : `${h} 小时`;
};

export const durShort = (min: number): string => {
  const h = Math.floor(min / 60);
  const m = Math.round(min % 60);
  if (!h) return `${m}m`;
  return m ? `${h}h${m}m` : `${h}h`;
};
