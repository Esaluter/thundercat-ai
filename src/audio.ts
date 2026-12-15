import type { Cue } from './world';

export class Soundscape {
  private context?: AudioContext;
  private master?: GainNode;
  private rain?: GainNode;
  private noise?: AudioBuffer;
  private generation = 0;
  private active = new Set<Cue>();
  private speech?: SpeechSynthesisUtterance;
  enabled = false;
  weather = 0;

  setEnabled(enabled: boolean) {
    this.enabled = enabled;
    if (!enabled) this.cancelSpeech();
    this.sync();
  }

  async unlock() {
    if (!this.enabled || document.hidden) return;
    if (!this.context) this.create();
    const context = this.context;
    const generation = this.generation;
    if (!context || context.state === 'running') return;
    try {
      await context.resume();
      if (generation === this.generation && this.context === context) this.sync();
    } catch { /* A subsequent trusted gesture can retry. */ }
  }

  speakGuard(text: string, language: 'ru' | 'en') {
    if (!this.enabled || document.hidden) return;
    const synthesis = globalThis.speechSynthesis;
    const voice = synthesis?.getVoices().find(v => v.localService && v.lang.toLowerCase().split('-')[0] === language);
    if (!voice) { this.play('guard'); return; }
    this.cancelSpeech();
    const speech = new SpeechSynthesisUtterance(text);
    speech.voice = voice;
    speech.lang = voice.lang;
    speech.volume = .48;
    speech.rate = 1.16;
    speech.pitch = .78;
    this.speech = speech;
    speech.onend = () => { if (this.speech === speech) this.speech = undefined; };
    speech.onerror = () => {
      if (this.speech !== speech) return;
      this.speech = undefined;
      this.play('guard');
    };
    synthesis.speak(speech);
  }

  cancelSpeech() {
    if (!this.speech) return;
    this.speech = undefined;
    globalThis.speechSynthesis?.cancel();
  }

  sync() {
    if (document.hidden) this.cancelSpeech();
    const context = this.context;
    if (!context || !this.master || !this.rain) return;
    this.master.gain.setTargetAtTime(this.enabled && !document.hidden ? .48 : 0, context.currentTime, .12);
    this.rain.gain.setTargetAtTime(.027 + this.weather * .24, context.currentTime, .7);
  }

  play(cue: Cue) {
    const ctx = this.context;
    const master = this.master;
    if (!ctx || !master || !this.enabled || document.hidden || this.active.has(cue)) return;
    this.active.add(cue);
    const now = ctx.currentTime;
    const level = ctx.createGain();
    level.connect(master);
    const duration = { tap: .16, meow: .56, purr: 3.1, hiss: .63, thunder: 2.6, guard: .48 }[cue];
    const amplitude = { tap: .105, meow: .12, purr: .12, hiss: .21, thunder: .42, guard: .16 }[cue];
    level.gain.setValueAtTime(.001, now);
    level.gain.exponentialRampToValueAtTime(amplitude, now + (cue === 'thunder' ? .36 : .045));
    level.gain.exponentialRampToValueAtTime(.001, now + duration);
    if (cue === 'hiss' || cue === 'thunder') {
      const noise = ctx.createBufferSource();
      const filter = ctx.createBiquadFilter();
      noise.buffer = this.noise ?? null;
      filter.type = cue === 'hiss' ? 'bandpass' : 'lowpass';
      filter.frequency.setValueAtTime(cue === 'hiss' ? 2700 : 138, now);
      filter.frequency.exponentialRampToValueAtTime(cue === 'hiss' ? 1400 : 39, now + duration);
      noise.connect(filter).connect(level);
      noise.start(now);
      noise.stop(now + duration);
      noise.onended = () => { noise.disconnect(); filter.disconnect(); level.disconnect(); this.active.delete(cue); };
      return;
    }
    const note = ctx.createOscillator();
    note.type = cue === 'purr' || cue === 'guard' ? 'triangle' : 'sine';
    note.frequency.setValueAtTime(cue === 'purr' ? 43 : cue === 'meow' ? 525 : cue === 'guard' ? 382 : 310, now);
    if (cue === 'meow') note.frequency.exponentialRampToValueAtTime(770, now + .16);
    if (cue === 'guard') note.frequency.setValueAtTime(293, now + .16);
    note.frequency.exponentialRampToValueAtTime(cue === 'purr' ? 35 : cue === 'meow' ? 415 : cue === 'guard' ? 248 : 140, now + duration);
    const pulse = ctx.createOscillator();
    const depth = ctx.createGain();
    if (cue === 'purr') {
      pulse.frequency.value = 22;
      depth.gain.value = .046;
      pulse.connect(depth).connect(level.gain);
      pulse.start(now);
      pulse.stop(now + duration);
    }
    note.connect(level);
    note.start(now);
    note.stop(now + duration);
    note.onended = () => { note.disconnect(); pulse.disconnect(); depth.disconnect(); level.disconnect(); this.active.delete(cue); };
  }

  dispose() {
    this.generation++;
    this.cancelSpeech();
    this.active.clear();
    this.enabled = false;
    void this.context?.close().catch(() => {});
    this.context = undefined;
    this.master = undefined;
    this.rain = undefined;
    this.noise = undefined;
  }

  private create() {
    if (!globalThis.AudioContext) return;
    const ctx = new AudioContext();
    this.context = ctx;
    const master = ctx.createGain();
    this.master = master;
    master.gain.value = 0;
    master.connect(ctx.destination);
    const noise = ctx.createBuffer(1, ctx.sampleRate * 4, ctx.sampleRate);
    this.noise = noise;
    const samples = noise.getChannelData(0);
    let previous = 0;
    for (let i = 0; i < samples.length; i++) {
      const white = Math.random() * 2 - 1;
      previous = previous * .92 + white * .08;
      samples[i] = previous * 2.2 + white * .25;
    }
    const source = ctx.createBufferSource();
    const filter = ctx.createBiquadFilter();
    const wind = ctx.createBiquadFilter();
    wind.type = 'bandpass';
    wind.frequency.value = 295;
    wind.Q.value = .8;
    const windLevel = ctx.createGain();
    windLevel.gain.value = .13;
    const breeze = ctx.createOscillator();
    const swell = ctx.createGain();
    breeze.frequency.value = .13;
    swell.gain.value = .065;
    breeze.connect(swell).connect(windLevel.gain);
    source.connect(wind).connect(windLevel).connect(master);
    breeze.start();
    const rain = ctx.createGain();
    this.rain = rain;
    rain.gain.value = .03;
    source.buffer = noise;
    source.loop = true;
    filter.type = 'lowpass';
    filter.frequency.value = 1420;
    source.connect(filter).connect(rain).connect(master);
    source.start();
  }
}
