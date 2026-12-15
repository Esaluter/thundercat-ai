import type { Journal } from './journal';

export const guardAnimations = { idle: [5, true], marching: [9, true], screaming: [10, false] } as const;
export type GuardAnimation = keyof typeof guardAnimations;
export type GuardSource = 'random' | 'secret' | 'diagnostic';
export type GuardPhase = 'inactive' | 'entering' | 'idle' | 'speaking' | 'leaving' | 'preview';

export const guardConfig = {
  firstCheck: 180, checkInterval: 60, probability: .03, randomCooldown: 1200,
  startX: -98, stopX: 615, endX: 1122, y: 570, pace: 131,
  inspection: 1.15, speech: 3.2, preview: 2.7,
} as const;

type GuardSettings = { enabled: boolean; firstCheck: number; checkInterval: number; probability: number; randomCooldown: number };

export class Gramapuma {
  phase: GuardPhase = 'inactive';
  animation: GuardAnimation = 'idle';
  x: number = guardConfig.startX;
  y = guardConfig.y;
  line: number | undefined;
  source?: GuardSource;
  private remaining = 0;
  private elapsed = 0;
  private nextCheck: number = guardConfig.firstCheck;
  private lastRandom = -Infinity;
  private settings: GuardSettings = { enabled: true, ...guardConfig };

  configure(settings: GuardSettings) {
    if (settings.firstCheck !== this.settings.firstCheck || settings.checkInterval !== this.settings.checkInterval) {
      this.nextCheck = Math.max(settings.firstCheck, this.elapsed + settings.checkInterval);
      if (this.elapsed < settings.firstCheck) this.nextCheck = settings.firstCheck;
    }
    this.settings = settings;
  }

  constructor(private readonly journal: Journal, private readonly random = Math.random) {}

  trigger(source: GuardSource) {
    if (this.phase !== 'inactive' || (!this.settings.enabled && source !== 'diagnostic')) return false;
    if (source === 'random') {
      if (this.elapsed < this.settings.firstCheck || this.elapsed - this.lastRandom < this.settings.randomCooldown) return false;
      this.lastRandom = this.elapsed;
    }
    this.source = source;
    this.x = guardConfig.startX;
    this.phase = 'entering';
    this.animation = 'marching';
    if (source === 'diagnostic') this.journal.add('diagnostic', { action: 'guard_trigger' });
    this.journal.add('guard_start', { source });
    return true;
  }

  preview(animation: GuardAnimation) {
    if (this.phase !== 'inactive' && this.phase !== 'preview') return false;
    this.phase = 'preview';
    this.x = guardConfig.stopX;
    this.animation = animation;
    this.remaining = guardConfig.preview;
    this.journal.add('diagnostic', { action: 'guard_preview', animation });
    return true;
  }

  stop(reason = 'cancelled') {
    if (this.phase === 'inactive') return;
    if (this.source) this.journal.add('guard_end', { source: this.source, reason });
    this.phase = 'inactive';
    this.line = undefined;
    this.source = undefined;
  }

  /** Returns the spoken line once, at the onset of speaking. */
  step(dt: number, canAppear: boolean): number | undefined {
    this.elapsed += dt;
    if (this.elapsed >= this.nextCheck) {
      this.nextCheck += this.settings.checkInterval;
      if (canAppear && this.settings.enabled && this.phase === 'inactive' && this.random() < this.settings.probability) this.trigger('random');
    }

    switch (this.phase) {
      case 'entering':
        this.x = Math.min(guardConfig.stopX, this.x + guardConfig.pace * dt);
        if (this.x === guardConfig.stopX) {
          this.phase = 'idle';
          this.animation = 'idle';
          this.remaining = guardConfig.inspection;
        }
        break;
      case 'preview':
        this.remaining -= dt;
        if (this.remaining <= 0) this.stop('preview_complete');
        break;
      case 'idle':
        this.remaining -= dt;
        if (this.remaining > 0) break;
        this.phase = 'speaking';
        this.animation = 'screaming';
        this.remaining = guardConfig.speech;
        this.line = this.random() < .74 ? 0 : 1 + Math.floor(this.random() * 8);
        this.journal.add('guard_line', { source: this.source!, line: this.line });
        return this.line;
      case 'speaking':
        this.remaining -= dt;
        if (this.remaining <= 0) {
          this.line = undefined;
          this.phase = 'leaving';
          this.animation = 'marching';
        }
        break;
      case 'leaving':
        this.x += guardConfig.pace * dt;
        if (this.x >= guardConfig.endX) this.stop('complete');
        break;
    }
  }
}
