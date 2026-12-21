/**
 * 纯函数单测，不引框架 —— `node --test` 直接跑。
 *
 * 为什么要测：`occupies` 是"已完成块让不让路"的唯一判据，散在三个 reflow
 * 函数里就没人能保证它们一致；效率口径的剔除规则也必须钉住，否则数字会骗人。
 *
 * 跑法：`node --experimental-strip-types --test src/lib/__tests__/*.test.ts`
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { occupies, intersects, overlappingPairs, overlappingIds, buriedIds } from '../layout.ts';

test('occupies：未完成占位，已完成不占位', () => {
  assert.equal(occupies({ done: false }), true);
  assert.equal(occupies({ done: true }), false);
});

test('intersects：半开区间，首尾相接不算压', () => {
  // 18:30–19:30 与 18:50–19:50 压着
  assert.equal(intersects({ startMin: 1110, estMin: 60 }, { startMin: 1130, estMin: 60 }), true);
  // 18:30–19:30 与 19:30–20:00 首尾相接，不算压
  assert.equal(intersects({ startMin: 1110, estMin: 60 }, { startMin: 1170, estMin: 30 }), false);
  // 完全包含
  assert.equal(intersects({ startMin: 1110, estMin: 60 }, { startMin: 1120, estMin: 10 }), true);
  // 完全分开
  assert.equal(intersects({ startMin: 600, estMin: 60 }, { startMin: 1110, estMin: 60 }), false);
});

test('overlappingPairs：已完成块压着也照样算（视觉事实，不看占位权）', () => {
  const tasks = [
    { id: 'a', startMin: 1110, estMin: 60, done: true }, // 18:30–19:30 已完成
    { id: 'b', startMin: 1130, estMin: 60, done: false }, // 18:50–19:50 压上去
    { id: 'c', startMin: 1230, estMin: 30, done: false }, // 20:30–21:00 不相交
  ];
  const got = overlappingPairs(tasks);
  assert.deepEqual([...got].sort(), ['a', 'b']);
});

test('overlappingPairs：三块连环压时全被标出', () => {
  const tasks = [
    { id: 'a', startMin: 600, estMin: 60 },
    { id: 'b', startMin: 630, estMin: 60 },
    { id: 'c', startMin: 660, estMin: 60 },
  ];
  assert.deepEqual([...overlappingPairs(tasks)].sort(), ['a', 'b', 'c']);
});

test('overlappingIds：单块查询不含自己', () => {
  const self = { id: 'a', startMin: 1110, estMin: 60 };
  const tasks = [self, { id: 'b', startMin: 1130, estMin: 60 }, { id: 'c', startMin: 1230, estMin: 30 }];
  assert.deepEqual(overlappingIds(tasks, self), ['b']);
});

test('buriedIds：完全重合才算被盖死', () => {
  const tasks = [
    { id: 'a', startMin: 1110, estMin: 60, done: true }, // 18:30–19:30 已完成
    { id: 'b', startMin: 1110, estMin: 60, done: false }, // 同一时段压上来
  ];
  assert.deepEqual([...buriedIds(tasks)], ['a']);
});

test('buriedIds：错开压不算被盖死（上半段还露着）', () => {
  const tasks = [
    { id: 'a', startMin: 1110, estMin: 60, done: true },
    { id: 'b', startMin: 1130, estMin: 60, done: false }, // 18:50 才开始
  ];
  assert.deepEqual([...buriedIds(tasks)], []);
});

test('buriedIds：被夹在中间不算（上下都露着）', () => {
  const tasks = [
    { id: 'a', startMin: 1110, estMin: 60, done: true }, // 18:30–19:30
    { id: 'b', startMin: 1120, estMin: 40, done: false }, // 18:40–19:10
  ];
  assert.deepEqual([...buriedIds(tasks)], []);
});

test('buriedIds：被更长的块完整包住才算', () => {
  const tasks = [
    { id: 'a', startMin: 1100, estMin: 80, done: true }, // 18:20–19:40
    { id: 'b', startMin: 1090, estMin: 120, done: false }, // 18:10–20:10 全包住
  ];
  assert.deepEqual([...buriedIds(tasks)], ['a']);
});

test('buriedIds：只看已完成块（未完成的不需要露出轮廓）', () => {
  const tasks = [
    { id: 'a', startMin: 1110, estMin: 60, done: false },
    { id: 'b', startMin: 1110, estMin: 60, done: false },
  ];
  assert.deepEqual([...buriedIds(tasks)], []);
});
