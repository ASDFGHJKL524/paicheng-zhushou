/**
 * 到点提醒的纯计算部分。
 *
 * 单独拆出来只为一件事：这段逻辑在浏览器里跑不动（`Capacitor.isNativePlatform()`
 * 为 false 时整条路径直接返回），而它恰恰是最容易错、又最安静的部分 —— 时间算错
 * 不会报错，只会"提醒没响"或者"响在错误的时刻"。拆成纯函数后可以用 node 直接
 * 拿真实数据算一遍。
 */
import type { TaskRow } from './db';

export type PlannedNotification = {
  id: number;
  title: string;
  body: string;
  schedule: { at: Date; allowWhileIdle: boolean };
  channelId: string;
};

export const ID_BASE = 1000;

/**
 * 通知渠道 id。带版本号是故意的：Android 的渠道一旦创建，重要度和声音就锁死，
 * 改代码不会生效，只能换一个新 id 让系统按新参数重建。
 *
 * v1 没声音；v2 的 sound 被插件当成 res/raw 文件名、指向不存在的资源，更静默；
 * v3 由 MainActivity.onCreate 用原生代码建（显式设系统默认铃声），JS 不再碰渠道。
 */
export const CHANNEL_ID = 'tk-arrival-v3';
/** 一次最多排这么多条（含明天）。 */
export const MAX_BATCH = 20;

const hhmm = (min: number) =>
  `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;

/** Local midnight + minutes, so the clock time is the user's clock. */
function atMinute(base: Date, minutes: number): Date {
  const d = new Date(base);
  d.setHours(0, 0, 0, 0);
  d.setMinutes(minutes);
  return d;
}

export type PlanInput = {
  /** 正在看的那一天。不是今天就不排（提醒只跟"今天"这一批走）。 */
  iso: string;
  todayIso: string;
  tasks: TaskRow[];
  tomorrowTasks: TaskRow[];
  /** Now, in minutes since midnight. */
  nowMin: number;
  /** 提前多少分钟提醒；0 = 准点。 */
  leadMin: number;
  /** 今天的基准日（本地时区）。 */
  today: Date;
  /** 明天的基准日（本地时区）。 */
  tomorrow: Date;
};

/**
 * 返回这一批要排的提醒。
 *
 * 规则：
 *   · 只看还没开始（提醒时刻已经过的不排，Android 会立刻弹）；
 *   · 已完成的不排；
 *   · 今天没有可排的就整批为空（连明天也不用排 —— 明天打开会重排）；
 *   · 明天的任务一起排，否则"早餐时间的提醒"永远等不到；
 *   · 整批不超过 20 条。
 */
export function planNotifications(input: PlanInput): PlannedNotification[] {
  const { iso, todayIso, tasks, tomorrowTasks, nowMin, leadMin, today, tomorrow } = input;
  if (iso !== todayIso) return [];

  const upcoming = tasks
    // 已经在计时的任务不再提醒到点：人都开始干了，再弹"现在开始"只会打断。
    .filter((t) => !t.done && t.timerStartedAt == null && t.startMin - leadMin > nowMin)
    .sort((a, b) => a.startMin - b.startMin)
    .slice(0, MAX_BATCH);

  if (!upcoming.length) return [];

  const title = (startMin: number) =>
    leadMin > 0
      ? `${hhmm(startMin - leadMin)} · ${leadMin} 分钟后`
      : `${hhmm(startMin)} · 现在开始`;
  const body = (t: TaskRow) => `${t.title}（${hhmm(t.startMin)} 开始）`;

  const todays = upcoming.map((t, i) => ({
    id: ID_BASE + i,
    title: title(t.startMin),
    body: body(t),
    schedule: { at: atMinute(today, t.startMin - leadMin), allowWhileIdle: true },
    channelId: CHANNEL_ID,
  }));

  const later = tomorrowTasks
    .filter((t) => !t.done)
    .sort((a, b) => a.startMin - b.startMin)
    .slice(0, MAX_BATCH - todays.length)
    .map((t, i) => ({
      id: ID_BASE + todays.length + i,
      title: title(t.startMin),
      body: body(t),
      schedule: { at: atMinute(tomorrow, t.startMin - leadMin), allowWhileIdle: true },
      channelId: CHANNEL_ID,
    }));

  return [...todays, ...later];
}
