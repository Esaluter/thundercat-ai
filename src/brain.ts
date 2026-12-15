import { intentions, type Intention } from './behavior';
import { actions, objects, type WorldObject } from './catalog';
import { Gramapuma, guardConfig } from './gramapuma';
import type { JournalEvent } from './journal';
import { guardLines, type Language } from './text';
import type { World } from './world';

declare const __API_ORIGIN__: string;
export const remote = typeof __API_ORIGIN__ !== "undefined" && !!__API_ORIGIN__;
declare const __THUNDERCAT_BACKEND__: boolean;
export const backendEnabled = typeof __THUNDERCAT_BACKEND__ !== 'undefined' && __THUNDERCAT_BACKEND__;
type Trigger = 'session_start' | 'autonomous' | 'user_interaction' | 'diagnostic';
type Liveness = 'Scripted' | 'Hybrid AI' | 'Fallback';
type Json = Record<string, unknown>;
type Facts = { provider: 'gigachat' | 'mock'; available: boolean; status: string; model: string; prompt_version: string;
  daily: number; session: number; remaining: number; next_seconds: number; retry_seconds: number };
type Sheets = { status: string; pending: number; sent: number; errors: number; dropped: number; last_send: string | null };
type Settings = {
  ai_enabled: boolean; ai_autonomous_enabled: boolean; ai_reactions_enabled: boolean;
  ai_min_interval_seconds: number; ai_autonomous_interval_min: number; ai_autonomous_interval_max: number;
  ai_timeout_seconds: number; ai_fallback_enabled: boolean; analytics_enabled: boolean;
  analytics_flush_interval_seconds: number; analytics_batch_size: number; analytics_heartbeat_seconds: number;
  analytics_debug_enabled: boolean; gramapuma_enabled: boolean; gramapuma_initial_delay_seconds: number;
  gramapuma_check_interval_seconds: number; gramapuma_probability: number; gramapuma_cooldown_seconds: number;
  gramapuma_voice_enabled: boolean;
};
const defaults: Settings = {
  ai_enabled: true, ai_autonomous_enabled: true, ai_reactions_enabled: true, ai_min_interval_seconds: 30,
  ai_autonomous_interval_min: 60, ai_autonomous_interval_max: 120, ai_timeout_seconds: 10, ai_fallback_enabled: true,
  analytics_enabled: true, analytics_flush_interval_seconds: 30, analytics_batch_size: 50,
  analytics_heartbeat_seconds: 60, analytics_debug_enabled: true, gramapuma_enabled: true,
  gramapuma_initial_delay_seconds: guardConfig.firstCheck, gramapuma_check_interval_seconds: guardConfig.checkInterval,
  gramapuma_probability: guardConfig.probability, gramapuma_cooldown_seconds: guardConfig.randomCooldown,
  gramapuma_voice_enabled: true,
};
type AnalyticsEvent = JournalEvent & { cat_state: string; weather: string; state: World['needs'] };
type Visit = { visit_id: string; started_at: string; ended_at?: string; duration_seconds: number;
  trigger_type: string; phrase?: string; language: Language; cat_state_before: string;
  cat_reaction?: string; irritation_before: number; irritation_after: number; storm_triggered: boolean; status: string };

const problemEvents = new Set(['reset', 'weather', 'guard_start', 'cat_startled']);
const privateContextStates = new Set(['nap', 'eat', 'rage', 'scared', 'manual']);
const abortReason = (controller: AbortController) => (
  controller.signal.reason instanceof Error && controller.signal.reason.name === 'TimeoutError' ? 'timeout' : 'stale'
);

