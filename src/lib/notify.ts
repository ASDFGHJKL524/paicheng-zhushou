/**
 * 到点提醒（JS 侧）。
 *
 * **这一层的责任被刻意压到最小**：算什么时候该提醒（`plan-notify.ts` 的纯函数），
 * 然后把整批交给原生插件。排程、落盘、开机重建、发通知、权限全在原生侧
 * （`ReminderScheduler` / `ReminderStore` / `ReminderBootReceiver` / `ReminderReceiver`）。
 *
 * 为什么这么切：原来 JS 排、JS 存、JS 重排，一旦 WebView 没跑起来（重启后没打开应用、
 * 进程被系统杀掉），整条链就静默失效，而失败点又看不见 —— 这才是"后台收不到通知"的根。
 * 现在只有一件 JS 必须做的事：任务变了就把这一批交上去。
 *
 * `LocalNotifications` 只作为极老的构建（没有原生插件时）的兜底，正常路径不走它。
 */
import { Capacitor } from '@capacitor/core';
import { LocalNotifications } from '@capacitor/local-notifications';
import { tasksOn, type TaskRow } from './db';
import { settings } from './settings.svelte';
import { planNotifications, ID_BASE, CHANNEL_ID } from './plan-notify';
import { Reminder, type ReminderSnapshot } from './reminder';

const lead = () => settings.leadMin;
const TEST_ID = 999;

function native(): boolean {
  return Capacitor.isNativePlatform();
}

export type PermissionState = 'granted' | 'denied' | 'prompt' | 'unsupported';

const reason = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 80);

/** 最近一次排程/插件的真实结论，诊断里要用。 */
let lastError: string | null = null;
let lastPath: 'native' | 'plugin' | 'none' = 'none';
let lastNativeCount = 0;

/** 设备侧快照（原生插件能给的那一份）。浏览器里是 null。 */
let snapshot: ReminderSnapshot | null = null;

export function lastReminderSnapshot(): ReminderSnapshot | null {
  return snapshot;
}

/**
 * 提醒现在到底能不能响。
 *
 * 返回一句人话 + 是否致命：致命的问题（权限没开、一条都没排上）要在时间轴上直接点出来，
 * 不能只藏在设置页里 —— 这是"静默失败"类的问题，用户没有别的线索。
 */
export type Readiness = {
  ok: boolean;
  /** 给界面的一句话；ok 时为 null。 */
  problem: string | null;
  snapshot: ReminderSnapshot | null;
};

export async function readiness(): Promise<Readiness> {
  if (!native()) return { ok: false, problem: null, snapshot: null };
  let snap: ReminderSnapshot | null = null;
  try {
    snap = await Reminder.ping();
    snapshot = snap;
  } catch (e) {
    lastError = `探活失败：${reason(e)}`;
    return { ok: false, problem: '原生提醒插件不可用，到点提醒不会响', snapshot: null };
  }
  if (!snap.notifications) {
    return {
      ok: false,
      problem: '通知权限没开：闹钟会到点，但通知弹不出来（点这里去开）',
      snapshot: snap,
    };
  }
  if (!snap.exactAllowed) {
    return {
      ok: false,
      problem: '精确闹钟没允许：系统会把提醒推迟（点这里去开）',
      snapshot: snap,
    };
  }
  if (snap.stored > 0 && snap.pending === 0) {
    return {
      ok: false,
      problem: `排了 ${snap.stored} 条但系统里一条都没了（可能被系统清掉），去设置里点「提醒自检」`,
      snapshot: snap,
    };
  }
  return { ok: true, problem: null, snapshot: snap };
}

export async function permissionState(): Promise<PermissionState> {
  if (!native()) return 'unsupported';
  try {
    const snap = await Reminder.ping();
    snapshot = snap;
    return snap.notifications ? 'granted' : 'denied';
  } catch {
    return 'unsupported';
  }
}

