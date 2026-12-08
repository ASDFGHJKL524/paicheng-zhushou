package io.github.asdfghjkl524.timekeeper;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/**
 * 重启 / 应用更新 / 改系统时间之后，把提醒重建回来。
 *
 * <p>这是"后台收不到通知"最容易被忽略的一条：AlarmManager 里的闹钟**活不过重启和
 * 覆盖安装**（换新版本装上去，旧闹钟全没了）。而重排逻辑原来只写在 JS 里 —— 手机重启后
 * 用户不开应用，JS 就不会跑，闹钟永远不会被排回去，于是从此再也没有到点提醒。
 *
 * <p>现在存根在 {@link ReminderStore} 里，这个接收器被系统叫醒时直接重建，不依赖 WebView。
 */
public class ReminderBootReceiver extends BroadcastReceiver {

    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null || intent.getAction() == null) return;
        String action = intent.getAction();
        boolean relevant =
            Intent.ACTION_BOOT_COMPLETED.equals(action)
                || Intent.ACTION_LOCKED_BOOT_COMPLETED.equals(action)
                || Intent.ACTION_MY_PACKAGE_REPLACED.equals(action)
                || Intent.ACTION_TIME_CHANGED.equals(action)
                || Intent.ACTION_TIMEZONE_CHANGED.equals(action);
        if (!relevant) return;

        try {
            int pending = ReminderScheduler.rearmFromStore(context);
            ReminderStore.recordCheck(
                context,
                "系统事件 " + action + " 后重建：" + pending + " 条活着"
            );
        } catch (Exception e) {
            ReminderStore.recordCheck(context, "重建失败：" + e.getMessage());
        }
    }
}
