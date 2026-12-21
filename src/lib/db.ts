/**
 * Storage. One IndexedDB database, two object stores, no dependencies.
 *
 * tasks: one row per task, indexed by date (YYYY-MM-DD).
 * days:  one row per day that carries facts about the day itself (city, temp).
 *
 * Everything is async and batched per operation; nothing polls.
 */

export type TaskRow = {
  id: string;
  date: string;
  title: string;
  startMin: number;
  estMin: number;
  spentMin: number;
  done: boolean;
  /** Optional body: the title is the first line of what the user typed. */
  note?: string;
  /** Wall-clock minute the task was finished, for the real end time. */
  doneAtMin?: number;
  /**
   * 手动计时（2026-12-14 加）。三件任务可以同时计时，所以状态挂在行上，
   * 不是一个全局"当前任务"。
   */
  /** 当前这一段开始的 epoch ms；没有 = 没在跑。 */
  timerStartedAt?: number;
  /** 已经结束的段落累计毫秒（暂停/停止后还在）。 */
  timedMs?: number;
  /** 被自动停掉的（超过 max(估时×3, 90 分钟)），时长已截到上限。 */
  forgot?: boolean;
  /** spentMin 是计时实测，还是"完成时刻 − 计划开始"推算。老数据没有这个字段 = 推算。 */
  spentSource?: 'measured' | 'inferred';
  /**
   * 标题自动归类的痕迹（2026-12-14）。**前端不显示任何一项**，只用来复盘与学习：
   * 估时是哪来的、当时归进了哪个耗时档。改了估时但没改 predMin，就是一次用户纠正。
   */
  cat?: 'C1' | 'C2' | 'C3' | 'C4' | 'C5';
  predMin?: number;
  /** knn=历史近邻为主；hist=规则先验 + 少量历史微调；lex=词表/动词/对象规则；global=默认估时 */
  predSrc?: 'knn' | 'hist' | 'lex' | 'global';
  /** 外部课表幂等 id：sched_<SCHE_INFO_ID_>，重复同步按它 upsert。 */
  extId?: string;
};

export type DayRow = {
  date: string;
  city?: string;
  temp?: number;
};

const DB_NAME = 'tk';
const DB_VERSION = 2;
const STORE_TASKS = 'tasks';
const STORE_DAYS = 'days';
/** Small key/value store for facts that must survive like the data does. */
const STORE_META = 'meta';

let opening: Promise<IDBDatabase> | null = null;

export function openDb(): Promise<IDBDatabase> {
  if (opening) return opening;
  opening = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_TASKS)) {
        const store = db.createObjectStore(STORE_TASKS, { keyPath: 'id' });
        store.createIndex('date', 'date');
      }
      if (!db.objectStoreNames.contains(STORE_DAYS)) {
        db.createObjectStore(STORE_DAYS, { keyPath: 'date' });
      }
      if (!db.objectStoreNames.contains(STORE_META)) {
        db.createObjectStore(STORE_META);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return opening;
}

function run<T>(
  store: string,
  mode: IDBTransactionMode,
  body: (s: IDBObjectStore) => IDBRequest<T> | null,
): Promise<T | null> {
  return openDb().then(
    (db) =>
      new Promise<T | null>((resolve, reject) => {
        const tx = db.transaction(store, mode);
        let result: IDBRequest<T> | null = null;
        try {
          result = body(tx.objectStore(store));
        } catch (err) {
          reject(err);
          return;
        }
        tx.oncomplete = () => resolve(result ? (result.result as T) : null);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      }),
  );
}

export async function tasksOn(date: string): Promise<TaskRow[]> {
  const rows = (await run<TaskRow[]>(STORE_TASKS, 'readonly', (s) =>
    s.index('date').getAll(date),
  )) ?? [];
  return rows.sort((a, b) => a.startMin - b.startMin);
}

/** 全部任务，给"按标题学估时"抽样本用（只在建任务时读一次）。 */
export async function allTasks(): Promise<TaskRow[]> {
  return (await run<TaskRow[]>(STORE_TASKS, 'readonly', (s) => s.getAll())) ?? [];
}