/** 请求通知权限：优先走原生（Android 13+ 原生请求），失败再退插件。 */
export async function ensurePermission(): Promise<boolean> {
  if (!native()) return false;
  try {
    const { granted } = await Reminder.requestNotifications();
    if (granted) return true;
  } catch (e) {
    lastError = `请求通知权限失败：${reason(e)}`;
  }
  try {
    const { display } = await LocalNotifications.checkPermissions();
    if (display === 'granted') return true;
    const asked = await LocalNotifications.requestPermissions();
    return asked.display === 'granted';
  } catch {
    return false;
  }
}

/**
 * 渠道由 MainActivity 用原生代码建（插件的 createChannel 会把 sound 当 res/raw
 * 文件名，传 'default' 反而建出静默渠道）。这里只做清理：把历史坏渠道删掉。
 */
async function ensureChannel(): Promise<void> {
  for (const old of ['tk-arrival', 'tk-arrival-v2']) {
    try {
      await LocalNotifications.deleteChannel({ id: old });
    } catch {
      // 不存在的渠道就算了
    }
  }
}

async function cancelAll(): Promise<void> {
  try {
    const pending = await LocalNotifications.getPending();
    if (!pending.notifications.length) return;
    await LocalNotifications.cancel({
      notifications: pending.notifications.map((n) => ({ id: n.id })),
    });
  } catch {
    // 清一批不存在的提醒不算错
  }
}

/**
 * 把今天（含明天）的提醒整批交给原生侧。
 *
 * `tasks` 是今天这一页的任务；`nowMin` 是分钟数。已经过点的、已完成的不排。
 * 返回**系统里真正活着**的条数 —— 不是"我传了几条"，否则界面上会把"全被跳过"说成"排好了"。
 */
export async function reschedule(iso: string, tasks: TaskRow[], nowMin: number): Promise<number> {
  if (!native()) return 0;
  if (!(await ensurePermission())) {
    lastError = '通知权限没给，提醒排不上';
    return 0;
  }

  const todayIso = (() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  })();
  if (iso !== todayIso) return 0;

  // 明天的任务一起排：只在明天打开应用时才排的话，"早餐时间的提醒"永远等不到。
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  const tomorrowIso = `${tomorrow.getFullYear()}-${String(tomorrow.getMonth() + 1).padStart(2, '0')}-${String(tomorrow.getDate()).padStart(2, '0')}`;
  let tomorrowTasks: TaskRow[] = [];
  try {
    tomorrowTasks = await tasksOn(tomorrowIso);
  } catch {
    tomorrowTasks = [];
  }

  const planned = planNotifications({
    iso,
    todayIso,
    tasks,
    tomorrowTasks,
    nowMin,
    leadMin: lead(),
    today: new Date(),
    tomorrow,
  });

  await ensureChannel();

  // 正常路径：原生排程（内部会先清旧批、再落盘存根）。
  try {
    const snap = await Reminder.schedule({
      reminders: planned.map((p) => ({
        id: p.id,
        at: p.schedule.at.getTime(),
        title: p.title,
        body: p.body,
      })),
    });
    snapshot = snap;
    lastPath = 'native';
    lastNativeCount = snap.scheduled;
    lastError = null;
    return snap.scheduled;
  } catch (e) {
    lastError = `原生排程失败：${reason(e)}`;
    lastPath = 'none';
  }

  // 兜底：只有原生插件缺席（极老构建）才会走到这里。
  if (!planned.length) return 0;
  try {
    await cancelAll();
    await LocalNotifications.schedule({ notifications: planned });
    lastPath = 'plugin';
    return planned.length;
  } catch (e) {
    lastError = `插件兜底也失败：${reason(e)}`;
    return 0;
  }
}

/**
 * 十秒后响一条，用来在真机上一次性验证"到底会不会响"。
 *
 * 走原生 `scheduleTest`：只加这一条，**不清**已排的批次，也不占批次名额。
 * 它和正式提醒共用同一个接收器、同一个渠道 —— 测通就等于正式那条路是通的。
 */
