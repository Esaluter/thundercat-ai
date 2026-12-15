import Phaser from 'phaser';
import { animations, asset, frame, height, objects, perspective, width, type Animation, type WorldObject } from './catalog';
import { guardAnimations, type Gramapuma } from './gramapuma';
import { bounds, blockers } from './paths';
import type { World } from './world';
import type { Soundscape } from './audio';

export const propIds = ['bed', 'bowl', 'box', 'toy', 'plant', 'butterfly'] as const;

export type SceneStats = { fps: number; objects: number; particles: number };

type SceneOptions = {
  world: World; guard: Gramapuma; audio: Soundscape; intense: () => boolean; showBounds: () => boolean;
  ready: (errors: string[]) => void; tick: (stats: SceneStats) => void;
  visitCat: () => void; onGuardLine: (line: number) => void;
};

export function startScene(parent: HTMLElement, options: SceneOptions) {
  return new Phaser.Game({
    type: Phaser.CANVAS,
    width,
    height,
    parent,
    backgroundColor: '#263632',
    banner: false,
    render: { antialias: true, roundPixels: false },
    fps: { target: 60, min: 20 },
    audio: { noAudio: true },
    input: { keyboard: false, gamepad: false },
    scene: new Veranda(options),
  });
}

class Veranda extends Phaser.Scene {
  private missing: string[] = [];
  private props = new Map<WorldObject, Phaser.GameObjects.Image>();
  private cat?: Phaser.GameObjects.Sprite;
  private shadow?: Phaser.GameObjects.Image;
  private guardSprite?: Phaser.GameObjects.Sprite;
  private guardShadow?: Phaser.GameObjects.Image;
  private sparks?: Phaser.GameObjects.Graphics;
  private dust?: Phaser.GameObjects.Graphics;
  private stormClouds: Phaser.GameObjects.Image[] = [];
  private lastGuardKey?: string;
  private particles = 0;
  private skies?: Phaser.GameObjects.Image;
  private fog: Phaser.GameObjects.Image[] = [];
  private drops?: Phaser.GameObjects.Graphics;
  private marks?: Phaser.GameObjects.Graphics;
  private shade = 0;
  private rain = 0;
  private fogginess = 0;
  private flash = 0;
  private lightningAt = 16;
  private clock = 0;
  private lastUpdate = -1;
  private lastAnim?: Animation;
  private lastRevision = -1;
  private boltX = 580;
  private rainSeeds = Array.from({ length: 76 }, () => ({
    x: Math.random() * (width + 160), y: Math.random() * height, speed: Math.random() * 240 + 300,
    length: Math.random() * 14 + 7,
  }));

  constructor(private readonly options: SceneOptions) { super('veranda'); }

  preload() {
    this.load.on(Phaser.Loader.Events.FILE_LOAD_ERROR, (file: Phaser.Loader.File) => {
      this.missing.push(file.key);
      this.options.world.journal.add('error', { code: 'asset_load', asset: file.key });
    });
    this.load.image('veranda', asset('veranda.jpg'));
    for (const id of propIds) this.load.image(id, asset(id + '.webp'));
    for (const key of Object.keys(guardAnimations)) {
      this.load.spritesheet('gramapuma_' + key, asset('gramapuma/' + key + '.webp'), {
        frameWidth: frame.width, frameHeight: frame.height, endFrame: frame.count - 1,
      });
    }
    for (const key of Object.keys(animations)) {
      this.load.spritesheet(key, asset('cat/' + key + '.webp'), {
        frameWidth: frame.width, frameHeight: frame.height, endFrame: frame.count - 1,
      });
    }
  }

