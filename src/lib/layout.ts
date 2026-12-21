/**
 * 布局规则：一块在时间轴上还占不占位、两块是否压在一起。
 *
 * 单独抽出来是为了可测，也是为了让"已完成块让不让路"只有一个判据 ——
 * 散落在三个 reflow 函数里就没人能确定它们是一致的。
 */

/** 一块在布局上是否还占着它的时段。已完成的不占位，新块可以压上去。 */
export const occupies = (t: { done: boolean }): boolean => !t.done;

/** 两个时间区间是否相交（半开区间：首尾相接不算压）。 */
export function intersects(
  a: { startMin: number; estMin: number },
  b: { startMin: number; estMin: number },
): boolean {
  return a.startMin < b.startMin + b.estMin && b.startMin < a.startMin + a.estMin;
}

/**
 * 找出所有"时段真的叠在一起"的块 id。
 *
 * 这里**不**看 done，也**不**看占位权：已完成块虽然不占位（新块可以压上去），
 * 但它仍然实实在在画在屏幕上、占着高度。竖条表达的是"你正压着另一件事"这个
 * 视觉事实 —— 早期版本按占位判，结果两块明明叠着却一条提示都没有。
 */
export function overlappingPairs<T extends { id: string; startMin: number; estMin: number }>(
  tasks: T[],
): Set<string> {
  const out = new Set<string>();
  for (let i = 0; i < tasks.length; i++) {
    for (let j = i + 1; j < tasks.length; j++) {
      if (intersects(tasks[i], tasks[j])) {
        out.add(tasks[i].id);
        out.add(tasks[j].id);
      }
    }
  }
  return out;
}

/** 单块版：这一块是否压着别的块。 */
export function overlappingIds<T extends { id: string; startMin: number; estMin: number }>(
  tasks: T[],
  self: T,
): string[] {
  return tasks.filter((t) => t.id !== self.id && intersects(t, self)).map((t) => t.id);
}

/**
 * 哪块「一分钟都不露」—— 被别的块完整包住了。
 *
 * 判据是"存在一个块把自己的时段整个包住"，不是"有相交"：
 *   · 错开压（18:30–19:30 被 18:50–19:50 压）→ 上半段露着，不算
 *   · 被夹在中间（18:40–19:10 夹 18:30–19:30）→ 上下都露着，不算
 *   · 完全重合 / 被完全包住 → 一分钟不露，算
 *
 * 只有这类块才需要右移露边。错开压时右移反而会让两张的右边界一起顶到屏幕边上。
 */
export function buriedIds<T extends { id: string; startMin: number; estMin: number; done: boolean }>(
  tasks: T[],
): Set<string> {
  const out = new Set<string>();
  for (const t of tasks) {
    if (!t.done) continue;
    const covered = tasks.some(
      (o) =>
        o.id !== t.id &&
        o.startMin <= t.startMin &&
        o.startMin + o.estMin >= t.startMin + t.estMin,
    );
    if (covered) out.add(t.id);
  }
  return out;
}