export async function scheduleTest(): Promise<boolean> {
  if (!native()) return false;
  if (!(await ensurePermission())) return false;
  await ensureChannel();
  try {
    const snap = await Reminder.scheduleTest({
      at: Date.now() + 10_000,
      title: '测试提醒',
      body: '看到这条，说明提醒链路是通的。',
    });
    snapshot = snap;
    lastPath = 'native';
    lastNativeCount = snap.scheduled;
    lastError = null;
    return snap.scheduled > 0;
  } catch (e) {
    lastError = `测试提醒（原生）失败：${reason(e)}`;
  }
  try {
    await LocalNotifications.schedule({
      notifications: [
        {
          id: TEST_ID,
          title: '测试提醒',
          body: '看到这条，说明提醒能响。',
          schedule: { at: new Date(Date.now() + 10_000), allowWhileIdle: true },
          channelId: CHANNEL_ID,
        },
      ],
    });
    lastPath = 'plugin';
    return true;
  } catch {
    return false;
  }
}

/** 系统里真正排上的条数（原生闹钟 + 插件兜底），界面显示用。 */
export async function pendingCount(): Promise<number> {
  if (!native()) return 0;
  try {
    const snap = await Reminder.ping();
    snapshot = snap;
    return snap.pending;
  } catch {
    try {
      const { notifications } = await LocalNotifications.getPending();
      return notifications.filter((n) => n.id !== TEST_ID).length;
    } catch {
      return 0;
    }
  }
}

/** 精确闹钟设置（Android 14 起新装应用默认是关的，关了之后到点提醒会被系统降级）。 */
export async function exactAlarmState(): Promise<PermissionState> {
  if (!native()) return 'unsupported';
  try {
    const snap = await Reminder.ping();
    snapshot = snap;
    return snap.exactAllowed ? 'granted' : 'denied';
  } catch {
    return 'unsupported';
  }
}

/** 跳到系统的"闹钟和提醒"设置页。 */
export async function openExactAlarmSetting(): Promise<boolean> {
  if (!native()) return false;
  try {
    await Reminder.openExactAlarmSettings();
    return true;
  } catch {
    try {
      await LocalNotifications.changeExactNotificationSetting();
      return true;
    } catch {
      return false;
    }
  }
}

/**
 * 手机上的一条龙自检。全部事实来自设备：权限、精确闹钟、电池豁免、系统里还剩几条、
 * 存根几条、最近一次真的响了没有、最近一次排程/系统事件的结论。
 *
 * 设计原则：**只说读到的东西**。读不到就写读不到，不拿"应该没问题"糊过去。
 */
export async function diagnose(): Promise<string> {
  if (!native()) return '浏览器里跑，通知只在手机上生效';
  const parts: string[] = [];
  try {
    const snap = await Reminder.ping();
    snapshot = snap;
    parts.push(snap.notifications ? '通知权限 已开' : '通知权限 未开');
    parts.push(snap.exactAllowed ? '精确闹钟 已允许' : '精确闹钟 未允许');
    parts.push(snap.batteryExempt ? '电池优化 已豁免' : '电池优化 未豁免');
    parts.push(`系统里活着 ${snap.pending} 条`);
    parts.push(`存根 ${snap.stored} 条（重启后按它重建）`);
    parts.push(snap.lastFire ? `最近一次响了：${snap.lastFire}` : '还没响过一次');
    if (snap.lastCheck) parts.push(`最近一次排程：${snap.lastCheck}`);
  } catch (e) {
    parts.push(`原生插件不可用（${reason(e)}）`);
  }
  parts.push(
    lastPath === 'native'
      ? `本次会话走原生（${lastNativeCount} 条）`
      : lastPath === 'plugin'
        ? '本次会话走了插件兜底（会被 Doze 推迟）'
        : '本次会话还没排过',
  );
  parts.push(lastError ? `最后错误：${lastError}` : '没有报错');
  return parts.join(' · ');
}
