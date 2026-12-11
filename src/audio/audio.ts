/**
 * Procedural audio. Everything is synthesised with WebAudio: no sample files.
 *
 * The context is created only after a real user gesture (Chrome autoplay policy),
 * and one master gain is the single mute point required by the platform rules.
 */
export class AudioEngine {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private engineGain!: GainNode;
  private engineFilter!: BiquadFilterNode;
  private oscs: OscillatorNode[] = [];
  private sub!: OscillatorNode;
  private subGain!: GainNode;
  private tireGain!: GainNode;
  private windGain!: GainNode;
  private rainGain!: GainNode;
  private noiseBuf!: AudioBuffer;
  private musicGain!: GainNode;
  private musicTimer: number | null = null;
  private nextNote = 0;
  private step = 0;
  private muted = false;
  private started = false;
  private intensity = 0;

  get ready(): boolean { return this.started; }

  /** Call from the first real input event. Safe to call repeatedly. */
  async start(): Promise<void> {
    if (this.started) return;
    if (!navigator.userActivation?.hasBeenActive) return;
    const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return;
    this.ctx = new Ctor();
    await this.ctx.resume();
    this.started = true;

    const ctx = this.ctx;
    this.master = ctx.createGain();
    this.master.gain.value = this.muted ? 0 : 0.9;
    this.master.connect(ctx.destination);

    // Shared noise buffer.
    const len = ctx.sampleRate * 2;
    this.noiseBuf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = this.noiseBuf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;

    this.buildEngine();
    this.buildTire();
    this.buildWeather();
    this.buildMusic();
  }

  private buildEngine(): void {
    const ctx = this.ctx!;
    this.engineGain = ctx.createGain();
    this.engineGain.gain.value = 0.0;
    this.engineFilter = ctx.createBiquadFilter();
    this.engineFilter.type = 'lowpass';
    this.engineFilter.frequency.value = 420;
    this.engineFilter.Q.value = 3.2;

    const shaper = ctx.createWaveShaper();
    const curve = new Float32Array(1024);
    for (let i = 0; i < 1024; i++) {
      const x = (i / 1023) * 2 - 1;
      curve[i] = Math.tanh(x * 2.6);
    }
    shaper.curve = curve;

    this.engineFilter.connect(shaper);
    shaper.connect(this.engineGain);
    this.engineGain.connect(this.master);

    for (const [type, detune, gain] of [['sawtooth', 0, 0.5], ['square', 7, 0.22], ['sawtooth', -1200, 0.18]] as [OscillatorType, number, number][]) {
      const o = ctx.createOscillator();
      o.type = type;
      o.frequency.value = 60;
      o.detune.value = detune;
      const g = ctx.createGain();
      g.gain.value = gain;
      o.connect(g);
      g.connect(this.engineFilter);
      o.start();
      this.oscs.push(o);
    }

    this.sub = ctx.createOscillator();
    this.sub.type = 'sine';
    this.sub.frequency.value = 30;
    this.subGain = ctx.createGain();
    this.subGain.gain.value = 0.35;
    this.sub.connect(this.subGain);
    this.subGain.connect(this.engineGain);
    this.sub.start();

    // Intake hiss.
    const intake = ctx.createBufferSource();
    intake.buffer = this.noiseBuf;
    intake.loop = true;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 900;
    bp.Q.value = 0.7;
    const ig = ctx.createGain();
    ig.gain.value = 0.06;
    intake.connect(bp); bp.connect(ig); ig.connect(this.engineGain);
    intake.start();
  }

  private buildTire(): void {
    const ctx = this.ctx!;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    src.loop = true;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 2100;
    bp.Q.value = 6;
    this.tireGain = ctx.createGain();
    this.tireGain.gain.value = 0;
    src.connect(bp); bp.connect(this.tireGain); this.tireGain.connect(this.master);
    src.start();
  }

