/**
 * 天气码 → 图标：别再让雨雪都画成云。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isWetIcon, weatherIcon } from '../weather-icon.ts';

test('晴天分昼夜', () => {
  assert.equal(weatherIcon(0, 12), 'sun');
  assert.equal(weatherIcon(0, 2), 'moon');
  assert.equal(weatherIcon(0, 22), 'moon');
});

test('少云/多云白天有别，夜里不再画太阳', () => {
  assert.equal(weatherIcon(2, 13), 'partly');
  assert.equal(weatherIcon(2, 1), 'cloud');
  assert.equal(weatherIcon(3, 13), 'cloud');
});

test('毛毛雨、小雨、大雨分开', () => {
  assert.equal(weatherIcon(51, 12), 'drizzle');
  assert.equal(weatherIcon(61, 12), 'rain');
  assert.equal(weatherIcon(65, 12), 'heavy-rain');
  assert.equal(weatherIcon(80, 12), 'rain');
  assert.equal(weatherIcon(82, 12), 'heavy-rain');
});

test('下雪给雪，不给雨', () => {
  assert.equal(weatherIcon(71, 12), 'snow');
  assert.equal(weatherIcon(75, 12), 'snow');
  assert.equal(weatherIcon(86, 12), 'snow');
});

test('雷、雾', () => {
  assert.equal(weatherIcon(95, 12), 'thunder');
  assert.equal(weatherIcon(45, 12), 'fog');
});

test('老缓存没有天气码时退回旧判据，不会比原来更差', () => {
  assert.equal(weatherIcon(-1, 12, 2.4), 'rain');
  assert.equal(weatherIcon(undefined, 12, 0), 'sun');
  assert.equal(weatherIcon(undefined, 3, 0), 'moon');
});

test('雨雪雷雾算湿，晴云不算', () => {
  for (const icon of ['rain', 'heavy-rain', 'snow', 'thunder', 'drizzle'] as const) {
    assert.equal(isWetIcon(icon), true, icon);
  }
  for (const icon of ['sun', 'moon', 'partly', 'cloud', 'fog'] as const) {
    assert.equal(isWetIcon(icon), false, icon);
  }
});
