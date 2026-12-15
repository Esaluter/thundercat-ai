import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { actions, animations, directions, height, objects, weatherModes, width,
  type Animation, type VisitorAction, type Weather, type WorldObject,
} from './catalog';
import { Icon } from './icons';
import { World } from './world';
import { Soundscape } from './audio';
import { Brain, remote } from './brain';
import { BrainDiagnostics } from './brain-diagnostics';
import { Gramapuma, guardAnimations, type GuardAnimation, type GuardSource } from './gramapuma';
import { readPreferences, savePreference } from './preferences';
import { asset } from './catalog';
import { actionNames, copy, guardLines, objectNames, reactionNames, statusLine, weatherNames, type Language } from './text';
import type { SceneStats } from './scene';

function storage() {
  try { return globalThis.localStorage; } catch { return undefined; }
}

export function App() {
  const [initial] = useState(() => readPreferences(storage(), matchMedia('(prefers-reduced-motion: reduce)').matches));
  const [world] = useState(() => new World());
  const [guard] = useState(() => new Gramapuma(world.journal));
  const [audio] = useState(() => { const soundscape = new Soundscape(); soundscape.enabled = initial.sound; return soundscape; });
  const [language, setLanguage] = useState<Language>(initial.lang);
  const [intense, setIntense] = useState(initial.intense);
  const [diag, setDiag] = useState(() => new URLSearchParams(location.search).has('debug'));
  const [showBounds, setShowBounds] = useState(false);
  const [sound, setSound] = useState(initial.sound);
  const [full, setFull] = useState(false);
  const [status, setStatus] = useState<'loading' | 'error' | 'ready'>('loading');
  const [stats, setStats] = useState<SceneStats>({ fps: 0, objects: 0, particles: 0 });
  const [, setRevision] = useState(0);
  const refresh = () => setRevision(n => n + 1);
  const mount = useRef<HTMLDivElement>(null);
  const shell = useRef<HTMLElement>(null);
  const preferences = useRef({ intense, showBounds, diag, language });
  const [brain] = useState(() => new Brain(world, guard, () => preferences.current.language, refresh));
  preferences.current = { intense, showBounds, diag, language };

  const t = copy[language];
  const index = language === 'ru' ? 0 : 1;
  const sceneReady = status === 'ready';
  const canFull = Boolean(document.fullscreenEnabled && document.documentElement.requestFullscreen);
  const lastReaction = world.journal.list().reverse().find(e => e.kind === 'reaction');
  const reaction = lastReaction && world.cooldown > 0 ? String(lastReaction.data.reaction) : '';
  const startled = index === 0 ? 'Караул принят близко к сердцу' : 'The guard made quite an impression';
  const message = world.sparks > 0 ? startled : brain.worldCaption(index) ?? reactionNames[reaction]?.[index] ?? statusLine(
    world.moving && ['nap', 'watch', 'eat', 'rest'].includes(world.state) ? 'wander' : world.state, world.caption, index);
  const guardName = index === 0 ? 'Грамапума' : 'Gramapuma';
  const guardCall = index === 0 ? 'Вызвать Грамапуму' : 'Call Gramapuma';
  const guardStop = index === 0 ? 'Завершить событие' : 'End event';
  const weather = weatherNames[world.weather][index];

  useEffect(() => {
    const element = mount.current;
    if (!element) return;
    let disposed = false;
    let ready = false;
    brain.start();
    let game: { destroy: (removeCanvas: boolean) => void } | undefined;
    let last = '';
    void import('./scene').then(({ startScene }) => {
      if (disposed) return;
      game = startScene(element, {
        world, guard, audio, intense: () => preferences.current.intense,
        showBounds: () => preferences.current.diag && preferences.current.showBounds,
        ready: errors => {
          ready = errors.length === 0;
          setStatus(ready ? 'ready' : 'error');
          if (ready) brain.sceneReady();
        },
        visitCat: () => { if (world.interact('pet')) refresh(); },
        onGuardLine: line => {
          const lang = preferences.current.language;
          if (brain.settings.gramapuma_voice_enabled) audio.speakGuard(guardLines[line][lang === 'ru' ? 0 : 1], lang);
          else audio.play('guard');
          refresh();
        },
        tick: current => {
          const stamp = JSON.stringify([world.state, world.weather, world.locked, world.moving, guard.phase]);
          if (stamp !== last || preferences.current.diag) {
            last = stamp;
            setStats(current);
            refresh();
          }
        },
      });
    }).catch(() => {
      if (!disposed) {
        world.journal.add('error', { code: 'scene_start' });
        setStatus('error');
      }
    });
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'F2') {
        event.preventDefault();
        setDiag(value => !value);
      } else if (event.ctrlKey && event.shiftKey && !event.altKey && event.code === 'KeyG' && !event.repeat && ready && !document.hidden) {
        event.preventDefault();
        if (guard.trigger('secret')) refresh();
      }
    };
    const onFull = () => setFull(Boolean(document.fullscreenElement));
    const onVisibility = () => {
      if (document.hidden) {
        world.journal.duration();
        brain.hidden();
      }
      audio.sync();
    };
    const onPageHide = (event: PageTransitionEvent) => {
      world.journal.duration();
      if (!event.persisted) brain.pageEnd();
    };
    const onError = () => world.journal.add('error', { code: 'runtime' });
    const unlock = () => { void audio.unlock(); };
    addEventListener('pointerdown', unlock);
    addEventListener('keydown', unlock);
    addEventListener('keydown', onKey);
    addEventListener('pagehide', onPageHide);
    addEventListener('error', onError);
    addEventListener('unhandledrejection', onError);
    document.addEventListener('visibilitychange', onVisibility);
    document.addEventListener('fullscreenchange', onFull);
    return () => {
      disposed = true;
      brain.close();
      game?.destroy(true);
      audio.dispose();
      removeEventListener('pointerdown', unlock);
      removeEventListener('keydown', unlock);
      removeEventListener('keydown', onKey);
      removeEventListener('pagehide', onPageHide);
      removeEventListener('error', onError);
      removeEventListener('unhandledrejection', onError);
      document.removeEventListener('visibilitychange', onVisibility);
      document.removeEventListener('fullscreenchange', onFull);
    };
  }, [world, guard, audio, brain]);

  useEffect(() => {
    document.documentElement.lang = language;
    document.title = t.title + ' AI — ' + t.location;
    savePreference(storage(), 'lang', language);
  }, [language, t]);

  async function fullscreen() {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await shell.current?.requestFullscreen();
    } catch {
      world.journal.add('error', { code: 'fullscreen_unavailable' });
    }
  }

  function doAction(action: VisitorAction) { if (world.interact(action)) refresh(); }
  function visit(id: WorldObject) { if (world.visit(id)) refresh(); }
  function triggerGuard(source: GuardSource) {
    if (sceneReady && !document.hidden && guard.trigger(source)) refresh();
  }
  function stopGuard() {
    world.settleAfterGuard();
    guard.stop();
    audio.cancelSpeech();
    refresh();
  }
  function toggleSound() {
    const next = !audio.enabled;
    audio.setEnabled(next);
    setSound(next);
    savePreference(storage(), 'sound', next ? 'yes' : 'no');
    void audio.unlock();
  }

  return <main className="shell" ref={shell}>
    <header className="topbar">
      <div className="brand"><img className="brand-mark" src={asset('icon-64.png')} alt="" width="40" height="40" />
        <div><div className="brand-name">{t.title} <b>AI</b></div><h1>{t.location}</h1></div>
      </div>
      <div className="utilities">
        <button className="language" aria-label="Русский / English" onClick={() => setLanguage(language === 'ru' ? 'en' : 'ru')}>
          <span className={index === 0 ? 'selected' : ''}>RU</span><span className="lang-line" /><span className={index === 1 ? 'selected' : ''}>EN</span>
        </button>
        <button className="icon-button" aria-label={t.sound} title={t.sound} aria-pressed={sound}
          onClick={toggleSound}><Icon name={sound ? 'sound' : 'muted'} size={18} /></button>
        {canFull && <button className="icon-button" aria-label={full ? t.exit : t.full} title={full ? t.exit : t.full}
          onClick={() => void fullscreen()}><Icon name={full ? 'exit' : 'full'} size={17} /></button>}
        <details className="settings">
          <summary className="icon-button" aria-label={t.settings} title={t.settings}><Icon name="settings" size={18} /></summary>
          <div className="popover"><label><input type="checkbox" checked={intense} onChange={e => {
            setIntense(e.target.checked);
            savePreference(storage(), 'intense', e.target.checked ? 'yes' : 'no');
          }} /> {t.effects}</label>
          {remote && <details className="about"><summary>{index === 0 ? 'Данные и ИИ' : 'Data and AI'}</summary>
            <p>{index === 0 ? 'Для анализа поведения в Google Sheets сохраняются случайный ID сеанса, язык, размер экрана, игровые события, решения и ошибки. GigaChat получает только игровой контекст без ID.' :
              'Google Sheets stores a random session ID, language, viewport, game events, decisions and errors for behavior analysis. GigaChat only receives game context without the ID.'}</p></details>}
          <details className="about"><summary><Icon name="info" size={15} /> {t.about}</summary><p>{t.aboutText}</p></details></div>
        </details>
      </div>
    </header>

    <section className="viewport" aria-label={t.scene}>
      <div className={'weather weather-' + world.weather} aria-label={t.weather + ' · ' + weather}>
        <Icon name={world.weather} size={17} /><span>{weather}</span>
      </div>
      <div className="canvas-holder" ref={mount} />
      {!sceneReady && <div className="load" role={status === 'error' ? 'alert' : 'status'}>{status === 'error' ? t.error : t.loading}</div>}
      {sceneReady && <>
        <div className="scene-objects">
          {(Object.keys(objects) as WorldObject[]).map(id => {
            const object = objects[id];
            return <button key={id} className={'object-hit object-' + id} title={objectNames[id][index]}
              aria-label={objectNames[id][index]} aria-disabled={world.locked} onClick={() => visit(id)}
              style={{ '--x': object.x / width * 100 + '%', '--y': object.y / height * 100 + '%',
                '--w': Math.max(54, object.w) / width * 100 + '%' } as CSSProperties} />;
          })}
        </div>
        <div className="status" role="status"><span className="status-dot" />{message}</div>
        {guard.line !== undefined && <div className="guard-line" role="status">{guardLines[guard.line][index]}</div>}
      </>}
    </section>

    <section className="actions" aria-label={t.actions}>
      <div className="action-buttons">
        {actions.map(action => <button key={action} className={'action action-' + action}
          disabled={!sceneReady} aria-disabled={world.locked} onClick={() => doAction(action)}
          data-action={action}>
          <Icon name={action === 'tease' ? 'bolt' : action} size={20} /><span>{actionNames[action][index]}</span>
        </button>)}
      </div>
    </section>

    {diag && <aside className="diagnostics" aria-label={t.developer}>
      <div className="diag-heading"><strong>{t.developer}</strong><button className="icon-button" title={t.close}
        aria-label={t.close} onClick={() => setDiag(false)}><Icon name="close" size={17} /></button></div>
      <p className="diag-status" data-animation={world.animation} data-direction={world.direction}
        data-weather={world.weather} data-moving={world.moving} data-x={Math.round(world.position.x)} data-y={Math.round(world.position.y)}>
        {world.state} · {world.animation}<br />{world.direction} · {Math.round(world.position.x)}, {Math.round(world.position.y)} · {stats.fps} FPS · {Math.round(world.elapsed)} s
      </p>
      <div className="diag-line">
        <label>{t.anim} <select value={world.manual ? world.animation : ''} onChange={e => {
          if (e.target.value) world.forceAnimation(e.target.value as Animation); else world.resume();
          refresh();
        }}><option value="">{t.auto}</option>{Object.keys(animations).map(a => <option key={a}>{a}</option>)}</select></label>
        <label>{t.weather} <select value={world.weatherOverride ?? ''} onChange={e => { world.forceWeather(e.target.value as Weather || undefined); refresh(); }}>
          <option value="">{t.auto}</option>{weatherModes.map(mode => <option key={mode} value={mode}>{weatherNames[mode][index]}</option>)}
        </select></label>
      </div>
      <div className="diag-line" aria-label={t.direction}>
        {directions.map((dir, i) => <button key={dir} data-direction-test={dir} title={dir} aria-label={dir}
          onClick={() => { world.testDirection(dir); refresh(); }}>{['←', '→', '↓', '↑'][i]}</button>)}
        <button onClick={() => { world.resume(); refresh(); }}>{t.resume}</button>
      </div>
      <label className="diag-bounds"><input type="checkbox" checked={showBounds} onChange={e => setShowBounds(e.target.checked)} /> {t.paths}</label>
      <div className="needs">
        {(Object.keys(world.needs) as (keyof World['needs'])[]).map((name, i) => <div key={name}>
          {name === 'mood' || name === 'irritation' ? <label>
            <span>{t.moods[i]} <output>{Math.round(world.needs[name])}</output></span>
            <input aria-label={t.moods[i]} type="range" min="0" max="100" value={Math.round(world.needs[name])} onChange={e => {
              world.setNeed(name, Number(e.target.value)); refresh();
            }} />
          </label> : <span>{t.moods[i]} <output>{Math.round(world.needs[name])}</output></span>}
        </div>)}
      </div>
      <p className="diag-metrics" data-objects={stats.objects} data-particles={stats.particles}>
        Phaser {stats.objects} · {index === 0 ? 'частицы' : 'particles'} {stats.particles} · {index === 0 ? 'таймеры сцены' : 'scene timers'} 0
      </p>
      <div className="diag-guard" data-guard-phase={guard.phase} data-guard-animation={guard.animation}>
        <div>{guardName} · {guard.phase} · {guard.animation}</div>
        <div className="diag-line">
          <button onClick={() => triggerGuard('diagnostic')} disabled={!sceneReady || guard.phase !== 'inactive'}>{guardCall}</button>
          <button onClick={stopGuard} disabled={guard.phase === 'inactive'}>{guardStop}</button>
          <select aria-label={t.anim + ' · ' + guardName} value={guard.phase === 'preview' ? guard.animation : ''}
            disabled={!sceneReady || (guard.phase !== 'inactive' && guard.phase !== 'preview')} onChange={e => {
              if (e.target.value) guard.preview(e.target.value as GuardAnimation); else guard.stop();
              refresh();
            }}>
            <option value="">{t.auto}</option>{Object.keys(guardAnimations).map(a => <option key={a}>{a}</option>)}
          </select>
        </div>
      </div>
      <div className="diag-line">
        <button onClick={() => { stopGuard(); world.reset(); refresh(); }}>{t.reset}</button>
        <button onClick={() => { world.journal.download(); refresh(); }}>{t.export}</button>
      </div>
      <BrainDiagnostics brain={brain} world={world} language={language} />
      <details className="event-log">
        <summary>{t.log} ({world.journal.list().length})</summary>
        <ol>{world.journal.list().slice(-22).reverse().map((event, i) => <li key={i}>
          <time>{event.at.slice(11, 19)}</time> {event.kind} <span>{JSON.stringify(event.data)}</span>
        </li>)}</ol>
      </details>
    </aside>}
  </main>;
}
