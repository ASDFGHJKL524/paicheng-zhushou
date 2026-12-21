/**
 * 估时：给每个新任务按「它自己是什么任务」估一个时长（5–240 分钟，5 分钟一档）。
 *
 * 2026-12-16 重做。上一版（1.0.0.13）只有约 40 个词的词表，实测 54 个日常标题里
 * 39 个不认识、全落回全局默认 30 —— 看起来就是「所有任务一个样」；而且自动填进去
 * 的 30 还被当弱样本喂回近邻，自己证明自己。现在：
 *   1. 标题里写没写时长（「1小时」「30分钟」）—— 写了就听它的；
 *   2. 词表（常见任务短语，最长命中优先）给先验；
 *   3. 词表没直接命中：动词（写/整理/买/练…）+ 对象（论文/衣服/单词…）给先验，
 *      再按「简单/快速」「详细/完整」这类程度词缩放；都没有才退回默认估时；
 *   4. 历史近邻：标题相似的任务（优先计时实测）按相似度平方加权。
 *      同一标题的一条实测就能明显拉动；证据够多（Σw ≥ 1.5）时取加权中位数；
 *      自动填了又没被用户改过的估时不再进样本（不自我循环）。
 *
 * 这里只做计算，不碰数据库、不碰界面 —— 结果只落在任务行的 `cat / predMin /
 * predSrc` 三个字段上，**前端一个字都不显示**（哥哥的要求）。新建任务时它替代
 * `settings.defaultEst` 当第 4 个参数；估时后面照旧可以手改。
 */
import type { TaskRow } from './db';

export type CatId = 'C1' | 'C2' | 'C3' | 'C4' | 'C5';
/**
 * lex  = 词表 / 动词 / 对象规则直接命中（含标题里写明时长）
 * hist = 规则先验 + 少量历史样本轻微调整（证据还不够多）
 * knn  = 历史近邻证据够多（Σw ≥ 1.5），结果主要由自己的历史决定
 * global = 完全不认识的标题，退回默认估时
 */
export type EstimateSource = 'knn' | 'hist' | 'lex' | 'global';

export type Estimate = {
  minutes: number;
  cat: CatId;
  src: EstimateSource;
  /** 参与这次判断的历史样本加权票数（越大越稳）；纯规则为 0。 */
  conf: number;
};

/** 五档：边界 15 / 30 / 60 / 120。 */
export const CAT_RANGES: { id: CatId; min: number; max: number; label: string }[] = [
  { id: 'C1', min: 5, max: 15, label: '速办' },
  { id: 'C2', min: 20, max: 30, label: '短活' },
  { id: 'C3', min: 35, max: 60, label: '常规' },
  { id: 'C4', min: 65, max: 120, label: '长活' },
  { id: 'C5', min: 125, max: 240, label: '大块' },
];

export const MIN_EST = 5;
export const MAX_EST = 240;

export const clampMinutes = (m: number): number =>
  Math.min(MAX_EST, Math.max(MIN_EST, Math.round(m)));

export const round5 = (m: number): number => clampMinutes(Math.round(m / 5) * 5);

export function catOf(minutes: number): CatId {
  if (minutes <= 15) return 'C1';
  if (minutes <= 30) return 'C2';
  if (minutes <= 60) return 'C3';
  if (minutes <= 120) return 'C4';
  return 'C5';
}

/** 一条可用于学习的样本：标题 + 分钟 + 可信度权重。 */
export type Sample = { title: string; minutes: number; weight: number };

/**
 * 从任务行里抽样本。三种独立来源，权重不同：
 *   · 计时器实测（measured，没被 forgot 截断）—— 1.0，唯一干净的「真长度」；
 *   · 完成但没有计时（推算用时在合理区间）—— 0.3，噪声大；
 *   · 用户手填/手改过的估时 —— 0.6，是用户自己给的判断。
 * 自动填上去、用户没改过的估时（estMin === predMin）**不算样本** —— 那只是
 * 估时器自己的猜测，拿它当证据只会让「默认 30」永远自我加固。
 */
