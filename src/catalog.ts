export const animations = {
  idle: [5, true], walk: [9, true], sleep: [4, true], stretch: [6, false],
  roll: [7, false], groom: [6, true], purr: [6, true], hiss: [10, false],
  rage: [9, false], run: [13, true], hunt: [10, false], eat: [7, true],
  surprise: [10, false], ignore: [7, false], stare: [4, true], scared: [11, false],
  idle_front: [5, true], walk_front: [8, true], lie_front: [5, true],
  walk_back: [8, true], idle_back: [5, true],
} as const;

export type Animation = keyof typeof animations;
export type Direction = 'left' | 'right' | 'front' | 'back';
export type Weather = 'calm' | 'low' | 'storm';
export type Point = { x: number; y: number };
export const width = 1024;
export const height = 600;
export const frame = { width: 192, height: 192, count: 8, ground: 177 };
export const asset = (path: string) => import.meta.env.BASE_URL + 'assets/' + path;

export const objects = {
  bed: { x: 173, y: 495, w: 188, use: { x: 179, y: 490 } },
  bowl: { x: 343, y: 541, w: 38, use: { x: 303, y: 534 } },
  box: { x: 862, y: 524, w: 137, use: { x: 782, y: 535 } },
  toy: { x: 703, y: 551, w: 37, use: { x: 659, y: 557 } },
  plant: { x: 916, y: 429, w: 93, use: { x: 835, y: 454 } },
  butterfly: { x: 746, y: 399, w: 27, use: { x: 735, y: 454 } },
  view: { x: 510, y: 413, w: 0, use: { x: 510, y: 436 } },
} as const;
export type WorldObject = keyof typeof objects;
export const weatherModes = ['calm', 'low', 'storm'] as const;
export const directions = ['left', 'right', 'front', 'back'] as const;
export const actions = ['call', 'pet', 'feed', 'play', 'show', 'tease', 'leave'] as const;
export type VisitorAction = typeof actions[number];

export const locAnimations = {
  left: { walk: 'walk', idle: 'idle', flip: true },
  right: { walk: 'walk', idle: 'idle', flip: false },
  front: { walk: 'walk_front', idle: 'idle_front', flip: false },
  back: { walk: 'walk_back', idle: 'idle_back', flip: false },
} satisfies Record<Direction, { walk: Animation; idle: Animation; flip: boolean }>;

export const perspective = (y: number) => .61 + (y - 430) * .0017;

export function directionFor(dx: number, dy: number): Direction {
  return Math.abs(dx) >= Math.abs(dy) * 1.25 ? (dx < 0 ? 'left' : 'right') : (dy < 0 ? 'back' : 'front');
}
