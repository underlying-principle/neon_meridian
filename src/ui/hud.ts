/**
 * Neon HUD. DOM/SVG based so text stays crisp at any resolution and costs almost
 * nothing per frame: values are written only when they change.
 */
import type { VehicleTelemetry } from '../physics/vehicle/Vehicle.ts';
import type { PerfMonitor } from '../core/perf.ts';
import type { CityLayout } from '../world/layout.ts';
import { t } from '../i18n/i18n.ts';

const CSS = `
#nm-hud { position: fixed; inset: 0; pointer-events: none; z-index: 20;
  font-family: "Bahnschrift", "DIN Alternate", "Segoe UI", system-ui, sans-serif;
  color: #e8ecf6; user-select: none; -webkit-user-select: none;
  text-shadow: 0 1px 12px rgba(0,0,0,0.65); }
#nm-hud .panel { background: linear-gradient(180deg, rgba(10,12,22,0.82), rgba(8,9,17,0.68));
  border: 1px solid rgba(120,200,255,0.16); border-radius: 4px; }
/* No backdrop-filter: on Intel iGPU drivers it flickers the canvas black when
   composited over WebGL, and it costs fill rate every frame. */
#nm-hud .label { font-size: 10px; letter-spacing: 0.28em; text-transform: uppercase; color: #7f8aa8; }

.hud-tl { position: absolute; left: 26px; top: 24px; width: 290px; }
.mode-pill { display: inline-flex; align-items: center; gap: 8px; padding: 5px 11px 4px;
  border-radius: 3px; background: rgba(255,47,190,0.12); border: 1px solid rgba(255,47,190,0.45);
  color: #ff8ae0; font-size: 10px; letter-spacing: 0.26em; text-transform: uppercase; }
.mode-pill .dot { width: 5px; height: 5px; border-radius: 50%; background: #ff2fbe; box-shadow: 0 0 8px #ff2fbe; }
.obj-card { margin-top: 10px; padding: 12px 14px 13px; }
.obj-title { font-size: 15px; font-weight: 600; letter-spacing: 0.04em; margin-top: 5px; color: #f2f5ff; }
.obj-sub { font-size: 11px; color: #8f9ab8; margin-top: 3px; letter-spacing: 0.05em; }
.obj-bar { height: 2px; margin-top: 10px; background: rgba(255,255,255,0.10); overflow: hidden; }
.obj-bar i { display: block; height: 100%; width: 0%; background: linear-gradient(90deg,#22e6ff,#ff2fbe);
  box-shadow: 0 0 10px rgba(34,230,255,0.8); transition: width 0.25s ease; }
.obj-meta { display: flex; justify-content: space-between; margin-top: 8px; font-size: 10px;
  letter-spacing: 0.16em; color: #7f8aa8; text-transform: uppercase; }
.obj-meta b { color: #cfe6ff; font-weight: 600; }

.hud-tr { position: absolute; right: 26px; top: 24px; width: 168px; }
.map-wrap { position: relative; width: 168px; height: 168px; border-radius: 50%; overflow: hidden;
  border: 1px solid rgba(120,200,255,0.22); background: rgba(6,8,16,0.72);
  box-shadow: 0 0 30px rgba(0,0,0,0.5), inset 0 0 30px rgba(34,230,255,0.05); }
.map-wrap canvas { width: 100%; height: 100%; display: block; }
.map-ring { position: absolute; inset: -1px; border-radius: 50%; pointer-events: none;
  border: 1px solid rgba(255,47,190,0.16); }
.map-n { position: absolute; top: 4px; left: 50%; transform: translateX(-50%);
  font-size: 9px; letter-spacing: 0.2em; color: #7f8aa8; }
.map-name { margin-top: 8px; text-align: right; font-size: 10px; letter-spacing: 0.2em;
  text-transform: uppercase; color: #8f9ab8; }

.hud-br { position: absolute; right: 24px; bottom: 20px; width: 232px; height: 232px; }
.speedo { position: absolute; inset: 0; width: 100%; height: 100%; overflow: visible; }
.spd-center { position: absolute; left: 0; right: 0; top: 62px; text-align: center; }
.spd-val { font-size: 62px; font-weight: 700; line-height: 0.9; letter-spacing: -0.02em;
  color: #f4f8ff; font-variant-numeric: tabular-nums;
  text-shadow: 0 0 24px rgba(34,230,255,0.45), 0 0 60px rgba(34,230,255,0.18); }
.spd-unit { font-size: 10px; letter-spacing: 0.34em; color: #7f8aa8; margin-top: 4px; }
.gear-box { position: absolute; left: 0; right: 0; top: 148px; display: flex; justify-content: center; gap: 8px; }
.gear { min-width: 34px; height: 30px; border-radius: 3px; display: grid; place-items: center;
  font-size: 18px; font-weight: 700; color: #061018; background: linear-gradient(180deg,#8ff4ff,#22c8e6);
  box-shadow: 0 0 18px rgba(34,230,255,0.55); }
.rpm { display: flex; align-items: flex-end; gap: 2px; height: 30px; }
.rpm i { width: 3px; background: rgba(140,160,200,0.25); border-radius: 1px; }
.rpm i.on { background: linear-gradient(180deg,#ff2fbe,#ff7a2a); box-shadow: 0 0 6px rgba(255,47,190,0.7); }
.nitro-wrap { position: absolute; left: 30px; right: 30px; bottom: 16px; height: 4px;
  background: rgba(255,255,255,0.10); border-radius: 2px; overflow: hidden; }
.nitro-wrap i { display: block; height: 100%; width: 100%;
  background: linear-gradient(90deg,#22e6ff,#8a5cff,#ff2fbe); box-shadow: 0 0 12px rgba(34,230,255,0.7); }

.hud-bl { position: absolute; left: 26px; bottom: 24px; display: flex; flex-direction: column; gap: 7px;
  transition: opacity 0.6s ease; }
.key-row { display: flex; align-items: center; gap: 8px; font-size: 10px; letter-spacing: 0.14em;
  color: #93a0bd; text-transform: uppercase; }
.key { display: inline-grid; place-items: center; min-width: 22px; height: 22px; padding: 0 6px;
  border-radius: 3px; border: 1px solid rgba(160,190,230,0.28); background: rgba(12,16,28,0.7);
  font-size: 10px; color: #dbe6ff; letter-spacing: 0.06em; }

.drift-readout { position: absolute; right: 286px; bottom: 78px; text-align: right; opacity: 0;
  transform: translateY(6px); transition: opacity 0.18s ease, transform 0.18s ease; }
.drift-readout.on { opacity: 1; transform: none; }
.drift-score { font-size: 38px; font-weight: 700; color: #ff8ae0; letter-spacing: -0.02em;
  text-shadow: 0 0 24px rgba(255,47,190,0.6); font-variant-numeric: tabular-nums; }
.drift-label { font-size: 10px; letter-spacing: 0.3em; color: #ff5ecb; text-transform: uppercase; }

.toast-stack { position: absolute; left: 50%; top: 84px; transform: translateX(-50%);
  display: flex; flex-direction: column; align-items: center; gap: 8px; }
.toast { padding: 9px 16px; border-radius: 3px; font-size: 12px; letter-spacing: 0.14em;
  text-transform: uppercase; color: #eaf4ff; background: rgba(10,14,24,0.82);
  border: 1px solid rgba(34,230,255,0.35); box-shadow: 0 0 24px rgba(34,230,255,0.18);
  animation: toastIn 0.25s ease both; white-space: nowrap; }
.toast.gold { border-color: rgba(255,176,32,0.5); color: #ffd79a; }
@keyframes toastIn { from { opacity: 0; transform: translateY(-8px); } to { opacity: 1; transform: none; } }

.perf { position: absolute; left: 26px; top: 50%; transform: translateY(-50%); font-size: 10px;
  line-height: 1.65; color: #6f7d9e; font-family: ui-monospace, Consolas, monospace;
  letter-spacing: 0.04em; white-space: pre; display: none; }
.perf.on { display: block; }

.countdown { position: absolute; inset: 0; display: grid; place-items: center; font-size: 120px;
  font-weight: 800; color: #fff; text-shadow: 0 0 60px rgba(255,47,190,0.7); opacity: 0; }
.countdown.on { animation: cd 0.9s ease both; }
@keyframes cd { 0% { opacity: 0; transform: scale(1.5); } 30% { opacity: 1; transform: scale(1); } 100% { opacity: 0; transform: scale(0.85); } }
`;

