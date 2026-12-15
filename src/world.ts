import {
  animations, directionFor, locAnimations, objects, perspective, type Animation, type Direction, type Point,
  type VisitorAction, type Weather, type WorldObject,
} from './catalog';
import { ScriptedBehaviorProvider, intentions, isAllowed, type BehaviorProvider, type DecisionContext, type Intention, type Needs } from './behavior';
import { bounds, clearPoint, distance, pathTo } from './paths';
import { Journal } from './journal';

export type State = Intention | 'idle' | 'call' | 'surprise' | 'scared' | 'rage' | 'manual';
export type Cue = 'tap' | 'meow' | 'purr' | 'hiss' | 'thunder' | 'guard';
type Stop = { state: State; anim: Animation; duration: number; facing?: Direction; object?: WorldObject };
export type Proposal = { requestId: string; action: Intention; target: WorldObject | null; duration: number;
  captions: [string, string]; provider: 'gigachat' | 'mock'; validUntil: number; };

const proposalTargets: Partial<Record<Intention, readonly (WorldObject | null)[]>> = {
  watch: ['view'], rest: [null, 'bed'], nap: ['bed'], inspect: ['box', 'plant', 'toy', 'butterfly'],
  eat: ['bowl'], hunt: ['butterfly', 'toy'],
};

function repetitionInterval(action: Intention) {
  return action === 'zoom' ? 40 : action === 'hunt' || action === 'roll' ? 22 : 12;
}

type Walk = { waypoints: Point[]; speed: number; arrival: Stop; run: boolean };
const defaults: Needs = { energy: 70, mood: 68, hunger: 33, curiosity: 69, irritation: 9, play: 61 };
const strideRate = (rate: number) => Math.max(.10, Math.min(1.26, rate));
const clamp = (n: number) => Math.min(100, Math.max(0, n));
export const actionCooldown = 2.1;

export class World {
  position: Point = { x: 484, y: 519 };
  direction: Direction = 'front';
  animation: Animation = 'idle_front';
  state: State = 'idle';
  weather: Weather = 'calm';
  weatherOverride?: Weather;
  needs = { ...defaults };
  elapsed = 0;
  cooldown = 0;
  focus?: WorldObject;
  food = true;
  manual = false;
  revision = 0;
  private remaining = 3.3;
  private actionAge = 0;
  private meal = false;
  private frightened = false;
  private lastActionAt = new Map<Intention, number>();
  private proposal?: Proposal;
  private durationOverride?: number;
  private appliedCaption?: { captions: [string, string]; until: number; version: number };
  lastApplied?: { action: Intention; request_id: string; target: WorldObject | null };
  caption = 0;
  motionRate = 1;
  sparks = 0;
  private walk?: Walk;
  private stormAt = -Infinity;
  private foodAt = 0;
  private guestAt = -Infinity;
  private gustAt = 110;
  private lastIntention: Intention | null = null;
  private cues: Cue[] = [];
  private consecutiveTeases = 0;
  private earlierTease = -Infinity;

  constructor(
    readonly journal = new Journal(),
    private readonly random = Math.random,
    private readonly provider: BehaviorProvider = new ScriptedBehaviorProvider(random),
  ) {}

  get moving() { return !!this.walk; }
  get flip() { return this.direction === 'left' && !this.animation.endsWith('_front') && !this.animation.endsWith('_back'); }
  get locked() { return this.cooldown > 0 || this.frightened || (this.meal && this.actionAge < 1.55); }
  takeCues() { return this.cues.splice(0); }

  get canRequestDecision() {
    return !this.manual && !this.frightened && !this.meal && !['nap', 'rage', 'scared'].includes(this.state);
  }

  get decisionContext(): DecisionContext {
    return { needs: { ...this.needs }, weather: this.weather, last: this.lastIntention,
      food: this.food, rattled: this.elapsed - this.earlierTease < 20 };
  }

  availableIntentions(context = this.decisionContext) {
    return intentions.filter(action => isAllowed(action, context) &&
      (context.weather !== 'storm' || ['settle', 'rest', 'watch', 'nap'].includes(action)) &&
      (context.needs.energy >= 24 || ['settle', 'rest', 'watch', 'nap', 'eat', 'ignore'].includes(action)) &&
      (this.elapsed - (this.lastActionAt.get(action) ?? -Infinity) >= repetitionInterval(action)));
  }