  private buildWeather(): void {
    const ctx = this.ctx!;
    // Rain bed.
    const rain = ctx.createBufferSource();
    rain.buffer = this.noiseBuf;
    rain.loop = true;
    const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 700;
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 6500;
    this.rainGain = ctx.createGain(); this.rainGain.gain.value = 0;
    rain.connect(hp); hp.connect(lp); lp.connect(this.rainGain); this.rainGain.connect(this.master);
    rain.start();

    // Wind.
    const wind = ctx.createBufferSource();
    wind.buffer = this.noiseBuf;
    wind.loop = true;
    const wlp = ctx.createBiquadFilter(); wlp.type = 'lowpass'; wlp.frequency.value = 520;
    this.windGain = ctx.createGain(); this.windGain.gain.value = 0;
    wind.connect(wlp); wlp.connect(this.windGain); this.windGain.connect(this.master);
    wind.start();
  }

  // -------------------------------------------------------------------------
  // Music: a slow synthwave loop that opens up with speed.
  // -------------------------------------------------------------------------

  private buildMusic(): void {
    const ctx = this.ctx!;
    this.musicGain = ctx.createGain();
    this.musicGain.gain.value = 0.0;
    this.musicGain.connect(this.master);
    this.nextNote = ctx.currentTime + 0.2;
    this.musicTimer = window.setInterval(() => this.scheduleMusic(), 90);
  }

  private scheduleMusic(): void {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running') return;
    const spb = 60 / 96; // 96 BPM
    const stepDur = spb / 4;
    const chords = [
      [220.0, 261.63, 329.63], // Am
      [174.61, 220.0, 261.63], // F
      [196.0, 246.94, 293.66], // G
      [164.81, 207.65, 246.94], // E
    ];
    while (this.nextNote < ctx.currentTime + 0.25) {
      const bar = Math.floor(this.step / 16) % 4;
      const chord = chords[bar]!;
      const s16 = this.step % 16;
      const t = this.nextNote;

      // Kick on 0, 6, 8, 14.
      if (s16 === 0 || s16 === 6 || s16 === 8 || s16 === 14) this.kick(t);
      // Snare on 4, 12.
      if (s16 === 4 || s16 === 12) this.snare(t);
      // Hats every other 16th.
      if (s16 % 2 === 0) this.hat(t, s16 % 4 === 0 ? 0.06 : 0.03);
      // Bass on 8ths.
      if (s16 % 2 === 0) this.bass(t, chord[0]! / 2, stepDur * 1.6);
      // Pad at the start of each bar.
      if (s16 === 0) this.pad(t, chord, spb * 4);
      // Arp.
      if (this.intensity > 0.25 && s16 % 2 === 1) {
        const n = chord[(this.step + bar) % 3]! * 2;
        this.arp(t, n, stepDur * 0.9);
      }

      this.nextNote += stepDur;
      this.step++;
    }
  }

