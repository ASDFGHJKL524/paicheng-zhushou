/**
 * The day's live state: tasks + the day's facts, loaded from IndexedDB.
 *
 * One store, one loader. Components read `day.tasks`; every mutation writes
 * through to the database before the UI settles.
 */
import {
  tasksOn,
  putTask,
  putTaskMoved,
  deleteTask,
  getDay,
  putDay,
  isFirstRun,
  markSeeded,
  dumpAll,
  allTasks,
  inferredSpentPlausible,
  type TaskRow,
} from './db';
import { catOf, estimateFor, round5, samplesFromTasks, type Estimate, type Sample } from './estimate';
import { todayTasks, DAY_END_MIN } from './data';
import type { NormalizedCourse } from './schedule-core';
import { occupies } from './layout';
import { today } from './today.svelte';
import {
  ensureWeather,
  isOutdoor,
  outdoorOk,
  readingAt,
  type DayWeather,
  type HourWeather,
} from './weather.svelte';
import { settings, type HabitTask } from './settings.svelte';
import { holidayInfo } from './holiday.svelte';
import { autoStop, elapsedMs, isRunning, msToMin, overCap, startRun, stopRun } from './timer';

type DayState = {
  iso: string;
  tasks: TaskRow[];
  city: string;
  temp: number | undefined;
  loading: boolean;
};

/** Weather for the day on screen; empty until the network answers. */
export const weather = $state<{ date: string; city: string; temp?: number; hourly: HourWeather[] }>({
  date: '',
  city: '',
  temp: undefined,
  hourly: [],
});

export const day = $state<DayState>({
  iso: today.iso,
  tasks: [],
  city: '',
  temp: undefined,
  loading: true,
});

/** First launch only: put the sample day in so the app is not a blank sheet. */
export async function seedIfNeeded(date: string) {
  if (!(await isFirstRun())) {
    markSeeded();
    return;
  }
  for (const t of todayTasks) {
    await putTask({ ...t, date });
  }
  markSeeded();
}

let inflight: Promise<void> | null = null;
let inflightIso = '';

/**
 * 24:00 是时间轴的尽头。块不能被推到轴外面去（那会看不见、却还在数据里），
 * 越界的起点一律顶回"还塞得下"的最后一格。代价是**一天排满时末尾几个块会
 * 叠在一起**，这比任务凭空消失更好查。
 */
const fit = (startMin: number, estMin: number): number =>
  Math.max(0, Math.min(startMin, DAY_END_MIN - estMin));

/** ISO 星期：1=周一 … 7=周日。 */
function isoWeekday(iso: string): number {
  const [y, m, d] = iso.split('-').map(Number);
  const wd = new Date(y, m - 1, d).getDay();
  return wd === 0 ? 7 : wd;
}

/**
 * Fetch (or reuse) the weather for a day and push it into the shared state.
 * Separate from ensureLoaded so "重新定位" can refresh without reloading tasks.
 */
export async function refreshWeather(iso: string, opts: { fresh?: boolean } = {}) {
  const wx = await ensureWeather(iso, opts);
  if (!wx) return null;
  // 页头兜底用的温度必须真的算出来并落进 days 表：以前 wx.temp 从未赋值，
  // putDay 写进去的 temp 永远是 undefined，断网/逐时序列缺失时兜底形同虚设。
  const hour = iso === today.iso ? new Date().getHours() : 12;
  const at = readingAt(wx.hourly, hour);
  const prev = await getDay(iso);
  const temp = at?.temp ?? prev?.temp;
  // 回前台/空闲预取/多路天气合并都会走到这里。城市和兜底温度没变时不要反复写 days 表：
  // 一次恢复可能触发多条 refreshWeather  continuation，相同事实重复写 IndexedDB 只增加闪存 I/O。
  const unchangedFacts =
    !!prev &&
    (prev.city ?? '') === wx.city &&
    (prev.temp ?? null) === (temp ?? prev.temp ?? null);
  // store 的日期以"请求的这一天" iso 为准：wx.hourly 本就是按 iso 取回来的当天序列，
  // 而 wx.date 是接口/缓存里的日期串（时区边界、跨天、回前台合并时可能与 iso 差一天）。
  // 盲存 wx.date 会让页头 travel 的 weather.date === iso 严格匹配失败 —— 设置页城市与
  // Open-Meteo 都正常，日视图页头却只剩城市、没有温度和图标（真机 1.0.0.31 现象）。
  weather.date = iso;
  weather.city = wx.city;
  weather.temp = temp ?? weather.temp;
  weather.hourly = wx.hourly;
  if (day.iso === iso) {
    day.city = wx.city;
    if (temp !== undefined) day.temp = temp;
  }
  if (!unchangedFacts) await putDay({ date: iso, city: wx.city, temp });
  return wx;
}