export function samplesFromTasks(rows: TaskRow[]): Sample[] {
  const out: Sample[] = [];
  for (const r of rows) {
    const title = (r.title ?? '').trim();
    if (!title) continue;
    if (r.forgot) continue;

    const spent = r.spentMin ?? 0;
    if (r.spentSource === 'measured' && spent >= 1) {
      out.push({ title, minutes: clampMinutes(spent), weight: 1 });
      continue;
    }
    if (r.done && spent >= 5 && spent <= Math.max(10, r.estMin) * 2) {
      out.push({ title, minutes: clampMinutes(spent), weight: 0.3 });
      continue;
    }
    if ((r.estMin ?? 0) >= MIN_EST) {
      if (r.predMin != null) {
        // 新版本写的行带 predMin：和 estMin 一样 = 自动填的、用户没改 → 丢弃。
        // 不一样（差 ≥5 分钟）才算用户纠正，权重 0.6。
        if (Math.abs(r.predMin - r.estMin) < 5) continue;
        out.push({ title, minutes: clampMinutes(r.estMin), weight: 0.6 });
      } else {
        // 老版本（1.0.0.13 以前）没有 predMin，分不清手填还是旧默认值，只给弱权重。
        out.push({ title, minutes: clampMinutes(r.estMin), weight: 0.15 });
      }
    }
  }
  return out;
}

/** 去空白/标点/符号，小写。中文没有空格，字二元组正好绕开分词。 */
export function normalizeTitle(s: string): string {
  return s
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]/gu, '')
    .trim();
}

export function tokensOf(s: string): Set<string> {
  const t = normalizeTitle(s);
  const out = new Set<string>();
  if (!t) return out;
  // 单字也进集合：中文标题短，"写方案"和"写周报"只共享一个"写"字，纯二元组会
  // 判成 0 相似，连"都是写作类"这个信号都拿不到。单字会把分数压扁一点，换来
  // 短标题之间还能算得出相关。
  for (const ch of t) out.add(ch);
  for (let i = 0; i < t.length - 1; i++) out.add(t.slice(i, i + 2));
  return out;
}

/** Dice 系数：2|交| / (|A| + |B|)，对长度不同的标题也公平。 */
export function similarity(a: string, b: string): number {
  const A = tokensOf(a);
  const B = tokensOf(b);
  if (!A.size || !B.size) return 0;
  let hit = 0;
  for (const x of A) if (B.has(x)) hit++;
  return (2 * hit) / (A.size + B.size);
}

/* ------------------------------------------------------------------ *
 * 一、词表：常见任务短语 → 一个像样的初始分钟数（不是真理，只是先验）。
 *    取「最长命中」；同长度先写的优先。冷启动那天就有不同任务的区分度。
 * ------------------------------------------------------------------ */