export function putTask(row: TaskRow): Promise<unknown> {
  return writeTask(row);
}

/**
 * 改了日期（课表 upsert 把课挪到另一天）时用它：新旧两天的汇总缓存一起作废。
 * 普通写入继续用 `putTask`（单参数，能直接 `.map(putTask)`）。
 */
export function putTaskMoved(row: TaskRow, prevDate: string): Promise<unknown> {
  return writeTask(row, prevDate);
}

function writeTask(row: TaskRow, prevDate?: string): Promise<unknown> {
  // 写之前就把那天作废：写失败最多是下一次多查一遍，不会留下旧数字。
  invalidateTotals(row.date);
  if (prevDate && prevDate !== row.date) invalidateTotals(prevDate);
  return run(STORE_TASKS, 'readwrite', (s) => s.put(row));
}

/**
 * 删任务：调用方只知道 id，不知道落在哪天，所以先读回那一行再删。
 *
 * 这一步读不多花钱（一次 get），但漏了它统计页会把已删的任务还算进去 ——
 * 数字错比慢严重。
 */
export async function deleteTask(id: string): Promise<unknown> {
  const row = await run<TaskRow | undefined>(STORE_TASKS, 'readonly', (s) => s.get(id));
  if (row?.date) invalidateTotals(row.date);
  return run(STORE_TASKS, 'readwrite', (s) => s.delete(id));
}

export async function getDay(date: string): Promise<DayRow | undefined> {
  const row = await run<DayRow>(STORE_DAYS, 'readonly', (s) => s.get(date));
  return row ?? undefined;
}

export function putDay(row: DayRow): Promise<unknown> {
  return run(STORE_DAYS, 'readwrite', (s) => s.put(row));
}

/** Minutes planned per day for a whole month, for the month grid's load bars. */
export async function loadByDayOfMonth(year: number, month: number): Promise<Record<number, number>> {
  const first = `${year}-${String(month + 1).padStart(2, '0')}-01`;
  const last = `${year}-${String(month + 1).padStart(2, '0')}-31`;
  const rows = (await run<TaskRow[]>(STORE_TASKS, 'readonly', (s) =>
    s.index('date').getAll(IDBKeyRange.bound(first, last)),
  )) ?? [];
  const out: Record<number, number> = {};
  for (const r of rows) {
    const day = Number(r.date.slice(-2));
    out[day] = (out[day] ?? 0) + r.estMin;
  }
  return out;
}

/**
 * Planned + spent minutes per day between two dates, for stats.
 *
 * `planned` / `doneMin` 按 estMin 汇总；`spent` 是「可信用时」合计（`reliableSpent`，
 * 含不足 5 分钟的短任务，只用于"用时"那行字）；`effPlanned` / `effSpent` 是**能算效
 * 率的那部分**，在可信基础上再剔掉两种测不准的样本：
 *
 *   1. 完成时刻早于计划开始 —— 说明是提前开工，"完成 − 计划开始" 是负数，
 *      `spentMin` 已被夹成 0，拿它做除数会除爆。
 *   2. 用时 < 5 分钟 —— 秒完成，算出来是几百上千个百分点，不是效率。
 *
 * 剔除条件只有这一处（`accumulateInto`）；页面逐件任务的效率也必须走同一口径
 * （`reliableSpent` + `MIN_EFF_SPENT` + 提前开工），不能另写一套。
 * 剔掉的条数单独计数放进 `effSkipped`，页面上要如实说明"有 N 件没算进来"，
 * 不能悄悄丢掉。
 */
export type DayTotals = {
  date: string;
  planned: number;
  spent: number;
  doneMin: number;
  effPlanned: number;
  effSpent: number;
  effSkipped: number;
};

/** 用时低于这个值不参与效率统计（分钟）。 */
export const MIN_EFF_SPENT = 5;