export class Brain {
  settings = { ...defaults };
  mode: Liveness = backendEnabled ? 'Fallback' : 'Scripted';
  reason = backendEnabled ? 'backend_unavailable' : '';
  status?: { ai: Facts; sheets: Sheets; config_at?: string; config_error?: string; config_warnings?: string[] };
  last: { trigger?: Trigger; elapsed?: number; tokens?: Json; context?: Json; decision?: Json; request?: string;
    rejection?: string } = {};
  pending?: AbortController;
  connected = false;
  enabled = true;
  private counts = { interactions_count: 0, ai_requests_count: 0, storm_count: 0, gramapuma_count: 0 };
  private visit?: Visit;
  private visits = new Map<string, Visit>();
  private buffer: AnalyticsEvent[] = [];
  private recentlyVisited = -Infinity;
  private generation = 0;
  private timer?: number;
  private firstDecision = true;
  private nextAllowed = 0;
  private nextAuto = -1;
  private nextPoll = 0;
  private nextFlush = 0;
  private heartbeatAt = 0;
  private syncPending = false;
  private flushPending = false;
  private userTrigger = false;
  private disposed = true;
  private ready = false;
  private didFallback = false;
  private unsubscribe?: () => void;

  constructor(private readonly world: World, private readonly guard: Gramapuma,
              private readonly language: () => Language, private readonly render: () => void) {}

  start() {
    if (!backendEnabled) return;
    this.disposed = false;
    for (const event of this.world.journal.list()) this.observe(event);
    this.unsubscribe = this.world.journal.subscribe(event => this.observe(event));
    this.timer = window.setInterval(() => this.tick(), 1000);
    this.tick();
  }

  worldCaption(index: 0 | 1) { return this.world.aiCaption(index); }

  get nextRequestSeconds() { return Math.max(0, Math.ceil((this.nextAllowed - Date.now()) / 1000)); }

  sceneReady() {
    this.ready = true;
    if (backendEnabled) this.tick();
  }

  close() {
    this.disposed = true;
    this.pending?.abort();
    this.unsubscribe?.();
    if (this.timer !== undefined) window.clearInterval(this.timer);
  }

  hidden() {
    this.invalidate('hidden');
    this.pending?.abort();
    if (this.connected) void this.flush(false, true);
  }

  toggle(enabled: boolean) {
    this.enabled = enabled;
    if (!enabled) {
      this.invalidate('disabled');
      this.mode = 'Scripted';
      this.reason = '';
    } else {
      this.firstDecision = true;
      this.didFallback = false;
      void this.refreshStatus();
    }
    this.render();
  }

  testFallback() {
    this.invalidate('diagnostic');
    this.nextAllowed = Math.max(this.nextAllowed, Date.now() + 30000);
    this.fallback('diagnostic_test');
  }

  control(action: 'config' | 'ping' | 'flush') {
    if (!backendEnabled || !this.connected) return;
    const prepare = action === 'flush' ? this.flush() : Promise.resolve();
    void prepare.then(() => this.api('/api/control/' + action, {})).then(() => { this.nextPoll = 0; }).catch(() => {
      this.connected = false;
      this.fallback('backend_unavailable');
    });
  }

  invalidate(reason: string) {
    this.generation++;
    this.world.rejectProposal(reason);
  }

  pageEnd() {
    if (this.connected) void this.flush(true, true);
  }