  private env(g: GainNode, t: number, a: number, d: number, peak: number): void {
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), t + a);
    g.gain.exponentialRampToValueAtTime(0.0001, t + a + d);
  }

  private kick(t: number): void {
    const ctx = this.ctx!;
    const o = ctx.createOscillator();
    o.type = 'sine';
    o.frequency.setValueAtTime(120, t);
    o.frequency.exponentialRampToValueAtTime(42, t + 0.12);
    const g = ctx.createGain();
    this.env(g, t, 0.004, 0.28, 0.55);
    o.connect(g); g.connect(this.musicGain);
    o.start(t); o.stop(t + 0.34);
  }

  private snare(t: number): void {
    const ctx = this.ctx!;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 1900; bp.Q.value = 0.9;
    const g = ctx.createGain();
    this.env(g, t, 0.002, 0.16, 0.22);
    src.connect(bp); bp.connect(g); g.connect(this.musicGain);
    src.start(t); src.stop(t + 0.2);
  }

  private hat(t: number, peak: number): void {
    const ctx = this.ctx!;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 7200;
    const g = ctx.createGain();
    this.env(g, t, 0.001, 0.05, peak);
    src.connect(hp); hp.connect(g); g.connect(this.musicGain);
    src.start(t); src.stop(t + 0.07);
  }

  private bass(t: number, freq: number, dur: number): void {
    const ctx = this.ctx!;
    const o = ctx.createOscillator();
    o.type = 'sawtooth';
    o.frequency.value = freq;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(340, t);
    lp.frequency.exponentialRampToValueAtTime(180, t + dur);
    lp.Q.value = 4;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.14, t + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(lp); lp.connect(g); g.connect(this.musicGain);
    o.start(t); o.stop(t + dur + 0.05);
  }

  private pad(t: number, notes: number[], dur: number): void {
    const ctx = this.ctx!;
    for (const n of notes) {
      for (const det of [-4, 4]) {
        const o = ctx.createOscillator();
        o.type = 'sawtooth';
        o.frequency.value = n;
        o.detune.value = det;
        const lp = ctx.createBiquadFilter();
        lp.type = 'lowpass';
        lp.frequency.value = 900;
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime(0.022, t + 0.9);
        g.gain.linearRampToValueAtTime(0.0001, t + dur);
        o.connect(lp); lp.connect(g); g.connect(this.musicGain);
        o.start(t); o.stop(t + dur + 0.1);
      }
    }
  }

  private arp(t: number, freq: number, dur: number): void {
    const ctx = this.ctx!;
    const o = ctx.createOscillator();
    o.type = 'triangle';
    o.frequency.value = freq;
    const g = ctx.createGain();
    this.env(g, t, 0.005, dur, 0.045);
    o.connect(g); g.connect(this.musicGain);
    o.start(t); o.stop(t + dur + 0.02);
  }

  // -------------------------------------------------------------------------

  update(
    rpm: number, throttle: number, speedKmh: number, slip: number,
    nitro: boolean, rain: number, dt: number, driving: boolean,
  ): void {
    if (!this.ctx || !this.started) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const target = driving ? 1 : 0;
    this.intensity += (target - this.intensity) * Math.min(1, dt * 0.8);

    // Engine pitch tracks rpm with a gear-change dip.
    const f = Math.max(28, (rpm / 60) * 2);
    for (let i = 0; i < this.oscs.length; i++) {
      const mult = i === 2 ? 0.5 : 1;
      this.oscs[i]!.frequency.setTargetAtTime(f * mult, t, 0.035);
    }
    this.sub.frequency.setTargetAtTime(f * 0.5, t, 0.05);

    const load = 0.35 + throttle * 0.65;
    const vol = driving ? (0.035 + load * 0.075) * (0.6 + Math.min(1, speedKmh / 180) * 0.5) : 0;
    this.engineGain.gain.setTargetAtTime(vol, t, 0.06);
    this.engineFilter.frequency.setTargetAtTime(320 + rpm * 0.22 + throttle * 420, t, 0.05);
    this.subGain.gain.setTargetAtTime(0.18 + throttle * 0.22, t, 0.08);

    this.tireGain.gain.setTargetAtTime(Math.min(0.16, slip * 0.22), t, 0.05);
    this.windGain.gain.setTargetAtTime(Math.min(0.075, (speedKmh / 260) * 0.075), t, 0.15);
    this.rainGain.gain.setTargetAtTime(rain * 0.05, t, 0.3);
    this.musicGain.gain.setTargetAtTime(driving ? 0.16 : 0.1, t, 0.6);

    if (nitro) {
      this.engineFilter.frequency.setTargetAtTime(2400, t, 0.05);
    }
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.ctx && this.master) {
      this.master.gain.setTargetAtTime(muted ? 0 : 0.9, this.ctx.currentTime, 0.05);
    }
  }

  get isMuted(): boolean { return this.muted; }

  suspend(): void { void this.ctx?.suspend(); }
  resume(): void { void this.ctx?.resume(); }

  dispose(): void {
    if (this.musicTimer != null) window.clearInterval(this.musicTimer);
    for (const o of this.oscs) { try { o.stop(); } catch { /* already stopped */ } }
    try { this.sub.stop(); } catch { /* already stopped */ }
    void this.ctx?.close();
    this.ctx = null;
    this.started = false;
  }
}