  offerProposal(proposal: Proposal) { this.proposal = proposal; }

  rejectProposal(reason: string) {
    const pending = this.proposal;
    this.proposal = undefined;
    if (pending) this.journal.add('ai_rejected', { request_id: pending.requestId, reason, decision_source: 'fallback' });
  }

  aiCaption(index: 0 | 1) {
    const caption = this.appliedCaption;
    return caption && this.elapsed < caption.until && this.caption === caption.version ? caption.captions[index] : undefined;
  }

  private acceptProposal(context: DecisionContext) {
    const pending = this.proposal;
    if (!pending) return false;
    if (Date.now() > pending.validUntil || !this.canRequestDecision) { this.rejectProposal('stale'); return false; }
    const targets = proposalTargets[pending.action] ?? [null];
    if (!this.availableIntentions(context).includes(pending.action) || !targets.includes(pending.target)) {
      this.rejectProposal('incompatible');
      return false;
    }
    this.proposal = undefined;
    this.durationOverride = pending.duration;
    try { this.enact(pending.action, pending.target ?? undefined); }
    finally { this.durationOverride = undefined; }
    this.lastApplied = { action: pending.action, request_id: pending.requestId, target: pending.target };
    this.appliedCaption = { captions: pending.captions, until: this.elapsed + 12, version: this.caption };
    this.journal.add('ai_applied', { request_id: pending.requestId, cat_action: pending.action,
      target: pending.target ?? '', decision_source: pending.provider, caption: pending.captions[0] });
    return true;
  }

  step(dt: number) {
    if (!Number.isFinite(dt) || dt <= 0) return;
    dt = Math.min(dt, .1);
    this.elapsed += dt;
    if (this.proposal && Date.now() > this.proposal.validUntil) this.rejectProposal('stale');
    this.cooldown = Math.max(0, this.cooldown - dt);
    this.sparks = Math.max(0, this.sparks - dt);
    if (this.manual) return;
    this.actionAge += dt;
    const resting = this.state === 'nap' && !this.moving;
    const recovering = this.state === 'settle' || this.state === 'rest';
    const calm = this.elapsed - this.guestAt > 7;
    this.adjust({
      energy: dt * (resting ? 2.85 : recovering ? 1.20 : this.walk ? (this.walk.run ? -1 : -.28) : -.13),
      hunger: dt * (resting ? .085 : .20),
      irritation: dt * (calm ? (recovering ? -.99 : -.43) : -.12),
      mood: dt * (this.needs.hunger > 76 ? -.32 : (this.needs.irritation < 30 ? .12 : -.17)),
      curiosity: dt * (this.state === 'inspect' ? -.85 : .17),
      play: dt * (this.state === 'hunt' || this.state === 'zoom' ? -1.1 : .19),
    });
    if (!this.food && this.elapsed - this.foodAt > 65) this.food = true;
    if (this.weather !== 'storm' && this.elapsed >= this.gustAt && !resting && !this.moving && this.state !== 'rage' && this.state !== 'eat' && !this.frightened) {
      this.gustAt = this.elapsed + 65 + this.random() * 75;
      if (this.random() < .55) {
        const sharp = this.random() < .18;
        this.adjust({ irritation: sharp ? 82 : 24, mood: sharp ? -19 : -7 });
        this.stop({ state: 'scared', anim: 'scared', duration: 2 });
      }
    }
    this.updateWeather();

    if (this.walk) {
      this.move(dt);
      return;
    }
    this.remaining -= dt;
    if (this.remaining > 0) return;
    this.continueBehavior();
  }

  startle() {
    this.manual = false;
    this.frightened = true;
    this.sparks = 1.15;
    this.adjust({ irritation: Math.min(11, Math.max(0, 76 - this.needs.irritation)), mood: -5 });
    this.stop({ state: 'scared', anim: 'scared', duration: 2.45 });
    this.journal.add('cat_startled', { cause: 'guard' });
  }

  settleAfterGuard() {
    if (this.frightened) {
      this.frightened = false;
      this.enact('settle');
    }
  }