/** 非计时器推算只在计划结束后短时间内补打勾可信；隔很久/深夜批量完成通常包含大段空白。 */
export const LATE_CHECK_GRACE_MIN = 120;
const INFERRED_SANITY_BASE_MIN = 90;
const INFERRED_SANITY_EST_FACTOR = 3;

export function inferredSpentPlausible(input: {
  startMin: number;
  estMin: number;
  doneAtMin: number;
  spentMin: number;
}): boolean {
  const { startMin, estMin, doneAtMin, spentMin } = input;
  if (
    !Number.isFinite(startMin) ||
    !Number.isFinite(estMin) ||
    !Number.isFinite(doneAtMin) ||
    !Number.isFinite(spentMin)
  ) {
    return false;
  }
  if (doneAtMin <= startMin) return false;
  if (doneAtMin > startMin + estMin + LATE_CHECK_GRACE_MIN) return false;
  if (spentMin < 0) return false;
  if (spentMin > Math.max(estMin * INFERRED_SANITY_EST_FACTOR, INFERRED_SANITY_BASE_MIN)) {
    return false;
  }
  return true;
}

/**
 * 这一行的 `spentMin` 是不是可信的"实际用时"（统计页「用时」合计的口径）。
 *
 * 实测永远可信；推算/老数据必须通过 `inferredSpentPlausible`（提前打勾、补打勾、
 * 超出 sanity 上限都不可信）。**这里不管"够不够 5 分钟"** —— 5 分钟是"能不能拿来
 * 算效率"的下限（见 `MIN_EFF_SPENT`），不是"用时真不真"的下限。把两件事混在一起，
 * 会把"2 分钟划掉"的合法记录从「用时」合计里也吞掉。
 */
export function reliableSpent(
  r: Pick<TaskRow, 'spentSource' | 'doneAtMin' | 'startMin' | 'estMin' | 'spentMin'>,
): boolean {
  if (r.spentSource === 'measured') {
    return Number.isFinite(r.spentMin) && r.spentMin >= 0;
  }
  if (!Number.isFinite(r.spentMin) || r.spentMin < 0) return false;
  const sanityCap = Math.max(
    r.estMin * INFERRED_SANITY_EST_FACTOR,
    INFERRED_SANITY_BASE_MIN,
  );
  if (r.doneAtMin === undefined) {
    return r.spentMin <= sanityCap;
  }
  return inferredSpentPlausible({
    startMin: r.startMin,
    estMin: r.estMin,
    doneAtMin: r.doneAtMin,
    spentMin: r.spentMin,
  });
}

/**
 * 按天缓存的汇总结果。
 *
 * 统计页每次进出都会重新汇总 7 天，`getAll` 是每次扫全部行。实测 7 天内
 * 70 / 700 / 2100 行时纯查询是 3.4 / 19.9 / 48.4 ms —— 线性增长，用两年就会白等。
 * 缓存键是天，写路径按天作废，所以改哪天只重算哪天。
 *
 * 存在内存里、不落盘：它是派生数据，丢了最多重算一次，不值得承担一致性风险。
 */
const totalsCache = new Map<string, DayTotals>();

/**
 * 写代次：`invalidateTotals*` 每次调用都 +1。
 *
 * 为什么要有：汇总先 `await` 读库、再写缓存。如果读库期间来了一笔写，写路径作废的是
 * 当时缓存里还没有的键（等于作废了个寂寞），读库回来再把**写之前**的旧快照写进去 ——
 * 那天就永远显示旧数字，直到有人再改一次那天。所以提交前比对代次，变了就丢掉重算。
 */
let totalsEpoch = 0;

