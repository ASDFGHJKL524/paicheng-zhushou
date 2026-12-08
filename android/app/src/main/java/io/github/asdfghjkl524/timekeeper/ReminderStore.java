package io.github.asdfghjkl524.timekeeper;

import android.content.Context;
import android.content.SharedPreferences;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/**
 * 提醒批次的落盘存根。
 *
 * <p>为什么非要有这么一层：AlarmManager 里的闹钟**活不过重启、应用更新和被强行停止**。
 * 原来批次只活在 JS 的内存和 AlarmManager 里 —— 手机一重启，闹钟全没了，而应用在
 * 后台根本不会跑 JS 去重排，于是"到点提醒"整条链静默死掉，用户看到的是"后台收不到
 * 通知"。把要排的东西写进 SharedPreferences，开机/更新/改时间后由 {@link ReminderBootReceiver}
 * 原样重建，就不依赖 WebView 有没有被打开过。
 *
 * <p>另一份是"最近一次真的响了"的记录：闹钟到点、{@link ReminderReceiver} 发通知时写一笔。
 * 诊断里能把它读出来，才能回答"到底是我没排上，还是排上了但没弹"。
 */
final class ReminderStore {

    private static final String PREF = "tk-reminders";
    private static final String KEY_BATCH = "batch";
    private static final String KEY_LAST_FIRE = "lastFire";
    private static final String KEY_LAST_CHECK = "lastCheck";

    private ReminderStore() {}

    /** 一条待排的提醒（和 JS 侧 plan-notify 的形状一一对应）。 */
    static final class Item {
        final int id;
        final long at;
        final String title;
        final String body;

        Item(int id, long at, String title, String body) {
            this.id = id;
            this.at = at;
            this.title = title == null ? "" : title;
            this.body = body == null ? "" : body;
        }

        JSONObject toJson() {
            JSONObject o = new JSONObject();
            try {
                o.put("id", id);
                o.put("at", at);
                o.put("title", title);
                o.put("body", body);
            } catch (Exception ignored) {
                // 字段都是原始类型，写不进去说明库坏了，由上层当空批次处理
            }
            return o;
        }

        static Item fromJson(JSONObject o) {
            if (o == null) return null;
            int id = o.optInt("id", 0);
            long at = o.optLong("at", 0L);
            if (id == 0 || at <= 0) return null;
            return new Item(id, at, o.optString("title", "到点提醒"), o.optString("body", ""));
        }
    }

    private static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences(PREF, Context.MODE_PRIVATE);
    }

    static void saveBatch(Context context, List<Item> items) {
        JSONArray arr = new JSONArray();
        if (items != null) {
            for (Item it : items) arr.put(it.toJson());
        }
        prefs(context).edit().putString(KEY_BATCH, arr.toString()).apply();
    }

    static List<Item> loadBatch(Context context) {
        List<Item> out = new ArrayList<>();
        String raw = prefs(context).getString(KEY_BATCH, null);
        if (raw == null || raw.isEmpty()) return out;
        try {
            JSONArray arr = new JSONArray(raw);
            for (int i = 0; i < arr.length(); i++) {
                Item it = Item.fromJson(arr.optJSONObject(i));
                if (it != null) out.add(it);
            }
        } catch (Exception ignored) {
            // 存根坏了就当没有：下一次应用启动会用真实数据重写这份
        }
        return out;
    }

    static void clearBatch(Context context) {
        prefs(context).edit().remove(KEY_BATCH).apply();
    }

    /** 记一笔"这条真的响了"。诊断里读它，就能证明闹钟到底有没有到点。 */
    static void recordFire(Context context, int id, String title, long at) {
        try {
            JSONObject o = new JSONObject();
            o.put("id", id);
            o.put("title", title == null ? "" : title);
            o.put("at", at);
            o.put("fired", System.currentTimeMillis());
            prefs(context).edit().putString(KEY_LAST_FIRE, o.toString()).apply();
        } catch (Exception ignored) {
            // 记录失败不影响发通知本身
        }
    }

    /** "最近一次响：09:30 写方案（实际 09:30:02）"；没有就返回 null。 */
    static String lastFire(Context context) {
        String raw = prefs(context).getString(KEY_LAST_FIRE, null);
        if (raw == null) return null;
        try {
            JSONObject o = new JSONObject(raw);
            long at = o.optLong("at", 0L);
            long fired = o.optLong("fired", 0L);
            String title = o.optString("title", "");
            java.text.SimpleDateFormat f = new java.text.SimpleDateFormat("MM-dd HH:mm", java.util.Locale.CHINA);
            String lag = fired > 0 && at > 0 ? String.format(java.util.Locale.CHINA, "（实际 %+ds）", (fired - at) / 1000) : "";
            return f.format(new java.util.Date(at)) + " " + title + lag;
        } catch (Exception e) {
            return null;
        }
    }

    /** 记录最近一次排程尝试的结果（成功几条 / 失败原因），让"没排上"也能被读出来。 */
    static void recordCheck(Context context, String text) {
        prefs(context).edit().putString(KEY_LAST_CHECK, text).apply();
    }

    static String lastCheck(Context context) {
        return prefs(context).getString(KEY_LAST_CHECK, null);
    }
}