/**
 * 把边缘预览已经取到的目标日天气/城市事实同步应用到全局页头与逐时数据。
 * 翻页时必须在 date=target 之前调用：这样背后的真实 Day 从第一帧起就用和预览
 * 完全相同的一份天气（同一城市、同一图标/温度、同一份 hourly），不会先缺天气、
 * 等 refreshWeather 异步回来再补画（那就是真机上翻页后的闪烁）。
 */
export function adoptWeatherSnapshot(
  iso: string,
  wx: DayWeather | null,
  facts?: { city?: string; temp?: number } | null,
) {
  const series = wx?.hourly ?? [];
  const hour = iso === today.iso ? new Date().getHours() : 12;
  const at = series.length ? readingAt(series, hour) : null;
  const temp = at?.temp ?? facts?.temp ?? wx?.temp;
  if (wx) {
    weather.date = iso;
    weather.city = wx.city || facts?.city || '';
    weather.hourly = series;
    if (temp !== undefined) weather.temp = temp;
  } else if (weather.date === iso) {
    // 预览没有这一天的天气时，真实页也必须保持无天气，不能留着旧数据突然冒出来。
    weather.date = '';
    weather.city = '';
    weather.hourly = [];
    weather.temp = undefined;
  }
  if (day.iso === iso) {
    day.city = wx?.city || facts?.city || '';
    if (temp !== undefined) day.temp = temp;
  }
}

/**
 * The one loader. Seeding happens here rather than in a component, so a first
 * launch cannot render an empty day while a separate seed call races it.
 */
export async function ensureLoaded(iso: string): Promise<void> {
  if (day.iso === iso && !day.loading) {
    // 当天数据已经就绪：如果还有旧日期的在途加载，立即把它作废，避免它稍后完成时
    // 把 day 覆盖回旧日期（调用方随后又得重新加载新日期，页面就会闪一下）。
    if (inflight && inflightIso !== iso) inflightIso = iso;
    return;
  }
  if (inflight && inflightIso === iso) return inflight;

  inflightIso = iso;
  inflight = (async () => {
    await seedIfNeeded(iso);
    const [tasks, facts] = await Promise.all([tasksOn(iso), getDay(iso)]);
    if (inflightIso !== iso) return; // superseded by a newer selection
    day.iso = iso;
    day.tasks = tasks;
    day.city = facts?.city ?? '';
    day.temp = facts?.temp;
    day.loading = false;

    // Weather is allowed to arrive after the first paint: the timeline renders
    // immediately and the temperatures appear when the answer is in.
    void refreshWeather(iso);
  })();

  await inflight;
  if (inflightIso === iso) inflight = null;
}

export async function addTask(
  iso: string,
  title: string,
  startMin: number,
  estMin: number,
): Promise<void> {
  const row: TaskRow = {
    id: crypto.randomUUID(),
    date: iso,
    title,
    startMin,
    estMin,
    spentMin: 0,
    done: false,
  };
  await putTask(row);
  day.tasks = [...day.tasks, row].sort((a, b) => a.startMin - b.startMin);
}

/**
 * 课表导入的唯一批量写入口：按 extId 幂等 upsert。
 * 已存在的课程保留用户完成状态/计时字段，只更新学校给的时间、标题、备注。
 * 不做 reflow：学校课程时间是固定事实，是否推挤用户任务是单独的产品决策。
 */