export interface MapMarker { x: number; z: number; kind: 'shard' | 'checkpoint' | 'finish' | 'photo'; }

export class HUD {
  private root: HTMLDivElement;
  private modePill!: HTMLDivElement;
  private objTitle!: HTMLDivElement;
  private objSub!: HTMLDivElement;
  private objBar!: HTMLElement;
  private objMeta!: HTMLElement;
  private map!: HTMLCanvasElement;
  private mapCtx!: CanvasRenderingContext2D;
  private mapName!: HTMLDivElement;
  private spdVal!: HTMLDivElement;
  private gear!: HTMLDivElement;
  private rpmBars: HTMLElement[] = [];
  private nitro!: HTMLElement;
  private arcFill!: SVGCircleElement;
  private needle!: SVGGElement;
  private drift!: HTMLDivElement;
  private driftScore!: HTMLDivElement;
  private toastStack!: HTMLDivElement;
  private perfEl!: HTMLDivElement;
  private countdown!: HTMLDivElement;
  private controls!: HTMLDivElement;

  private lastSpeed = -1;
  private lastGear = '';
  private lastRpmBars = -1;
  private lastNitro = -1;
  private mapTimer = 0;
  private frames = 0;
  private perfVisible = false;
  private driftVisible = false;
  private hudVisible = true;