const LEXICON: [string, number][] = [
  // —— 会议 / 沟通 ——
  ['开会', 45], ['会议', 60], ['站会', 20], ['晨会', 20], ['夕会', 20], ['周会', 45],
  ['月会', 60], ['例会', 60], ['复盘', 30], ['周复盘', 30], ['月复盘', 45], ['评审', 60],
  ['评审会', 60], ['代码评审', 30], ['代码审查', 30], ['需求评审', 60], ['面试', 60],
  ['面试准备', 60], ['准备面试', 60], ['培训', 90], ['分享会', 45], ['汇报', 45],
  ['述职', 90], ['答辩', 60], ['演讲', 60], ['电话', 15], ['打电话', 15], ['沟通', 20],
  ['讨论', 30], ['联系', 15], ['约人', 10], ['预约', 10], ['发通知', 10],
  // —— 写东西 / 办公 ——
  ['写周报', 30], ['写日报', 15], ['写月报', 45], ['写年报', 120], ['写总结', 45],
  ['写复盘', 30], ['周报', 20], ['日报', 10], ['月报', 40], ['写报告', 60], ['报告', 45],
  ['写方案', 90], ['方案', 60], ['写计划', 45], ['写策划', 60], ['策划', 60],
  ['写邮件', 20], ['邮件', 20], ['回邮件', 20], ['查邮件', 10], ['整理邮件', 10],
  ['回消息', 10], ['回复消息', 10], ['回微信', 10], ['发消息', 5], ['发邮件', 10],
  ['写文档', 45], ['文档', 20], ['写文章', 60], ['写稿', 90], ['写文案', 45],
  ['写推送', 45], ['写日记', 10], ['写随笔', 20], ['写作', 45],
  ['做ppt', 60], ['写ppt', 60], ['ppt', 60], ['做演示', 60], ['做表格', 30], ['表格', 20],
  ['做报表', 45], ['报表', 45], ['数据分析', 90], ['整理数据', 30], ['录入数据', 30],
  ['核对数据', 30], ['对账', 45], ['记账', 15], ['写代码', 90], ['改bug', 45],
  ['改代码', 30], ['修bug', 45], ['调试', 45], ['重构', 120], ['写测试', 30],
  ['部署', 30], ['上线', 30], ['写接口', 60], ['画原型', 60], ['审合同', 60],
  ['合同', 60], ['开发票', 10], ['报销', 20], ['整理发票', 20], ['提交报销', 20],
  ['查资料', 30], ['找资料', 30], ['搜集资料', 30], ['调研', 60], ['市场调研', 120],
  ['准备会议', 15], ['准备材料', 30], ['整理文档', 30], ['整理文件', 20], ['整理资料', 30],
  ['整理笔记', 20], ['做笔记', 20], ['打印', 10], ['打印文件', 10], ['复印', 10],
  ['扫描', 10], ['扫描文件', 15], ['填表', 15], ['填问卷', 5], ['填申请表', 30],
  ['申请表', 30], ['查成绩', 5], ['查账单', 10], ['查路线', 5], ['查物流', 5],
  ['整理报销', 20], ['做账', 60], ['记账报税', 60], ['报税', 60],
  // —— 学习 / 阅读 ——
  ['学习', 60], ['学习英语', 45], ['学英语', 45], ['学外语', 45], ['背单词', 20],
  ['单词', 20], ['背课文', 20], ['背公式', 15], ['复习', 45], ['期末复习', 120],
  ['准备考试', 90], ['考试', 90], ['预习', 30], ['上课', 90], ['听课', 60], ['网课', 60],
  ['上网课', 60], ['听讲座', 90], ['听报告', 60], ['讲座', 90], ['做作业', 45],
  ['写作业', 45], ['作业', 45], ['辅导作业', 60], ['检查作业', 15], ['做试卷', 60],
  ['刷题', 45], ['做练习', 30], ['错题整理', 30], ['整理错题', 30], ['读书', 45],
  ['看书', 45], ['阅读', 45], ['看文章', 15], ['看视频', 30], ['看剧', 90], ['追剧', 90],
  ['看动漫', 45], ['看综艺', 60], ['看电影', 120], ['电影', 120], ['看课程', 60],
  ['看文档', 30], ['看资料', 30], ['考驾照', 90], ['练车', 60], ['学车', 60],
  ['练琴', 30], ['练字', 20], ['练口语', 20], ['开题报告', 120], ['做实验', 120],
  ['实验', 90], ['答辩ppt', 90], ['看论文', 45], ['读论文', 45], ['写论文', 180],
  ['改论文', 60], ['论文', 60], ['看文献', 60], ['读文献', 45], ['文献', 45],
  ['文献综述', 120], ['写综述', 120],
  // —— 家务 / 生活 ——
  ['买菜', 30], ['逛超市', 30], ['超市', 30], ['购物', 30], ['网购', 10],
  ['买水果', 15], ['买日用品', 15], ['买衣服', 45], ['逛街', 90], ['买药', 15],
  ['取快递', 15], ['拿快递', 15], ['快递', 10], ['寄快递', 10], ['取包裹', 15],
  ['取外卖', 5], ['拿外卖', 5], ['做饭', 45], ['做菜', 45], ['煮饭', 30], ['炒菜', 30],
  ['煮面', 10], ['泡面', 5], ['热饭', 5], ['吃早饭', 15], ['吃午饭', 20], ['吃晚饭', 30],
  ['吃饭', 30], ['洗碗', 15], ['洗衣服', 20], ['洗车', 30], ['晾衣服', 10], ['叠衣服', 15],
  ['收衣服', 10], ['熨衣服', 20], ['刷鞋', 15], ['洗澡', 20], ['洗头', 15],
  ['洗漱', 10], ['刷牙', 5], ['打扫卫生', 45], ['打扫', 45], ['扫地', 15], ['拖地', 20],
  ['擦桌子', 10], ['大扫除', 60], ['擦窗户', 30], ['整理房间', 30], ['收拾房间', 30],
  ['收拾屋子', 45], ['收拾桌子', 10], ['换床单', 15], ['倒垃圾', 5], ['扔垃圾', 5],
  ['浇花', 10], ['喂猫', 5], ['喂狗', 5], ['遛狗', 30], ['铲屎', 10], ['陪猫玩', 15],
  ['交水电费', 10], ['交物业费', 10], ['交房租', 10], ['交话费', 10], ['交网费', 10],
  ['缴费', 10], ['交费', 10], ['还信用卡', 10], ['还花呗', 10], ['还钱', 10],
  ['转账', 5], ['取钱', 15], ['取现金', 15], ['存钱', 20], ['办银行卡', 60],
  ['办证', 60], ['办护照', 90], ['办签证', 120], ['申请签证', 120],
  // —— 数码 / 影音 ——
  ['修电脑', 60], ['修手机', 30], ['装系统', 90], ['重装系统', 90], ['装机', 120],
  ['备份数据', 20], ['备份照片', 15], ['更新系统', 20], ['清理电脑', 30], ['清理手机', 20],
  ['导照片', 15], ['剪视频', 120], ['剪片子', 120], ['剪辑', 90], ['修图', 30],
  ['修照片', 15], ['录视频', 30], ['录音', 20], ['拍视频', 30], ['画图', 30],
  // —— 健康 / 运动 ——
  ['看病', 90], ['看医生', 60], ['看牙医', 60], ['洗牙', 45], ['体检', 120],
  ['吃药', 5], ['打疫苗', 60], ['预约挂号', 10], ['挂号', 10], ['拔牙', 60],
  ['复诊', 30], ['理疗', 60], ['按摩', 60], ['运动', 45], ['健身', 60], ['跑步', 40],
  ['夜跑', 40], ['晨跑', 40], ['散步', 30], ['遛弯', 30], ['爬山', 180], ['骑行', 60],
  ['骑车', 30], ['游泳', 60], ['瑜伽', 45], ['拉伸', 10], ['跳绳', 20], ['打球', 60],
  ['篮球', 60], ['羽毛球', 60], ['乒乓球', 60], ['踢球', 90], ['剪头发', 40],
  ['理发', 40], ['美甲', 60],
  // —— 休闲 / 家庭 / 出行 ——
  ['听歌', 15], ['听播客', 30], ['玩游戏', 60], ['打游戏', 60], ['开黑', 60],
  ['打一把', 20], ['睡觉', 30], ['午睡', 30], ['午休', 30], ['小憩', 15], ['休息', 15],
  ['冥想', 15], ['陪孩子', 60], ['陪孩子玩', 60], ['哄睡', 30], ['接孩子', 45],
  ['送孩子', 30], ['送孩子上学', 30], ['接孩子放学', 45], ['看望父母', 120],
  ['回家', 30], ['回老家', 120], ['串门', 90], ['聚会', 120], ['聚餐', 90], ['约会', 120],
  ['请客', 90], ['收拾行李', 20], ['订机票', 15], ['订酒店', 15], ['做攻略', 60],
  ['订票', 10], ['买票', 10], ['订火车票', 10], ['订高铁票', 10], ['值机', 10],
  ['搬家', 240], ['搬东西', 60], ['打包', 60], ['排队', 15], ['等车', 10], ['等外卖', 20],
  ['等人', 10], ['整理', 30],
  // —— 英文标题的常见词（中文标题里也有大量中英混写） ——
  ['meeting', 45], ['email', 15], ['report', 45], ['bug', 30], ['code', 60],
  ['review', 30], ['study', 45], ['read', 30], ['gym', 60], ['run', 30],
  ['shopping', 45], ['cook', 45], ['homework', 30], ['exam', 60], ['interview', 45],
  ['call', 15], ['backup', 15], ['debug', 45],
];