  create() {
    if (this.missing.length) { this.options.ready(this.missing); return; }
    for (const [key, [frameRate, loop]] of Object.entries(animations)) {
      this.anims.create({
        key,
        frames: this.anims.generateFrameNumbers(key, { start: 0, end: frame.count - 1 }),
        frameRate,
        repeat: loop ? -1 : 0,
      });
    }
    for (const [name, [frameRate, loop]] of Object.entries(guardAnimations)) {
      const key = 'gramapuma_' + name;
      this.anims.create({ key, frames: this.anims.generateFrameNumbers(key, { start: 0, end: frame.count - 1 }), frameRate, repeat: loop ? -1 : 0 });
    }
    this.add.image(0, -43, 'veranda').setOrigin(0).setDisplaySize(1024, 682.67);
    this.prepareEffects();
    for (const id of propIds) {
      const prop = objects[id];
      const image = this.add.image(prop.x, prop.y, id).setOrigin(.5, id === 'butterfly' ? .5 : 1);
      const scale = prop.w / image.width;
      image.setScale(scale).setDepth(id === 'bed' ? prop.y - 15 : prop.y);
      if (id !== 'butterfly') this.add.image(prop.x, prop.y - 3, 'soft-shadow')
        .setDisplaySize(prop.w * .88, prop.w * .20).setAlpha(.34).setDepth(image.depth - 1);
      this.props.set(id, image);
    }
    this.shadow = this.add.image(0, 0, 'soft-shadow');
    this.cat = this.add.sprite(0, 0, 'idle_front')
      .setOrigin(.5, frame.ground / frame.height).setInteractive({ useHandCursor: true });
    this.cat.on('pointerdown', this.options.visitCat);
    this.guardSprite = this.add.sprite(0, 0, 'gramapuma_idle').setOrigin(.5, frame.ground / frame.height).setVisible(false);
    this.guardShadow = this.add.image(0, 0, 'soft-shadow').setDisplaySize(101, 20).setAlpha(.62).setVisible(false);
    this.sparks = this.add.graphics().setDepth(984);
    this.dust = this.add.graphics().setDepth(979);
    this.skyGeometry();
    this.options.ready([]);
    this.update(0, 0);
  }

  update(_time: number, delta: number) {
    if (!this.cat || document.hidden) return;
    const { world, guard, audio } = this.options;
    const dt = Math.min(delta / 1000, .07);
    this.clock += dt;
    world.step(dt);
    const beforeGuard = guard.phase;
    const line = guard.step(dt, !world.manual && world.weather !== 'storm');
    if (line !== undefined) {
      world.startle();
      this.options.onGuardLine(line);
    }
    if (beforeGuard === 'speaking' && guard.phase !== 'speaking') audio.cancelSpeech();
    this.updateGuard();
    for (const cue of world.takeCues()) {
      audio.play(cue);
      if (cue === 'thunder') this.lightningAt = this.clock + .4;
    }
    const { x, y } = world.position;
    const scale = perspective(y);
    this.cat.setPosition(x, y).setDepth(y + 1).setScale(scale).setFlipX(world.flip);
    this.cat.anims.timeScale = world.motionRate;
    if (world.animation !== this.lastAnim || world.revision !== this.lastRevision) {
      this.cat.play(world.animation);
      this.lastAnim = world.animation;
      this.lastRevision = world.revision;
    }
    this.shadow?.setPosition(x, y).setDepth(y).setDisplaySize(122 * scale, 29 * scale).setAlpha(.65);
    this.updateProps();
    this.updateWeather(dt);
    this.updateAmbient();
    this.updateSparks();
    if (this.clock - this.lastUpdate >= .17) {
      this.lastUpdate = this.clock;
      audio.weather = this.rain;
      audio.sync();
      this.options.tick({ fps: Math.round(this.game.loop.actualFps), objects: this.children.length, particles: this.particles });
    }
  }

  private updateGuard() {
    const { guard } = this.options;
    const visible = guard.phase !== 'inactive';
    this.guardSprite?.setVisible(visible);
    this.guardShadow?.setVisible(visible);
    if (!visible) {
      if (this.lastGuardKey) this.guardSprite?.stop();
      this.lastGuardKey = undefined;
      return;
    }
    this.guardSprite?.setPosition(guard.x, guard.y).setDepth(guard.y + 2).setScale(1.21);
    this.guardShadow?.setPosition(guard.x, guard.y).setDepth(guard.y);
    const key = 'gramapuma_' + guard.animation;
    if (key !== this.lastGuardKey) this.guardSprite?.play(key);
    this.lastGuardKey = key;
  }