export async function totalsBetween(from: string, to: string): Promise<DayTotals[]> {
  // 先看缓存能覆盖多少天，只查缺的那部分。
  //
  // 为什么要有这层：统计页每次进出都会重新汇总 7 天，`getAll` 是**每次扫全部行**的。
  // 实测 7 天内 70/700/2100 行时，纯查询 3.4 / 19.9 / 48.4 ms —— 线性增长。
  // 用两年就是几千行，进统计页要白等半秒。按天缓存后，只有改动过的那天要重算。
  const wanted = datesBetween(from, to);
  let lastComputed: Map<string, DayTotals> | null = null;

  // 最多重试几次：每次重试都意味着读库期间真的发生了一笔写入，抖动场景下宁可
  // 返回刚算出来的结果（不写缓存），也不无限循环。
  for (let attempt = 0; attempt < 4; attempt++) {
    const missing = wanted.filter((d) => !totalsCache.has(d));
    if (missing.length === 0) break;

    const epoch = totalsEpoch;
    const computed = new Map<string, DayTotals>();

    // 连续缺失的区间合并成一次 getAll，避免一天一次往返。
    for (const span of contiguousSpans(missing)) {
      const rows = (await run<TaskRow[]>(STORE_TASKS, 'readonly', (s) =>
        s.index('date').getAll(IDBKeyRange.bound(span[0], span[1])),
      )) ?? [];
      // 先把这区间里所有天都置零（有些天一行都没有，也要有个 0 的条目）
      for (const d of datesBetween(span[0], span[1])) computed.set(d, blankTotals(d));
      for (const r of rows) {
        const cur = computed.get(r.date);
        if (cur) accumulateInto(cur, r);
      }
    }

    lastComputed = computed;
    // 读库期间有写入：这份快照不能进缓存，按新的缓存状态重来。
    if (epoch !== totalsEpoch) continue;

    for (const [d, t] of computed) {
      if (!totalsCache.has(d)) totalsCache.set(d, t);
    }
    break;
  }

  return wanted.map((d) => totalsCache.get(d) ?? lastComputed?.get(d) ?? blankTotals(d));
}

/** 一天的空白汇总。 */
function blankTotals(date: string): DayTotals {
  return { date, planned: 0, spent: 0, doneMin: 0, effPlanned: 0, effSpent: 0, effSkipped: 0 };
}

/** 把一行任务累加进某天的汇总（口径见 `DayTotals` 的注释）。 */
function accumulateInto(cur: DayTotals, r: TaskRow): void {
  cur.planned += r.estMin;
  if (!r.done) return;

  cur.doneMin += r.estMin;

  const reliable = reliableSpent(r);
  // 用时合计只加可信时长：补打勾/深夜批量完成推出来的十几小时不是连续实际用时。
  // 可信但不足 5 分钟的（实测 2 分钟、推算 3 分钟）仍进「用时」，只是不进效率。
  if (reliable) cur.spent += r.spentMin;

  // 计时器实测的样本不存在"提前开工"这种测不准：长度就是按下表到按停的真实时间。
  // 只有"完成时刻 − 计划开始"推出来的，才需要把提前完成的样本剔掉。
  const early =
    r.spentSource !== 'measured' && r.doneAtMin !== undefined && r.doneAtMin <= r.startMin;
  const tooShort = r.spentMin < MIN_EFF_SPENT;
  if (!reliable || early || tooShort) {
    cur.effSkipped += 1;
  } else {
    cur.effPlanned += r.estMin;
    cur.effSpent += r.spentMin;
  }
}

/**
 * 纯函数：把一天的任务行汇总成 `DayTotals`。
 *
 * 导出是给单测钉口径用的（`totalsBetween` 的缓存路径和它共用 `accumulateInto`），
 * 不碰 IndexedDB。
 */
export function dayTotalsFor(date: string, rows: TaskRow[]): DayTotals {
  const cur = blankTotals(date);
  for (const r of rows) accumulateInto(cur, r);
  return cur;
}

/** `from`..`to` 之间的每一天（含两端，ISO 字符串按天步进）。 */
function datesBetween(from: string, to: string): string[] {
  const out: string[] = [];
  const d = new Date(`${from}T00:00:00`);
  const end = new Date(`${to}T00:00:00`);
  // 上限防呆：参数错了不至于把内存跑爆。
  for (let guard = 0; guard < 4000 && d <= end; guard++) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    out.push(`${y}-${m}-${day}`);
    d.setDate(d.getDate() + 1);
  }
  return out;
}