/** 词表直接命中（最长命中）。返回分钟数或 null。 */
export function lexiconMatch(title: string): number | null {
  const t = normalizeTitle(title);
  if (!t) return null;
  let best: { len: number; minutes: number } | null = null;
  for (const [word, minutes] of LEXICON) {
    const w = normalizeTitle(word);
    if (!w || !t.includes(w)) continue;
    if (!best || w.length > best.len) best = { len: w.length, minutes };
  }
  return best ? best.minutes : null;
}

/* ------------------------------------------------------------------ *
 * 二、组合规则：词表没直接命中时，用「做什么 + 对什么」兜一层。
 *    只是给冷启动一个像样的先验；具体短语始终优先（词表先查）。
 * ------------------------------------------------------------------ */

/** 动词 → 做这类事大致要多久（分钟）。取最长命中。 */
const VERB_HINTS: [string, number][] = [
  ['撰写', 45], ['编写', 60], ['起草', 45], ['写作', 45], ['写', 45], ['制作', 45],
  ['做', 45], ['弄', 30], ['整理', 20], ['收拾', 20], ['打扫', 30], ['清洁', 30],
  ['清理', 20], ['洗', 15], ['剪辑', 90], ['剪', 45], ['拍', 30], ['录', 30],
  ['画', 45], ['设计', 60], ['渲染', 60], ['导出', 15], ['修改', 30], ['改', 30],
  ['优化', 45], ['修', 45], ['调试', 45], ['复习', 45], ['预习', 30], ['学习', 45],
  ['学', 45], ['背', 20], ['阅读', 30], ['读', 30], ['看', 30], ['听', 30], ['刷', 30],
  ['准备', 45], ['安排', 20], ['规划', 45], ['计划', 20], ['检查', 15], ['核对', 15],
  ['确认', 10], ['审核', 45], ['审', 45], ['复盘', 30], ['总结', 30], ['沟通', 20],
  ['讨论', 30], ['聊', 20], ['谈', 30], ['联系', 15], ['约', 10], ['预约', 10],
  ['买', 20], ['购', 20], ['逛', 45], ['取', 10], ['拿', 5], ['送', 20], ['寄', 10],
  ['交', 10], ['缴', 10], ['还', 10], ['订', 10], ['打', 10], ['回', 10], ['回复', 10],
  ['发', 10], ['查', 10], ['填', 15], ['打印', 10], ['复印', 10], ['扫描', 10],
  ['上传', 10], ['下载', 10], ['安装', 20], ['装', 30], ['更新', 15], ['备份', 15],
  ['设置', 15], ['配置', 20], ['处理', 20], ['办', 30], ['跑', 40], ['走', 20],
  ['骑', 30], ['游', 45], ['爬', 60], ['练', 30], ['锻炼', 45], ['运动', 45],
  ['陪', 45], ['照顾', 60], ['带', 45], ['帮', 30], ['接', 20], ['开', 45],
  ['参加', 60], ['组织', 60], ['举办', 90], ['吃', 20], ['喝', 5], ['睡', 20],
  ['休息', 15], ['玩', 30], ['等', 10], ['排队', 15],
];

