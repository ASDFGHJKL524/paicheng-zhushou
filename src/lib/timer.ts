/**
 * 手动计时的纯计算部分。
 *
 * 为什么要有它：任务经常**提前开始**（计划 9:00，8:40 就动手），而完成时刻 −
 * 计划开始 这种推算会把"提前"算成"超时"。计时器记录的是真实花在这件事上的
 * 墙上时间，是这套应用里唯一可信的"实际用时"。
 *
 * 三条硬规矩，全部落在这里，UI 只调函数：
 *   1. 长度一律由 `Date.now() − startedAt` 现算，**绝不**用 setInterval 累加 ——
 *      WebView 切后台会节流，累加出来的数会少算；
 *   2. 允许**多件任务同时计时**（哥哥要的），所以状态挂在每一行任务上，不是全局；
 *   3. 忘了停就按 `max(估时 × 3, 90 分钟)` 截断并标 `forgot`，截断值不进学习。
 *
 * 这里的函数不碰数据库、不碰 Svelte 状态，所以可以直接用 node 测。
 */

/** 计时状态：任务行上那两个字段。 */
export type TimerFields = {
  /** 任务的预计时长（分钟）：忘记按停的上限按它算。纯计时测试可不给，按 30 分钟兜底。 */
  estMin?: number;
  /** 当前这一段开始的 epoch ms；没有 = 没在跑。 */
  timerStartedAt?: number;
  /** 已经结束的段落累计毫秒。 */
  timedMs?: number;
  /** 自动停掉、判定为"忘记按停"。 */
  forgot?: boolean;
  /** spentMin 是实测还是推算。 */
  spentSource?: 'measured' | 'inferred';
};

/** 忘记停的判定下限：90 分钟。 */
export const FORGET_FLOOR_MIN = 90;
/** 忘记停的判定倍数：估时的 3 倍。 */
export const FORGET_FACTOR = 3;

/** 这件任务最长允许计到多久（毫秒）。 */
export const capMs = (estMin: number): number =>
  Math.max(FORGET_FLOOR_MIN, Math.max(5, estMin) * FORGET_FACTOR) * 60_000;

export const isRunning = (t: TimerFields): boolean =>
  typeof t.timerStartedAt === 'number' && Number.isFinite(t.timerStartedAt);

/** 到现在为止的真实累计毫秒（含正在跑的这段）。 */
export function elapsedMs(t: TimerFields, now: number = Date.now()): number {
  const base = Math.max(0, t.timedMs ?? 0);
  if (!isRunning(t)) return base;
  // 时钟被往回调（改时间、NTP 校正）时不能记负数：那一段当成 0。
  const live = Math.max(0, now - (t.timerStartedAt as number));
  return base + live;
}

/** 已超过上限，该自动停。 */
export const overCap = (t: TimerFields, now: number = Date.now()): boolean =>
  isRunning(t) && elapsedMs(t, now) >= capMs(t.estMin ?? 30);

/** 开始一段：保留已经累计的，不清零（暂停后继续）。 */
export function startRun<T extends TimerFields>(t: T, now: number = Date.now()): T {
  if (isRunning(t)) return t;
  return { ...t, timerStartedAt: now, forgot: false };
}

/** 暂停/停止：把这一段折进 timedMs，清掉 startedAt。 */
export function stopRun<T extends TimerFields>(t: T, now: number = Date.now()): T {
  if (!isRunning(t)) return t;
  const next = { ...t, timedMs: elapsedMs(t, now) } as T & { timerStartedAt?: number };
  delete next.timerStartedAt;
  return next;
}

/**
 * 自动停（超时）：时长**截到上限**，并打上 forgot。
 * 截断是哥哥定的：宁可削掉一次真实超长任务，也不让一次挂机把整周统计带歪。
 */
export function autoStop<T extends TimerFields>(
  t: T,
  now: number = Date.now(),
): T & { forgot: true; timedMs: number } {
  const cap = capMs(t.estMin ?? 30);
  const spent = Math.min(elapsedMs(t, now), cap);
  const next = { ...t, timedMs: spent, forgot: true } as T & {
    forgot: true;
    timedMs: number;
    timerStartedAt?: number;
  };
  delete next.timerStartedAt;
  return next;
}

/** 毫秒 → 分钟（写进 spentMin 的口径：四舍五入到整分钟）。 */
export const msToMin = (ms: number): number => Math.max(0, Math.round(ms / 60_000));

/**
 * 计时读数：`12:34`、`1:02:03`。
 * 暂停时也照常显示累计值，不显示 `--:--`（那会让人以为丢了）。
 */
export function fmtElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const p2 = (n: number) => String(n).padStart(2, '0');
  return h ? `${h}:${p2(m)}:${p2(s)}` : `${p2(m)}:${p2(s)}`;
}

/**
 * 这件任务该不该在轴上显示"计时中"：在跑就算，暂停不算
 * （暂停中的只在详情页里能看到读数，不占"现在"）。
 */
export const showsRunning = (t: TimerFields): boolean => isRunning(t);
