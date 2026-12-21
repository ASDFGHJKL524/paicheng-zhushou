package io.github.asdfghjkl524.timekeeper;

import android.app.Activity;
import android.content.Context;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.os.Build;
import android.view.View;
import android.view.Window;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * 原生系统栏取色：把状态栏/刘海区、导航栏改成与 Web 页面当前主题同一张纸色，
 * 并切换图标明暗。Web 端每次主题变化调用 SystemBars.set；颜色也记在原生
 * SharedPreferences 里，下次冷启动时在 WebView 首帧之前就恢复，避免白条闪一下。
 */
@CapacitorPlugin(name = "SystemBars")
public class SystemBarsPlugin extends Plugin {

    private static final String PREFS = "tk_native_bars";
    private static final String KEY_COLOR = "paper";
    private static final String KEY_DARK_ICONS = "dark_icons";
    private static final String LIGHT_PAPER = "#f2f5f9";

    @PluginMethod
    public void set(PluginCall call) {
        final String color = call.getString("color", LIGHT_PAPER);
        final Boolean darkIconsBox = call.getBoolean("darkIcons", true);
        final boolean darkIcons = darkIconsBox == null || darkIconsBox;

        int parsed;
        try {
            parsed = Color.parseColor(color);
        } catch (IllegalArgumentException e) {
            call.reject("invalid system bar color", e);
            return;
        }

        final Activity activity = getActivity();
        if (activity == null) {
            call.reject("no activity");
            return;
        }
        activity.runOnUiThread(() -> {
            try {
                apply(activity, parsed, darkIcons);
                SharedPreferences prefs = activity.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
                prefs.edit()
                    .putString(KEY_COLOR, color)
                    .putBoolean(KEY_DARK_ICONS, darkIcons)
                    .apply();
                call.resolve();
            } catch (Exception e) {
                call.reject("system bar update failed", e);
            }
        });
    }

    /** 冷启动：Web 还没挂载时先把上次记住的纸色铺上。 */
    public static void restoreSaved(Activity activity) {
        try {
            SharedPreferences prefs = activity.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
            String color = prefs.getString(KEY_COLOR, LIGHT_PAPER);
            boolean darkIcons = prefs.getBoolean(KEY_DARK_ICONS, true);
            apply(activity, Color.parseColor(color), darkIcons);
        } catch (Exception ignored) {
            // 原生壳不熟也不能拦住启动；styles.xml 的默认纸色兜底
        }
    }

    private static void apply(Activity activity, int color, boolean darkIcons) {
        Window window = activity.getWindow();
        window.setStatusBarColor(color);
        window.setNavigationBarColor(color);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            window.setStatusBarContrastEnforced(false);
            window.setNavigationBarContrastEnforced(false);
        }

        View decor = window.getDecorView();
        int flags = decor.getSystemUiVisibility();
        // SYSTEM_UI_FLAG_LIGHT_STATUS_BAR = 深色图标，用于浅色底。
        flags &= ~View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
        if (darkIcons) flags |= View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            flags &= ~View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
            if (darkIcons) flags |= View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
        }
        decor.setSystemUiVisibility(flags);
    }
}
