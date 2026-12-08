package io.github.asdfghjkl524.timekeeper;

import android.app.AlarmManager;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.os.Build;

import java.util.ArrayList;
import java.util.List;

/**
 * 排闹钟的唯一实现：插件（JS 调）和开机接收器（系统调）都走这里。
 *
 * <p>设计上分两层：
 * <ul>
 *   <li><b>AlarmManager</b> 负责"到点把接收器叫醒"——用 setAlarmClock，Doze 不推迟；</li>
 *   <li><b>{@link ReminderStore}</b> 负责"重启之后还能重建"——闹钟本身不持久，存根持久。</li>
 * </ul>
 *
 * <p>三条硬约束（都是踩过的）：
 * <ol>
 *   <li>批次 id 区间必须覆盖 JS 侧 `ID_BASE = 1000`，否则第一条永远取消不掉；</li>
 *   <li>排之前先取消旧的一批，否则改过时间的任务会在旧时刻再响一次；</li>
 *   <li>报给 JS 的条数必须是**真的活着**的闹钟数，不是"我传了几条"。</li>
 * </ol>
 */
final class ReminderScheduler {

    /** 和 JS 侧 plan-notify.ts 的 ID_BASE / MAX_BATCH 对齐。 */
    static final int FIRST_ID = 1000;
    static final int LAST_ID = 1020;
    /** 测试提醒单独一条，落在批次区间之外，重排不会清掉它。 */
    static final int TEST_ID = 1999;

    private ReminderScheduler() {}

    static boolean canScheduleExact(Context context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return true;
        AlarmManager am = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        return am != null && am.canScheduleExactAlarms();
    }

    static boolean notificationAllowed(Context context) {
        NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        return nm != null && nm.areNotificationsEnabled();
    }

    static boolean batteryExempt(Context context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return true;
        android.os.PowerManager pm = context.getSystemService(android.os.PowerManager.class);
        return pm != null && pm.isIgnoringBatteryOptimizations(context.getPackageName());
    }

    /** 排一整批：先清旧批，再排未到点的，最后把存根写成这一批。 */
    static int arm(Context context, List<ReminderStore.Item> items) {
        cancelBatch(context);
        long now = System.currentTimeMillis();
        List<ReminderStore.Item> kept = new ArrayList<>();
        if (items != null) {
            for (ReminderStore.Item it : items) {
                // 已经过点的别排：Android 会把过去的闹钟当成"立刻响"，一开应用就炸一串。
                if (it == null || it.at <= now) continue;
                if (it.id < FIRST_ID || it.id > LAST_ID) continue;
                setAlarm(context, it.id, it.at, it.title, it.body);
                kept.add(it);
            }
        }
        ReminderStore.saveBatch(context, kept);
        int pending = pendingCount(context);
        ReminderStore.recordCheck(
            context,
            "排程 " + kept.size() + " 条 · 系统里活着 " + pending + " 条"
                + (canScheduleExact(context) ? "" : " · 精确闹钟未允许")
                + (notificationAllowed(context) ? "" : " · 通知权限未开")
        );
        return pending;
    }

    /** 只加一条测试提醒，**不动**已排的批次。 */
    static void armTest(Context context, long at, String title, String body) {
        long when = at;
        if (when <= System.currentTimeMillis()) when = System.currentTimeMillis() + 10_000L;
        setAlarm(context, TEST_ID, when, title, body);
        ReminderStore.recordCheck(context, "测试提醒已排在 " + new java.util.Date(when));
    }

    /** 重启/更新/改时间后重建：存根里还没到点的重新排上。 */
    static int rearmFromStore(Context context) {
        List<ReminderStore.Item> stored = ReminderStore.loadBatch(context);
        if (stored.isEmpty()) return 0;
        // 不清存根、只重排：arm() 会重写存根，这里直接复用它的排程逻辑。
        long now = System.currentTimeMillis();
        List<ReminderStore.Item> kept = new ArrayList<>();
        for (ReminderStore.Item it : stored) {
            if (it.at <= now) continue;
            setAlarm(context, it.id, it.at, it.title, it.body);
            kept.add(it);
        }
        ReminderStore.saveBatch(context, kept);
        return pendingCount(context);
    }

    static void cancelBatch(Context context) {
        for (int id = FIRST_ID; id <= LAST_ID; id++) cancel(context, id);
        ReminderStore.clearBatch(context);
    }

    static void cancelAll(Context context) {
        cancelBatch(context);
        cancel(context, TEST_ID);
    }

    private static void cancel(Context context, int id) {
        AlarmManager am = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        PendingIntent pi = pending(context, id, PendingIntent.FLAG_UPDATE_CURRENT);
        am.cancel(pi);
        pi.cancel();
    }

    /** 数一下真正活着的闹钟（FLAG_NO_CREATE：不存在就返回 null，不会顺手建一个）。 */
    static int pendingCount(Context context) {
        AlarmManager am = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return 0;
        int alive = 0;
        for (int id = FIRST_ID; id <= LAST_ID; id++) {
            if (exists(context, id)) alive++;
        }
        return alive + (exists(context, TEST_ID) ? 1 : 0);
    }

    private static boolean exists(Context context, int id) {
        PendingIntent pi = pending(context, id, PendingIntent.FLAG_NO_CREATE);
        return pi != null;
    }

    private static PendingIntent pending(Context context, int id, int baseFlags) {
        Intent intent = new Intent(context, ReminderReceiver.class);
        intent.putExtra(ReminderReceiver.EXTRA_ID, id);
        int flags = baseFlags;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) flags |= PendingIntent.FLAG_IMMUTABLE;
        return PendingIntent.getBroadcast(context, id, intent, flags);
    }

    private static void setAlarm(Context context, int id, long at, String title, String body) {
        AlarmManager am = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;

        Intent intent = new Intent(context, ReminderReceiver.class);
        intent.putExtra(ReminderReceiver.EXTRA_ID, id);
        intent.putExtra(ReminderReceiver.EXTRA_TITLE, title);
        intent.putExtra(ReminderReceiver.EXTRA_BODY, body);
        intent.putExtra(ReminderReceiver.EXTRA_AT, at);

        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) flags |= PendingIntent.FLAG_IMMUTABLE;
        PendingIntent fire = PendingIntent.getBroadcast(context, id, intent, flags);

        PendingIntent show = PendingIntent.getActivity(
            context,
            id,
            new Intent(context, MainActivity.class)
                .setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP),
            flags
        );

        // 三条路依次降级。**顺序是实测定的**，别按常识换回来：
        //   setAlarmClock      → 这台一加（ColorOS 16）在前台排的告警 adjustment=--，
        //                        窗口 0，Doze 也认它；后台时会被推迟三天（见下）。
        //   setExactAndAllowWhileIdle → 后台同样被推迟三天，而且窗口被拉宽到 ~49 分钟。
        //   普通 set           → 只剩兜底。
        try {
            am.setAlarmClock(new AlarmManager.AlarmClockInfo(at, show), fire);
            return;
        } catch (SecurityException e) {
            ReminderStore.recordCheck(context, "setAlarmClock 被拒（缺精确闹钟权限），退回 setExactAndAllowWhileIdle");
        }
        try {
            am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, fire);
            return;
        } catch (SecurityException e) {
            ReminderStore.recordCheck(context, "setExactAndAllowWhileIdle 也被拒，退回普通 set（可能被推迟）");
        }
        am.set(AlarmManager.RTC_WAKEUP, at, fire);
    }
}
