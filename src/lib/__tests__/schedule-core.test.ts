import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  DEFAULT_PERIODS,
  mapItemToCourse,
  parseShareUrl,
  shouldAutoSync,
} from '../schedule-core.ts';

test('parseShareUrl 接受完整链接并拒绝缺参', () => {
  const p = parseShareUrl(
    'https://example.edu/wx/LookLog.html?code=stu&sign=sig&timestamp=123',
  );
  assert.equal(p.origin, 'https://example.edu');
  assert.equal(p.code, 'stu');
  assert.equal(p.sign, 'sig');
  assert.throws(() => parseShareUrl('https://example.edu/LookLog.html?code=a'), /缺少/);
  assert.throws(() => parseShareUrl('not a url'), /链接格式/);
});

test('parseShareUrl 从带中文说明的文本提取链接', () => {
  const p = parseShareUrl(
    '在微信里打开 https://aic.cdp.edu.cn/wx2jedu/jedu/LookLog.html?code=stu&sign=sig&timestamp=123 ，谢谢',
  );
  assert.equal(p.origin, 'https://aic.cdp.edu.cn');
  assert.equal(p.code, 'stu');
  assert.equal(p.sign, 'sig');
  assert.equal(p.timestamp, '123');
});

test('parseShareUrl 支持纯 query 并补学校默认域名', () => {
  const p = parseShareUrl('code=stu&sign=sig&timestamp=123');
  assert.equal(p.origin, 'https://aic.cdp.edu.cn');
  assert.equal(p.timestamp, '123');
});

test('parseShareUrl 拒绝 http、本机与内网字面量（CapacitorHttp 不受 CORS 约束）', () => {
  assert.throws(
    () => parseShareUrl('http://aic.cdp.edu.cn/wx2jedu/LookLog.html?code=stu&sign=sig&timestamp=123'),
    /https/,
  );
  assert.throws(
    () => parseShareUrl('https://localhost/LookLog.html?code=stu&sign=sig&timestamp=123'),
    /本机或内网/,
  );
  assert.throws(
    () => parseShareUrl('https://127.0.0.1/LookLog.html?code=stu&sign=sig&timestamp=123'),
    /本机或内网/,
  );
  assert.throws(
    () => parseShareUrl('https://192.168.1.5/LookLog.html?code=stu&sign=sig&timestamp=123'),
    /本机或内网/,
  );
  assert.throws(
    () => parseShareUrl('https://[::1]/LookLog.html?code=stu&sign=sig&timestamp=123'),
    /本机或内网/,
  );
  assert.throws(
    () => parseShareUrl('https://printer.local/LookLog.html?code=stu&sign=sig&timestamp=123'),
    /本机或内网/,
  );
});

test('mapItemToCourse 按节次时间表映射单组课程', () => {
  const item = {
    SCHE_INFO_ID_: 'x1',
    DATE_: '2026-12-18T00:00:00',
    START_LESSON_: 3,
    END_LESSON_: 4,
    COURSE_NAME_: '体育',
    TEACHER_NAME_: '张老师',
    PLACE_NAME_: '体育场',
  };
  const r = mapItemToCourse(item, DEFAULT_PERIODS);
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.equal(r.course.date, '2026-12-18');
  assert.equal(r.course.startMin, 10 * 60 + 30);
  assert.equal(r.course.estMin, 90);
  assert.equal(r.course.extId, 'sched_x1');
  assert.match(r.course.note, /张老师/);
  assert.match(r.course.note, /体育场/);
});

test('跨多组节次连到结束组下课时间', () => {
  const item = {
    SCHE_INFO_ID_: 'x2',
    DATE_: '2026-12-16T00:00:00',
    START_LESSON_: 1,
    END_LESSON_: 4,
    COURSE_NAME_: '视听语言',
  };
  const r = mapItemToCourse(item, DEFAULT_PERIODS);
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.equal(r.course.startMin, 8 * 60 + 45);
  assert.equal(r.course.estMin, 12 * 60 - (8 * 60 + 45));
});

test('没有作息映射的节次失败而不是编造时间', () => {
  const r = mapItemToCourse(
    { DATE_: '2026-12-18', START_LESSON_: 13, END_LESSON_: 14, COURSE_NAME_: '晚课' },
    DEFAULT_PERIODS,
  );
  assert.equal(r.ok, false);
});

test('shouldAutoSync 只在最近 04:00/16:00 同步点未同步时补一次', () => {
  const at = (y: number, m: number, d: number, h: number, mi = 0) =>
    new Date(y, m - 1, d, h, mi);

  assert.equal(shouldAutoSync(at(2026, 12, 18, 10), null), true);
  assert.equal(
    shouldAutoSync(at(2026, 12, 18, 10), at(2026, 12, 18, 9).toISOString()),
    false,
  );
  assert.equal(
    shouldAutoSync(at(2026, 12, 18, 17), at(2026, 12, 18, 15).toISOString()),
    true,
  );
  // 凌晨 00:30 的最近同步点是前一天 16:00；17:00 已同步过就不再补。
  assert.equal(
    shouldAutoSync(at(2026, 12, 18, 0, 30), at(2026, 12, 17, 17).toISOString()),
    false,
  );
  assert.equal(
    shouldAutoSync(at(2026, 12, 18, 0, 30), at(2026, 12, 17, 15).toISOString()),
    true,
  );
});
