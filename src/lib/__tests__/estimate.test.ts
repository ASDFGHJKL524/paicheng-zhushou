/**
 * 估时分档 + 标题归类：纯函数，node 直接跑。
 *   npm test
 * 判据都从"应该怎样"来，不从实现里抄。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { TaskRow } from '../db.ts';
import {
  catMeans,
  catOf,
  clampMinutes,
  estimateFor,
  lexiconMatch,
  round5,
  samplesFromTasks,
  similarity,
  type Sample,
} from '../estimate.ts';

const row = (over: Partial<TaskRow>): TaskRow => ({
  id: Math.random().toString(36),
  date: '2026-12-14',
  title: '写方案',
  startMin: 9 * 60,
  estMin: 30,
  spentMin: 0,
  done: false,
  ...over,
});

test('分档边界：15/30/60/120 各归各档', () => {
  assert.equal(catOf(5), 'C1');
  assert.equal(catOf(15), 'C1');
  assert.equal(catOf(16), 'C2');
  assert.equal(catOf(30), 'C2');
  assert.equal(catOf(31), 'C3');
  assert.equal(catOf(60), 'C3');
  assert.equal(catOf(61), 'C4');
  assert.equal(catOf(120), 'C4');
  assert.equal(catOf(121), 'C5');
});

test('分钟夹在 5–240 并按 5 取整', () => {
  assert.equal(clampMinutes(1), 5);
  assert.equal(clampMinutes(999), 240);
  assert.equal(round5(37), 35);
  assert.equal(round5(38), 40);
});

test('标题相似度：同标题=1，不相干接近 0', () => {
  assert.equal(similarity('写方案', '写方案'), 1);
  assert.ok(similarity('写方案', '写周报') > 0.15);
  assert.ok(similarity('写方案', '买菜') < 0.1);
});

test('词表命中：取最长的那个词', () => {
  assert.equal(lexiconMatch('写方案'), 90);
  assert.equal(lexiconMatch('回邮件'), 20);
  assert.equal(lexiconMatch('随便什么'), null);
});

test('抽样本：实测=1.0，推算=0.3，forgot 丢掉，手改过=0.6', () => {
  const s = samplesFromTasks([
    row({ title: 'A', spentSource: 'measured', spentMin: 70 }),
    row({ title: 'B', done: true, spentMin: 25, estMin: 30 }),
    row({ title: 'C', spentSource: 'measured', spentMin: 90, forgot: true }),
    row({ title: 'D', estMin: 50, predMin: 30 }),
  ]);
  const byTitle = (t: string) => s.find((x) => x.title === t);
  assert.equal(byTitle('A')?.weight, 1);
  assert.equal(byTitle('A')?.minutes, 70);
  assert.equal(byTitle('B')?.weight, 0.3);
  assert.equal(byTitle('C'), undefined);
  assert.equal(byTitle('D')?.weight, 0.6);
});

test('近邻够票时按标题估，而不是默认 30', () => {
  const samples: Sample[] = [
    { title: '写方案 A', minutes: 90, weight: 1 },
    { title: '写方案 B', minutes: 80, weight: 1 },
    { title: '写方案 C', minutes: 100, weight: 1 },
    { title: '买菜', minutes: 30, weight: 1 },
  ];
  const est = estimateFor('写方案 D', samples, 30);
  assert.equal(est.src, 'knn');
  assert.ok(Math.abs(est.minutes - 90) <= 10, `分钟=${est.minutes}`);
  assert.notEqual(est.minutes, 30);
});

test('近邻票数不够就退回词表/默认，不让单条样本决定', () => {
  const one = estimateFor('写方案 X', [{ title: '写方案 Y', minutes: 200, weight: 1 }], 30);
  assert.notEqual(one.src, 'knn');
  assert.ok(one.minutes < 120, `不应被单条 200 分钟带飞：${one.minutes}`);
});

test('冷启动（没有样本）用词表，未知标题用默认值', () => {
  const lex = estimateFor('开会', [], 30);
  assert.equal(lex.src, 'lex');
  assert.ok(lex.minutes >= 20 && lex.minutes <= 60, `${lex.minutes}`);

  const none = estimateFor('随便什么', [], 30);
  assert.equal(none.src, 'global');
  assert.equal(none.minutes, 30);
});

test('不同任务冷启动时就不再是同一个数', () => {
  const mins = ['取快递', '写周报', '看论文', '做PPT', '写方案', '剪视频', '跑步', '健身', '整理房间', '洗衣服'].map(
    (t) => estimateFor(t, [], 30).minutes,
  );
  assert.ok(new Set(mins).size >= 6, `只有 ${new Set(mins).size} 种取值：${mins.join(',')}`);
  assert.equal(estimateFor('取快递', [], 30).minutes, 15);
  assert.equal(estimateFor('写周报', [], 30).minutes, 30);
  assert.equal(estimateFor('看论文', [], 30).minutes, 45);
  assert.equal(estimateFor('做PPT', [], 30).minutes, 60);
  assert.equal(estimateFor('写方案', [], 30).minutes, 90);
  assert.equal(estimateFor('剪视频', [], 30).minutes, 120);
});

test('词表没直接命中时，用动词/对象规则兜底而不是默认 30', () => {
  const a = estimateFor('编写脚本', [], 30);
  assert.equal(a.src, 'lex');
  assert.notEqual(a.minutes, 30, `编写脚本=${a.minutes}`);

  const b = estimateFor('维修路由器', [], 30);
  assert.equal(b.src, 'lex');
  assert.notEqual(b.minutes, 30, `维修路由器=${b.minutes}`);
});

test('程度词会缩放估时，标题里写明的时长最优先', () => {
  const base = estimateFor('写方案', [], 30).minutes;
  assert.ok(estimateFor('简单写个方案', [], 30).minutes < base);
  assert.ok(estimateFor('详细写方案', [], 30).minutes > base);
  assert.equal(estimateFor('写方案1小时', [], 30).minutes, 60);
  assert.equal(estimateFor('看书30分钟', [], 30).minutes, 30);
  assert.equal(estimateFor('跑步半小时', [], 30).minutes, 30);
  assert.equal(estimateFor('开会1个半小时', [], 30).minutes, 90);
  assert.equal(estimateFor('开会一小时', [], 30).minutes, 60);
  assert.equal(estimateFor('写报告一个半小时', [], 30).minutes, 90);
  assert.equal(estimateFor('看书四十五分钟', [], 30).minutes, 45);
  // 「十分重要」不是「十分」钟。
  assert.equal(estimateFor('十分重要的会议', [], 30).minutes, 60);
});

test('同一标题的一条计时实测就能明显拉动估时（不再等三条）', () => {
  const prior = estimateFor('写周报', [], 30).minutes;
  const long = estimateFor('写周报', [{ title: '写周报', minutes: 90, weight: 1 }], 30);
  assert.equal(long.src, 'hist');
  assert.ok(long.minutes > prior && long.minutes < 90, `实测 90 → ${long.minutes}`);

  const short = estimateFor('写周报', [{ title: '写周报', minutes: 15, weight: 1 }], 30);
  assert.ok(short.minutes < prior && short.minutes >= 15, `实测 15 → ${short.minutes}`);
});

test('自动填的估时不再是样本，避免「默认 30」自我循环；手改过的才算纠正', () => {
  const auto = samplesFromTasks([row({ title: '写周报', estMin: 30, predMin: 30 })]);
  assert.equal(auto.length, 0);

  const fixed = samplesFromTasks([row({ title: '写周报', estMin: 45, predMin: 30 })]);
  assert.equal(fixed.length, 1);
  assert.equal(fixed[0].weight, 0.6);

  const legacy = samplesFromTasks([row({ title: '写周报', estMin: 30 })]);
  assert.equal(legacy.length, 1);
  assert.equal(legacy[0].weight, 0.15);
});

test('档位均值向默认值收缩：一条样本不能把整档拉走', () => {
  const means = catMeans([{ title: 'x', minutes: 240, weight: 1 }], 30, 5);
  assert.ok(means.C5 > 30 && means.C5 < 120, `C5=${means.C5}`);
  assert.equal(means.C1, 30);
});

test('结果永远在 5–240 且是 5 的倍数', () => {
  const samples: Sample[] = [{ title: '写方案', minutes: 240, weight: 1 }];
  for (const title of ['写方案', '开会', '买菜', '未知']) {
    const e = estimateFor(title, samples, 30);
    assert.equal(e.minutes % 5, 0);
    assert.ok(e.minutes >= 5 && e.minutes <= 240);
    assert.equal(e.cat, catOf(e.minutes));
  }
});
