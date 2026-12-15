import type { Weather } from './catalog';

export const intentions = ['wander', 'watch', 'rest', 'nap', 'groom', 'roll', 'inspect',
  'eat', 'hunt', 'zoom', 'ignore', 'hiss', 'settle', 'wake', 'purr'] as const;
export type Intention = typeof intentions[number];
export type Needs = {
  energy: number; mood: number; hunger: number; curiosity: number; irritation: number; play: number;
};
export type DecisionContext = Readonly<{
  needs: Readonly<Needs>; weather: Weather; last: Intention | null; food: boolean; rattled: boolean;
}>;
export interface BehaviorProvider {
  decide(context: DecisionContext): Intention;
}
export interface RemoteBehaviorSource {
  decide(context: DecisionContext, signal: AbortSignal): Promise<unknown>;
}

export function isAllowed(value: unknown, context: DecisionContext): value is Intention {
  if (!intentions.includes(value as Intention)) return false;
  if (value === 'eat') return context.food;
  if (value === 'hunt' || value === 'zoom') return context.needs.energy >= 25 && context.weather !== 'storm';
  if (value === 'hiss') return context.needs.irritation >= 45;
  return value !== 'wake';
}

export class ScriptedBehaviorProvider implements BehaviorProvider {
  constructor(private readonly random: () => number = Math.random) {}

  decide(context: DecisionContext): Intention {
    const { needs: n, weather, last, rattled, food } = context;
    if (weather === 'storm' || n.irritation > 64) return 'settle';
    if (n.energy < 28) return 'nap';
    if (food && n.hunger > 62) return 'eat';
    if (rattled && n.irritation >= 52 && last !== 'hiss') return 'hiss';
    const weighted: [Intention, number][] = [
      ['wander', 24], ['watch', 23], ['rest', (100 - n.energy) * .35],
      ['nap', n.energy < 58 ? 13 : 2], ['groom', 12], ['roll', n.mood * .17],
      ['inspect', n.curiosity * .42], ['eat', n.hunger * .20],
      ['hunt', n.play * .25], ['zoom', n.energy > 55 ? n.play * .21 : 0],
      ['ignore', n.irritation * .14],
    ];
    const available = weighted.filter(([action]) => action !== last && isAllowed(action, context));
    let ticket = this.random() * available.reduce((sum, [, weight]) => sum + weight, 0);
    for (const [action, weight] of available) {
      ticket -= weight;
      if (ticket < 0) return action;
    }
    return 'watch';
  }
}

/** Prefetches at decision boundaries. An unavailable or stale answer leaves the local simulation running. */
export class GuardedBehaviorProvider implements BehaviorProvider {
  private pending?: AbortController;
  private lastRequest = -Infinity;
  private ready?: { value: unknown; expires: number };

  constructor(
    private readonly source: RemoteBehaviorSource,
    private readonly fallback: BehaviorProvider = new ScriptedBehaviorProvider(),
    private readonly clock: () => number = Date.now,
    private readonly intervalMs = 8000,
    private readonly timeoutMs = 2400,
  ) {}

  decide(context: DecisionContext): Intention {
    const now = this.clock();
    const answer = this.ready;
    this.ready = undefined;
    if (!this.pending && now - this.lastRequest >= this.intervalMs) this.request(context, now);
    if (answer && now <= answer.expires && isAllowed(answer.value, context)) return answer.value;
    return this.fallback.decide(context);
  }

  dispose() {
    this.pending?.abort();
    this.ready = undefined;
  }

  private request(context: DecisionContext, now: number) {
    const controller = new AbortController();
    this.pending = controller;
    this.lastRequest = now;
    const timer = setTimeout(() => {
      controller.abort();
      if (this.pending === controller) this.pending = undefined;
    }, this.timeoutMs);
    void Promise.resolve().then(() => this.source.decide(context, controller.signal)).then(value => {
      if (!controller.signal.aborted && isAllowed(value, context)) {
        this.ready = { value, expires: this.clock() + this.intervalMs * 3 };
      }
    }).catch(() => {
      // The next decision uses the scripted fallback.
    }).finally(() => {
      clearTimeout(timer);
      if (this.pending === controller) this.pending = undefined;
    });
  }
}
