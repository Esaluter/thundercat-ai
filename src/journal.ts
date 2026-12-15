export type EventKind = 'session_start' | 'session_duration' | 'interaction' | 'reaction' |
  'state' | 'weather' | 'storm_start' | 'storm_end' | 'meal_start' | 'meal_end' |
  'guard_start' | 'guard_line' | 'guard_end' | 'cat_startled' | 'diagnostic' | 'error' | 'reset' |
  'ai_requested' | 'ai_applied' | 'ai_rejected' | 'ai_fallback' | 'ai_recovered';
type Fields = Record<string, string | number | boolean>;
export type JournalEvent = Readonly<{ id: string; at: string; session: string; kind: EventKind; data: Fields }>;

export interface EventSink {
  append(event: JournalEvent): void;
}

export class Journal {
  private records: JournalEvent[] = [];
  readonly startedAt = Date.now();
  readonly session = globalThis.crypto.randomUUID();
  private readonly listeners = new Set<(event: JournalEvent) => void>();

  constructor(private readonly sink?: EventSink, private readonly limit = 140) {
    this.add('session_start');
  }

  add(kind: EventKind, data: Fields = {}) {
    const event = { id: globalThis.crypto.randomUUID(), at: new Date().toISOString(), session: this.session, kind, data };
    this.records.push(event);
    if (this.records.length > this.limit) this.records.splice(0, this.records.length - this.limit);
    try { this.sink?.append(event); } catch { /* The local log remains available. */ }
    for (const listener of this.listeners) {
      try { listener(event); } catch { /* A telemetry subscriber must never interrupt the world. */ }
    }
  }

  subscribe(listener: (event: JournalEvent) => void) {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  duration() {
    this.add('session_duration', { seconds: Math.round((Date.now() - this.startedAt) / 1000) });
  }

  list() { return [...this.records]; }

  download() {
    this.duration();
    const url = URL.createObjectURL(new Blob([JSON.stringify(this.list(), null, 2)], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'thundercat-events.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }
}
