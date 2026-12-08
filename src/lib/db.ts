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

export function putTask(row: TaskRow): Promise<unknown> {
  return run(STORE_TASKS, 'readwrite', (s) => s.put(row));
}

export function deleteTask(id: string): Promise<unknown> {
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

/** Planned + spent minutes per day between two dates, for stats. */
export async function totalsBetween(from: string, to: string): Promise<{ date: string; planned: number; spent: number; doneMin: number }[]> {
  const rows = (await run<TaskRow[]>(STORE_TASKS, 'readonly', (s) =>
    s.index('date').getAll(IDBKeyRange.bound(from, to)),
  )) ?? [];
  const map = new Map<string, { planned: number; spent: number; doneMin: number }>();
  for (const r of rows) {
    const cur = map.get(r.date) ?? { planned: 0, spent: 0, doneMin: 0 };
    cur.planned += r.estMin;
    // 「用时」和「已完成」用同一个口径：只算已经划掉的任务。
    // spentMin 本身只在划掉那一刻写入、取消完成时归零，正常数据里未完成的就是 0；
    // 这里仍旧判一次，免得演示数据或历史脏数据把「用时」撑到比「计划」还大。
    if (r.done) {
      cur.doneMin += r.estMin;
      cur.spent += r.spentMin;
    }
    map.set(r.date, cur);
  }
  return [...map.entries()].map(([date, v]) => ({ date, ...v }));
}

/** Everything, for a manual backup. */
export async function dumpAll(): Promise<{ tasks: TaskRow[]; days: DayRow[] }> {
  const tasks = (await run<TaskRow[]>(STORE_TASKS, 'readonly', (s) => s.getAll())) ?? [];
  const days = (await run<DayRow[]>(STORE_DAYS, 'readonly', (s) => s.getAll())) ?? [];
  return { tasks, days };
}

export async function restoreAll(rows: { tasks: TaskRow[]; days: DayRow[] }): Promise<void> {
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