  constructor(private layout: CityLayout) {
    if (!document.getElementById('nm-hud-style')) {
      const st = document.createElement('style');
      st.id = 'nm-hud-style';
      st.textContent = CSS;
      document.head.appendChild(st);
    }

    this.root = document.createElement('div');
    this.root.id = 'nm-hud';
    this.root.innerHTML = `
      <div class="hud-tl">
        <div class="mode-pill"><span class="dot"></span><span data-mode>FREE ROAM</span></div>
        <div class="panel obj-card">
          <div class="label">${t('objective')}</div>
          <div class="obj-title" data-obj-title>Explore the city</div>
          <div class="obj-sub" data-obj-sub>Find neon shards</div>
          <div class="obj-bar"><i data-obj-bar></i></div>
          <div class="obj-meta"><span data-obj-left>0 / 0</span><span><b data-shards>0</b> SHARDS</span></div>
        </div>
      </div>

      <div class="hud-tr">
        <div class="map-wrap">
          <canvas width="336" height="336" data-map></canvas>
          <div class="map-ring"></div>
          <div class="map-n">N</div>
        </div>
        <div class="map-name" data-district>MERIDIAN CORE</div>
      </div>

      <div class="hud-br">
        <svg class="speedo" viewBox="0 0 232 232" data-speedo></svg>
        <div class="spd-center">
          <div class="spd-val" data-spd>0</div>
          <div class="spd-unit" data-unit>KM/H</div>
        </div>
        <div class="gear-box">
          <div class="gear" data-gear>1</div>
          <div class="rpm" data-rpm></div>
        </div>
        <div class="nitro-wrap"><i data-nitro></i></div>
      </div>

      <div class="drift-readout" data-drift>
        <div class="drift-score" data-drift-score>0</div>
        <div class="drift-label">DRIFT</div>
      </div>

      <div class="hud-bl" data-controls></div>
      <div class="toast-stack" data-toasts></div>
      <div class="perf" data-perf></div>
      <div class="countdown" data-countdown></div>
    `;
    document.body.appendChild(this.root);

    const q = <T extends Element>(sel: string) => this.root.querySelector(sel) as T;
    this.modePill = this.root.querySelector('[data-mode]')!.parentElement as HTMLDivElement;
    this.objTitle = q('[data-obj-title]');
    this.objSub = q('[data-obj-sub]');
    this.objBar = q('[data-obj-bar]');
    this.objMeta = q('[data-obj-left]');
    this.map = q('[data-map]');
    this.mapCtx = this.map.getContext('2d')!;
    this.mapName = q('[data-district]');
    this.spdVal = q('[data-spd]');
    this.gear = q('[data-gear]');
    this.nitro = q('[data-nitro]');
    this.drift = q('[data-drift]');
    this.driftScore = q('[data-drift-score]');
    this.toastStack = q('[data-toasts]');
    this.perfEl = q('[data-perf]');
    this.countdown = q('[data-countdown]');
    this.controls = q('[data-controls]');

    this.buildSpeedo();
    this.buildControls();
  }