  async request(trigger: Trigger) {
    const now = Date.now();
    if (!backendEnabled || !this.ready || this.disposed || !this.enabled || !this.connected ||
        !this.settings.ai_enabled || !this.status?.ai.available || !this.world.canRequestDecision ||
        this.guard.phase !== 'inactive' || document.hidden || this.pending || now < this.nextAllowed) return;
    const available = this.world.availableIntentions();
    if (!available.length || (this.didFallback && !this.settings.ai_fallback_enabled && !this.firstDecision && trigger !== 'diagnostic')) return;
    this.firstDecision = false;
    this.nextAllowed = now + this.settings.ai_min_interval_seconds * 1000;
    this.planNext(now);
    const startGeneration = this.generation;
    const controller = new AbortController();
    this.pending = controller;
    const timeout = window.setTimeout(() => controller.abort(new DOMException('decision', 'TimeoutError')),
      (this.settings.ai_timeout_seconds + .75) * 1000);
    this.last = { trigger };
    const facts = this.world.journal.list();
    const context = {
      session_id: this.world.journal.session, trigger, language: this.language(), state: this.world.needs,
      current_action: this.world.state, weather: this.world.weather, food: this.world.food,
      recent_interactions: facts.filter(e => e.kind === 'interaction' && actions.includes(e.data.action as typeof actions[number]))
        .slice(-6).map(e => e.data.action),
      recent_actions: facts.filter(e => e.kind === 'state').slice(-6).map(e => e.data.to),
      available_actions: available, guard_recent: this.world.elapsed - this.recentlyVisited < 90,
    };
    this.world.journal.add('ai_requested', { source: trigger, decision_source: trigger === 'diagnostic' ? 'debug' : this.status.ai.provider });
    this.render();
    try {
      const reply = await this.api('/api/decision', context, controller.signal) as {
        ok: boolean; error?: string; request_id?: string; elapsed_ms?: number; context?: Json; decision?: Json;
        tokens?: Json; stats?: Facts; provider?: Facts['provider'];
      };
      if (this.disposed) return;
      this.nextPoll = 0;
      this.last = { trigger, elapsed: reply.elapsed_ms, tokens: reply.tokens, context: reply.context,
        decision: reply.decision, request: reply.request_id };
      if (this.status && reply.stats) {
        this.status.ai = { ...reply.stats, status: reply.ok ? 'available' : reply.error ?? reply.stats.status };
        this.counts.ai_requests_count = reply.stats.session;
      }
      if (!reply.ok || !reply.decision || !reply.request_id) {
        this.fallback(reply.error ?? 'invalid_reply');
        return;
      }
      const decision = reply.decision;
      const stale = startGeneration !== this.generation || this.guard.phase !== 'inactive' || document.hidden ||
        !this.enabled || privateContextStates.has(this.world.state) || context.weather !== this.world.weather;
      if (stale || !available.includes(decision.action as Intention) || !answerShape(decision)) {
        this.last.rejection = stale ? 'stale' : 'incompatible';
        this.world.journal.add('ai_rejected', { request_id: reply.request_id, reason: this.last.rejection, decision_source: 'fallback' });
        this.fallback(this.last.rejection);
        return;
      }
      this.mode = 'Hybrid AI';
      this.reason = '';
      if (this.didFallback) {
        this.world.journal.add('ai_recovered', { request_id: reply.request_id,
          decision_source: reply.provider === 'mock' ? 'mock' : 'gigachat' });
        this.didFallback = false;
      }
      this.world.offerProposal({ requestId: reply.request_id, action: decision.action as Intention,
        target: decision.target as WorldObject | null, duration: decision.duration_seconds as number,
        captions: [decision.caption_ru as string, decision.caption_en as string],
        provider: reply.provider === 'mock' ? 'mock' : 'gigachat', validUntil: Date.now() + 24000 });
    } catch {
      if (!this.disposed) this.fallback(controller.signal.aborted ? abortReason(controller) : 'backend_unavailable');
    } finally {
      window.clearTimeout(timeout);
      if (this.pending === controller) this.pending = undefined;
      if (!this.disposed) this.render();
    }
  }

  private tick() {
    if (this.disposed || document.hidden) return;
    const now = Date.now();
    if (now >= this.nextPoll) void this.refreshStatus();
    if (this.connected && this.ready && now >= this.nextAllowed && this.guard.phase === 'inactive') {
      if (this.firstDecision && this.world.canRequestDecision) void this.request('session_start');
      else if (this.userTrigger && this.settings.ai_reactions_enabled) void this.request('user_interaction');
      else if (this.settings.ai_autonomous_enabled && this.nextAuto > 0 && now >= this.nextAuto) void this.request('autonomous');
    }
    this.userTrigger = false;
    if (this.connected && now >= this.nextFlush &&
        (this.buffer.length || this.visits.size || now >= this.heartbeatAt)) void this.flush();
  }

  private planNext(now: number) {
    const { ai_autonomous_interval_min: low, ai_autonomous_interval_max: high } = this.settings;
    this.nextAuto = now + (low + Math.random() * Math.max(0, high - low)) * 1000;
  }