  interact(action: VisitorAction) {
    if (this.locked) return false;
    this.manual = false;
    this.cooldown = actionCooldown;
    this.guestAt = this.elapsed;
    this.journal.add('interaction', { action });
    this.cues.push('tap');
    const asleep = this.state === 'nap' && !this.moving;
    let reaction: string;
    if (action === 'leave') {
      this.adjust({ irritation: -23, mood: 4 });
      this.consecutiveTeases = 0;
      if (!asleep && this.state !== 'rage') this.enact('settle');
      reaction = 'space';
    } else if (this.state === 'rage') {
      reaction = 'storm';
    } else if (action === 'tease') {
      this.consecutiveTeases = this.elapsed - this.earlierTease < 18 ? this.consecutiveTeases + 1 : 1;
      this.earlierTease = this.elapsed;
      this.adjust({ irritation: 15 + Math.min(this.consecutiveTeases, 5) * 6 + (asleep ? 9 : 0), mood: -9 });
      if (this.needs.irritation >= 46) this.enact('hiss');
      else this.stop({ state: 'surprise', anim: 'surprise', duration: 2.1 });
      reaction = this.needs.irritation >= 78 ? 'storm' : this.state;
    } else if (action === 'feed') {
      this.food = true;
      this.foodAt = this.elapsed;
      if (this.state === 'eat') reaction = 'eat';
      else if (asleep || this.needs.hunger < 21 || this.needs.irritation > 73) reaction = 'offering';
      else { this.enact('eat'); reaction = 'eat'; }
    } else if (asleep || this.needs.irritation > 57) {
      reaction = asleep ? 'asleep' : 'ignore';
      if (!asleep) this.enact(this.needs.irritation > 72 ? 'hiss' : 'ignore');
    } else if (action === 'call') {
      if (this.needs.curiosity * .008 + .22 > this.random()) {
        this.travel({ x: 503, y: 561 }, { state: 'call', anim: 'idle_front', facing: 'front', duration: 4 });
        this.cues.push('meow');
        reaction = 'call';
      } else { this.enact('ignore'); reaction = 'ignore'; }
    } else if (action === 'pet') {
      if (this.needs.mood > 42 && this.needs.irritation < 39) {
        this.adjust({ mood: 8, irritation: -10, energy: -2 });
        this.enact('purr');
        reaction = 'purr';
      } else { this.adjust({ irritation: 10 }); this.enact('ignore'); reaction = 'ignore'; }
    } else if (this.needs.energy <= 25 || (action === 'play' && this.needs.play < 24)) {
      this.enact('rest');
      reaction = 'rest';
    } else if (action === 'play') {
      this.adjust({ mood: 7, play: -9 });
      this.enact('hunt', 'toy');
      reaction = 'hunt';
    } else {
      this.adjust({ curiosity: 14, play: 10 });
      if (this.needs.curiosity > 56) this.enact('inspect', 'toy');
      else this.enact('ignore');
      reaction = this.state;
    }
    this.journal.add('reaction', { action, reaction });
    this.updateWeather();
    return true;
  }

  visit(object: WorldObject) {
    if (this.locked) return false;
    this.manual = false;
    this.cooldown = actionCooldown;
    this.guestAt = this.elapsed;
    this.journal.add('interaction', { object });
    this.cues.push('tap');
    const asleep = this.state === 'nap' && !this.moving;
    let reaction: Intention | 'asleep' | 'storm' = 'inspect';
    if (this.weather === 'storm' && this.needs.irritation >= 50) reaction = 'storm';
    else if (asleep) reaction = 'asleep';
    else if (this.needs.irritation > 56) { reaction = 'ignore'; this.enact(reaction); }
    else if (object === 'bed') { reaction = 'rest'; this.enact(reaction, object); }
    else if (object === 'bowl') {
      this.food = true;
      reaction = this.needs.hunger > 22 ? 'eat' : 'inspect';
      if (this.state !== 'eat') this.enact(reaction, object);
    } else if (object === 'butterfly' || object === 'toy') {
      reaction = this.needs.energy > 28 ? 'hunt' : 'inspect';
      this.enact(reaction, object);
    } else if (object === 'view') { reaction = 'watch'; this.enact(reaction, object); }
    else this.enact(reaction, object);
    this.journal.add('reaction', { object, reaction });
    return true;
  }