  private buildSpeedo(): void {
    const svg = this.root.querySelector('[data-speedo]') as unknown as SVGSVGElement;
    const cx = 116, cy = 116, r = 92;
    const start = 135, sweep = 270;
    const ns = 'http://www.w3.org/2000/svg';

    const bg = document.createElementNS(ns, 'circle');
    bg.setAttribute('cx', String(cx)); bg.setAttribute('cy', String(cy)); bg.setAttribute('r', String(r));
    bg.setAttribute('fill', 'none'); bg.setAttribute('stroke', 'rgba(140,170,220,0.13)');
    bg.setAttribute('stroke-width', '2');
    bg.setAttribute('stroke-dasharray', `${(sweep / 360) * 2 * Math.PI * r} 9999`);
    bg.setAttribute('transform', `rotate(${start} ${cx} ${cy})`);
    svg.appendChild(bg);

    for (let i = 0; i <= 36; i++) {
      const a = ((start + (i / 36) * sweep) * Math.PI) / 180;
      const major = i % 6 === 0;
      const r0 = r - (major ? 12 : 6), r1 = r - 1;
      const line = document.createElementNS(ns, 'line');
      line.setAttribute('x1', String(cx + Math.cos(a) * r0));
      line.setAttribute('y1', String(cy + Math.sin(a) * r0));
      line.setAttribute('x2', String(cx + Math.cos(a) * r1));
      line.setAttribute('y2', String(cy + Math.sin(a) * r1));
      line.setAttribute('stroke', major ? 'rgba(220,235,255,0.55)' : 'rgba(140,170,220,0.25)');
      line.setAttribute('stroke-width', major ? '1.6' : '1');
      svg.appendChild(line);
    }

    const fill = document.createElementNS(ns, 'circle');
    fill.setAttribute('cx', String(cx)); fill.setAttribute('cy', String(cy)); fill.setAttribute('r', String(r - 7));
    fill.setAttribute('fill', 'none');
    fill.setAttribute('stroke', 'url(#nmGrad)');
    fill.setAttribute('stroke-width', '5');
    fill.setAttribute('stroke-linecap', 'round');
    fill.setAttribute('stroke-dasharray', '0 9999');
    fill.setAttribute('transform', `rotate(${start} ${cx} ${cy})`);
    fill.setAttribute('filter', 'url(#nmGlow)');
    svg.appendChild(fill);
    this.arcFill = fill;

    const defs = document.createElementNS(ns, 'defs');
    defs.innerHTML = `
      <linearGradient id="nmGrad" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="#22e6ff"/><stop offset="55%" stop-color="#8a5cff"/>
        <stop offset="100%" stop-color="#ff2fbe"/>
      </linearGradient>
      <filter id="nmGlow" x="-40%" y="-40%" width="180%" height="180%">
        <feGaussianBlur stdDeviation="3.2" result="b"/>
        <feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge>
      </filter>`;
    svg.appendChild(defs);

    const needle = document.createElementNS(ns, 'g');
    needle.innerHTML = `<line x1="${cx}" y1="${cy}" x2="${cx + r - 18}" y2="${cy}"
      stroke="#ff2fbe" stroke-width="2.4" stroke-linecap="round"
      style="filter: drop-shadow(0 0 6px rgba(255,47,190,0.9))"/>`;
    needle.setAttribute('transform', `rotate(${start} ${cx} ${cy})`);
    svg.appendChild(needle);
    this.needle = needle;

    const hub = document.createElementNS(ns, 'circle');
    hub.setAttribute('cx', String(cx)); hub.setAttribute('cy', String(cy));
    hub.setAttribute('r', '3'); hub.setAttribute('fill', '#ff2fbe');
    svg.appendChild(hub);

    const rpmWrap = this.root.querySelector('[data-rpm]') as unknown as HTMLDivElement;
    for (let i = 0; i < 14; i++) {
      const bar = document.createElement('i');
      bar.style.height = `${8 + i * 1.4}px`;
      rpmWrap.appendChild(bar);
      this.rpmBars.push(bar);
    }
  }

