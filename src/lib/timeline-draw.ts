/**
 * One source of truth for the timeline's layout, plus a canvas renderer that
 * draws the same schedule from data.
 *
 * The DOM renders the live timeline; the page turn needs a texture. Drawing it
 * from the data model (instead of rasterising the DOM) keeps the turn cheap:
 * a few hundred fillRect calls, no html2canvas, no 700px screenshot.
 */

export type DrawTask = {
  title: string;
  startMin: number;
  estMin: number;
  done?: boolean;
};

export type DrawOptions = {
  width: number;
  height: number;
  gutter: number;
  tasks: DrawTask[];
  nowMin: number | null;
  background?: string;
  line?: string;
  ink?: string;
  muted?: string;
  accent?: string;
};

/** Paint the schedule into a 2D context at the given pixel size. */
export function drawTimeline(
  ctx: CanvasRenderingContext2D,
  {
    width,
    height,
    gutter,
    tasks,
    nowMin,
    background = '#fafaf8',
    line = '#e8e8e4',
    ink = '#17181a',
    muted = '#8b9097',
    accent = '#c9483a',
  }: DrawOptions,
): void {
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, width, height);

  const perHour = height / 24;
  ctx.textBaseline = 'top';
  ctx.font = `${Math.max(10, Math.round(height / 90))}px sans-serif`;

  for (let h = 0; h <= 24; h++) {
    const y = Math.round(h * perHour);
    ctx.fillStyle = line;
    ctx.fillRect(gutter, y, width - gutter, 1);
    if (h < 24) {
      ctx.fillStyle = muted;
      ctx.fillText(`${String(h).padStart(2, '0')}:00`, 6, y + 4);
    }
  }

  const scale = perHour / 60;
  for (const t of tasks) {
    const top = Math.max(0, t.startMin * scale);
    const h = Math.max(18, t.estMin * scale);
    const left = gutter + 6;
    const w = width - left - 8;

    ctx.fillStyle = t.done ? '#f4f4f1' : '#ffffff';
    ctx.strokeStyle = line;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(left, top, w, h, 12);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = t.done ? muted : ink;
    ctx.fillText(t.title, left + 14, top + 10);
  }

  if (nowMin !== null) {
    const y = Math.round(nowMin * scale);
    ctx.fillStyle = accent;
    ctx.fillRect(gutter, y, width - gutter, 2);
  }
}