  private updateSparks() {
    const g = this.sparks;
    if (!g) return;
    g.clear();
    const { world } = this.options;
    if (world.sparks <= 0) return;
    const { x, y } = world.position;
    const intense = this.options.intense();
    const phase = 1.15 - world.sparks;
    const alpha = Math.min(.83, world.sparks * .9) * (intense ? 1 : .58);
    g.lineStyle(2, 0xaed8ff, alpha);
    for (let i = 0; i < (intense ? 9 : 4); i++) {
      const direction = i * 2.4;
      const sx = x + Math.cos(direction) * (30 + phase * 24);
      const sy = y - 56 + Math.sin(direction) * (21 + phase * 21);
      g.beginPath().moveTo(sx, sy).lineTo(sx + Math.cos(direction) * 7, sy - 7)
        .lineTo(sx + Math.cos(direction) * 12 + 4, sy - 4).strokePath();
      this.particles++;
    }
  }

  private updateAmbient() {
    const g = this.dust;
    if (!g) return;
    g.clear();
    if (!this.options.intense() || this.rain > .27) return;
    for (let i = 0; i < 10; i++) {
      const x = (i * 133 + this.clock * (2 + i % 3)) % 968 + 28;
      const y = 344 + (i * 43) % 146 + Math.sin(this.clock * .8 + i) * 12;
      g.fillStyle(0xffdaab, (.06 + (1 + Math.sin(this.clock * .7 + i)) * .075) * (1 - this.rain));
      g.fillCircle(x, y, i % 3 === 0 ? 1.5 : 1);
      this.particles++;
    }
  }

  private updateProps() {
    const world = this.options.world;
    const butterfly = this.props.get('butterfly');
    if (butterfly) {
      const { x, y, w } = objects.butterfly;
      const hunting = world.focus === 'butterfly' && world.state === 'hunt';
      const flutter = Math.sin(this.clock * (hunting ? 9 : 2.2));
      butterfly.setPosition(x + flutter * 23, y + Math.cos(this.clock * 3.1) * (hunting ? 24 : 9))
        .setScale(w / butterfly.width * (.44 + Math.abs(Math.cos(this.clock * 13)) * .56), w / butterfly.width)
        .setRotation(flutter * .28);
    }
    const ball = this.props.get('toy');
    if (ball) {
      const tug = world.focus === 'toy' && world.state === 'hunt' && !world.moving ? Math.sin(this.clock * 11) * 4 : 0;
      ball.setX(objects.toy.x + tug).setRotation(tug * .036);
    }
    this.props.get('plant')?.setRotation(Math.sin(this.clock * (1.16 + this.rain * 2.5)) * (.006 + this.rain * .044));
  }

  private prepareEffects() {
    const shade = this.textures.createCanvas('shade-gradient', 16, 128);
    if (shade) {
      const g = shade.context.createLinearGradient(0, 0, 0, 128);
      g.addColorStop(0, 'rgba(8,18,42,.94)');
      g.addColorStop(.56, 'rgba(30,45,67,.70)');
      g.addColorStop(1, 'rgba(13,20,33,.79)');
      shade.context.fillStyle = g;
      shade.context.fillRect(0, 0, 16, 128);
      shade.refresh();
    }
    for (const [key, tint] of [['soft-shadow', '19,13,10'], ['soft-mist', '199,216,218'], ['storm-cloud', '22,35,59']]) {
      const texture = this.textures.createCanvas(key, 128, 128);
      if (!texture) continue;
      const g = texture.context.createRadialGradient(64, 64, 4, 64, 64, 63);
      g.addColorStop(0, 'rgba(' + tint + ',.87)');
      g.addColorStop(.55, 'rgba(' + tint + ',.40)');
      g.addColorStop(1, 'rgba(' + tint + ',0)');
      texture.context.fillStyle = g;
      texture.context.fillRect(0, 0, 128, 128);
      texture.refresh();
    }
    for (let i = 0; i < 3; i++) {
      this.stormClouds.push(this.add.image(0, 0, 'storm-cloud').setDisplaySize(750, 178 + i * 38).setDepth(.44 + i * .01));
    }
    for (let i = 0; i < 4; i++) {
      this.fog.push(this.add.image(0, 0, 'soft-mist').setDisplaySize(470 + i * 93, 90 + (i % 3) * 21).setDepth(.5 + i * .01));
    }
  }