export async function importScheduleCourses(
  rows: NormalizedCourse[],
): Promise<{ added: number; updated: number }> {
  if (!rows.length) return { added: 0, updated: 0 };

  const existing = await allTasks();
  const byExt = new Map<string, TaskRow>();
  for (const t of existing) {
    if (t.extId) byExt.set(t.extId, t);
  }

  let added = 0;
  let updated = 0;
  const affectedDates = new Set<string>();

  for (const r of rows) {
    affectedDates.add(r.date);
    const old = byExt.get(r.extId);
    if (old) {
      affectedDates.add(old.date);
      const next: TaskRow = {
        ...old,
        date: r.date,
        title: r.title,
        startMin: r.startMin,
        estMin: r.estMin,
        note: r.note || old.note,
      };
      // 课表把课挪到别的日期时，旧那天的汇总缓存也要作废（putTaskMoved 会一起作废新旧两天）。
      await putTaskMoved(next, old.date);
      updated++;
    } else {
      const row: TaskRow = {
        id: crypto.randomUUID(),
        extId: r.extId,
        date: r.date,
        title: r.title,
        startMin: r.startMin,
        estMin: r.estMin,
        spentMin: 0,
        done: false,
        ...(r.note ? { note: r.note } : {}),
      };
      await putTask(row);
      added++;
    }
  }

  if (affectedDates.has(day.iso)) {
    day.tasks = await tasksOn(day.iso);
  }
  return { added, updated };
}

/**
 * 惯性任务批量写入：把模板加到 dates 里的每一天。
 * 用 extId=`habit:<模板id>:<日期>` 做幂等键 —— 同一模板同一天重复点“批量添加”
 * 不会生成重复任务；模板删掉再重建才是新的一组。每天内沿用与新建/拖拽相同的
 * reflow 规则：固定时刻的惯性任务优先，撞上的未完成任务顺延，已完成不推。
 */
export async function addHabitTasks(
  templates: HabitTask[],
  dates: string[],
): Promise<{ added: number; skipped: number; moved: number; filtered: number; days: number }> {
  const valid = templates.filter((h) => h.title.trim());
  const uniqueDates = [...new Set(dates)].sort();
  if (!valid.length || !uniqueDates.length)
    return { added: 0, skipped: 0, moved: 0, filtered: 0, days: 0 };

  const all = await allTasks();
  const byDate = new Map<string, TaskRow[]>();
  for (const t of all) {
    const arr = byDate.get(t.date);
    if (arr) arr.push({ ...t });
    else byDate.set(t.date, [{ ...t }]);
  }

  const newRows: TaskRow[] = [];
  const movedRows = new Map<string, TaskRow>();
  const touched = new Set<string>();
  let added = 0;
  let skipped = 0;
  let filtered = 0;

  for (const date of uniqueDates) {
    const list = byDate.get(date) ?? [];
    for (const h of valid) {
      const days = Array.isArray(h.weekdays) && h.weekdays.length ? h.weekdays : [1, 2, 3, 4, 5, 6, 7];
      if (!days.includes(isoWeekday(date))) {
        filtered++;
        continue;
      }
      if (h.includeHolidays === false && holidayInfo(date).kind === 'holiday') {
        filtered++;
        continue;
      }
      const extId = `habit:${h.id}:${date}`;
      if (list.some((t) => t.extId === extId)) {
        skipped++;
        touched.add(date);
        continue;
      }
      const estMin = Math.max(5, Math.min(24 * 60, Math.round(h.estMin / 5) * 5));
      const startMin = fit(Math.round(h.startMin / 5) * 5, estMin);
      const sorted = [...list].sort((a, b) => a.startMin - b.startMin);
      let cursor = startMin + estMin;
      for (const t of sorted) {
        if (!occupies(t) || t.startMin < startMin) continue;
        if (t.startMin < cursor) {
          const next = { ...t, startMin: fit(cursor, t.estMin) };
          const idx = list.findIndex((x) => x.id === t.id);
          if (idx >= 0) list[idx] = next;
          movedRows.set(t.id, next);
          cursor = next.startMin + next.estMin;
        } else {
          cursor = t.startMin + t.estMin;
        }
      }
      const row: TaskRow = {
        id: crypto.randomUUID(),
        extId,
        date,
        title: h.title.trim(),
        startMin,
        estMin,
        spentMin: 0,
        done: false,
        ...(h.note ? { note: h.note } : {}),
      };
      list.push(row);
      list.sort((a, b) => a.startMin - b.startMin);
      byDate.set(date, list);
      newRows.push(row);
      added++;
      touched.add(date);
    }
  }

  const toWrite = [...newRows, ...movedRows.values()];
  if (toWrite.length) await Promise.all(toWrite.map(putTask));
  if (uniqueDates.includes(day.iso)) day.tasks = await tasksOn(day.iso);
  return { added, skipped, moved: movedRows.size, filtered, days: touched.size };
}

