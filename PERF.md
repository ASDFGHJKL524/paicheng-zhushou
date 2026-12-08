# PERF · 实测记录

口径：`vite build` 产物，Edge（Chromium）headless，`Emulation.setCPUThrottlingRate(4)`（约等于一台中端手机），视口 390×844、DPR 3、`isMobile`、时区 Asia/Shanghai，localhost。测量时间 2026-12-07 01:20 前后。

## 冷启动（5 次，取中位数）

| 指标 | 这次（真数据版） | 上一版（纯 mock） | 旧版 2.0.4（同口径） |
|---|---|---|---|
| 首屏可数（shell） | **175–206 ms** | 97 ms | 3900 ms |
| 时间轴齐全（24 条刻度） | **193–230 ms** | 109 ms | 8700 ms |
| FCP | **120–140 ms** | 80 ms | — |
| DOM 节点 | **113** | 218 | 311 |
| 初始 JS（gzip） | **34.0 KB** | 25.1 KB | 1280 KB |

比上一版慢了一点，是因为首屏现在要等 IndexedDB 把当天的任务读出来再渲染（真数据），不再直接渲染内存里的假数据。

相对旧版：首屏约 **22×**，时间轴约 **40×**，包体 gzip 约 **1/38**。

## 空闲 60 秒（屏幕停着不动，无任何输入）

CDP `Performance.getMetrics()` 前后差：

| 指标 | 60 秒合计 |
|---|---|
| ScriptDuration | **0.042 s** |
| TaskDuration | **0.181 s** |
| LayoutCount | **2** |
| RecalcStyleCount | **2** |
| DOM 变更（MutationObserver） | **28 次** |
| JS 堆 | **2.9 MB** |

结论：静止时每秒只有一次 1s 定时器读表（不算 DOM 写入），每分钟才真正改一次 DOM（红线移动），布局与样式重算一共 2 次。这就是“耗电低”的结构证据 —— 没有轮询、没有动画循环、没有周期性重绘。不是功耗实测（手机功耗要硬件采样，我没那个手段）。

## 滚动（60 次 ×45px 合成滚动）

| 指标 | 结果 |
|---|---|
| 采样帧数 | 194 |
| p50 帧间隔 | **5.6 ms** |
| p95 帧间隔 | **5.7 ms** |
| 超过 33 ms 的帧 | **0** |

## 拖拽

拖动时只改 `transform`（`will-change: transform`），不触发布局；松手才写一次 `top` 并落库。

## 局限（必须写明）

- 以上都是**桌面 Edge 4 倍降频**的近似，不是真机功耗仪数据，也不是 Android WebView 的真实表现。
- 没有真机安装验证：这台机器 `adb devices` 为空。
- 红线每秒读一次 `new Date()`，这一项在空闲统计里计入 ScriptDuration（60 秒约 42ms 的主要来源）。
