import { isoOf } from './data';

/**
 * 「今天」不能是模块加载那一刻算死的常量 —— 整夜不关、或者跨零点切回来，
 * 红线、月历的今天标记、"今天"这一页都会停在昨天。这里是一个可写的响应式值，
 * 由 App 在跨零点的那一刻和每次回到前台各校正一次。
 */
export const today = $state({ iso: isoOf(new Date()) });

/** 校正「今天」，返回是否真的翻篇了。 */
export function refreshToday(): boolean {
  const next = isoOf(new Date());
  if (next === today.iso) return false;
  today.iso = next;
  return true;
}