  private async refreshStatus() {
    if (this.syncPending || this.disposed) return;
    this.syncPending = true;
    this.nextPoll = Date.now() + 15000;
    try {
      const data = await this.api('/api/status?sid=' + this.world.journal.session) as typeof this.status &
        { backend: boolean; config: Settings };
      if (this.disposed) return;
      if (!data.backend || !data.ai || !data.config) throw new Error('unavailable');
      this.connected = true;
      this.status = data;
      this.counts.ai_requests_count = data.ai.session;
      this.nextAllowed = Math.max(this.nextAllowed, Date.now() + Math.max(data.ai.next_seconds, data.ai.retry_seconds) * 1000);
      const old = this.settings;
      this.settings = { ...defaults, ...data.config };
      if (old.ai_enabled && !this.settings.ai_enabled) {
        this.invalidate('disabled');
        this.pending?.abort();
      }
      if (!this.settings.analytics_enabled) {
        this.buffer = [];
        this.visits.clear();
      }
      this.guard.configure({ enabled: this.settings.gramapuma_enabled, firstCheck: this.settings.gramapuma_initial_delay_seconds,
        checkInterval: this.settings.gramapuma_check_interval_seconds, probability: this.settings.gramapuma_probability,
        randomCooldown: this.settings.gramapuma_cooldown_seconds });
      if (!this.enabled) this.mode = 'Scripted';
      else if (!this.settings.ai_enabled || !data.ai.available) this.fallback(this.settings.ai_enabled ? data.ai.status : 'ai_disabled');
      else if (!data.ai.remaining) this.fallback('request_limit');
      else if (this.firstDecision && this.ready && !document.hidden) void this.request('session_start');
      if (this.nextAuto < 0) this.planNext(Date.now());
    } catch {
      if (this.disposed) return;
      this.connected = false;
      if (this.enabled) this.fallback('backend_unavailable');
    } finally {
      this.syncPending = false;
      if (!this.disposed) this.render();
    }
  }

  private fallback(reason: string) {
    if (!this.enabled) return;
    const changed = this.reason !== reason || !this.didFallback;
    this.mode = 'Fallback';
    this.reason = reason;
    this.didFallback = true;
    if (changed) this.world.journal.add('ai_fallback', { reason, request_id: this.last.request ?? '', decision_source: 'fallback' });
    this.render();
  }

  private observe(event: JournalEvent) {
    const details = event.data;
    if (event.kind === 'interaction') {
      this.counts.interactions_count++;
      this.userTrigger = typeof details.action === 'string';
      this.invalidate('new_interaction');
    } else if (problemEvents.has(event.kind) || (event.kind === 'diagnostic' && details.action !== 'guard_trigger')) {
      this.invalidate(event.kind);
    }
    if (event.kind === 'ai_rejected') {
      this.last.rejection = String(details.reason);
      this.fallback(this.last.rejection);
    }
    if (event.kind === 'storm_start') {
      this.counts.storm_count++;
      if (this.visit) this.visit.storm_triggered = true;
    }
    if (event.kind === 'guard_start') {
      this.counts.gramapuma_count++;
      this.recentlyVisited = this.world.elapsed;
      this.visit = { visit_id: crypto.randomUUID(), started_at: event.at,
        duration_seconds: 0, trigger_type: details.source === 'diagnostic' ? 'debug' : String(details.source),
        language: this.language(), cat_state_before: this.world.state, irritation_before: Math.round(this.world.needs.irritation),
        irritation_after: Math.round(this.world.needs.irritation), storm_triggered: false, status: 'active' };
      this.trackVisit(this.visit);
    }
    if (this.visit && (event.kind === 'guard_line' || event.kind === 'cat_startled' || event.kind === 'guard_end')) {
      if (event.kind === 'guard_line') {
        this.visit.language = this.language();
        this.visit.phrase = guardLines[Number(details.line)]?.[this.visit.language === 'ru' ? 0 : 1];
      }
      if (event.kind === 'cat_startled') this.visit.cat_reaction = 'scared';
      if (event.kind === 'guard_end') {
        this.visit.ended_at = event.at;
        this.visit.duration_seconds = Math.max(0, Math.round((Date.parse(event.at) - Date.parse(this.visit.started_at)) / 1000));
        this.visit.status = details.reason === 'complete' ? 'complete' : 'cancelled';
        this.visit.irritation_after = Math.round(this.world.needs.irritation);
      }
      this.trackVisit(this.visit);
      if (event.kind === 'guard_end') this.visit = undefined;
    }
    if (!this.settings.analytics_enabled) return;
    const exported = event.kind === 'diagnostic' ? { ...details, decision_source: 'debug' } :
      event.kind === 'ai_applied' ? { ...details, caption: this.world.aiCaption(this.language() === 'ru' ? 0 : 1) ?? '' } : details;
    this.buffer.push({ ...event, data: exported,
      cat_state: event.kind === 'state' ? String(details.to) : this.world.state, weather: this.world.weather, state: { ...this.world.needs } });
    if (this.buffer.length > 240) this.buffer.shift();
  }

