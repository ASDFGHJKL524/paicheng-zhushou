import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  decodeHolidayCache,
  encodeHolidayCache,
  HOLIDAY_TTL_MS,
  holidayInfoFrom,
  normalizeHolidayCn,
  normalizeTimor,
} from '../holiday-core.ts';

test('holiday-cn：只认 date/name/isOffDay，补班自动带「补班」后缀', () => {
  const days = normalizeHolidayCn({
    days: [
      { name: '元旦', date: '2026-01-01', isOffDay: true },
      { name: '春节', date: '2026-02-14', isOffDay: false },
      { name: '', date: '2026-05-01', isOffDay: true },
      { name: '坏条目', date: '2026/06/01', isOffDay: true },
      null,
    ],
  });
  assert.deepEqual(days['2026-01-01'], { date: '2026-01-01', holiday: true, name: '元旦' });
  assert.deepEqual(days['2026-02-14'], { date: '2026-02-14', holiday: false, name: '春节补班' });
  assert.deepEqual(days['2026-05-01'], { date: '2026-05-01', holiday: true, name: '节假日' });
  assert.equal(Object.keys(days).length, 3);
  assert.deepEqual(normalizeHolidayCn(null), {});
  assert.deepEqual(normalizeHolidayCn({ days: 'oops' }), {});
});

test('timor：code 必须是 0 且 holiday 是对象；MM-DD key 补全年份', () => {
  assert.equal(normalizeTimor({ code: -1, holiday: {} }, 2027), null);
  assert.equal(normalizeTimor({ code: 0, holiday: [] }, 2027), null);
  const days = normalizeTimor(
    {
      code: 0,
      holiday: {
        '01-01': { holiday: true, name: '元旦', wage: 3 },
        '02-07': { holiday: false, name: '春节前补班', date: '2027-02-07' },
        '13-01': { holiday: true, name: '非法日期' },
        '03-01': { holiday: 'yes', name: '坏值' },
      },
    },
    2027,
  );
  assert.ok(days);
  assert.deepEqual(days['2027-01-01'], { date: '2027-01-01', holiday: true, name: '元旦' });
  assert.deepEqual(days['2027-02-07'], { date: '2027-02-07', holiday: false, name: '春节前补班' });
  assert.equal(days['2027-13-01'], undefined);
  assert.equal(days['2027-03-01'], undefined);
});

test('缓存：新版带时间戳，过期判 stale；旧版平铺格式可读但恒 stale', () => {
  const now = 1_800_000_000_000;
  const days = { '2026-01-01': { date: '2026-01-01', holiday: true, name: '元旦' } };

  const fresh = decodeHolidayCache(encodeHolidayCache(days, now), now + 1000);
  assert.ok(fresh);
  assert.equal(fresh.stale, false);
  assert.deepEqual(fresh.days, days);

  // 过期：仍返回数据（先用着），但标记 stale 让上层刷新
  const old = decodeHolidayCache(encodeHolidayCache(days, now), now + HOLIDAY_TTL_MS + 1);
  assert.ok(old);
  assert.equal(old.stale, true);
  assert.deepEqual(old.days, days);

  // 旧版平铺：能读、无 at、必须刷新
  const legacy = decodeHolidayCache(
    JSON.stringify({ '2026-01-01': { date: '2026-01-01', holiday: true, name: '元旦', wage: 3 } }),
    now,
  );
  assert.ok(legacy);
  assert.equal(legacy.stale, true);
  assert.equal(legacy.at, 0);
  assert.deepEqual(legacy.days['2026-01-01'], { date: '2026-01-01', holiday: true, name: '元旦' });

  // 坏输入
  assert.equal(decodeHolidayCache(null, now), null);
  assert.equal(decodeHolidayCache('not json', now), null);
  assert.equal(decodeHolidayCache('[]', now), null);
  assert.equal(decodeHolidayCache(JSON.stringify({ days: {} , at: now }), now), null);
  assert.equal(decodeHolidayCache(JSON.stringify({ 'bad-key': { holiday: true } }), now), null);
});

test('holidayInfoFrom：休/班/普通日三态', () => {
  const days = normalizeHolidayCn({
    days: [
      { name: '国庆节', date: '2026-10-01', isOffDay: true },
      { name: '国庆节', date: '2026-10-10', isOffDay: false },
    ],
  });
  assert.deepEqual(holidayInfoFrom(days, '2026-10-01'), {
    kind: 'holiday',
    badge: '休',
    name: '国庆节',
  });
  assert.deepEqual(holidayInfoFrom(days, '2026-10-10'), {
    kind: 'work',
    badge: '班',
    name: '国庆节补班',
  });
  // 普通周末/工作日都不贴角标
  assert.deepEqual(holidayInfoFrom(days, '2026-10-11'), { kind: 'normal' });
  assert.deepEqual(holidayInfoFrom({}, '2026-12-18'), { kind: 'normal' });
});
