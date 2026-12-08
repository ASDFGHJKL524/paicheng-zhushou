/**
 * 应用是不是真的在前台。
 *
 * 熄屏/切后台时，Android 一般会让 `visibilityState` 变成 hidden，但 WebView 在
 * 个别机型上会保持 visible（Activity 只是 onPause）。所以这里同时吃两个信号：
 * 网页自己的 visibilitychange，和 Capacitor 的 appStateChange。只有认为在前台
 * 时，走表的定时器才被允许存在 —— 这是待机功耗的唯一来源。
 */
export const life = $state({
  active: typeof document === 'undefined' || document.visibilityState !== 'hidden',
});
