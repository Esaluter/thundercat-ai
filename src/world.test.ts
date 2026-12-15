import { describe, expect, it, vi } from 'vitest';
import { actions, animations, directions, locAnimations, objects } from './catalog';
import { GuardedBehaviorProvider, ScriptedBehaviorProvider, isAllowed, type DecisionContext } from './behavior';
import { Journal } from './journal';
import { clearPoint, distance, pathTo } from './paths';
import { World } from './world';

function advance(world: World, seconds: number) {
  for (let i = 0; i < seconds * 10; i++) world.step(.1);
}
function seeded(seed = 123456) {
  return () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
}

describe('movement and animation', () => {
  it.each(directions)('walks and settles with the correct %s animation', direction => {
    const world = new World();
    world.testDirection(direction);
    const first = world.position;
    advance(world, .5);
    expect(world.animation).toBe(locAnimations[direction].walk);
    expect(world.flip).toBe(direction === 'left');
    expect(distance(first, world.position)).toBeGreaterThan(10);
    advance(world, 3.55);
    expect(world.direction).toBe(direction);
    expect(world.animation).toBe(locAnimations[direction].idle);
    expect(world.moving).toBe(false);
  });

  it('routes around the box without a foot position inside a blocker', () => {
    let point = { x: 922, y: 548 };
    const goal = { x: 847, y: 453 };
    const route = pathTo(point, goal);
    expect(route.length).toBeGreaterThan(1);
    for (const step of route) {
      for (let t = 0; t <= 1; t += .025) {
        expect(clearPoint({ x: point.x + (step.x - point.x) * t, y: point.y + (step.y - point.y) * t })).toBe(true);
      }
      point = step;
    }
    expect(point).toEqual(goal);
    expect(pathTo(goal, { x: 863, y: 490 })).toEqual([]);
  });

  it('registers twenty-one independent manual previews', () => {
    const world = new World();
    for (const key of Object.keys(animations) as (keyof typeof animations)[]) {
      world.forceAnimation(key);
      advance(world, 8);
      expect(world.animation).toBe(key);
    }
    expect(Object.keys(animations)).toHaveLength(21);
    world.resume();
    expect(world.state).toBe('idle');
  });
});

describe('the veranda without a visitor', () => {
  it('walks, eats, sleeps, wakes, grooms, hunts and rests in a seeded session', () => {
    const states = new Set<string>();
    const world = new World(new Journal({ append: e => { if (e.kind === 'state') states.add(String(e.data.to)); } }), seeded());
    for (let i = 0; i < 18000; i++) {
      world.step(.1);
      expect(clearPoint(world.position)).toBe(true);
    }
    expect(states).toEqual(expect.objectContaining(new Set()));
    for (const state of ['wander', 'watch', 'eat', 'rest', 'nap', 'wake', 'groom', 'hunt', 'roll', 'inspect']) expect(states.has(state)).toBe(true);
    expect(Object.values(world.needs).every(n => n >= 0 && n <= 100)).toBe(true);
  });

  it('can start a thunderstorm in an unattended session', () => {
    const world = new World(new Journal(), () => 0);
    advance(world, 115);
    expect(world.weather).toBe('storm');
    expect(world.journal.list().some(e => e.kind === 'storm_start' && e.data.forced === false)).toBe(true);
    advance(world, 60);
    expect(world.weather).not.toBe('storm');
  });
});

describe('visitor and weather', () => {
  it.each(actions)('handles %s and blocks rapid subsequent input', action => {
    const world = new World(new Journal(), () => 0);
    expect(world.interact(action)).toBe(true);
    expect(world.interact(action)).toBe(false);
    const entries = world.journal.list();
    expect(entries.filter(e => e.kind === 'interaction')).toHaveLength(1);
    expect(entries.some(e => e.kind === 'reaction')).toBe(true);
  });

  it.each(Object.keys(objects) as (keyof typeof objects)[])('uses the %s when offered', object => {
    const world = new World(new Journal(), () => 0);
    expect(world.visit(object)).toBe(true);
    expect(world.focus).toBe(object);
    advance(world, 7);
    expect(clearPoint(world.position)).toBe(true);
  });

  it('teasing escalates to rage and space returns weather to normal with hysteresis', () => {
    const world = new World(new Journal(), () => .5);
    world.setNeed('mood', 35);
    expect(world.weather).toBe('low');
    for (let i = 0; i < 3; i++) { world.interact('tease'); if (i < 2) advance(world, 2.2); }
    expect(world.weather).toBe('storm');
    expect(world.animation).toBe('rage');
    advance(world, 2.2);
    world.interact('leave');
    expect(world.weather).toBe('storm');
    advance(world, 2.2);
    world.interact('leave');
    expect(world.weather).not.toBe('storm');
    world.reset();
    expect(world.weather).toBe('calm');
  });

  it('only consumes food after arriving and logs session duration within a bounded journal', () => {
    const journal = new Journal(undefined, 6);
    const world = new World(journal);
    const hunger = world.needs.hunger;
    world.interact('feed');
    expect(world.needs.hunger).toEqual(hunger);
    advance(world, 3.2);
    expect(world.food).toBe(true);
    expect(world.animation).toBe('eat');
    advance(world, 6);
    expect(world.food).toBe(false);
    expect(world.needs.hunger).toBeLessThan(hunger);
    for (let i = 0; i < 20; i++) journal.add('state');
    journal.duration();
    expect(journal.list()).toHaveLength(6);
    expect(journal.list().at(-1)?.kind).toBe('session_duration');
    expect(new Set(journal.list().map(e => e.session)).size).toBe(1);
  });
});

describe('future decision source', () => {
  const context: DecisionContext = {
    needs: { energy: 75, mood: 80, hunger: 15, curiosity: 45, irritation: 0, play: 40 },
    weather: 'calm', last: null, food: false, rattled: false,
  };
  const flush = async () => { for (let i = 0; i < 7; i++) await Promise.resolve(); };

  it('accepts only known actions whose prerequisites hold', () => {
    expect(isAllowed('openShell', context)).toBe(false);
    expect(isAllowed('eat', context)).toBe(false);
    expect(isAllowed('zoom', { ...context, weather: 'storm' })).toBe(false);
    expect(isAllowed('groom', context)).toBe(true);
    expect(new ScriptedBehaviorProvider(() => 0).decide(context)).toBe('wander');
  });

  it('uses fallback and rate limits requests while consuming a valid answer once', async () => {
    const decide = vi.fn(async () => 'groom');
    const provider = new GuardedBehaviorProvider({ decide }, { decide: () => 'watch' });
    expect(provider.decide(context)).toBe('watch');
    expect(provider.decide(context)).toBe('watch');
    await flush();
    expect(provider.decide(context)).toBe('groom');
    expect(provider.decide(context)).toBe('watch');
    expect(decide).toHaveBeenCalledTimes(1);
    provider.dispose();
  });

  it('aborts expired requests and ignores late answers', async () => {
    vi.useFakeTimers();
    try {
      let signal: AbortSignal | undefined;
      let finish: ((value: string) => void) | undefined;
      const provider = new GuardedBehaviorProvider({ decide: (_ctx, abort) => {
        signal = abort;
        return new Promise<string>(resolve => { finish = resolve; });
      } }, { decide: () => 'watch' }, Date.now, 8000, 50);
      expect(provider.decide(context)).toBe('watch');
      await vi.advanceTimersByTimeAsync(51);
      expect(signal?.aborted).toBe(true);
      finish?.('groom');
      await flush();
      expect(provider.decide(context)).toBe('watch');
      provider.dispose();
    } finally {
      vi.useRealTimers();
    }
  });
});