  private buildControls(): void {
    const rows: [string, string][] = [
      ['W / ↑', t('throttle')],
      ['S / ↓', t('brake')],
      ['A D / ← →', t('steer')],
      ['SPACE', t('handbrake')],
      ['SHIFT', t('nitro')],
      ['R', t('reset')],
      ['C', t('camera')],
      ['P', t('pause')],
    ];
    this.controls.innerHTML = rows.map(([k, label]) =>
      `<div class="key-row"><span class="key">${k}</span><span>${label}</span></div>`).join('');
  }

  private lastObjective = '';
  private lastProgress = -1;
  private lastShards = '';

  setMode(name: string): void {
    const span = this.modePill.querySelector('span:last-child');
    if (span && span.textContent !== name) span.textContent = name;
  }

  setObjective(title: string, sub: string, left: string): void {
    const key = `${title}|${sub}|${left}`;
    if (key === this.lastObjective) return;
    this.lastObjective = key;
    if (this.objTitle.textContent !== title) this.objTitle.textContent = title;
    if (this.objSub.textContent !== sub) this.objSub.textContent = sub;
    if (this.objMeta.textContent !== left) this.objMeta.textContent = left;
  }

  setProgress(pct: number): void {
    const v = Math.max(0, Math.min(100, pct * 100));
    if (Math.abs(v - this.lastProgress) < 0.4) return;
    this.lastProgress = v;
    this.objBar.style.width = `${v}%`;
  }

  setShards(n: number, total: number): void {
    const key = `${n}/${total}`;
    if (key === this.lastShards) return;
    this.lastShards = key;
    const el = this.root.querySelector('[data-shards]');
    if (el) el.textContent = key;
  }

  setDistrict(name: string): void {
    if (this.mapName.textContent !== name) this.mapName.textContent = name;
  }

  toast(text: string, gold = false): void {
    const el = document.createElement('div');
    el.className = `toast${gold ? ' gold' : ''}`;
    el.textContent = text;
    this.toastStack.appendChild(el);
    setTimeout(() => {
      el.style.transition = 'opacity 0.3s ease, transform 0.3s ease';
      el.style.opacity = '0';
      el.style.transform = 'translateY(-6px)';
      setTimeout(() => el.remove(), 320);
    }, 1900);
    while (this.toastStack.children.length > 3) this.toastStack.firstElementChild?.remove();
  }

  showCountdown(text: string): void {
    this.countdown.textContent = text;
    this.countdown.classList.remove('on');
    void this.countdown.offsetWidth;
    this.countdown.classList.add('on');
  }

  togglePerf(): void {
    this.perfVisible = !this.perfVisible;
    this.perfEl.classList.toggle('on', this.perfVisible);
  }

  setVisible(v: boolean): void {
    this.hudVisible = v;
    this.root.style.opacity = v ? '1' : '0';
    this.root.style.transition = 'opacity 0.25s ease';
  }

  fadeControls(): void {
    this.controls.style.opacity = '0';
  }

  update(
    telemetry: VehicleTelemetry, perf: PerfMonitor, x: number, z: number, yaw: number,
    markers: MapMarker[], district: string, dt: number,
  ): void {
    if (!this.hudVisible) return;
    this.frames++;

    const kmh = Math.round(telemetry.speedKmh);
    if (kmh !== this.lastSpeed) {
      this.spdVal.textContent = String(kmh);
      const frac = Math.min(1, telemetry.speedKmh / 320);
      const r = 85;
      const len = (270 / 360) * 2 * Math.PI * r * frac;
      this.arcFill.setAttribute('stroke-dasharray', `${len} 9999`);
      this.needle.setAttribute('transform', `rotate(${135 + frac * 270} 116 116)`);
      this.lastSpeed = kmh;
    }

    if (telemetry.gearDisplay !== this.lastGear) {
      this.gear.textContent = telemetry.gearDisplay;
      this.lastGear = telemetry.gearDisplay;
    }

    const rpmBars = Math.round((telemetry.rpm / 8200) * 14);
    if (rpmBars !== this.lastRpmBars) {
      for (let i = 0; i < this.rpmBars.length; i++) {
        this.rpmBars[i]!.classList.toggle('on', i < rpmBars);
      }
      this.lastRpmBars = rpmBars;
    }

    const n = Math.round(telemetry.nitro * 100);
    if (n !== this.lastNitro) {
      this.nitro.style.width = `${n}%`;
      this.lastNitro = n;
    }

    const drifting = telemetry.drifting && telemetry.speedKmh > 25;
    if (drifting !== this.driftVisible) {
      this.drift.classList.toggle('on', drifting);
      this.driftVisible = drifting;
    }
    if (drifting) {
      this.driftScore.textContent = `${Math.round(telemetry.driftScoreAccum)}`;
    }

    this.mapTimer += dt;
    if (this.mapTimer > 0.085) {
      this.mapTimer = 0;
      this.drawMap(x, z, yaw, markers);
      this.setDistrict(district);
    }

    if (this.perfVisible && this.frames % 20 === 0) {
      this.perfEl.textContent =
        `${perf.emaFps.toFixed(0)} fps   ${perf.currentCpuMs.toFixed(1)} ms cpu\n` +
        `${perf.drawCalls} draws  ${(perf.triangles / 1000).toFixed(0)}k tris\n` +
        `res ${(perf.resScale * 100).toFixed(0)}%`;
    }
  }