export async function moveTask(id: string, startMin: number): Promise<void> {
  const t = day.tasks.find((x) => x.id === id);
  if (!t || t.startMin === startMin) return;
  const next = { ...t, startMin };
  await putTask(next);
  day.tasks = day.tasks
    .map((x) => (x.id === id ? next : x))
    .sort((a, b) => a.startMin - b.startMin);
}

/**
 * Completion. Swiping a block to the right records the wall-clock minute it was
 * finished, because the schedule's second real datum is when work actually
 * ended - not how long a timer ran.
 */
export async function toggleTask(id: string): Promise<void> {
  const t = day.tasks.find((x) => x.id === id);
  if (!t) return;
  const done = !t.done;
  const now = new Date();
  const at = now.getHours() * 60 + now.getMinutes();
  let next: TaskRow = { ...t, done };
  if (done) {
    next.doneAtMin = at;
    if (isRunning(t)) {
      // 划掉 = 做完了：顺手停表，按实测记账（哥哥定的，不弹确认）。
      //
      // 注意：不能把 `stopRun()` 的整个对象摊进来 —— 它是从 `t` 复制的，带着
      // `done:false` 和已经被 `delete` 掉的键的"旧值"，一摊就把刚设好的 done
      // 覆盖回去，还会把 timerStartedAt 留在行上（实测踩过：划掉后块还在计时）。
      const stopped = stopRun(t, Date.now());
      next.timedMs = stopped.timedMs ?? 0;
      next.spentMin = msToMin(next.timedMs);
      next.spentSource = 'measured';
      delete next.timerStartedAt;
      delete next.forgot;
    } else if (t.spentSource === 'measured') {
      // 暂停着的时候划掉：实测的数已经记好了，别再被钟面差覆盖。
      next.spentMin = t.spentMin;
    } else {
      // 没有计时器的老路：完成时刻 − 计划开始。提前完成记 0 分钟，不记负数。
      const elapsed = Math.max(0, at - t.startMin);
      const plausible = inferredSpentPlausible({
        startMin: t.startMin,
        estMin: t.estMin,
        doneAtMin: at,
        spentMin: elapsed,
      });
      // 隔很久才补打勾/批量完成时，钟面差包含大段空白；不可信就不把大数写进用时。
      next.spentMin = plausible ? elapsed : 0;
      next.spentSource = 'inferred';
    }
  } else {
    delete next.doneAtMin;
    // 撤销完成：实测的时间是真花掉的，留着；推算的才清零。
    if (t.spentSource !== 'measured') next.spentMin = 0;
  }

  await putTask(next);
  day.tasks = day.tasks.map((x) => (x.id === id ? next : x));

  // Adapting needs a duration to learn from. The only honest one this app has
  // without a timer is "started when planned, finished at HH:MM".
  // 计时器实测过的任务不再喂给这个旧的学习器：实测是"真长度"，它会喂给将来的
  // 分类估算；这个 ±10 死区的半步逼近只用「完成时刻 − 计划开始」的推算样本，
  // 否则等于让老毛病把干净数据也带歪。等标题分类器上线，这段整体退役。
  // —— 退役已执行（手册 #522/#524）：上面旧注释描述的 ±10 全局半步学习器已删除。
  // 钟面差不再自动改 settings.defaultEst；按标题的估时与学习改由 estimate.ts 的
  // 词表/kNN 加任务行样本（实测 1.0 / 合理推算 0.3 / 手改纠正 0.6）承担，新建走
  // estimateForTitle；autoAdapt 关闭时连标题预测也不做。本函数只如实记账。

  // 划掉完成（或撤销完成）会改变计时态：计时中完成时上面已停表并清掉 timerStartedAt，
  // 必须立刻重查底部计时条 running.rows，否则旧快照残留，弹窗要等回前台 sweepTimers 才消失（#527 同族漏网）。
  void refreshRunning();
}

export async function removeTask(id: string): Promise<void> {
  await deleteTask(id);
  day.tasks = day.tasks.filter((x) => x.id !== id);
}

/* ---------- 按标题估时（前端不显示，只影响新建时的初值） ---------- */

/**
 * 学习样本缓存。建任务时读一次全库（几千行），60 秒内复用；
 * 不做逐笔失效 —— 估时偏差几秒钟的数据不影响结论，反而省掉一堆写路径的钩子。
 */
let sampleCache: { at: number; list: Sample[] } | null = null;

async function recentSamples(): Promise<Sample[]> {
  const now = Date.now();
  if (sampleCache && now - sampleCache.at < 60_000) return sampleCache.list;
  const rows = await allTasks();
  const list = samplesFromTasks(rows);
  sampleCache = { at: now, list };
  return list;
}