  private trackVisit(visit: Visit) {
    if (!this.settings.analytics_enabled) return;
    this.visits.set(visit.visit_id, { ...visit });
    if (this.visits.size > 20) {
      const oldest = this.visits.keys().next().value;
      if (oldest) this.visits.delete(oldest);
    }
  }

  private async flush(ended = false, keepalive = false) {
    if (!this.settings.analytics_enabled || (!ended && !keepalive && this.flushPending)) return;
    const now = Date.now();
    this.nextFlush = now + this.settings.analytics_flush_interval_seconds * 1000;
    const events = this.buffer.slice(0, Math.min(50, this.settings.analytics_batch_size));
    const visits = [...this.visits.values()].slice(0, 20);
    const stamp = new Date(now).toISOString();
    const payload = { session_id: this.world.journal.session, events, visits, session: {
      started_at: new Date(this.world.journal.startedAt).toISOString(), last_activity_at: stamp, ended_at: ended ? stamp : '',
      duration_seconds: Math.round((now - this.world.journal.startedAt) / 1000), language: this.language(),
      device_type: matchMedia('(pointer: coarse)').matches ? 'mobile' : 'desktop', viewport_width: innerWidth,
      viewport_height: innerHeight, ...this.counts,
    } };
    this.flushPending = true;
    try {
      const result = await this.api('/api/telemetry', payload, undefined, keepalive) as { ok?: boolean };
      if (!result.ok) return;
      this.heartbeatAt = now + this.settings.analytics_heartbeat_seconds * 1000;
      const acknowledged = new Set(events.map(event => event.id));
      this.buffer = this.buffer.filter(event => !acknowledged.has(event.id));
      for (const visit of visits) if (this.visits.get(visit.visit_id) === visit) this.visits.delete(visit.visit_id);
    } catch {
      this.nextFlush = Date.now() + 30000;
    } finally { this.flushPending = false; }
  }

  private async api(path: string, body?: object, signal?: AbortSignal, keepalive = false) {
    const response = await fetch(__API_ORIGIN__ + path, {
      credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error',
      method: body ? 'POST' : 'GET', ...(body ? { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } } : {}),
      signal: signal ?? AbortSignal.timeout(4200), keepalive, cache: 'no-store',
    });
    if (!response.ok) throw new Error('backend_http');
    return await response.json();
  }
}

function answerShape(value: Json) {
  return (intentions.includes(value.action as Intention) && (value.target === null ||
    (typeof value.target === 'string' && Object.hasOwn(objects, value.target))) &&
    Number.isInteger(value.duration_seconds) && Number(value.duration_seconds) >= 3 && Number(value.duration_seconds) <= 28 &&
    [value.caption_ru, value.caption_en].every(c => typeof c === 'string' && c.length > 0 && c.length <= 120 && !/[<>]/.test(c)));
}

