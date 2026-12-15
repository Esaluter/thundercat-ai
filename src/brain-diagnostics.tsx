import { remote, backendEnabled, type Brain } from './brain';
import type { Language } from './text';
import type { World } from './world';

const labels = {
  ru: { title: 'Интеллект', mode: 'Режим', backend: 'Локальный backend', available: 'доступен', offline: 'недоступен',
    provider: 'Провайдер', prompt: 'Версия промпта', trigger: 'Триггер', decision: 'Решение', executed: 'Исполнено',
    rejected: 'Отклонение', latency: 'Задержка', session: 'За сессию', day: 'За сутки', tokens: 'Токены',
    remaining: 'Осталось', next: 'Следующий запрос', reason: 'Причина', on: 'Включить AI', off: 'Выключить AI',
    ask: 'Запросить решение', test: 'Проверить fallback', context: 'Контекст', validated: 'Проверенный ответ',
    errorTest: 'Записать тестовую ошибку', pending: 'В очереди', sent: 'Подтверждено', errors: 'Ошибки', dropped: 'Отброшено', lastSend: 'Последняя отправка',
    config: 'Последнее чтение Config', refresh: 'Обновить Config', ping: 'Проверить шлюз', flush: 'Отправить очередь',
    awaiting: 'Запрос выполняется', configured: 'Запустите через start.cmd для подключения backend' },
  en: { title: 'Intelligence', mode: 'Mode', backend: 'Local backend', available: 'available', offline: 'unavailable',
    provider: 'Provider', prompt: 'Prompt version', trigger: 'Trigger', decision: 'Decision', executed: 'Applied',
    rejected: 'Rejection', latency: 'Latency', session: 'This session', day: 'Today', tokens: 'Tokens',
    remaining: 'Remaining', next: 'Next request', reason: 'Reason', on: 'Enable AI', off: 'Disable AI',
    ask: 'Request decision', test: 'Test fallback', context: 'Context', validated: 'Validated reply',
    errorTest: 'Record test error', pending: 'Queued', sent: 'Acknowledged', errors: 'Errors', dropped: 'Dropped', lastSend: 'Last upload',
    config: 'Last Config read', refresh: 'Refresh Config', ping: 'Check gateway', flush: 'Flush queue',
    awaiting: 'Request in progress', configured: 'Run start.cmd to connect the backend' },
};

export function BrainDiagnostics({ brain, world, language }: { brain: Brain; world: World; language: Language }) {
  const t = labels[language];
  const ai = brain.status?.ai;
  const sheets = brain.status?.sheets;
  const last = brain.last;
  const display = (value: unknown) => typeof value === 'string' || typeof value === 'number' ? value : '—';
  return <section className="diag-brain" aria-label={t.title} data-ai-mode={brain.mode}>
    <strong>{t.title}</strong>
    <dl>
      <dt>{t.mode}</dt><dd>{brain.mode}</dd><dt>{t.backend}</dt><dd>{brain.connected ? t.available : t.offline}</dd>
      <dt>{t.provider}</dt><dd>{[ai?.provider, ai?.status, ai?.model].filter(Boolean).join(' · ') || '—'}</dd>
      <dt>{t.prompt}</dt><dd>{display(ai?.prompt_version)}</dd>
      <dt>{t.trigger}</dt><dd>{display(last.trigger)}</dd>
      <dt>{t.decision}</dt><dd>{display(last.decision?.action)} {typeof last.decision?.target === 'string' && '· ' + last.decision.target}</dd>
      <dt>{t.executed}</dt><dd data-ai-applied={world.lastApplied?.action}>{display(world.lastApplied?.action)}</dd>
      <dt>{t.rejected}</dt><dd>{display(last.rejection)}</dd>
      <dt>{t.reason}</dt><dd>{brain.reason || '—'}</dd>
      <dt>{t.latency}</dt><dd>{last.elapsed !== undefined ? last.elapsed + ' ms' : '—'}</dd>
      <dt>{t.session} / {t.day}</dt><dd>{display(ai?.session)} / {display(ai?.daily)}</dd>
      <dt>{t.tokens}</dt><dd>{last.tokens && Object.keys(last.tokens).length ?
        [last.tokens.input_tokens, last.tokens.output_tokens, last.tokens.total_tokens].map(display).join(' / ') : '—'}</dd>
      <dt>{t.remaining}</dt><dd>{display(ai?.remaining)}</dd>
      <dt>{t.next}</dt><dd>{ai ? brain.nextRequestSeconds + ' s' : '—'}</dd>
    </dl>
    {!backendEnabled && <p>{t.configured}</p>}
    {brain.pending && <p role="status">{t.awaiting}</p>}
    <div className="diag-line">
      <button type="button" disabled={!backendEnabled} onClick={() => brain.toggle(!brain.enabled)}>{brain.enabled ? t.off : t.on}</button>
      <button type="button" disabled={!brain.connected || !brain.enabled || !!brain.pending} onClick={() => void brain.request('diagnostic')}>{t.ask}</button>
      <button type="button" disabled={!backendEnabled} onClick={() => brain.testFallback()}>{t.test}</button>
    </div>
    <details><summary>{t.context}</summary><pre>{last.context ? JSON.stringify(last.context, null, 2) : '—'}</pre></details>
    <details><summary>{t.validated}</summary><pre>{last.decision ? JSON.stringify(last.decision, null, 2) : '—'}</pre></details>
    <strong>Google Sheets</strong>
    <dl>
      <dt>Google Apps Script</dt><dd>{display(sheets?.status)}</dd>
      <dt>{t.pending} / {t.sent}</dt><dd>{display(sheets?.pending)} / {display(sheets?.sent)}</dd>
      <dt>{t.errors} / {t.dropped}</dt><dd>{display(sheets?.errors)} / {display(sheets?.dropped)}</dd>
      <dt>{t.lastSend}</dt><dd>{display(sheets?.last_send)}</dd>
      <dt>{t.config}</dt><dd>{display(brain.status?.config_at)}</dd>
      {brain.status?.config_error && <><dt>{t.errors}</dt><dd>{brain.status.config_error}</dd></>}
      {!!brain.status?.config_warnings?.length && <><dt>Config</dt><dd>{brain.status.config_warnings.join(', ')}</dd></>}
    </dl>
    <div className="diag-line">
      <button type="button" disabled={remote || !brain.connected} onClick={() => brain.control('ping')}>{t.ping}</button>
      <button type="button" disabled={remote || !brain.connected} onClick={() => brain.control('config')}>{t.refresh}</button>
      <button type="button" disabled={remote || !brain.connected} onClick={() => brain.control('flush')}>{t.flush}</button>
      <button type="button" disabled={!brain.connected || !brain.settings.analytics_debug_enabled}
        onClick={() => world.journal.add('error', { code: 'diagnostic_test', decision_source: 'debug' })}>{t.errorTest}</button>
    </div>
  </section>;
}

