import { describe, expect, it, vi } from 'vitest';
import { World, type State } from './world';
import { Gramapuma, guardConfig, type GuardPhase } from './gramapuma';
import { Journal } from './journal';
import { objects } from './catalog';
import { guardLines, statusLine } from './text';
import { readPreferences, savePreference } from './preferences';

function advance(target: { step(dt: number, canAppear: boolean): unknown }, seconds: number, canAppear = true) {
  for (let i = 0; i < Math.round(seconds * 10); i++) target.step(.1, canAppear);
}

describe('meals and behavior chains', () => {
  it('arrives at the bowl, plays the meal, consumes once and rests', () => {
    const journal = new Journal();
    const world = new World(journal, () => .42);
    world.interact('feed');
    expect(world.moving).toBe(true);
    expect(journal.list().some(e => e.kind === 'meal_start')).toBe(false);
    advance(world, 3.2);
    expect(world.position).toEqual(objects.bowl.use);
    expect(world.direction).toBe('right');
    expect(world.animation).toBe('eat');
    const hunger = world.needs.hunger;
    world.interact('feed');
    advance(world, 6);
    expect(world.state).toBe('rest');
    expect(world.needs.hunger).toBeLessThan(hunger - 30);
    expect(journal.list().filter(e => e.kind === 'meal_start')).toHaveLength(1);
    expect(journal.list().filter(e => e.kind === 'meal_end').map(e => e.data.reason)).toEqual(['complete']);
    advance(world, 7);
    expect(world.animation).toBe('groom');
  });

  it('interrupts a meal without consuming it and recovers from the guard', () => {
    const world = new World();
    world.interact('feed');
    advance(world, 3.2);
    expect(world.animation).toBe('eat');
    world.startle();
    expect(world.animation).toBe('scared');
    expect(world.sparks).toBeGreaterThan(0);
    expect(world.interact('pet')).toBe(false);
    expect(world.journal.list().find(e => e.kind === 'meal_end')?.data.reason).toBe('interrupted');
    expect(world.food).toBe(true);
    advance(world, 2.7);
    expect(world.state).toBe('settle');
    expect(world.weather).toBe('calm');
    expect(world.sparks).toBe(0);
    expect(world.locked).toBe(false);
  });

  it('follows sleep with stretch, a walk and scenery watching', () => {
    const states: string[] = [];
    const world = new World(new Journal({ append: e => { if (e.kind === 'state') states.push(String(e.data.to)); } }), () => .36);
    world.setNeed('energy', 17);
    advance(world, 53);
    const nap = states.indexOf('nap');
    expect(nap).toBeGreaterThanOrEqual(0);
    expect(states.slice(nap, nap + 3)).toEqual(['nap', 'wake', 'wander']);
    expect(states.slice(nap + 3)).toContain('watch');
  });

  it('inspects a butterfly before an autonomous hunt', () => {
    const world = new World(new Journal(), () => .10, { decide: () => 'inspect' });
    advance(world, 3.5);
    expect(world.focus).toBe('butterfly');
    expect(world.state).toBe('inspect');
    advance(world, 11);
    const states = world.journal.list().filter(e => e.kind === 'state').map(e => e.data.to);
    expect(states.slice(0, 3)).toEqual(['inspect', 'hunt', 'rest']);
  });

  it('logs both sides of a weather cycle', () => {
    const world = new World();
    world.setNeed('irritation', 93);
    expect(world.weather).toBe('storm');
    world.setNeed('irritation', 49);
    expect(world.weather).toBe('storm');
    world.setNeed('irritation', 8);
    expect(world.weather).toBe('calm');
    expect(world.journal.list().filter(e => e.kind.startsWith('storm')).map(e => e.kind)).toEqual(['storm_start', 'storm_end']);
  });
});

