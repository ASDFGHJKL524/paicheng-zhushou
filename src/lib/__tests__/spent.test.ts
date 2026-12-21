import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dayTotalsFor, inferredSpentPlausible, reliableSpent, type TaskRow } from '../db.ts';

const inferred = {
  startMin: 10 * 60 + 30,
  estMin: 90,
  spentSource: 'inferred' as const,
};

test('按时完成的推算用时可信', () => {
  assert.equal(
    inferredSpentPlausible({ startMin: 630, estMin: 90, doneAtMin: 725, spentMin: 95 }),
    true,
  );
  assert.equal(reliableSpent({ ...inferred, doneAtMin: 725, spentMin: 95 }), true);
});

test('深夜补打勾的钟面差不可信', () => {
  assert.equal(
    inferredSpentPlausible({ startMin: 630, estMin: 90, doneAtMin: 22 * 60 + 38, spentMin: 728 }),
    false,
  );
  assert.equal(reliableSpent({ ...inferred, doneAtMin: 1358, spentMin: 728 }), false);
});

test('计时器实测即使很晚结束也保留', () => {
  assert.equal(
    reliableSpent({ ...inferred, spentSource: 'measured', doneAtMin: 1358, spentMin: 270 }),
    true,
  );
});

test('老数据没有完成时刻时按 sanity 上限过滤巨大推算值', () => {
  assert.equal(reliableSpent({ ...inferred, spentMin: 728 }), false);
  assert.equal(reliableSpent({ ...inferred, spentMin: 95 }), true);
});

test('提前/整点前打勾不算合理推算', () => {
  assert.equal(
    inferredSpentPlausible({ startMin: 630, estMin: 90, doneAtMin: 630, spentMin: 0 }),
    false,
  );
});

test('可信不等于够 5 分钟：2 分钟的合法用时进「用时」，不进效率', () => {
  // 推算 2 分钟：按时按点做完，只是活本来就短 —— 用时是真的，效率样本不合格。
  const shortInferred = {
    ...inferred,
    doneAtMin: 632,
    spentMin: 2,
  };
  assert.equal(reliableSpent(shortInferred), true);
  assert.equal(reliableSpent({ ...shortInferred, spentSource: 'measured' as const }), true);

  const t = dayTotalsFor('2026-12-18', [
    {
      id: 'a',
      date: '2026-12-18',
      title: '取快递',
      startMin: 630,
      estMin: 10,
      spentMin: 2,
      done: true,
      doneAtMin: 632,
      spentSource: 'inferred',
    },
  ]);
  assert.equal(t.spent, 2);
  assert.equal(t.effPlanned, 0);
  assert.equal(t.effSpent, 0);
  assert.equal(t.effSkipped, 1);
  assert.equal(t.planned, 10);
  assert.equal(t.doneMin, 10);
});

test('日汇总：迟补的推算不进用时也不进效率，实测再长也照算', () => {
  const rows: TaskRow[] = [
    // 9:30 开始、估 90 分钟，夜里 22:38 才补打勾 → 推出来的 728 分钟不可信
    {
      id: 'late',
      date: '2026-12-18',
      title: '写方案',
      startMin: 630,
      estMin: 90,
      spentMin: 728,
      done: true,
      doneAtMin: 22 * 60 + 38,
      spentSource: 'inferred',
    },
    // 实测 270 分钟：不管几点划掉都是真的
    {
      id: 'measured',
      date: '2026-12-18',
      title: '剪视频',
      startMin: 840,
      estMin: 120,
      spentMin: 270,
      done: true,
      doneAtMin: 22 * 60 + 38,
      spentSource: 'measured',
    },
    // 没做完：只进计划
    {
      id: 'todo',
      date: '2026-12-18',
      title: '看论文',
      startMin: 1000,
      estMin: 45,
      spentMin: 0,
      done: false,
    },
  ];
  const t = dayTotalsFor('2026-12-18', rows);
  assert.equal(t.planned, 90 + 120 + 45);
  assert.equal(t.doneMin, 90 + 120);
  assert.equal(t.spent, 270);
  assert.equal(t.effPlanned, 120);
  assert.equal(t.effSpent, 270);
  assert.equal(t.effSkipped, 1);
});