/**
 * 给一个新标题估时长。只用于"新建任务的初值"，**不覆盖已有的 estMin**，
 * 界面上也不显示分档或来源（哥哥的要求：只在后端做）。
 */
export async function estimateForTitle(title: string): Promise<Estimate> {
  // 总开关关：新建不按标题/历史自动估，只用哥哥在设置里手选的默认估时；不读样本、
  // 不做词表/kNN，落库来源记 global。实测/纠正数据仍照常记在任务行，但不会自动改动
  // 任何估时 —— 对应设置页"估时不再自动变"。
  if (!settings.autoAdapt) {
    const minutes = round5(settings.defaultEst);
    return { minutes, cat: catOf(minutes), src: 'global', conf: 0 };
  }
  try {
    const list = await recentSamples();
    return estimateFor(title, list, settings.defaultEst);
  } catch {
    // 读不到历史就退回默认值，绝不让新建任务因为估时失败而卡住
    return estimateFor(title, [], settings.defaultEst);
  }
}

/* ---------- 手动计时 ---------- */
/**
 * 跨天在跑的任务：底部提示条用。
 *
 * 之前这条提示是从"当前正在看的那一天"里筛的，切到别的日期就什么都不显示，
 * 哥哥真机上就撞上了。这里单独存一份全库的，与正在看哪天无关。
 */
export const running = $state<{ rows: TaskRow[] }>({ rows: [] });

/** 请求跳到某件任务：跨视图跳转时由 App 写入，Day 处理完清掉。 */
export const focus = $state<{ id: string | null; at: number }>({ id: null, at: 0 });

export function requestFocus(id: string): void {
  focus.id = id;
  focus.at = Date.now();
}

export function clearFocus(): void {
  focus.id = null;
}

/** 重读"谁在计时"。数据量在几千级，一次 getAll 可接受。 */
export async function refreshRunning(): Promise<void> {
  try {
    const rows = await allTasks();
    running.rows = rows
      // 已完成的绝不能出现在"计时中"里：老版本的对象展开 bug 会在库里留下
      // done:true + timerStartedAt 同时在的行，这里先挡一层，sweepTimers 负责清。
      .filter((t) => t.timerStartedAt != null && !t.done)
      .sort((a, b) => (a.timerStartedAt ?? 0) - (b.timerStartedAt ?? 0));
  } catch {
    running.rows = [];
  }
}


/**
 * 开始计一件任务。允许多件同时跑（哥哥定的），所以不检查"是否已有别的在计时"。
 * 已经完成的任务不给开表。
 */
export async function startTimer(id: string): Promise<void> {
  const t = day.tasks.find((x) => x.id === id);
  if (!t || t.done || isRunning(t)) return;
  const next = startRun(t, Date.now());
  await putTask(next);
  day.tasks = day.tasks.map((x) => (x.id === id ? next : x));
  void refreshRunning();
}

/** 暂停 / 停止：把这一段折进累计，并让 spentMin 跟上实测。 */
export async function haltTimer(id: string): Promise<void> {
  const t = day.tasks.find((x) => x.id === id);
  if (!t || !isRunning(t)) return;
  const stopped = stopRun(t, Date.now());
  const next: TaskRow = {
    ...stopped,
    spentMin: msToMin(stopped.timedMs ?? 0),
    spentSource: 'measured',
  };
  await putTask(next);
  day.tasks = day.tasks.map((x) => (x.id === id ? next : x));
  void refreshRunning();
}

export async function toggleTimer(id: string): Promise<void> {
  const t = day.tasks.find((x) => x.id === id);
  if (!t || t.done) return;
  if (isRunning(t)) await haltTimer(id);
  else await startTimer(id);
}

/**
 * 把所有超过上限的计时截断。
 *
 * 触发点只有两个：回到前台 / 进时间轴页。读全库是因为计时可能开在别的日期上，
 * 而内存里只有当前这一天的行；任务量在几千级，一次 getAll 可以接受。
 */
