/**
 * The day's live state: tasks + the day's facts, loaded from IndexedDB.
 *
 * One store, one loader. Components read `day.tasks`; every mutation writes
 * through to the database before the UI settles.
 */
import {
  tasksOn,
  putTask,
  deleteTask,
  getDay,
  putDay,
  isFirstRun,
  markSeeded,
  type TaskRow,
} from './db';
import { todayTasks, DAY_END_MIN } from './data';
import { today } from './today.svelte';
import { ensureWeather, isOutdoor, outdoorOk, type HourWeather } from './weather.svelte';
import { settings, setDefaultEst } from './settings.svelte';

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

/**
 * Fetch (or reuse) the weather for a day and push it into the shared state.
 * Separate from ensureLoaded so "重新定位" can refresh without reloading tasks.
 */
export async function refreshWeather(iso: string, opts: { fresh?: boolean } = {}) {
  const wx = await ensureWeather(iso, opts);
  if (!wx) return null;
  weather.date = wx.date;
  weather.city = wx.city;
  weather.temp = wx.temp ?? weather.temp;
  weather.hourly = wx.hourly;
  if (day.iso === iso) {
    day.city = wx.city;
    if (wx.temp !== undefined) day.temp = wx.temp;
  }
  await putDay({ date: iso, city: wx.city, temp: wx.temp });
  return wx;
}

/**
 * The one loader. Seeding happens here rather than in a component, so a first
 * launch cannot render an empty day while a separate seed call races it.
 */
export async function ensureLoaded(iso: string): Promise<void> {
  if (day.iso === iso && !day.loading) return;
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
  const next: TaskRow = { ...t, done };
  if (done) {
    next.doneAtMin = at;
    // 实际用时 = 从这块的开始时间，到把它划掉的这一刻。提前完成记 0 分钟，
    // 不记负数；这是这个应用里唯一诚实的"用时"来源，统计页靠它。
    next.spentMin = Math.max(0, at - t.startMin);
  } else {
    delete next.doneAtMin;
    next.spentMin = 0;
  }

  await putTask(next);
  day.tasks = day.tasks.map((x) => (x.id === id ? next : x));

  // Adapting needs a duration to learn from. The only honest one this app has
  // without a timer is "started when planned, finished at HH:MM".
  if (done && settings.autoAdapt && t.date === day.iso) {
    const observed = at - t.startMin;
    if (observed >= 10 && Math.abs(observed - settings.defaultEst) >= 10) {
      const rounded = Math.max(5, Math.round(observed / 5) * 5);
      setDefaultEst(Math.max(5, Math.round((settings.defaultEst + rounded) / 2 / 5) * 5));
    }
  }
}

export async function removeTask(id: string): Promise<void> {
  await deleteTask(id);
  day.tasks = day.tasks.filter((x) => x.id !== id);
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
 */
export async function insertWithReflow(
  iso: string,
  title: string,
  startMin: number,
  estMin: number,
  note?: string,
): Promise<TaskRow> {
  const start = fit(startMin, estMin);
  const sorted = [...day.tasks].sort((a, b) => a.startMin - b.startMin);
  const cursorLimit = start + estMin;
  const changed: TaskRow[] = [];
  let cursor = cursorLimit;

  for (const t of sorted) {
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
  let cursor = self.startMin + self.estMin;
  const changed: TaskRow[] = [];
  for (const t of sorted) {
    if (t.id === id) continue;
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
  const moved = { ...sorted[idx], startMin: start };

  // The dragged block keeps the slot you dropped it on; anything it overlaps
  // (including a block that started earlier and runs into the drop point) moves
  // down, chained.
  let cursor = start + moved.estMin;
  const changed: TaskRow[] = [];
  for (const t of sorted) {
    if (t.id === id) continue;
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