  setNeed(key: keyof Needs, value: number) {
    if (Number.isFinite(value)) this.needs[key] = clamp(value);
    this.updateWeather();
  }

  forceAnimation(anim: Animation) {
    if (!(anim in animations)) return;
    this.manual = true;
    this.frightened = false;
    this.journal.add('diagnostic', { action: 'cat_animation', animation: anim });
    const direction = anim.endsWith('_front') ? 'front' : anim.endsWith('_back') ? 'back' :
      this.direction === 'left' ? 'left' : 'right';
    this.stop({ state: 'manual', anim, duration: 0, facing: direction });
  }

  resume() {
    this.manual = false;
    this.frightened = false;
    this.stop({ state: 'idle', anim: locAnimations[this.direction].idle, duration: 1 });
  }

  testDirection(direction: Direction) {
    this.manual = false;
    this.frightened = false;
    this.journal.add('diagnostic', { action: 'direction', direction });
    const points = {
      left: [{ x: 420, y: 505 }, { x: 250, y: 505 }],
      right: [{ x: 420, y: 505 }, { x: 640, y: 505 }],
      front: [{ x: 550, y: 449 }, { x: 550, y: 568 }],
      back: [{ x: 550, y: 568 }, { x: 550, y: 449 }],
    } as const;
    this.position = { ...points[direction][0] };
    this.direction = direction;
    this.travel(points[direction][1], { state: 'idle', anim: locAnimations[direction].idle, duration: 3, facing: direction });
  }

  forceWeather(weather?: Weather) {
    this.journal.add('diagnostic', { action: 'weather', weather: weather ?? 'auto' });
    this.weatherOverride = weather;
    this.updateWeather();
  }

  reset() {
    this.position = { x: 484, y: 519 };
    this.needs = { ...defaults };
    this.weatherOverride = undefined;
    this.manual = false;
    this.cooldown = 0;
    this.food = true;
    this.foodAt = this.elapsed;
    this.gustAt = this.elapsed + 110;
    this.guestAt = -Infinity;
    this.stormAt = -Infinity;
    this.lastIntention = null;
    this.consecutiveTeases = 0;
    this.earlierTease = -Infinity;
    this.frightened = false;
    this.sparks = 0;
    this.lastActionAt.clear();
    this.cues.length = 0;
    this.stop({ state: 'idle', anim: 'idle_front', duration: 3.3, facing: 'front' });
    this.updateWeather();
    this.journal.add('reset');
  }

  private adjust(delta: Partial<Needs>) {
    for (const key of Object.keys(delta) as (keyof Needs)[]) this.needs[key] = clamp(this.needs[key] + (delta[key] ?? 0));
  }

  private updateWeather() {
    const before = this.weather;
    const threshold = (before === 'storm' && this.weatherOverride === undefined) ? 44 : 78;
    this.weather = this.weatherOverride ?? (
      this.needs.irritation >= threshold ? 'storm' :
      this.needs.mood < (before === 'low' ? 52 : 41) || this.needs.irritation >= 37 ? 'low' : 'calm'
    );
    if (before === this.weather) return;
    if (before === 'storm') {
      this.gustAt = Math.max(this.gustAt, this.elapsed + 50);
      this.journal.add('storm_end', { weather: this.weather });
    }
    this.journal.add('weather', { from: before, to: this.weather });
    if (this.weather === 'storm') {
      this.journal.add('storm_start', { irritation: Math.round(this.needs.irritation), forced: !!this.weatherOverride });
      this.cues.push('thunder');
      this.stormAt = this.elapsed;
      if (!this.manual && !this.frightened) this.stop({ state: 'rage', anim: 'rage', duration: 2.7 });
    }
  }

