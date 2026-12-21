/**
 * 到点提醒的纯计算：正在计时的任务不该再弹"现在开始"。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planNotifications, type PlanInput } from '../plan-notify.ts';
import type { TaskRow } from '../db.ts';

const base: PlanInput = {
  iso: '2026-12-14',
  todayIso: '2026-12-14',
  tasks: [],
  tomorrowTasks: [],
  nowMin: 8 * 60,
  leadMin: 5,
  today: new Date('2026-12-14T00:00:00'),
  tomorrow: new Date('2026-12-15T00:00:00'),
};

const task = (over: Partial<TaskRow>): TaskRow => ({
  id: 'x',
  date: '2026-12-14',
  title: '写方案',
  startMin: 10 * 60,
  estMin: 30,
  spentMin: 0,
  done: false,
  ...over,
});

test('普通任务照常排提醒', () => {
  const out = planNotifications({ ...base, tasks: [task({})] });
  assert.equal(out.length, 1);
  assert.equal(out[0].schedule.at.getHours(), 9);
});

test('正在计时的任务不排提醒（提前开工了，别再弹"现在开始"）', () => {
  const out = planNotifications({ ...base, tasks: [task({ timerStartedAt: Date.now() })] });
  assert.equal(out.length, 0);
});

test('暂停中的任务照常提醒（还没在做）', () => {
  const out = planNotifications({ ...base, tasks: [task({ timedMs: 5 * 60_000 })] });
  assert.equal(out.length, 1);
});

test('已完成的不排', () => {
  const out = planNotifications({ ...base, tasks: [task({ done: true })] });
  assert.equal(out.length, 0);
});
