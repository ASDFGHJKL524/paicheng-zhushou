import { registerPlugin } from '@capacitor/core';

/**
 * 原生到点提醒的门面（`ReminderPlugin.java`）。
 *
 * 底下的分工：
 *   · `ReminderScheduler` —— 排 `AlarmManager.setAlarmClock`（Doze 不推迟），排不上精确闹钟时逐级降级；
 *   · `ReminderStore`     —— 把这一批写进 SharedPreferences，闹钟活不过重启/覆盖安装，靠它重建；
 *   · `ReminderBootReceiver` —— 开机 / 更新 / 改时间后被系统叫醒，直接重建，**不需要打开应用**；
 *   · `ReminderReceiver`  —— 到点用原生代码发通知，并把"真的响了"记一笔。
 */
type ReminderItem = { id: number; at: number; title: string; body: string };

/** 设备侧的真实状态。界面上要说真话，全靠这一份。 */
export interface ReminderSnapshot {
  ok: boolean;
  /** 精确闹钟权限（Android 12+ 默认关，关了会被系统降级）。 */
  exactAllowed: boolean;
  /** 通知权限（Android 13+）。没开时闹钟照响，但 notify() 静默失败。 */
  notifications: boolean;
  /** 电池优化豁免。没豁免的机型会把闹钟推迟或吞掉。 */
  batteryExempt: boolean;
  /** 系统里真正活着的闹钟条数。 */
  pending: number;
  /** 落盘的存根条数（重启后会按它重建）。 */
  stored: number;
  /** 最近一次"真的响了"，形如 `12-08 09:30 写方案（实际 +2s）`。 */
  lastFire: string | null;
  /** 最近一次排程/系统事件的结论。 */
  lastCheck: string | null;
  sdk: number;
}

export interface ReminderPluginApi {
  schedule(options: { reminders: ReminderItem[] }): Promise<ReminderSnapshot & { scheduled: number }>;
  /** 只排一条测试提醒，**不动**已排的批次（以前测试走 schedule，会把今天的提醒全清掉）。 */
  scheduleTest(options: {
    at: number;
    title?: string;
    body?: string;
  }): Promise<ReminderSnapshot & { scheduled: number }>;
  cancelAll(): Promise<ReminderSnapshot>;
  /** 探活 + 诊断：权限、剩余条数、存根条数、最近一次触发。不碰任何闹钟。 */
  ping(): Promise<ReminderSnapshot>;
  /** Android 13+ 原生请求通知权限（原来只有 JS 插件那条路在问）。 */
  requestNotifications(): Promise<{ granted: boolean }>;
  /** 跳系统的「闹钟和提醒」设置页。 */
  openExactAlarmSettings(): Promise<void>;
}

export const Reminder = registerPlugin<ReminderPluginApi>('Reminder');