/** 对象 → 单独出现（前面没有认识的动词）时它本身大概占多久。取最长命中。 */
const NOUN_HINTS: [string, number][] = [
  ['论文', 60], ['报告', 45], ['方案', 60], ['ppt', 45], ['代码', 60], ['视频', 60],
  ['合同', 45], ['邮件', 15], ['周报', 20], ['月报', 40], ['日记', 5], ['单词', 20],
  ['数据', 30], ['表格', 20], ['资料', 20], ['文档', 20], ['照片', 15], ['衣服', 10],
  ['快递', 10], ['超市', 30], ['医院', 60], ['孩子', 30], ['电脑', 30], ['手机', 20],
  ['房间', 30], ['发票', 15], ['行李', 15], ['账单', 10], ['作业', 30], ['合同', 45],
];

function longestHint(title: string, table: [string, number][]): number | null {
  const t = normalizeTitle(title);
  if (!t) return null;
  let best: { len: number; minutes: number } | null = null;
  for (const [word, minutes] of table) {
    const w = normalizeTitle(word);
    if (!w || !t.includes(w)) continue;
    if (!best || w.length > best.len) best = { len: w.length, minutes };
  }
  return best ? best.minutes : null;
}

/** 阿拉伯数字或「一…九十九」的中文数字。 */
function numOf(token: string): number {
  if (/^\d+(\.\d+)?$/.test(token)) return parseFloat(token);
  const DIG: Record<string, number> = {
    一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9,
  };
  if (token === '十') return 10;
  const parts = token.split('十');
  if (parts.length === 2) {
    const tens = parts[0] ? (DIG[parts[0]] ?? 0) : 1;
    const ones = parts[1] ? (DIG[parts[1]] ?? 0) : 0;
    return tens * 10 + ones;
  }
  let n = 0;
  for (const ch of token) n = n * 10 + (DIG[ch] ?? 0);
  return n;
}

