import { Capacitor, registerPlugin } from '@capacitor/core';

type SystemBarsPlugin = {
  set(options: { color: string; darkIcons: boolean }): Promise<void>;
};

const SystemBars = registerPlugin<SystemBarsPlugin>('SystemBars');

/** 与 app.css 的 --paper 保持一致：原生状态栏/刘海区不再是系统白。 */
export const BAR_PAPER = { light: '#f2f5f9', dark: '#0f151e' } as const;

/**
 * 把当前主题的纸色推给 Android 状态栏、刘海区与导航栏；`dark` 是应用主题，
 * 浅色主题用深色图标，深色主题用浅色图标。Web 预览只更新 theme-color。
 */
export function syncSystemBars(dark: boolean): void {
  const color = dark ? BAR_PAPER.dark : BAR_PAPER.light;
  try {
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute('content', color);
  } catch {
    // 预览/测试环境没有 meta 也不影响主题
  }
  if (!Capacitor.isNativePlatform()) return;
  void SystemBars.set({ color, darkIcons: !dark }).catch(() => {
    // 旧版原生壳没有 SystemBars 时退化为 Web 页面主题，不阻塞界面
  });
}