  private continueBehavior() {
    if (this.frightened) {
      this.frightened = false;
      this.enact('settle');
      return;
    }
    if (this.state === 'rage') { this.enact('settle'); return; }
    if (this.state === 'nap') { this.enact('wake'); return; }
    if (this.state === 'wake') { this.enact('wander'); return; }
    if (this.state === 'eat' || this.state === 'hunt') { this.enact('rest'); return; }
    if (this.state === 'hiss') { this.enact('ignore'); return; }
    if (this.state === 'inspect' && this.focus === 'butterfly' && this.needs.energy >= 30 && this.needs.play >= 32 && this.weather !== 'storm') {
      this.enact('hunt', 'butterfly');
      return;
    }
    if (this.state === 'idle' && this.lastIntention === 'wander' && this.weather !== 'storm') { this.enact('watch'); return; }
    if (this.state === 'rest' && this.needs.irritation < 38 && this.elapsed - (this.lastActionAt.get('groom') ?? -Infinity) > 39) {
      this.enact('groom');
      return;
    }
    if (this.state === 'groom' && this.needs.mood > 65 && this.needs.irritation < 28 && this.elapsed - (this.lastActionAt.get('purr') ?? -Infinity) > 43) {
      this.enact('purr');
      return;
    }
    this.decide();
  }

  private decide() {
    if (this.weather === 'storm' && this.needs.irritation > 66 && this.elapsed - this.stormAt > 23) {
      this.stormAt = this.elapsed;
      this.cues.push('thunder');
      this.stop({ state: 'rage', anim: 'rage', duration: 2.7 });
      return;
    }
    const context = this.decisionContext;
    if (this.acceptProposal(context)) return;
    const intention = this.provider.decide(context);
    const interval = repetitionInterval(intention);
    const tooSoon = this.elapsed - (this.lastActionAt.get(intention) ?? -Infinity) < interval;
    this.enact(tooSoon && intention !== 'settle' && intention !== 'nap' ? (this.lastIntention === 'watch' ? 'wander' : 'watch') : intention);
  }

  private enact(intention: Intention, object?: WorldObject) {
    this.lastIntention = intention;
    this.lastActionAt.set(intention, this.elapsed);
    switch (intention) {
      case 'wander': {
        let point = { x: 500, y: 490 };
        for (let attempt = 0; attempt < 8; attempt++) {
          const candidate = { x: bounds.left + this.random() * 832, y: bounds.top + 10 + this.random() * 133 };
          if (clearPoint(candidate) && distance(candidate, this.position) > 88) { point = candidate; break; }
        }
        this.travel(point, { state: 'idle', anim: 'idle', duration: 3 + this.random() * 4 });
        return;
      }
      case 'watch':
        this.travel(objects.view.use, { state: 'watch', anim: 'idle_back', duration: 7, facing: 'back', object: 'view' });
        return;
      case 'nap':
        this.travel(objects.bed.use, { state: 'nap', anim: 'sleep', duration: 20 + this.random() * 14, facing: 'right', object: 'bed' });
        return;
      case 'rest':
        if (object === 'bed') this.travel(objects.bed.use, { state: 'rest', anim: 'lie_front', duration: 10, facing: 'front', object });
        else this.stop({ state: 'rest', anim: 'lie_front', duration: 8, facing: 'front' });
        return;
      case 'inspect': {
        const options = ['box', 'plant', 'toy'] as const;
        const target = object ?? (this.needs.curiosity > 57 && this.random() < .48 ? 'butterfly' :
          options[Math.floor(this.random() * options.length)]);
        this.travel(objects[target].use, { state: 'inspect', anim: 'stare', duration: 4.5, facing: 'right', object: target });
        return;
      }
      case 'eat':
        this.travel(objects.bowl.use, { state: 'eat', anim: 'eat', duration: 5.6, facing: 'right', object: 'bowl' });
        return;
      case 'hunt': {
        const prey = object ?? 'butterfly';
        this.travel(objects[prey].use, { state: 'hunt', anim: 'hunt', duration: 2.3, facing: 'right', object: prey }, true);
        return;
      }
      case 'zoom':
        this.travel({ x: this.position.x > 480 ? 130 : 757, y: 560 }, { state: 'surprise', anim: 'surprise', duration: 2.6 }, true);
        return;
      case 'hiss':
        this.cues.push('hiss');
        this.stop({ state: 'hiss', anim: 'hiss', duration: 2.1 });
        return;
      case 'purr':
        this.cues.push('purr');
        this.stop({ state: 'purr', anim: 'purr', duration: 6, facing: 'right' });
        return;
      case 'ignore':
        this.stop({ state: 'ignore', anim: 'ignore', duration: 4.3 });
        return;
      case 'groom':
        this.stop({ state: 'groom', anim: 'groom', duration: 7.5 });
        return;
      case 'roll':
        this.stop({ state: 'roll', anim: 'roll', duration: 2.4 });
        return;
      case 'settle':
        this.stop({ state: 'settle', anim: 'lie_front', duration: 8, facing: 'front' });
        return;
      case 'wake':
        this.stop({ state: 'wake', anim: 'stretch', duration: 2.8 });
    }
  }

