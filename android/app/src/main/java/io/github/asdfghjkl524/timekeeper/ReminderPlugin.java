package io.github.asdfghjkl524.timekeeper;

import android.Manifest;
import android.os.Build;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/**
 * 到点提醒的原生门面：JS 只跟这一个插件打交道。
 *
 * <p>真正的排程在 {@link ReminderScheduler}，落盘在 {@link ReminderStore}，发通知在
 * {@link ReminderReceiver}，重启重建在 {@link ReminderBootReceiver}。这个类只做三件事：
 * 收参数、转成 {@link ReminderStore.Item}、把真实结果（真排了几条、系统里还剩几条、
 * 权限到底开没开）原样回去。
 *
 * <p>为什么不再让 `@capacitor/local-notifications` 排：它排的是
 * setExactAndAllowWhileIdle（Doze 会推迟），触发时靠它自己的接收器反序列化 Notification，
 * 进程一没就发不出来；而且它只存自己那一份，重启后没人替我们重建。
 */
@CapacitorPlugin(
    name = "Reminder",
    permissions = {
        @Permission(alias = "notifications", strings = { Manifest.permission.POST_NOTIFICATIONS })
    }
)
public class ReminderPlugin extends Plugin {

    /** 排一整批：清旧批 → 排未到点的 → 存根写盘（重启/更新后可重建）。 */
    @PluginMethod
    public void schedule(PluginCall call) {
        try {
            JSONArray arr = call.getArray("reminders");
            List<ReminderStore.Item> items = new ArrayList<>();
            if (arr != null) {
                for (int i = 0; i < arr.length(); i++) {
                    JSONObject o = arr.optJSONObject(i);
                    ReminderStore.Item it = ReminderStore.Item.fromJson(o);
                    if (it != null) items.add(it);
                }
            }
            int pending = ReminderScheduler.arm(getContext(), items);
            JSObject ret = snapshot();
            ret.put("scheduled", pending);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("排程失败: " + e.getMessage());
        }
    }

    /** 只排一条测试提醒，**不动**已排的批次。 */
    @PluginMethod
    public void scheduleTest(PluginCall call) {
        try {
            ReminderScheduler.armTest(
                getContext(),
                call.getLong("at", 0L),
                call.getString("title", "测试提醒"),
                call.getString("body", "")
            );
            JSObject ret = snapshot();
            ret.put("scheduled", ReminderScheduler.pendingCount(getContext()));
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("测试提醒失败: " + e.getMessage());
        }
    }

    @PluginMethod
    public void cancelAll(PluginCall call) {
        ReminderScheduler.cancelAll(getContext());
        call.resolve(snapshot());
    }

    /** 探活 + 诊断：把设备侧的真话一次说完，别让"没响"只能靠猜。 */
    @PluginMethod
    public void ping(PluginCall call) {
        call.resolve(snapshot());
    }

    private JSObject snapshot() {
        android.content.Context c = getContext();
        JSObject ret = new JSObject();
        ret.put("ok", true);
        ret.put("exactAllowed", ReminderScheduler.canScheduleExact(c));
        ret.put("notifications", ReminderScheduler.notificationAllowed(c));
        ret.put("batteryExempt", ReminderScheduler.batteryExempt(c));
        ret.put("pending", ReminderScheduler.pendingCount(c));
        ret.put("stored", ReminderStore.loadBatch(c).size());
        ret.put("lastFire", ReminderStore.lastFire(c));
        ret.put("lastCheck", ReminderStore.lastCheck(c));
        ret.put("sdk", Build.VERSION.SDK_INT);
        return ret;
    }

    /** Android 13+ 的通知权限请求（原来只有 JS 插件那条路，原生这条根本没人问）。 */
    @PluginMethod
    public void requestNotifications(PluginCall call) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
            JSObject ret = new JSObject();
            ret.put("granted", ReminderScheduler.notificationAllowed(getContext()));
            call.resolve(ret);
            return;
        }
        if (getPermissionState("notifications") == PermissionState.GRANTED) {
            JSObject ret = new JSObject();
            ret.put("granted", true);
            call.resolve(ret);
            return;
        }
        requestPermissionForAlias("notifications", call, "notificationsCallback");
    }

    @PermissionCallback
    private void notificationsCallback(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("granted", getPermissionState("notifications") == PermissionState.GRANTED);
        call.resolve(ret);
    }

    /** 跳系统的"精确闹钟"设置页（没有这个入口就退到应用详情页）。 */
    @PluginMethod
    public void openExactAlarmSettings(PluginCall call) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
            call.resolve();
            return;
        }
        android.content.Context c = getContext();
        try {
            android.content.Intent intent = new android.content.Intent(
                android.provider.Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM
            );
            intent.setData(android.net.Uri.parse("package:" + c.getPackageName()));
            intent.addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK);
            c.startActivity(intent);
        } catch (Exception ignored) {
            try {
                android.content.Intent app = new android.content.Intent(
                    android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS
                );
                app.setData(android.net.Uri.parse("package:" + c.getPackageName()));
                app.addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK);
                c.startActivity(app);
            } catch (Exception ignored2) {
                // ROM 两个入口都没有，放弃，由界面上写清楚让用户自己找
            }
        }
        call.resolve();
    }
}
