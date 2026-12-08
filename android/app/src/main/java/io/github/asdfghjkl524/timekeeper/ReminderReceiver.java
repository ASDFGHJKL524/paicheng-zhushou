package io.github.asdfghjkl524.timekeeper;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.media.AudioAttributes;
import android.os.Build;
import android.provider.Settings;

/**
 * 到点提醒的接收器：系统闹钟响的那一刻，这里直接用原生代码发通知。
 *
 * <p>三件事，缺一件都表现为"后台收不到"：
 * <ol>
 *   <li><b>小图标必须是纯白剪影的 drawable</b>。原来用的是 `R.mipmap.ic_launcher`
 *       （彩色自适应图标），部分 ROM 上直接判定无效、通知不显示或只显示一个灰块；</li>
 *   <li><b>通知权限要在发之前查</b>。没权限时 `notify()` 静默失败，闹钟响了也什么都看不到，
 *       所以这里失败要落一条日志，让诊断能说出来；</li>
 *   <li><b>响过要留痕</b>（{@link ReminderStore#recordFire}），否则"到底排上了没/响了没"
 *       只能靠猜。</li>
 * </ol>
 *
 * <p>省电：这个类只在闹钟响的那一瞬被系统拉起，几毫秒就退出，不常驻、不轮询。
 */
public class ReminderReceiver extends BroadcastReceiver {

    static final String EXTRA_ID = "reminderId";
    static final String EXTRA_TITLE = "reminderTitle";
    static final String EXTRA_BODY = "reminderBody";
    /** 原定到点时刻：响的时候和它比一下，才能看出系统有没有把这条闹钟推迟。 */
    static final String EXTRA_AT = "reminderAt";

    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null) return;
        int id = intent.getIntExtra(EXTRA_ID, ReminderScheduler.FIRST_ID);
        String title = intent.getStringExtra(EXTRA_TITLE);
        String body = intent.getStringExtra(EXTRA_BODY);
        if (title == null || title.isEmpty()) title = "到点提醒";

        NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;

        ensureChannel(context, nm);

        // 权限没开就发不出去 —— 这个事实必须能被诊断读到，否则就是纯静默。
        if (!nm.areNotificationsEnabled()) {
            ReminderStore.recordCheck(context, "闹钟到点但通知权限没开：" + title);
            return;
        }

        Intent open = new Intent(context, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int piFlags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) piFlags |= PendingIntent.FLAG_IMMUTABLE;
        PendingIntent contentIntent = PendingIntent.getActivity(context, id, open, piFlags);

        Notification.Builder builder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
            ? new Notification.Builder(context, MainActivity.CHANNEL_ID)
            : new Notification.Builder(context);

        builder
            // 纯白铃铛剪影：小图标不用彩色 launcher 图，见类注释第 1 条。
            .setSmallIcon(R.drawable.ic_stat_reminder)
            .setContentTitle(title)
            .setContentText(body == null ? "" : body)
            .setAutoCancel(true)
            .setContentIntent(contentIntent)
            .setCategory(Notification.CATEGORY_REMINDER)
            .setPriority(Notification.PRIORITY_HIGH)
            .setVisibility(Notification.VISIBILITY_PUBLIC)
            .setShowWhen(true);

        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            builder.setDefaults(Notification.DEFAULT_ALL);
        }

        try {
            nm.notify(id, builder.build());
            ReminderStore.recordFire(context, id, title, intent.getLongExtra(EXTRA_AT, System.currentTimeMillis()));
        } catch (SecurityException e) {
            ReminderStore.recordCheck(context, "发通知被系统拒绝：" + e.getMessage());
        } catch (IllegalArgumentException e) {
            // 小图标无效时部分 ROM 会抛这个：换渠道再试一次，至少别一声不响。
            ReminderStore.recordCheck(context, "通知构建失败：" + e.getMessage());
            try {
                Notification fallback = new Notification.Builder(context, MainActivity.CHANNEL_ID)
                    .setSmallIcon(android.R.drawable.ic_popup_reminder)
                    .setContentTitle(title)
                    .setContentText(body == null ? "" : body)
                    .setAutoCancel(true)
                    .setContentIntent(contentIntent)
                    .build();
                nm.notify(id, fallback);
                ReminderStore.recordFire(context, id, title, intent.getLongExtra(EXTRA_AT, System.currentTimeMillis()));
            } catch (Exception ignored) {
                // 已经记录过失败原因，不再往下兜
            }
        }
    }

    /** 兜底建渠道：MainActivity 正常启动时已经建过，这里防"应用从未打开就被闹钟叫醒"。 */
    static void ensureChannel(Context context, NotificationManager nm) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationChannel channel = new NotificationChannel(
            MainActivity.CHANNEL_ID,
            "到点提醒",
            NotificationManager.IMPORTANCE_HIGH
        );
        channel.setDescription("任务开始前的提醒");
        channel.enableVibration(true);
        channel.enableLights(true);
        channel.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        channel.setBypassDnd(false);
        AudioAttributes attrs = new AudioAttributes.Builder()
            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
            .setUsage(AudioAttributes.USAGE_NOTIFICATION)
            .build();
        channel.setSound(Settings.System.DEFAULT_NOTIFICATION_URI, attrs);
        nm.createNotificationChannel(channel);
    }
}
