import type { Point } from './catalog';

export const bounds = { left: 92, right: 934, top: 430, bottom: 580 };
export const blockers = [
  { left: 95, right: 244, top: 420, bottom: 486 },
  { left: 797, right: 933, top: 474, bottom: 528 },
  { left: 871, right: 934, top: 422, bottom: 455 },
];
const margin = 4;
export const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
export function clearPoint(p: Point) {
  return p.x >= bounds.left && p.x <= bounds.right && p.y >= bounds.top && p.y <= bounds.bottom &&
    blockers.every(b => p.x < b.left || p.x > b.right || p.y < b.top || p.y > b.bottom);
}

function clearSegment(a: Point, b: Point) {
  return blockers.every(blocker => {
    let enter = 0;
    let exit = 1;
    for (const [origin, delta, low, high] of [
      [a.x, b.x - a.x, blocker.left, blocker.right],
      [a.y, b.y - a.y, blocker.top, blocker.bottom],
    ]) {
      if (delta === 0) {
        if (origin < low || origin > high) return true;
        continue;
      }
      const first = (low - origin) / delta;
      const last = (high - origin) / delta;
      enter = Math.max(enter, Math.min(first, last));
      exit = Math.min(exit, Math.max(first, last));
      if (exit < enter) return true;
    }
    return false;
  });
}

const corners = blockers.flatMap(b => [
  { x: b.left - margin, y: b.top - margin }, { x: b.right + margin, y: b.top - margin },
  { x: b.left - margin, y: b.bottom + margin }, { x: b.right + margin, y: b.bottom + margin },
]).filter(clearPoint);

export function pathTo(start: Point, end: Point): Point[] {
  if (!clearPoint(end)) return [];
  if (clearSegment(start, end)) return [end];

  const nodes = [start, end, ...corners];
  const distances = nodes.map((_, index) => index ? Infinity : 0);
  const previous = nodes.map(() => -1);
  const open = new Set(nodes.keys());
  while (open.size) {
    const [current] = [...open].sort((a, b) => distances[a] - distances[b]);
    if (!Number.isFinite(distances[current]) || current === 1) break;
    open.delete(current);
    for (const next of open) {
      const trial = distances[current] + distance(nodes[current], nodes[next]);
      if (trial < distances[next] && clearSegment(nodes[current], nodes[next])) {
        distances[next] = trial;
        previous[next] = current;
      }
    }
  }

  const path: Point[] = [];
  for (let index = 1; previous[index] >= 0; index = previous[index]) path.unshift(nodes[index]);
  return path;
}