/** 标题里自己写明的时长：「1小时」「半小时」「一个半小时」「45分钟」「1.5h」「三刻钟」…… */
function explicitDuration(raw: string): number | null {
  const s = raw.toLowerCase();
  let total = 0;
  let matched = false;

  // 「1个半小时」「一个半小时」= n + 0.5 小时；「半小时」= 0.5 小时。
  const halfHour = s.match(/(\d+(?:\.\d+)?|[一二两三四五六七八九十]+)个半(?:小时|钟头)/);
  if (halfHour) {
    total += (numOf(halfHour[1]) + 0.5) * 60;
    matched = true;
  } else if (/半(?:个)?(?:小时|钟头)/.test(s)) {
    total += 30;
    matched = true;
  }
  // 已经按「n 个半小时」算过就不再认里面的「半小时」，免得重复计。
  if (!halfHour) {
    // 阿拉伯数字可写 1小时 / 2.5h；中文数字只认「小时」——「一小时」。
    const h = s.match(/(\d+(?:\.\d+)?)\s*(?:个)?\s*(?:小时|h(?![a-z0-9]))/)
      ?? s.match(/([一二两三四五六七八九十]+)个?小时/);
    if (h) {
      total += numOf(h[1]) * 60;
      matched = true;
    }
  }
  // 中文数字必须带「分钟」，免得「十分重要」被当成 10 分钟。
  const m = s.match(/(\d+(?:\.\d+)?)\s*(?:分钟|min|分(?![钟别析配类享解开工]))/)
    ?? s.match(/([一二两三四五六七八九十]+)分钟/);
  if (m) {
    total += numOf(m[1]);
    matched = true;
  }
  const q = s.match(/(\d+(?:\.\d+)?|[一二两三四五六七八九十]+)刻钟/);
  if (q) {
    total += numOf(q[1]) * 15;
    matched = true;
  }
  return matched && total > 0 ? round5(total) : null;
}

const SOFT_WORDS = [
  '简单', '简略', '简要', '快速', '迅速', '稍微', '随手', '顺手', '初步', '草案', '草稿',
  '粗略', '大致', '大概', '随便', '小范围', '简单版', '简版', '简短', '快速版',
];
const BIG_WORDS = [
  '详细', '完整', '全面', '深入', '深度', '仔细', '认真', '好好', '复杂',
  '正式', '大型', '全套', '彻底', '最终', '长期', '大量', '完整版', '详细版', '正式版',
];

/** 程度词缩放：简单/快速/随手 → ×0.6；详细/完整/复杂 → ×1.5；同时出现或都没有 → ×1。 */
function modifierFactor(title: string): number {
  const t = normalizeTitle(title);
  const soft = SOFT_WORDS.some((w) => t.includes(w));
  const big = BIG_WORDS.some((w) => t.includes(w));
  if (soft && !big) return 0.6;
  if (big && !soft) return 1.5;
  return 1;
}

/** 不看历史时的规则先验。永远给出一个 5 的倍数 ∧ 5–240 分钟。 */
function priorFor(title: string, defaultEst: number): { minutes: number; src: 'lex' | 'global' } {
  const explicit = explicitDuration(title);
  if (explicit !== null) return { minutes: explicit, src: 'lex' };

  let base = lexiconMatch(title);
  if (base === null) base = longestHint(title, VERB_HINTS);
  if (base === null) base = longestHint(title, NOUN_HINTS);
  if (base === null) return { minutes: round5(defaultEst), src: 'global' };

  return { minutes: round5(base * modifierFactor(title)), src: 'lex' };
}