  private drawMap(x: number, z: number, yaw: number, markers: MapMarker[]): void {
    const g = this.mapCtx;
    const S = this.map.width;
    const cx = S / 2, cy = S / 2;
    const range = 230;
    const scale = (S / 2) / range;

    g.clearRect(0, 0, S, S);
    g.fillStyle = 'rgba(6,9,18,0.9)';
    g.fillRect(0, 0, S, S);

    g.strokeStyle = 'rgba(34,230,255,0.06)';
    g.lineWidth = 1;
    for (let i = -3; i <= 3; i++) {
      g.beginPath();
      g.moveTo(cx + i * 40, 0); g.lineTo(cx + i * 40, S);
      g.moveTo(0, cy + i * 40); g.lineTo(S, cy + i * 40);
      g.stroke();
    }

    const toX = (wx: number) => cx + (wx - x) * scale;
    const toY = (wz: number) => cy + (wz - z) * scale;
    for (const r of this.layout.roads) {
      g.strokeStyle = r.avenue ? 'rgba(180,215,255,0.8)' : 'rgba(130,165,215,0.45)';
      g.lineWidth = r.avenue ? 3.4 : 2;
      g.beginPath();
      if (r.axis === 'z') {
        g.moveTo(toX(r.coord), toY(z - range));
        g.lineTo(toX(r.coord), toY(z + range));
      } else {
        g.moveTo(toX(x - range), toY(r.coord));
        g.lineTo(toX(x + range), toY(r.coord));
      }
      g.stroke();
    }

    for (const m of markers) {
      const mx = toX(m.x), my = toY(m.z);
      if (mx < -10 || mx > S + 10 || my < -10 || my > S + 10) continue;
      if (m.kind === 'shard') {
        g.fillStyle = 'rgba(34,230,255,0.9)';
        g.beginPath(); g.arc(mx, my, 2.4, 0, Math.PI * 2); g.fill();
      } else if (m.kind === 'checkpoint') {
        g.strokeStyle = 'rgba(255,176,32,0.95)';
        g.lineWidth = 2.4;
        g.beginPath(); g.arc(mx, my, 5, 0, Math.PI * 2); g.stroke();
      } else if (m.kind === 'finish') {
        g.strokeStyle = 'rgba(255,47,190,1)';
        g.lineWidth = 2.8;
        g.beginPath(); g.arc(mx, my, 6, 0, Math.PI * 2); g.stroke();
      }
    }

    g.save();
    g.translate(cx, cy);
    g.rotate(-yaw + Math.PI);
    g.fillStyle = '#ffffff';
    g.shadowColor = 'rgba(34,230,255,0.95)';
    g.shadowBlur = 10;
    g.beginPath();
    g.moveTo(0, -8); g.lineTo(5.5, 6); g.lineTo(0, 3); g.lineTo(-5.5, 6);
    g.closePath(); g.fill();
    g.restore();

    const grd = g.createRadialGradient(cx, cy, S * 0.28, cx, cy, S * 0.52);
    grd.addColorStop(0, 'rgba(0,0,0,0)');
    grd.addColorStop(1, 'rgba(4,6,12,0.85)');
    g.fillStyle = grd;
    g.fillRect(0, 0, S, S);
  }

  dispose(): void {
    this.root.remove();
  }
}
