/**
 * 估时回放：按时间顺序，只用"这条之前"的任务训练，预测这条的时长，和基线比。
 *
 *   node --experimental-strip-types tools/replay-estimate.mjs                 # 合成语料
 *   node --experimental-strip-types tools/replay-estimate.mjs export.json      # 手机导出的 JSON
 *
 * 导出 JSON 就是设置页「导出 JSON」那个文件（{tasks:[...],days:[...]}）。
 * 真实数据里的"真值"优先用计时器实测（measured 且未被 forgot 截断），没有实测才用
 * 用户自己填的估时 —— 后者可能是自动值，但总比拿推算的钟面差当真值可靠。
 */
import { readFileSync } from 'node:fs';
import { estimateFor, samplesFromTasks, catOf } from '../src/lib/estimate.ts';

const DEFAULT_EST = 30;

/* ---------- 数据 ---------- */

function loadReal(path) {
  const raw = JSON.parse(readFileSync(path, 'utf8'));
  const tasks = Array.isArray(raw) ? raw : raw.tasks;
  if (!Array.isArray(tasks) || !tasks.length) throw new Error('JSON 里没有 tasks');
  return tasks;
}

/** 固定种子：回放的数字必须可复现，否则每次跑都不一样，没法当依据。 */
function rng(seed = 20261214) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let x = Math.imul(s ^ (s >>> 15), 1 | s);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

/** 合成一份"像人的"语料：标题池 + 各自真实时长 + 噪声 + 少量标题变体。 */
function synthetic(n = 260) {
  const rand = rng();
  const pool = [
    ['开会', 45, 12],
    ['站会', 20, 5],
    ['写方案', 85, 20],
    ['写周报', 28, 8],
    ['回邮件', 18, 6],
    ['审合同', 65, 15],
    ['写代码', 95, 25],
    ['改 bug', 40, 12],
    ['买菜', 30, 8],
    ['做饭', 45, 10],
    ['打扫卫生', 40, 12],
    ['跑步', 40, 8],
    ['健身', 60, 10],
    ['学习英语', 50, 15],
    ['看视频', 35, 15],
    ['接孩子', 45, 5],
    ['复盘', 25, 8],
    ['打电话', 12, 5],
  ];
  // 让语料像真实用法：25% 是同一件事的不同写法，10% 是没见过的任务
  const suffix = ['（周会）', ' v2', '第二版', '（上午）', '（补充）'];
  const novel = ['整理发票', '看牙医', '交物业费', '装机', '搬东西', '对账', '录课程'];
  const out = [];
  const day0 = new Date('2026-09-01T00:00:00');
  for (let i = 0; i < n; i++) {
    const roll = rand();
    let title;
    let mean;
    let sd;
    if (roll < 0.1) {
      title = novel[Math.floor(rand() * novel.length)];
      mean = 20 + rand() * 60;
      sd = 12;
    } else {
      const [base, m, s] = pool[Math.floor(rand() * pool.length)];
      title = roll < 0.35 ? base + suffix[Math.floor(rand() * suffix.length)] : base;
      mean = m;
      sd = s;
    }
    const dur = Math.max(5, Math.round((mean + (rand() - 0.5) * 2 * sd) / 5) * 5);
    const d = new Date(day0);
    d.setDate(d.getDate() + Math.floor(i / 4));
    out.push({
      id: `s${i}`,
      date: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`,
      title,
      startMin: 540 + (i % 4) * 120,
      estMin: DEFAULT_EST,
      spentMin: dur,
      spentSource: 'measured',
      done: true,
      predMin: DEFAULT_EST,
      predSrc: 'global',
      cat: 'C2',
      forgot: rand() < 0.03,
    });
  }
  return out;
}

/* ---------- 指标 ---------- */

const truthOf = (t) => {
  if (t.spentSource === 'measured' && !t.forgot && (t.spentMin ?? 0) >= 5) return t.spentMin;
  if ((t.estMin ?? 0) >= 5) return t.estMin;
  return null;
};

function score(pairs) {
  const n = pairs.length;
  const mae = pairs.reduce((a, p) => a + Math.abs(p.pred - p.truth), 0) / n;
  const rmse = Math.sqrt(pairs.reduce((a, p) => a + (p.pred - p.truth) ** 2, 0) / n);
  const within10 = pairs.filter((p) => Math.abs(p.pred - p.truth) <= 10).length / n;
  const bucket = pairs.filter((p) => catOf(p.pred) === catOf(p.truth)).length / n;
  const worse = pairs.filter((p) => Math.abs(p.pred - p.truth) > Math.abs(p.base - p.truth)).length / n;
  return { n, mae, rmse, within10, bucket, worse };
}

const fmt = (s) =>
  `n=${s.n}  MAE=${s.mae.toFixed(1)}  RMSE=${s.rmse.toFixed(1)}  ±10分=${(s.within10 * 100).toFixed(0)}%  分档命中=${(s.bucket * 100).toFixed(0)}%  比基线差=${(s.worse * 100).toFixed(0)}%`;

/* ---------- 回放 ---------- */

const path = process.argv[2];
const rows = path ? loadReal(path) : synthetic();

rows.sort((a, b) => (a.date === b.date ? a.startMin - b.startMin : a.date < b.date ? -1 : 1));

const pairs = [];
const srcCount = { knn: 0, hist: 0, lex: 0, global: 0 };
for (let i = 0; i < rows.length; i++) {
  const truth = truthOf(rows[i]);
  if (truth == null) continue;
  const prior = rows.slice(0, i);
  const est = estimateFor(rows[i].title, samplesFromTasks(prior), DEFAULT_EST);
  srcCount[est.src]++;
  pairs.push({ pred: est.minutes, truth, base: DEFAULT_EST, src: est.src });
}

// 冷启动期（前 40 条）单独看：那时没什么历史，靠的是词表
const warm = pairs.slice(40);

console.log(`模式：${path ? '真实导出数据 ' + path : '合成语料'}`);
console.log(`样本：${pairs.length} 条（前 40 条为冷启动期）`);
console.log('');
console.log('全部      ', fmt(score(pairs)));
console.log('冷启动期  ', fmt(score(pairs.slice(0, 40))));
console.log('热启动后  ', fmt(score(warm)));
console.log('');
console.log(
  `预测来源：knn ${srcCount.knn} / hist ${srcCount.hist} / lex ${srcCount.lex} / global ${srcCount.global}`,
);
console.log(
  '基线：永远按默认估时 ' + DEFAULT_EST + ' 分钟 = ' + fmt(score(pairs.map((p) => ({ ...p, pred: DEFAULT_EST })))),
);