/** 每档的加权均值，往全局默认值收缩（样本少时不要乱跳）。保留给复盘/回放用。 */
export function catMeans(samples: Sample[], defaultEst: number, k = 5): Record<CatId, number> {
  const sum = new Map<CatId, { s: number; w: number }>();
  for (const sample of samples) {
    const c = catOf(sample.minutes);
    const cur = sum.get(c) ?? { s: 0, w: 0 };
    cur.s += sample.minutes * sample.weight;
    cur.w += sample.weight;
    sum.set(c, cur);
  }
  const out = {} as Record<CatId, number>;
  for (const { id } of CAT_RANGES) {
    const cur = sum.get(id);
    out[id] = cur && cur.w > 0 ? (cur.s + k * defaultEst) / (cur.w + k) : defaultEst;
  }
  return out;
}

/** 某一档的加权和与总权重。保留导出给后续统计使用。 */
export function catStat(samples: Sample[], cat: CatId): { s: number; w: number } {
  let s = 0;
  let w = 0;
  for (const sample of samples) {
    if (catOf(sample.minutes) !== cat) continue;
    s += sample.minutes * sample.weight;
    w += sample.weight;
  }
  return { s, w };
}

function weightedMedian(items: { minutes: number; w: number }[]): number {
  const sorted = [...items].sort((a, b) => a.minutes - b.minutes);
  const total = sorted.reduce((acc, x) => acc + x.w, 0);
  let acc = 0;
  for (const x of sorted) {
    acc += x.w;
    if (acc >= total / 2) return x.minutes;
  }
  return sorted[sorted.length - 1]?.minutes ?? 0;
}

/**
 * 估这件新任务要多久。
 *
 * 先算规则先验（标题里写明的时长 → 词表 → 动词/对象 → 默认），再拿历史里标题
 * 相似的任务修正：
 *   · 相似度 Dice ≥ 0.5 才算近邻；权重 = 样本可信度 × 相似度²（不像的别来投票）；
 *   · Σw ≥ 1.5：证据够多，取近邻的加权中位数（knn）；
 *   · 0 < Σw < 1.5：证据少，往先验收缩。同一标题（bestSim ≥ 0.9）先验只占 0.4 票
 *     —— 一条计时实测就能把「开会 45」拉向你的真实用时；只是相像的标题先验占 1.6 票，
 *     一条 200 分钟的样本也拉不动太多；
 *   · 没有近邻：直接用规则先验；规则也不认识才用默认估时。
 */
export function estimateFor(
  title: string,
  samples: Sample[],
  defaultEst = 30,
): Estimate {
  const base = round5(defaultEst);
  const t = normalizeTitle(title);
  if (!t) return { minutes: base, cat: catOf(base), src: 'global', conf: 0 };

  const prior = priorFor(title, base);
  const priorOut: Estimate = {
    minutes: prior.minutes,
    cat: catOf(prior.minutes),
    src: prior.src,
    conf: 0,
  };

  const near: { minutes: number; w: number }[] = [];
  let sw = 0;
  let sm = 0;
  let bestSim = 0;
  for (const s of samples) {
    if (!s.title || s.minutes <= 0 || s.weight <= 0) continue;
    const sim = similarity(title, s.title);
    if (sim < 0.5) continue;
    const w = s.weight * sim * sim;
    near.push({ minutes: s.minutes, w });
    sw += w;
    sm += w * s.minutes;
    if (sim > bestSim) bestSim = sim;
  }
  const conf = Math.round(sw * 10) / 10;
  if (!near.length) return priorOut;

  if (sw >= 1.5) {
    const minutes = round5(weightedMedian(near));
    return { minutes, cat: catOf(minutes), src: 'knn', conf };
  }

  const p = bestSim >= 0.9 ? 0.4 : 1.6;
  const minutes = round5((prior.minutes * p + sm) / (p + sw));
  if (minutes === prior.minutes) return priorOut;
  return { minutes, cat: catOf(minutes), src: 'hist', conf };
}
