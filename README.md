# 排程助手

一个**只做时间轴**的日程 App。不堆功能：把一天排成一条竖轴，任务是轴上的块，几点做什么一眼看得见。

- Android 6.0+（minSdk 23），包名 `io.github.asdfghjkl524.timekeeper`
- Svelte 5 + TypeScript + Vite 6，Capacitor 6 打包
- 任务数据只存在本机（IndexedDB），不上传、不登录

> **本项目仍在持续开发中**，功能和界面都可能变。

<p align="center">
  <img src="docs/screens/1-timeline.png" width="24%" alt="时间轴" />
  <img src="docs/screens/2-editor.png" width="24%" alt="编辑任务" />
  <img src="docs/screens/4-stats.png" width="24%" alt="本周统计" />
  <img src="docs/screens/6-month.png" width="24%" alt="月历" />
</p>

## 它解决什么

手机上的日程工具通常两个极端：日历类功能多到要点几下才看清今天，待办类是一列文字，**看不出这件事在一天里的哪个位置、要占多久**。

这个 App 只做一件事：把一天画成一条轴。左边小时刻度，右边是任务块——位置就是开始时间，高度就是预计时长，红线是此刻。一眼就知道今天排满没有、下一段空档在哪、还剩多少时间。

它很轻也很安静：几 MB、点开就有、没有账号、没有服务端推送、没有埋点。

## 1.0.1 更新简介

完整发布说明见 [RELEASE_NOTES.md](RELEASE_NOTES.md)。本次重点：手动计时与实际用时统计、月历负载/节假日/惯性任务/可选课表同步、逐时天气与相邻日预载、边缘预览翻页和月历分区手势，并集中修复翻页闪烁、红线遮挡、提醒重建与运行时 I/O 开销。

**关于联网**：任务数据只存在手机本地，一个字都不会上传。联网只发生在三件你能看见、能关掉的事上：

1. **查天气** —— 把定位得到的经纬度发给 [Open-Meteo](https://open-meteo.com/)（取预报）和 [BigDataCloud](https://www.bigdatacloud.com/)（反查城市名），没有账号、没有 cookie、不携带任何任务内容。不给定位权限也行，时间轴照常，只是刻度旁不显示天气。
2. **查节假日** —— 只按年份请求公开的节假日 JSON（先问 jsDelivr 上的 [holiday-cn](https://github.com/NateScarlet/holiday-cn)，失败再问 timor.tech），2026 年的数据随安装包内置，不发送任何设备信息。
3. **课表同步（可选，默认关闭）** —— 只在你自己粘贴学校课表分享链接并点同步（或之后打开 App / 回到前台补同步）时，用链接里的凭据直连学校教务接口读取本人课表。链接只保存在本机设置里，不写进安装包，也不会随导出备份带出；没设置链接就不会发任何课表请求。**注意：04:00 / 16:00 的原生后台准点同步尚未实现**，应用不在前台时不会自动拉课表。

## 怎么用

完整图文说明见 [docs/使用说明.md](docs/使用说明.md)。三句话版本：

1. **点空白处** → 在那个时刻新建任务；点时间轴上方/下方的空白也能建。
2. **点任务块** → 改标题、备注、开始时间、预估时长。
3. **右滑任务块 = 做完，左滑 = 删除。**

## 手势

| 手势 | 位置 | 效果 |
| --- | --- | --- |
| 点一下 | 任务块 | 打开详情 |
| 按住 200ms 再上下拖 | 任务块 | 移动任务时间（拖到屏幕上下边缘会自动滚页） |
| 上下滑 | 任务块上起手 | 滚动时间轴（带惯性） |
| 长按后右滑 / 左滑 | 任务块 | 完成 / 删除；未长按的快滑按换日处理 |
| 左右滑 / 点边缘 | 日程时间轴 | 预览并切换相邻日 |
| 左右滑 | 月历上半日期区 | 上一月 / 下一月 |
| 左右滑 | 月历下半月议程区 | 上一天 / 下一天 |
| 底部 Dock | 任意主页面 | 切换 日程 / 月历 / 统计 / 设置 |

## 到点提醒

- 提醒走系统闹钟（`AlarmManager.setAlarmClock`），**不依赖进程常驻**：应用在后台什么都不做，到点由系统把接收器拉起几毫秒直接发通知。
- 首次启动会请求「允许后台运行」（忽略电池优化）和通知权限。
- Android 12+ 需要「闹钟和提醒」权限，设置页里有直达入口。
- 国产 ROM 还需要在系统设置里允许「自启动 / 后台活动」，这个 App 拿不到。**应用更新后这一项可能被重置**，「更新完就不响了」通常是它。
- 覆盖安装会清空系统里的闹钟；**装完打开一次应用**，它会按存根重建。设置页的「通知诊断」能看到重建了几条、上次提醒被系统推迟了多少。

## 开发

```bash
npm install
npm run dev          # 浏览器预览 http://localhost:5173
npm run build        # 产出 dist/
npx cap sync android # 同步到 Android 工程
```

Android 构建（本机用的是 JDK 17 + Gradle 8.9 + SDK 35）：

```bash
cd android
./gradlew assembleRelease    # 产出 app/build/outputs/apk/release/app-release.apk
```

> 仓库里的签名配置默认用 `~/.android/debug.keystore`（也可用环境变量 `ANDROID_DEBUG_KEYSTORE` 指向别的钥匙串），
> 里面不含任何私钥。**要正式发布请换成你自己的 keystore**：换了证书就装不上旧版本，只能卸载重装（数据会丢）。

## 目录

```
src/
  App.svelte            页面切换与全局手势
  views/Day.svelte      时间轴（任务块、拖拽、边缘自动滚页）
  views/Month.svelte    月历
  views/Stats.svelte    本周统计
  views/Settings.svelte 设置与诊断
  lib/ClockDial.svelte  表盘选开始时间（24 小时圈，分钟圈 30° 一格）
  lib/DurationDial.svelte 表盘选预估时长（角度=圈内分钟，拖过 12 点 ±1 小时，可直接输入）
  lib/dial.ts           表盘的角度数学与时长解析（纯函数，可单测）
  lib/notify.ts         提醒排程（原生优先，插件兜底）
  lib/plan-notify.ts    纯排程计算（可单测）
  lib/reminder.ts       原生 Reminder 插件的前端封装
  lib/db.ts             IndexedDB
android/app/src/main/java/.../
  MainActivity.java     建通知渠道、请求电池豁免、注册插件
  ReminderPlugin.java   setAlarmClock 排程
  ReminderReceiver.java 到点直接发通知
```

## 已知限制

- 统计页的「用时」= 开始时间到划掉任务的那一刻，不是真实计时。早期版本有计时器，为了省电和简单去掉了。
- 月历只显示有任务的日子，没做农历和节日。
- 没有云同步 —— 数据在本机，卸载即丢。设置页有导出/导入。

## 许可

**专有软件，禁止商用，禁止再分发。** 源码公开只为人能读、能学、能审计——这不是开源许可。

- 允许：个人阅读学习；为自用本地编译；原样分享仓库链接
- 禁止：**任何商业用途**、任何形式的再分发（含 APK 和修改版）、把代码/界面/文案挪去别的项目
- 商用必须事先取得作者的书面许可

全文（含违约后果）见 [LICENSE](LICENSE)。