  private skyGeometry() {
    this.skies = this.add.image(0, 0, 'shade-gradient').setOrigin(0).setDisplaySize(width, height).setDepth(980);
    this.drops = this.add.graphics().setDepth(981);
    this.marks = this.add.graphics().setDepth(982);
    this.marks.lineStyle(2, 0xffd797, .95).strokeRect(bounds.left, bounds.top, bounds.right - bounds.left, bounds.bottom - bounds.top);
    this.marks.lineStyle(2, 0xf78778, .9);
    for (const b of blockers) this.marks.strokeRect(b.left, b.top, b.right - b.left, b.bottom - b.top);
  }

  private updateWeather(dt: number) {
    const weather = this.options.world.weather;
    const intense = this.options.intense();
    const rate = 1 - Math.exp(-dt * .62);
    this.shade = Phaser.Math.Linear(this.shade, weather === 'storm' ? .73 : weather === 'low' ? .35 : 0, rate);
    this.rain = Phaser.Math.Linear(this.rain, weather === 'storm' ? 1 : weather === 'low' ? .19 : 0, rate);
    this.fogginess = Phaser.Math.Linear(this.fogginess, weather === 'calm' ? .11 : weather === 'low' ? .58 : .33, rate);
    this.skies?.setAlpha(this.shade);
    this.stormClouds.forEach((cloud, i) => cloud
      .setPosition(((this.clock * (5 + i * 1.7) + i * 463) % 1660) - 300, 32 + i * 51)
      .setAlpha(this.shade * (i === 1 ? .79 : .64)));
    this.fog.forEach((cloud, i) => cloud
      .setPosition(((this.clock * (4 + i * 3) + i * 345) % 1530) - 240, 103 + i * 74)
      .setAlpha(this.fogginess * (.40 + i * .045)));
    this.marks?.setVisible(this.options.showBounds());
    const g = this.drops;
    if (!g) return;
    g.clear();
    this.particles = 0;
    if (weather === 'storm' && this.clock >= this.lightningAt) {
      this.lightningAt = this.clock + 10 + Math.random() * 10;
      this.boltX = 220 + Math.random() * 590;
      this.flash = intense ? .26 : 0;
    }
    if (!intense) this.flash = 0;
    if (this.flash > 0) {
      this.flash = Math.max(0, this.flash - dt);
      const light = this.flash / .26;
      g.fillStyle(0xdadfff, light * .085).fillRect(0, 0, width, 350);
      g.lineStyle(5, 0x9ab8ff, light * .32).beginPath();
      g.moveTo(this.boltX, 0).lineTo(this.boltX - 32, 62).lineTo(this.boltX - 8, 75).lineTo(this.boltX - 70, 157);
      g.strokePath();
      g.lineStyle(1.2, 0xe3e9ff, light * .8)
        .lineBetween(this.boltX - 32, 62, this.boltX - 75, 95);
    }
    if (this.rain < .025) return;
    const amount = Math.floor(this.rainSeeds.length * this.rain * (intense ? 1 : .40));
    this.particles = amount;
    g.lineStyle(1, 0xd1e7f6, this.rain * (intense ? .37 : .24));
    for (let i = 0; i < amount; i++) {
      const drop = this.rainSeeds[i];
      const x = ((drop.x - this.clock * 168) % 1184 + 1184) % 1184;
      const y = (drop.y + this.clock * drop.speed) % height;
      g.lineBetween(x, y, x - drop.length * .44, y + drop.length);
    }
  }
}