  private travel(point: Point, arrival: Stop, run = false) {
    const waypoints = pathTo(this.position, point);
    if (distance(this.position, point) < 1) { this.stop(arrival); return; }
    if (!waypoints.length) { this.stop({ state: 'idle', anim: locAnimations[this.direction].idle, duration: 2 }); return; }
    this.finishMeal('interrupted');
    arrival = { ...arrival, duration: this.proposalDuration(arrival.state, arrival.duration) };
    this.walk = { waypoints, arrival, speed: 0, run };
    this.focus = arrival.object;
    this.changeState(arrival.state === 'idle' ? 'wander' : arrival.state);
    this.move(0);
  }

  private move(dt: number) {
    const walk = this.walk;
    if (!walk) return;
    const target = walk.waypoints[0];
    const dx = target.x - this.position.x;
    const dy = target.y - this.position.y;
    const length = Math.hypot(dx, dy);
    this.direction = directionFor(dx, dy);
    const runningSideways = walk.run && (this.direction === 'left' || this.direction === 'right');
    this.animation = runningSideways ? 'run' : locAnimations[this.direction].walk;
    const stridePerFrame = { walk: 12, walk_front: 8.7, walk_back: 9.1, run: 14.5 }[this.animation];
    const nominal = stridePerFrame * animations[this.animation][0] * perspective(this.position.y);
    const targetSpeed = walk.waypoints.length === 1 ? Math.min(nominal, Math.sqrt(2 * 325 * length)) : nominal;
    walk.speed = Math.min(targetSpeed, walk.speed + dt * 350);
    this.motionRate = strideRate(walk.speed / nominal);
    if (walk.speed * dt < length) {
      const ratio = walk.speed * dt / length;
      this.position = { x: this.position.x + dx * ratio, y: this.position.y + dy * ratio };
      return;
    }
    this.position = { ...target };
    walk.waypoints.shift();
    if (!walk.waypoints.length) this.stop(walk.arrival);
  }

  private changeState(next: State) {
    if (next !== this.state) {
      this.journal.add('state', { from: this.state, to: next });
      this.caption++;
    }
    this.state = next;
  }

  private proposalDuration(state: State, duration: number) {
    if (this.durationOverride === undefined || ['eat', 'hunt', 'hiss', 'roll', 'wake', 'rage', 'surprise'].includes(state)) return duration;
    return Math.max(state === 'nap' ? 14 : 3, Math.min(28, this.durationOverride));
  }

  private stop({ state, anim, duration, facing, object }: Stop) {
    if (state !== 'eat') this.finishMeal(this.remaining <= 0 ? 'complete' : 'interrupted');
    this.walk = undefined;
    this.motionRate = 1;
    this.remaining = this.proposalDuration(state, duration);
    this.actionAge = 0;
    this.direction = facing ?? this.direction;
    if (state === 'idle') anim = locAnimations[this.direction].idle;
    this.animation = anim;
    this.focus = object;
    this.revision++;
    this.changeState(state);
    if (state === 'eat' && !this.meal) {
      this.meal = true;
      this.journal.add('meal_start', { x: Math.round(this.position.x), y: Math.round(this.position.y) });
    }
  }

  private finishMeal(reason: 'complete' | 'interrupted') {
    if (!this.meal) return;
    this.meal = false;
    if (reason === 'complete') {
      this.adjust({ hunger: -39, mood: 10, irritation: -7 });
      this.food = false;
      this.foodAt = this.elapsed;
    }
    this.journal.add('meal_end', { reason });
  }
}
