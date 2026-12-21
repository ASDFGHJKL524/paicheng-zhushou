/**
 * 计时器纯函数：不碰数据库、不碰 UI，直接 node 跑。
 *   npm test
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  autoStop,
  capMs,
  elapsedMs,
  fmtElapsed,
  isRunning,
  msToMin,
  overCap,
  startRun,
  stopRun,
} from '../timer.ts';

const MIN = 60_000;

test('开始不加已有累计，暂停后继续能接上', () => {
  const t = { estMin: 30, timedMs: 5 * MIN };
  const run = startRun(t, 1_000 * MIN);
  assert.equal(run.timerStartedAt, 1_000 * MIN);
  assert.equal(run.timedMs, 5 * MIN);

  const paused = stopRun(run, 1_007 * MIN);
  assert.equal(isRunning(paused), false);
  assert.equal(paused.timedMs, 12 * MIN);

  const again = startRun(paused, 2_000 * MIN);
  assert.equal(elapsedMs(again, 2_003 * MIN), 15 * MIN);
});

test('切后台不影响长度：只看两个时间戳', () => {
  const run = startRun({ estMin: 60 }, 100 * MIN);
  // 模拟 WebView 睡了一小时，期间没有任何 tick
  assert.equal(elapsedMs(run, 160 * MIN), 60 * MIN);
});

test('时钟被往回调不记负数', () => {
  const run = startRun({ estMin: 60 }, 100 * MIN);
  assert.equal(elapsedMs(run, 90 * MIN), 0);
});

test('上限 = max(估时×3, 90) 分钟', () => {
  assert.equal(capMs(10), 90 * MIN); // 30 分钟的三倍被 90 分钟兜住
  assert.equal(capMs(30), 90 * MIN);
  assert.equal(capMs(60), 180 * MIN);
  assert.equal(capMs(5), 90 * MIN);
});

test('超时自动停：截到上限并打 forgot', () => {
  const run = startRun({ estMin: 30 }, 0);
  assert.equal(overCap(run, 89 * MIN), false);
  assert.equal(overCap(run, 90 * MIN), true);

  const stopped = autoStop(run, 200 * MIN);
  assert.equal(stopped.timedMs, 90 * MIN);
  assert.equal(stopped.forgot, true);
  assert.equal(isRunning(stopped), false);
});

test('自动停之后再开始会清掉 forgot', () => {
  const run = startRun({ estMin: 30, forgot: true, timedMs: 90 * MIN }, 1 * MIN);
  assert.equal(run.forgot, false);
});

test('分钟换算四舍五入，不出现负数', () => {
  assert.equal(msToMin(29_000), 0);
  assert.equal(msToMin(31_000), 1);
  assert.equal(msToMin(-5), 0);
});

test('读数格式', () => {
  assert.equal(fmtElapsed(0), '00:00');
  assert.equal(fmtElapsed(65_000), '01:05');
  assert.equal(fmtElapsed(3_723_000), '1:02:03');
});

test('没在跑的任务不显示 running，也不被超时误停', () => {
  const paused = { estMin: 30, timedMs: 90 * MIN };
  assert.equal(isRunning(paused), false);
  assert.equal(overCap(paused, 1_000 * MIN), false);
});
