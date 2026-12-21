/**
 * 效率口径的单测。
 *
 * 这块逻辑是"数字会不会骗人"的地方，必须钉死：
 * 提前开工（减出负数）和秒完成（几百个百分点）都不能进统计。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { efficiency } from '../db.ts';

test('efficiency：两小时的任务一小时做完 = 200%', () => {
  assert.equal(efficiency({ effPlanned: 120, effSpent: 60 }), 2);
});

test('efficiency：加权，不是简单平均', () => {
  // 一件 180 分钟做满 180（100%）+ 一件 10 分钟做 5（200%）
  // 加权 = 190/185 ≈ 1.027；简单平均会是 150%。这里必须接近 1。
  const got = efficiency({ effPlanned: 190, effSpent: 185 });
  assert.ok(got !== null && Math.abs(got - 190 / 185) < 1e-9);
  assert.ok(got! < 1.1, `加权应接近 1，实际 ${got}`);
});

test('efficiency：没有可算样本返回 null，不是 0 也不是 Infinity', () => {
  assert.equal(efficiency({ effPlanned: 0, effSpent: 0 }), null);
  assert.equal(efficiency({ effPlanned: 120, effSpent: 0 }), null);
  assert.equal(efficiency({ effPlanned: 0, effSpent: 60 }), null);
});

test('efficiency：慢于计划时小于 1', () => {
  const got = efficiency({ effPlanned: 30, effSpent: 60 });
  assert.equal(got, 0.5);
});