/** 把一串天切成连续段，合并成尽量少的区间查询。 */
function contiguousSpans(days: string[]): [string, string][] {
  const sorted = [...days].sort();
  const spans: [string, string][] = [];
  for (const d of sorted) {
    const last = spans[spans.length - 1];
    if (!last) {
      spans.push([d, d]);
      continue;
    }
    const next = new Date(`${last[1]}T00:00:00`);
    next.setDate(next.getDate() + 1);
    const nextIso = `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, '0')}-${String(next.getDate()).padStart(2, '0')}`;
    if (d === nextIso) last[1] = d;
    else spans.push([d, d]);
  }
  return spans;
}

/**
 * 任务写入后调用：让受影响那天的缓存失效。
 *
 * 必须由写路径调用，否则统计页会显示改动前的数字 —— 那比慢更糟。
 *
 * **新增任何写 `tasks` 的路径，都要在这里作废对应那天。** 目前全部走
 * `putTask` / `deleteTask` / `restoreAll` 三个入口，它们已经接好。
 * 绕过这三个直接写库（外部改数据、调试脚本）不会被告知，页面会显示旧数字
 * 直到重新加载 —— 这个边界由 `verify-cache-boundary.mjs` 钉住并如实记录。
 */
export function invalidateTotals(date: string): void {
  totalsEpoch += 1;
  totalsCache.delete(date);
}

/** 整份缓存作废（导入备份、清空数据这类大范围改动）。 */
export function invalidateTotalsAll(): void {
  totalsEpoch += 1;
  totalsCache.clear();
}

/**
 * 加权效率 = 总计划 ÷ 总用时。
 *
 * 加权而不是简单平均：一件 3 小时的任务做慢了，应该盖过三件 10 分钟的做快了。
 * 没有可算的样本时返回 null —— 页面显示「—」，不显示 0% 或 NaN。
 */
export function efficiency(t: { effPlanned: number; effSpent: number }): number | null {
  if (t.effSpent <= 0 || t.effPlanned <= 0) return null;
  return t.effPlanned / t.effSpent;
}

/** Everything, for a manual backup. */
export async function dumpAll(): Promise<{ tasks: TaskRow[]; days: DayRow[] }> {
  const tasks = (await run<TaskRow[]>(STORE_TASKS, 'readonly', (s) => s.getAll())) ?? [];
  const days = (await run<DayRow[]>(STORE_DAYS, 'readonly', (s) => s.getAll())) ?? [];
  return { tasks, days };
}

export async function restoreAll(rows: { tasks: TaskRow[]; days: DayRow[] }): Promise<void> {
  invalidateTotalsAll();
  await openDb().then(
    (db) =>
      new Promise<void>((resolve, reject) => {
        const tx = db.transaction([STORE_TASKS, STORE_DAYS], 'readwrite');
        const tasks = tx.objectStore(STORE_TASKS);
        const days = tx.objectStore(STORE_DAYS);
        for (const t of rows.tasks) tasks.put(t);
        for (const d of rows.days) days.put(d);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      }),
  );
}

const SEED_KEY = 'seeded';

/**
 * True only for a genuinely fresh install.
 *
 * The flag lives in IndexedDB (not localStorage): it has to travel with the data
 * it guards. A WebView whose localStorage is dropped would otherwise decide the
 * database is new every launch and re-seed the sample day, which looks exactly
 * like "deleted tasks came back". Counting rows is the last resort, for a
 * database that predates the flag.
 */
export async function isFirstRun(): Promise<boolean> {
  const flagged = await run<boolean>(STORE_META, 'readonly', (s) => s.get(SEED_KEY));
  if (flagged) return false;
  const count = await run<number>(STORE_TASKS, 'readonly', (s) => s.count());
  return (count ?? 0) === 0;
}

export async function markSeeded(): Promise<void> {
  try {
    await run<IDBValidKey>(STORE_META, 'readwrite', (s) => s.put(true, SEED_KEY));
  } catch {
    // worst case the next launch re-checks the row count
  }
}