export async function sweepTimers(): Promise<void> {
  const now = Date.now();
  const all = [...day.tasks];
  try {
    const dump = await dumpAll();
    for (const r of dump.tasks) {
      if (!all.some((x) => x.id === r.id)) all.push(r);
    }
  } catch {
    // 库读不到就只扫当前这一天，不影响主流程
  }

  const changed: TaskRow[] = [];
  for (const t of all) {
    // 已完成的任务不可能还在计时。老版本留下的脏行（done + timerStartedAt）在这里
    // 收口：把这段折进实测，然后清掉开始时刻。
    if (t.done && t.timerStartedAt != null) {
      const stopped = stopRun(t, now);
      changed.push({
        ...stopped,
        spentMin: msToMin(stopped.timedMs ?? 0),
        spentSource: 'measured',
      });
      continue;
    }
    if (!overCap(t, now)) continue;
    const stopped = autoStop(t, now);
    changed.push({
      ...stopped,
      spentMin: msToMin(stopped.timedMs ?? 0),
      spentSource: 'measured',
    });
  }
  if (!changed.length) return;

  await Promise.all(changed.map(putTask));
  const byId = new Map(changed.map((t) => [t.id, t]));
  day.tasks = day.tasks.map((t) => byId.get(t.id) ?? t);
  void refreshRunning();
}

/** Put a deleted task back untouched, for the undo toast. */
export async function restoreTask(row: TaskRow): Promise<void> {
  // Copy out of the reactive proxy first: IndexedDB cannot clone a $state proxy.
  const plain: TaskRow = { ...row };
  await putTask(plain);
  if (day.iso === plain.date) {
    day.tasks = [...day.tasks, plain].sort((a, b) => a.startMin - b.startMin);
  }
}

/** Push every task that starts at or after `from` down by `minutes`. */
export async function pushFrom(iso: string, from: number, minutes: number): Promise<void> {
  const affected = day.tasks.filter((t) => t.startMin >= from);
  const next = affected.map((t) => ({ ...t, startMin: t.startMin + minutes }));
  await Promise.all(next.map(putTask));
  day.tasks = day.tasks
    .map((t) => next.find((n) => n.id === t.id) ?? t)
    .sort((a, b) => a.startMin - b.startMin);
}

/**
 * Insert a task and let it push everything it overlaps, chained: the inserted
 * block owns its slot, the next one starts where it ends, and so on.
 *
 * 已完成块不参与推挤链（见 `layout.occupies`）：它已经不占位，推它只会让
 * "留痕"跳位置，而且会让提前做完的空档重新被填满。
 */
export async function insertWithReflow(
  iso: string,
  title: string,
  startMin: number,
  estMin: number,
  note?: string,
  pred?: Pick<Estimate, 'cat' | 'minutes' | 'src'>,
): Promise<TaskRow> {
  const start = fit(startMin, estMin);
  const sorted = [...day.tasks].sort((a, b) => a.startMin - b.startMin);
  const cursorLimit = start + estMin;
  const changed: TaskRow[] = [];
  let cursor = cursorLimit;

  for (const t of sorted) {
    if (!occupies(t)) continue; // 已完成：不占位，不推
    if (t.startMin < start) continue;
    if (t.startMin < cursor) {
      const moved = { ...t, startMin: fit(cursor, t.estMin) };
      changed.push(moved);
      cursor = moved.startMin + moved.estMin;
    } else {
      cursor = t.startMin + t.estMin;
    }
  }

  const row: TaskRow = {
    id: crypto.randomUUID(),
    date: iso,
    title,
    startMin: start,
    estMin,
    spentMin: 0,
    done: false,
    ...(note ? { note } : {}),
    // 归类痕迹只写库、不上界面。估时被手改后，estMin ≠ predMin 就是一次纠正样本。
    ...(pred ? { cat: pred.cat, predMin: pred.minutes, predSrc: pred.src } : {}),
  };

  await Promise.all([putTask(row), ...changed.map(putTask)]);

  const byId = new Map(changed.map((t) => [t.id, t]));
  day.tasks = [...day.tasks.map((t) => byId.get(t.id) ?? t), row].sort(
    (a, b) => a.startMin - b.startMin,
  );
  // 新建完把这一行交回去：调用方要立刻打开详情（先落库、再微调）。
  return row;
}

/**
 * Move one task and let it push what it now overlaps, so the day never stacks
 * two blocks on the same minutes.
 */
/**
 * Edit a task in place. Time fields go through the same reflow as a drag, so
 * editing never leaves two blocks stacked on the same minutes.
 */
