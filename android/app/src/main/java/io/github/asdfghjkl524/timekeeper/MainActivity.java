package io.github.asdfghjkl524.timekeeper;

import android.Manifest;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.pm.PackageManager;
import android.media.AudioAttributes;
import android.os.Build;
import android.os.Bundle;
import android.provider.Settings;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    /** 渠道 id：带版本号是故意的，Android 的渠道一旦创建就锁死，只能换新 id 重建。 */
    static final String CHANNEL_ID = "tk-arrival-v3";

    /** 启动时问一次通知权限就够了；用户拒绝的话界面上会一直提示，不再纠缠。 */
    private static final int REQ_NOTIFICATIONS = 41;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(ReminderPlugin.class);
        registerPlugin(SystemBarsPlugin.class);
        super.onCreate(savedInstanceState);
        SystemBarsPlugin.restoreSaved(this);
        ensureChannel();
        // 提醒完全交给系统闹钟，应用不需要后台常驻。
        askForBatteryExemption();
        askForNotifications();
        rearmOnLaunch();
    }

    /**
     * 打开应用时按存根重建一次闹钟。
     *
     * <p>覆盖安装、被系统清理、强行停止之后，`AlarmManager` 里的闹钟会全部消失。
     * 原来只有 {@link ReminderBootReceiver} 在系统广播里重建，但广播不一定到得了
     * （厂商省电策略、被限制后台的情况），于是"装了新版本就再也不响"。
     *
     * <p>这一句保证：**只要打开过一次应用，闹钟就回来了**，不依赖 WebView、不依赖广播、
     * 也不依赖"今天有没有任务"（JS 那条路要求列表非空才会排）。
     * `rearmFromStore` 是幂等的：存根为空就直接返回 0，不会误排。
     */
    private void rearmOnLaunch() {
        try {
            int alive = ReminderScheduler.rearmFromStore(this);
            ReminderStore.recordCheck(this, "启动时按存根重建：" + alive + " 条活着");
        } catch (Exception e) {
            ReminderStore.recordCheck(this, "启动时重建失败：" + e.getMessage());
        }
    }

    /**
     * Android 13+ 的通知权限。原来这条链只有 `@capacitor/local-notifications` 那一路在问，
     * 原生排的闹钟没人问过权限 —— 权限没给时 `notify()` 静默失败，闹钟准点响了也什么都看不到。
     */
    private void askForNotifications() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return;
        if (checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) {
            return;
        }
        requestPermissions(new String[] { Manifest.permission.POST_NOTIFICATIONS }, REQ_NOTIFICATIONS);
    }

    /**
     * 到点提醒要能在息屏/后台响，光有精确闹钟还不够：系统把应用列进"受限"的
     * 电池优化名单后，闹钟会被推迟甚至吞掉。这里只在还没豁免时弹一次系统对话框，
     * 用户拒绝也照常运行，不纠缠。
     */
    private void askForBatteryExemption() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return;
        android.os.PowerManager pm = getSystemService(android.os.PowerManager.class);
        if (pm == null || pm.isIgnoringBatteryOptimizations(getPackageName())) return;
        try {
            android.content.Intent intent = new android.content.Intent(
                android.provider.Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS
            );
            intent.setData(android.net.Uri.parse("package:" + getPackageName()));
            startActivity(intent);
        } catch (Exception ignored) {
            // 有些 ROM 没有这个入口；那就在系统设置里手动加白名单
        }
    }

    private void ensureChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (nm == null) return;

        NotificationChannel channel = new NotificationChannel(
            CHANNEL_ID,
            "到点提醒",
            NotificationManager.IMPORTANCE_HIGH
        );
        channel.setDescription("任务开始前的提醒");
        channel.enableVibration(true);
        channel.enableLights(true);
        channel.setLockscreenVisibility(android.app.Notification.VISIBILITY_PUBLIC);

        AudioAttributes attrs = new AudioAttributes.Builder()
            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
            .setUsage(AudioAttributes.USAGE_NOTIFICATION)
            .build();
        channel.setSound(Settings.System.DEFAULT_NOTIFICATION_URI, attrs);

        nm.createNotificationChannel(channel);

        // 旧的两个是坏渠道：v1 没声音，v2 的声音指向不存在的资源。
        nm.deleteNotificationChannel("tk-arrival");
        nm.deleteNotificationChannel("tk-arrival-v2");
    }
}