describe('Gramapuma', () => {
  it('starts outside the screen, speaks once, walks out and allows a new visit', () => {
    const journal = new Journal();
    const guard = new Gramapuma(journal, () => .3);
    expect(guard.trigger('secret')).toBe(true);
    expect(guard.x).toBeLessThan(0);
    expect(guard.animation).toBe('marching');
    expect(guard.trigger('diagnostic')).toBe(false);
    const phases = new Set<GuardPhase>();
    const lines: number[] = [];
    for (let i = 0; i < 170; i++) {
      phases.add(guard.phase);
      const line = guard.step(.1, true);
      if (line !== undefined) lines.push(line);
    }
    expect([...phases]).toEqual(['entering', 'idle', 'speaking', 'leaving', 'inactive']);
    expect(lines).toEqual([0]);
    expect(guard.x).toBeGreaterThan(1024);
    expect(journal.list().filter(e => e.kind.startsWith('guard')).map(e => [e.kind, e.data.source])).toEqual([
      ['guard_start', 'secret'], ['guard_line', 'secret'], ['guard_end', 'secret'],
    ]);
    expect(guard.trigger('diagnostic')).toBe(true);
    expect(guard.trigger('secret')).toBe(false);
    guard.stop();
    expect(guard.phase).toBe('inactive');
  });

  it('does not check before three minutes, respects random cooldown and ignores disabled periods', () => {
    const random = vi.fn(() => 0);
    const guard = new Gramapuma(new Journal(), random);
    advance(guard, guardConfig.firstCheck - 1);
    expect(random).not.toHaveBeenCalled();
    advance(guard, 2, false);
    expect(guard.phase).toBe('inactive');
    advance(guard, guardConfig.checkInterval);
    expect(guard.source).toBe('random');
    advance(guard, 16);
    expect(guard.phase).toBe('inactive');
    expect(guard.trigger('random')).toBe(false);
    advance(guard, guardConfig.randomCooldown - 18, false);
    expect(guard.phase).toBe('inactive');
    advance(guard, 4, false);
    expect(guard.trigger('random')).toBe(true);
  });

  it('previews all animations without emitting a scripted line', () => {
    const log = new Journal();
    const guard = new Gramapuma(log);
    for (const clip of ['idle', 'marching', 'screaming'] as const) {
      expect(guard.preview(clip)).toBe(true);
      expect(guard.animation).toBe(clip);
      advance(guard, 3);
      expect(guard.phase).toBe('inactive');
    }
    expect(log.list().filter(e => e.kind === 'diagnostic')).toHaveLength(3);
    expect(log.list().some(e => e.kind === 'guard_line')).toBe(false);
  });
});

describe('localized text and preferences', () => {
  it('has three distinct bilingual captions for all major behaviors and nine guard lines', () => {
    for (const state of ['idle', 'nap', 'eat', 'hunt', 'ignore', 'watch', 'rage', 'scared'] as State[]) {
      for (const index of [0, 1] as const) {
        expect(new Set([0, 1, 2].map(i => statusLine(state, i, index))).size).toBe(3);
      }
    }
    expect(guardLines).toHaveLength(9);
    for (const [russian, english] of guardLines) {
      expect(russian).toMatch(/[А-ЯЁ]/i);
      expect(english).toMatch(/[A-Z]/i);
    }
  });

  it('stores all preferences and recovers from invalid, unavailable or restricted storage', () => {
    const data = new Map<string, string>();
    const storage = { setItem: (key: string, value: string) => { data.set(key, value); }, getItem: (key: string) => data.get(key) ?? null };
    expect(readPreferences(storage, false)).toEqual({ lang: 'ru', intense: true, sound: false });
    savePreference(storage, 'lang', 'en');
    savePreference(storage, 'intense', 'no');
    savePreference(storage, 'sound', 'yes');
    expect(readPreferences(storage, false)).toEqual({ lang: 'en', intense: false, sound: true });
    data.set('thundercat.intense', 'invalid');
    expect(readPreferences(storage, false).intense).toBe(true);
    expect(readPreferences({ getItem() { throw new Error('restricted'); } }, true)).toEqual({ lang: 'ru', intense: false, sound: false });
  });
});