export async function editTask(
  id: string,
  patch: { title?: string; note?: string; estMin?: number; startMin?: number },
): Promise<void> {
  const current = day.tasks.find((t) => t.id === id);
  if (!current) return;

  const next: TaskRow = { ...current };
  if (typeof patch.title === 'string' && patch.title.trim()) next.title = patch.title.trim();
  if (typeof patch.note === 'string') {
    if (patch.note.trim()) next.note = patch.note.trim();
    else delete next.note;
  }
  if (typeof patch.estMin === 'number') next.estMin = Math.max(5, Math.round(patch.estMin / 5) * 5);

  const timeChanged =
    next.estMin !== current.estMin ||
    (typeof patch.startMin === 'number' && patch.startMin !== current.startMin);

  if (typeof patch.startMin === 'number') next.startMin = patch.startMin;
  await putTask(next);

  if (timeChanged) {
    // Push whatever now collides, with the edited task already in place.
    day.tasks = day.tasks.map((t) => (t.id === id ? next : t));
    if (next.startMin !== current.startMin) {
      await moveTaskWithReflow(id, next.startMin);
    } else {
      await reflowFrom(id, next.startMin);
    }
  } else {
    day.tasks = day.tasks.map((t) => (t.id === id ? next : t));
  }
}

/** Push tasks that now overlap the edited one, chained downwards. */
async function reflowFrom(id: string, startMin: number): Promise<void> {
  const sorted = [...day.tasks].sort((a, b) => a.startMin - b.startMin);
  const self = sorted.find((t) => t.id === id);
  if (!self) return;
  // 已完成块没有占位权：它不该顶开别人。
  if (!occupies(self)) return;
  let cursor = self.startMin + self.estMin;
  const changed: TaskRow[] = [];
  for (const t of sorted) {
    if (t.id === id) continue;
    if (!occupies(t)) continue; // 已完成：不被推
    if (t.startMin + t.estMin <= startMin) continue;
    if (t.startMin < cursor) {
      const pushed = { ...t, startMin: fit(cursor, t.estMin) };
      changed.push(pushed);
      cursor = pushed.startMin + pushed.estMin;
    } else {
      cursor = t.startMin + t.estMin;
    }
  }
  if (!changed.length) return;
  await Promise.all(changed.map(putTask));
  const byId = new Map(changed.map((t) => [t.id, t]));
  day.tasks = day.tasks.map((t) => byId.get(t.id) ?? t).sort((a, b) => a.startMin - b.startMin);
}

export async function moveTaskWithReflow(id: string, startMin: number): Promise<void> {
  const sorted = [...day.tasks].sort((a, b) => a.startMin - b.startMin);
  const idx = sorted.findIndex((t) => t.id === id);
  if (idx < 0) return;

  const start = fit(startMin, sorted[idx].estMin);
  if (sorted[idx].startMin === start) return;
  // 已完成块不占位，也就没资格顶开别人：拖它只改它自己的时刻。
  const moving = sorted[idx];
  if (!occupies(moving)) {
    const solo = { ...moving, startMin: start };
    await putTask(solo);
    day.tasks = day.tasks.map((t) => (t.id === id ? solo : t)).sort((a, b) => a.startMin - b.startMin);
    return;
  }
  const moved = { ...moving, startMin: start };

  // The dragged block keeps the slot you dropped it on; anything it overlaps
  // (including a block that started earlier and runs into the drop point) moves
  // down, chained. 已完成块不参与这条链。
  let cursor = start + moved.estMin;
  const changed: TaskRow[] = [];
  for (const t of sorted) {
    if (t.id === id) continue;
    if (!occupies(t)) continue; // 已完成：不被推
    if (t.startMin + t.estMin <= start) continue; // ends before the drop
    if (t.startMin < cursor) {
      const pushed = { ...t, startMin: fit(cursor, t.estMin) };
      changed.push(pushed);
      cursor = pushed.startMin + pushed.estMin;
    } else {
      cursor = t.startMin + t.estMin;
    }
  }

  await Promise.all([moved, ...changed].map(putTask));
  const byId = new Map([moved, ...changed].map((t) => [t.id, t]));
  day.tasks = day.tasks.map((t) => byId.get(t.id) ?? t).sort((a, b) => a.startMin - b.startMin);
}

/** Day facts are recorded once per day and only written when they change. */
export async function recordDayFact(iso: string, city: string, temp: number): Promise<void> {
  if (day.city === city && day.temp === temp) return;
  await putDay({ date: iso, city, temp });
  day.city = city;
  day.temp = temp;
}
