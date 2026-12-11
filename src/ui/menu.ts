/**
 * Front-end. One overlay element, screens toggled by class so transitions stay
 * cheap. The visual language is a single system: hairline bordered panels, wide
 * letterspaced mono labels, corner brackets, cyan/magenta neon type and keycaps —
 * the same components are reused on the title, garage, settings, pause and
 * results screens so the game reads as one product rather than five forms.
 */
import type { CarDef } from '../vehicle/carDefs.ts';
import { LANGS, t, type Lang } from '../i18n/i18n.ts';

export type Screen = 'none' | 'title' | 'garage' | 'settings' | 'pause' | 'results' | 'credits';

export interface MenuState {
  cars: CarDef[];
  owned: string[];
  selected: string;
  currency: number;
  paints: number[];
  paint: number;
  quality: 'auto' | 'low' | 'medium' | 'high' | 'ultra';
  assists: boolean;
  language: Lang;
  muted: boolean;
  weather: 'clear' | 'rain' | 'fog';
  shards: number;
  shardTotal: number;
  bestTime: number | null;
  bestDrift: number;
}

export interface MenuHooks {
  onPlay(): void;
  onResume(): void;
  onRestart(): void;
  onQuit(): void;
  onSelectCar(id: string): void;
  onBuyCar(id: string): void;
  onPaint(color: number): void;
  onQuality(q: MenuState['quality']): void;
  onAssists(on: boolean): void;
  onLanguage(l: Lang): void;
  onMute(muted: boolean): void;
  onWeather(w: MenuState['weather']): void;
  onCredits(): void;
  onBack(): void;
  onGarage(): void;
  onSettings(): void;
  onRace(mode: 'time' | 'sprint' | 'drift'): void;
}

/* ------------------------------------------------------------------------- */
/* Design tokens                                                             */
/* ------------------------------------------------------------------------- */

const CSS = `
#nm-menu {
  position: fixed; inset: 0; z-index: 40; pointer-events: none; opacity: 0;
  transition: opacity .3s ease;
  --cy: #35e8ff; --cy-dim: rgba(53,232,255,.42);
  --mg: #ff3df0; --mg-dim: rgba(255,61,240,.42);
  --ink: #e9f2ff; --dim: #7d8aa8; --faint: #4d5875;
  --line: rgba(140,180,230,.15); --line-hi: rgba(160,215,255,.42);
  --panel: rgba(6,10,18,.62);
  font-family: "Bahnschrift", "DIN Alternate", "Segoe UI Variable Display", "Segoe UI", system-ui, sans-serif;
  color: var(--ink);
  -webkit-font-smoothing: antialiased;
}
#nm-menu.on { opacity: 1; pointer-events: auto; }
#nm-menu .screen { position: absolute; inset: 0; display: none; }
#nm-menu .screen.on { display: block; }
#nm-menu * { box-sizing: border-box; }

/* Shared atmosphere layers ------------------------------------------------- */
.nm-veil { position: absolute; inset: 0; pointer-events: none;
  background:
    radial-gradient(115% 85% at 50% 42%, rgba(4,7,14,.16) 0%, rgba(3,5,11,.52) 58%, rgba(2,3,8,.78) 100%),
    linear-gradient(180deg, rgba(3,5,11,.62) 0%, rgba(3,5,11,.06) 26%, rgba(3,5,11,.10) 68%, rgba(3,5,11,.80) 100%);
}
.nm-scan { position: absolute; inset: 0; pointer-events: none; opacity: .38;
  background-image: repeating-linear-gradient(0deg, rgba(160,220,255,.035) 0 1px, transparent 1px 3px);
  mix-blend-mode: screen;
}
.nm-vig { position: absolute; inset: 0; pointer-events: none;
  box-shadow: inset 0 0 180px 40px rgba(0,0,0,.7);
}
.nm-mono { font-family: "Consolas", "SF Mono", ui-monospace, monospace; }

/* Keycap ------------------------------------------------------------------- */
.nm-kb {
  display: inline-flex; align-items: center; justify-content: center;
  min-width: 22px; height: 20px; padding: 0 6px;
  font-family: "Consolas", "SF Mono", ui-monospace, monospace;
  font-size: 10px; line-height: 1; letter-spacing: .04em; color: #cfe6ff;
  background: linear-gradient(180deg, rgba(40,60,88,.55), rgba(10,16,26,.75));
  border: 1px solid rgba(150,195,240,.28); border-radius: 3px;
  box-shadow: 0 1px 0 rgba(0,0,0,.55), inset 0 1px 0 rgba(255,255,255,.07);
}

/* Top status bar ----------------------------------------------------------- */
.nm-top { position: absolute; top: 0; left: 0; right: 0; height: 46px;
  display: flex; align-items: center; justify-content: space-between;
  padding: 0 clamp(18px, 3.2vw, 44px);
  font-family: "Consolas", "SF Mono", ui-monospace, monospace;
  font-size: 10px; letter-spacing: .3em; text-transform: uppercase; color: #64708e;
  border-bottom: 1px solid rgba(140,180,230,.09);
}
.nm-top b { color: #b9c9e6; font-weight: 400; }
.nm-top .live { display: inline-block; width: 5px; height: 5px; border-radius: 50%;
  background: var(--cy); box-shadow: 0 0 9px var(--cy); margin-right: 9px;
  animation: nm-pulse 2.4s ease-in-out infinite; vertical-align: 1px; }
@keyframes nm-pulse { 0%,100% { opacity: 1 } 50% { opacity: .25 } }

/* Hero --------------------------------------------------------------------- */
.nm-hero { position: absolute; left: 0; right: 0; top: 46px; bottom: 0;
  display: flex; flex-direction: column; align-items: center; justify-content: center;
  text-align: center; padding: 0 24px 150px; }
.nm-eyebrow { display: flex; align-items: center; gap: 14px; margin-bottom: 16px;
  font-family: "Consolas", "SF Mono", ui-monospace, monospace;
  font-size: 10px; letter-spacing: .46em; text-transform: uppercase; color: #a8bad8;
  text-shadow: 0 1px 10px rgba(0,0,0,.9); }
.nm-eyebrow i { display: block; width: clamp(28px, 7vw, 96px); height: 1px;
  background: linear-gradient(90deg, transparent, rgba(160,215,255,.5)); }
.nm-eyebrow i:last-child { background: linear-gradient(270deg, transparent, rgba(160,215,255,.5)); }

.nm-logo { margin: 0; display: flex; flex-wrap: wrap; justify-content: center;
  gap: 0 .22em; font-size: clamp(44px, 9.6vw, 132px); line-height: .92;
  font-weight: 700; letter-spacing: .1em; text-transform: uppercase; }
.nm-logo .w1 { color: #f2f8ff;
  text-shadow: 0 0 16px rgba(120,225,255,.6), 0 0 46px rgba(53,232,255,.34), 0 0 110px rgba(53,232,255,.18); }
.nm-logo .w2 {
  background: linear-gradient(96deg, #ff2fbe 0%, #ff74dc 34%, #7de9ff 84%, #d6f7ff 100%);
  -webkit-background-clip: text; background-clip: text; color: transparent;
  filter: drop-shadow(0 0 18px rgba(255,61,240,.42)) drop-shadow(0 0 44px rgba(255,61,240,.2));
}
.nm-tag { margin-top: 20px; display: flex; flex-wrap: wrap; align-items: center;
  justify-content: center; gap: 10px;
  font-family: "Consolas", "SF Mono", ui-monospace, monospace;
  font-size: clamp(9px, 1.05vw, 12px); letter-spacing: .26em; text-transform: uppercase; color: #b3c2dc;
  text-shadow: 0 1px 10px rgba(0,0,0,.85), 0 0 26px rgba(0,0,0,.6); }
.nm-tag s { text-decoration: none; color: var(--mg); font-size: .8em; opacity: .85; }

/* Primary action ----------------------------------------------------------- */
.nm-play { margin-top: clamp(26px, 4vh, 44px); position: relative;
  display: inline-flex; align-items: center; justify-content: center; gap: 16px;
  min-width: clamp(220px, 26vw, 300px); padding: 17px 34px; cursor: pointer;
  font-family: inherit; font-size: 15px; font-weight: 600; letter-spacing: .46em;
  text-transform: uppercase; color: #eaf9ff;
  background: linear-gradient(180deg, rgba(24,48,70,.72), rgba(8,18,30,.86));
  border: 1px solid rgba(120,215,255,.5); border-radius: 2px;
  box-shadow: 0 0 0 1px rgba(0,0,0,.6), 0 0 34px rgba(53,232,255,.18), inset 0 0 30px rgba(53,232,255,.07);
  transition: border-color .18s ease, box-shadow .18s ease, transform .18s ease;
  overflow: hidden;
}
.nm-play::after { content: ""; position: absolute; top: 0; bottom: 0; width: 42%;
  left: -60%; pointer-events: none;
  background: linear-gradient(100deg, transparent, rgba(180,240,255,.16), transparent);
  animation: nm-sweep 3.6s ease-in-out infinite; }
@keyframes nm-sweep { 0% { left: -60% } 55%,100% { left: 120% } }
.nm-play:hover { border-color: rgba(170,240,255,.95); transform: translateY(-1px);
  box-shadow: 0 0 0 1px rgba(0,0,0,.6), 0 0 56px rgba(53,232,255,.34), inset 0 0 40px rgba(53,232,255,.13); }
.nm-play:active { transform: translateY(0) scale(.995); }
.nm-play .tri { width: 0; height: 0; border-left: 11px solid var(--cy);
  border-top: 7px solid transparent; border-bottom: 7px solid transparent;
  filter: drop-shadow(0 0 8px var(--cy)); }
.nm-play .br { position: absolute; width: 9px; height: 9px; border: 1px solid var(--cy); opacity: .8; }
.nm-play .br.tl { top: -1px; left: -1px; border-right: 0; border-bottom: 0; }
.nm-play .br.tr { top: -1px; right: -1px; border-left: 0; border-bottom: 0; }
.nm-play .br.bl { bottom: -1px; left: -1px; border-right: 0; border-top: 0; }
.nm-play .br.br2 { bottom: -1px; right: -1px; border-left: 0; border-top: 0; }

.nm-hint { margin-top: 13px; display: flex; align-items: center; gap: 8px;
  font-family: "Consolas", "SF Mono", ui-monospace, monospace;
  font-size: 9.5px; letter-spacing: .24em; text-transform: uppercase; color: #5f6d8c; }
.nm-hint em { font-style: normal; color: #8fa0bd; }

/* Secondary modes ---------------------------------------------------------- */
.nm-modes { margin-top: clamp(20px, 3.4vh, 34px); display: flex; flex-wrap: wrap;
  justify-content: center; gap: 8px; }
.nm-ghost { padding: 10px 16px; cursor: pointer; font-family: inherit;
  font-size: 10px; letter-spacing: .26em; text-transform: uppercase; color: #9db0cd;
  background: rgba(7,12,20,.5); border: 1px solid var(--line); border-radius: 2px;
  transition: all .16s ease; }
.nm-ghost:hover { color: #eaf6ff; border-color: var(--line-hi);
  background: rgba(18,32,48,.7); box-shadow: 0 0 22px rgba(53,232,255,.12); }
.nm-ghost .cnt { margin-left: 9px; color: var(--faint); font-size: 9px; }

/* Controls dock ------------------------------------------------------------ */
.nm-dock { position: absolute; left: 50%; bottom: 46px; transform: translateX(-50%);
  width: min(860px, calc(100vw - 44px)); padding: 13px 20px 15px;
  background: linear-gradient(180deg, rgba(6,11,19,.72), rgba(4,7,13,.8));
  border: 1px solid var(--line); border-radius: 2px;
  box-shadow: 0 24px 60px rgba(0,0,0,.45), inset 0 1px 0 rgba(255,255,255,.03); }
.nm-dock::before, .nm-dock::after { content: ""; position: absolute; width: 10px; height: 10px;
  border: 1px solid var(--cy-dim); }
.nm-dock::before { top: -1px; left: -1px; border-right: 0; border-bottom: 0; }
.nm-dock::after { bottom: -1px; right: -1px; border-left: 0; border-top: 0; }
.nm-dock h4 { margin: 0 0 11px; font-family: "Consolas", ui-monospace, monospace;
  font-size: 9px; letter-spacing: .42em; text-transform: uppercase;
  color: #5d6a88; font-weight: 400; }
.nm-keys { display: grid; grid-template-columns: repeat(auto-fit, minmax(132px, 1fr));
  gap: 9px 16px; }
.nm-key { display: flex; align-items: center; gap: 5px; min-width: 0; }
.nm-key .lbl { margin-left: 5px; font-family: "Consolas", ui-monospace, monospace;
  font-size: 9px; letter-spacing: .16em; text-transform: uppercase; color: #8b9ab8;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

/* Footer ------------------------------------------------------------------- */
.nm-foot { position: absolute; left: 0; right: 0; bottom: 16px; text-align: center;
  font-family: "Consolas", ui-monospace, monospace; font-size: 8.5px;
  letter-spacing: .34em; text-transform: uppercase; color: #414c66; }
.nm-foot b { color: #6b7a99; font-weight: 400; }

/* ------------------------------------------------------------------------- */
/* Panels (garage / settings / results / credits / pause)                     */
/* ------------------------------------------------------------------------- */
.nm-page { position: absolute; inset: 0; display: flex; flex-direction: column;
  padding: 62px clamp(18px, 4vw, 56px) 34px; overflow-y: auto; }
.nm-page-head { display: flex; align-items: flex-end; justify-content: space-between;
  gap: 20px; padding-bottom: 14px; border-bottom: 1px solid var(--line); margin-bottom: 22px; }
.nm-page-head .kick { font-family: "Consolas", ui-monospace, monospace;
  font-size: 9px; letter-spacing: .42em; text-transform: uppercase; color: var(--cy); }
.nm-page-head h2 { margin: 6px 0 0; font-size: clamp(26px, 3.4vw, 44px);
  font-weight: 700; letter-spacing: .12em; text-transform: uppercase; color: #f3f8ff;
  text-shadow: 0 0 26px rgba(53,232,255,.22); }
.nm-page-head .right { display: flex; align-items: center; gap: 14px; }
.nm-money { font-family: "Consolas", ui-monospace, monospace; font-size: 13px;
  letter-spacing: .16em; color: #ffd79a; text-shadow: 0 0 18px rgba(255,190,90,.35); }

.nm-btn { padding: 11px 20px; cursor: pointer; font-family: inherit;
  font-size: 10px; letter-spacing: .26em; text-transform: uppercase; color: #cfdcef;
  background: rgba(8,13,22,.66); border: 1px solid var(--line); border-radius: 2px;
  transition: all .16s ease; }
.nm-btn:hover { color: #fff; border-color: var(--line-hi); background: rgba(18,32,48,.78); }
.nm-btn.pri { color: #f2fbff; border-color: rgba(255,61,240,.5);
  background: linear-gradient(90deg, rgba(255,61,240,.16), rgba(53,232,255,.09));
  box-shadow: 0 0 26px rgba(255,61,240,.16); }
.nm-btn.pri:hover { box-shadow: 0 0 44px rgba(255,61,240,.3); border-color: rgba(255,61,240,.9); }
.nm-btn:disabled { opacity: .35; cursor: default; }
.nm-btn:disabled:hover { border-color: var(--line); background: rgba(8,13,22,.66); }

/* Garage ------------------------------------------------------------------- */
.nm-garage { display: grid; grid-template-columns: 1.05fr 1fr; gap: 20px; flex: 1; min-height: 0; }
.nm-list { display: flex; flex-direction: column; gap: 7px; overflow-y: auto; padding-right: 6px; }
.nm-row { display: grid; grid-template-columns: 1fr auto; align-items: center; gap: 12px;
  padding: 13px 16px; cursor: pointer; border: 1px solid var(--line); border-radius: 2px;
  background: rgba(7,12,20,.5); transition: all .15s ease; }
.nm-row:hover { border-color: var(--line-hi); background: rgba(16,28,44,.66); transform: translateX(2px); }
.nm-row.sel { border-color: rgba(255,61,240,.55);
  background: linear-gradient(90deg, rgba(255,61,240,.11), rgba(7,12,20,.5));
  box-shadow: inset 3px 0 0 var(--mg), 0 0 26px rgba(255,61,240,.12); }
.nm-row .nm { font-size: 14px; letter-spacing: .1em; color: #eef4ff; }
.nm-row .cl { margin-top: 4px; font-family: "Consolas", ui-monospace, monospace;
  font-size: 8.5px; letter-spacing: .24em; text-transform: uppercase; color: #6d7c9c; }
.nm-row .tag { font-family: "Consolas", ui-monospace, monospace; font-size: 9px;
  letter-spacing: .18em; text-transform: uppercase; color: #8ff4ff; }
.nm-row .tag.lock { color: #ffb020; }

.nm-detail { border: 1px solid var(--line); border-radius: 2px; padding: 20px 22px;
  background: linear-gradient(180deg, rgba(9,14,24,.72), rgba(5,8,14,.66));
  display: flex; flex-direction: column; }
.nm-detail h3 { margin: 0 0 3px; font-size: 26px; letter-spacing: .08em; color: #fff; }
.nm-detail .cl { font-family: "Consolas", ui-monospace, monospace; font-size: 9px;
  letter-spacing: .24em; text-transform: uppercase; color: #6d7c9c; }
.nm-detail .blurb { margin: 12px 0 18px; font-size: 12px; line-height: 1.65; color: #94a3c0; }
.nm-stat { display: grid; grid-template-columns: 82px 1fr 30px; gap: 10px;
  align-items: center; margin-bottom: 9px; }
.nm-stat span { font-family: "Consolas", ui-monospace, monospace; font-size: 8.5px;
  letter-spacing: .2em; text-transform: uppercase; color: #7c8aa8; }
.nm-stat .bar { height: 3px; background: rgba(255,255,255,.07); border-radius: 2px; overflow: hidden; }
.nm-stat .bar i { display: block; height: 100%;
  background: linear-gradient(90deg, var(--cy), var(--mg)); box-shadow: 0 0 10px rgba(53,232,255,.5); }
.nm-stat em { font-family: "Consolas", ui-monospace, monospace; font-style: normal;
  font-size: 9px; color: #8fa0bd; text-align: right; }
.nm-sw { display: flex; gap: 8px; flex-wrap: wrap; margin: 18px 0 20px; }
.nm-sw i { width: 26px; height: 26px; border-radius: 50%; cursor: pointer;
  border: 2px solid transparent; transition: all .14s ease;
  box-shadow: inset 0 -7px 11px rgba(0,0,0,.5), 0 0 0 1px rgba(255,255,255,.13); }
.nm-sw i:hover { transform: scale(1.1); }
.nm-sw i.sel { border-color: var(--cy); box-shadow: 0 0 15px rgba(53,232,255,.75); }
.nm-detail .acts { display: flex; gap: 9px; margin-top: auto; }

/* Settings ----------------------------------------------------------------- */
.nm-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(238px, 1fr)); gap: 14px; align-items: start; }
.nm-card { border: 1px solid var(--line); border-radius: 2px; padding: 16px 18px;
  background: rgba(7,12,20,.55); }
.nm-card h4 { margin: 0 0 13px; font-family: "Consolas", ui-monospace, monospace;
  font-size: 9px; letter-spacing: .38em; text-transform: uppercase;
  color: #5d6a88; font-weight: 400; }
.nm-seg { display: flex; gap: 5px; flex-wrap: wrap; }
.nm-seg button { flex: 1 1 auto; min-height: 34px; padding: 9px 10px; cursor: pointer; font-family: inherit;
  font-size: 9.5px; letter-spacing: .16em; text-transform: uppercase; color: #9aabc7;
  background: rgba(10,16,26,.6); border: 1px solid var(--line); border-radius: 2px;
  transition: all .14s ease; }
.nm-seg button:hover { color: #fff; border-color: var(--line-hi); }
.nm-seg button.on { color: #8ff4ff; border-color: rgba(53,232,255,.62);
  background: rgba(53,232,255,.13); box-shadow: 0 0 18px rgba(53,232,255,.16); }
.nm-tgl { display: flex; align-items: center; justify-content: space-between;
  padding: 10px 0; font-family: "Consolas", ui-monospace, monospace; font-size: 9.5px;
  letter-spacing: .16em; text-transform: uppercase; color: #93a3c0; }
.nm-tgl + .nm-tgl { border-top: 1px solid rgba(255,255,255,.05); }
.nm-switch { width: 40px; height: 21px; border-radius: 11px; position: relative;
  cursor: pointer; background: rgba(255,255,255,.1);
  border: 1px solid rgba(255,255,255,.09); transition: background .16s ease; }
.nm-switch i { position: absolute; top: 2px; left: 2px; width: 15px; height: 15px;
  border-radius: 50%; background: #7d8aa8; transition: all .16s ease; }
.nm-switch.on { background: rgba(53,232,255,.26); border-color: rgba(53,232,255,.4); }
.nm-switch.on i { left: 21px; background: var(--cy); box-shadow: 0 0 12px var(--cy); }

/* Results ------------------------------------------------------------------ */
.nm-center { flex: 1; display: flex; align-items: center; justify-content: center; }
.nm-result { width: min(520px, 92vw); padding: 34px 36px; text-align: center;
  border: 1px solid var(--line); border-radius: 2px;
  background: linear-gradient(180deg, rgba(11,17,28,.9), rgba(5,8,14,.86));
  box-shadow: 0 34px 100px rgba(0,0,0,.6); }
.nm-result .kick { font-family: "Consolas", ui-monospace, monospace; font-size: 9px;
  letter-spacing: .42em; text-transform: uppercase; color: var(--cy); }
.nm-result h2 { margin: 10px 0 0; font-size: 32px; letter-spacing: .16em;
  text-transform: uppercase; color: #fff; }
.nm-result .big { margin: 20px 0 6px; font-family: "Consolas", ui-monospace, monospace;
  font-size: 54px; font-weight: 700; color: #8ff4ff; font-variant-numeric: tabular-nums;
  text-shadow: 0 0 34px rgba(53,232,255,.55); }
.nm-result .sub { font-family: "Consolas", ui-monospace, monospace; font-size: 9px;
  letter-spacing: .3em; text-transform: uppercase; color: #7d8aa8; }
.nm-result .acts { display: flex; gap: 9px; margin-top: 26px; }
.nm-body { font-size: 13px; line-height: 1.85; color: #9aabc7; }

/* Responsive --------------------------------------------------------------- */
@media (max-height: 760px) {
  .nm-hero { padding-bottom: 132px; }
  .nm-logo { font-size: clamp(36px, 7.2vw, 92px); }
  .nm-tag { margin-top: 14px; }
  .nm-play { margin-top: 20px; padding: 13px 28px; font-size: 13px; }
  .nm-modes { margin-top: 16px; }
  .nm-ghost { padding: 8px 13px; font-size: 9px; }
  .nm-dock { padding: 10px 16px 12px; bottom: 34px; }
  .nm-keys { gap: 7px 14px; }
  .nm-foot { bottom: 12px; font-size: 8px; }
}
@media (max-height: 620px) {
  .nm-tag, .nm-hint { display: none; }
  .nm-logo { font-size: clamp(28px, 6vw, 64px); }
  .nm-dock { display: none; }
  .nm-hero { padding-bottom: 60px; }
}
@media (max-width: 900px) {
  .nm-garage { grid-template-columns: 1fr; }
  .nm-keys { grid-template-columns: repeat(auto-fit, minmax(118px, 1fr)); }
}
`;

/* ------------------------------------------------------------------------- */
/* Helpers                                                                   */
/* ------------------------------------------------------------------------- */

const kb = (k: string) => `<span class="nm-kb">${k}</span>`;
const keys = (list: string[], label: string) =>
  `<div class="nm-key">${list.map(kb).join('')}<span class="lbl">${label}</span></div>`;

function clockText(): string {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

const WEATHER_LABEL: Record<string, string> = {
  clear: 'CLEAR NIGHT', rain: 'HEAVY RAIN', fog: 'LOW FOG',
};

export class Menu {
  private root: HTMLDivElement;
  private screens: Record<Exclude<Screen, 'none'>, HTMLDivElement>;
  private current: Screen = 'none';
  private state!: MenuState;
  /** Skips redundant innerHTML writes so CSS animations are not restarted. */
  private lastHTML: Partial<Record<Screen, string>> = {};

  constructor(private hooks: MenuHooks) {
    if (!document.getElementById('nm-menu-style')) {
      const st = document.createElement('style');
      st.id = 'nm-menu-style';
      st.textContent = CSS;
      document.head.appendChild(st);
    }
    this.root = document.createElement('div');
    this.root.id = 'nm-menu';
    this.root.innerHTML = `
      <div class="screen" data-screen="title"></div>
      <div class="screen" data-screen="garage"></div>
      <div class="screen" data-screen="settings"></div>
      <div class="screen" data-screen="pause"></div>
      <div class="screen" data-screen="results"></div>
      <div class="screen" data-screen="credits"></div>
    `;
    document.body.appendChild(this.root);
    const q = (s: string) => this.root.querySelector(s) as HTMLDivElement;
    this.screens = {
      title: q('[data-screen="title"]'),
      garage: q('[data-screen="garage"]'),
      settings: q('[data-screen="settings"]'),
      pause: q('[data-screen="pause"]'),
      results: q('[data-screen="results"]'),
      credits: q('[data-screen="credits"]'),
    };

    // ENTER / SPACE starts a run from the title (matches the on-screen hint).
    window.addEventListener('keydown', (e) => {
      if (this.current !== 'title') return;
      if (e.code === 'Enter' || e.code === 'Space' || e.code === 'NumpadEnter') {
        e.preventDefault();
        this.hooks.onPlay();
      }
    });
  }

  get screen(): Screen { return this.current; }

  show(screen: Screen): void {
    this.current = screen;
    this.root.classList.toggle('on', screen !== 'none');
    for (const [name, el] of Object.entries(this.screens)) {
      el.classList.toggle('on', name === screen);
    }
    if (screen !== 'none' && this.state) this.renderScreen(screen);
  }

  render(state: MenuState): void {
    this.state = state;
    if (this.current !== 'none') this.renderScreen(this.current);
  }

  private paint(screen: Exclude<Screen, 'none'>, html: string): void {
    if (this.lastHTML[screen] === html) return;
    this.lastHTML[screen] = html;
    this.screens[screen].innerHTML = html;
  }

  private renderScreen(screen: Screen): void {
    switch (screen) {
      case 'title': this.paint('title', this.titleHTML()); this.wireTitle(); break;
      case 'garage': this.paint('garage', this.garageHTML()); this.wireGarage(); break;
      case 'settings': this.paint('settings', this.settingsHTML()); this.wireSettings(); break;
      case 'pause': this.paint('pause', this.pauseHTML()); this.wirePause(); break;
      case 'results': this.paint('results', this.resultsHTML()); this.wireResults(); break;
      case 'credits': this.paint('credits', this.creditsHTML()); this.wireCredits(); break;
      default: break;
    }
  }

  /* ----------------------------------------------------------------------- */

  private titleHTML(): string {
    const s = this.state;
    return `
      <div class="nm-veil"></div>
      <div class="nm-scan"></div>
      <div class="nm-vig"></div>

      <div class="nm-top">
        <div><span class="live"></span>NM·03 · <b>MERIDIAN CORE</b></div>
        <div><b>${clockText()}</b> · ${WEATHER_LABEL[s.weather] ?? 'CLEAR NIGHT'}</div>
      </div>

      <div class="nm-hero">
        <div class="nm-eyebrow"><i></i><span>AN OPEN CITY AT NIGHT</span><i></i></div>
        <h1 class="nm-logo"><span class="w1">NEON</span><span class="w2">MERIDIAN</span></h1>
        <div class="nm-tag"><b>WET STREETS</b><s>◆</s><b>FAST CARS</b><s>◆</s><b>${s.shards} / ${s.shardTotal} SHARDS FOUND</b></div>

        <button class="nm-play" data-act="play">
          <span class="br tl"></span><span class="br tr"></span>
          <span class="br bl"></span><span class="br br2"></span>
          <span class="tri"></span>${t('play')}
        </button>
        <div class="nm-hint">${kb('ENTER')} <em>or</em> ${kb('SPACE')} <em>to start</em></div>

        <div class="nm-modes">
          <button class="nm-ghost" data-act="time">${t('timeTrial')}</button>
          <button class="nm-ghost" data-act="drift">${t('drift')} ZONES</button>
          <button class="nm-ghost" data-act="garage">${t('garage')}<span class="cnt">${s.owned.length}</span></button>
          <button class="nm-ghost" data-act="settings">${t('settings')}</button>
          <button class="nm-ghost" data-act="credits">${t('credits')}</button>
        </div>
      </div>

      <div class="nm-dock">
        <h4>${t('controls')}</h4>
        <div class="nm-keys">
          ${keys(['W', 'S'], t('throttle'))}
          ${keys(['A', 'D'], t('steer'))}
          ${keys(['SPACE'], t('handbrake'))}
          ${keys(['SHIFT'], t('nitro'))}
          ${keys(['B'], t('camera'))}
          ${keys(['F'], 'FLY / LAND')}
          ${keys(['SPACE'], 'CLIMB (IN AIR)')}
          ${keys(['E'], 'LIFT')}
          ${keys(['C'], 'LOOK BACK')}
          ${keys(['R'], t('reset'))}
          ${keys(['L'], 'HEADLIGHTS')}
          ${keys(['M'], t('audio'))}
          ${keys(['ESC'], t('pause'))}
        </div>
      </div>

      <div class="nm-foot">EVERY MODEL, TEXTURE AND SOUND IS <b>MADE IN CODE</b> · NO DOWNLOADED ASSETS</div>
    `;
  }

  private wireTitle(): void {
    const el = this.screens.title;
    el.querySelector('[data-act="play"]')?.addEventListener('click', () => this.hooks.onPlay());
    el.querySelector('[data-act="time"]')?.addEventListener('click', () => this.hooks.onRace('time'));
    el.querySelector('[data-act="drift"]')?.addEventListener('click', () => this.hooks.onRace('drift'));
    el.querySelector('[data-act="garage"]')?.addEventListener('click', () => this.hooks.onGarage());
    el.querySelector('[data-act="settings"]')?.addEventListener('click', () => this.hooks.onSettings());
    el.querySelector('[data-act="credits"]')?.addEventListener('click', () => this.hooks.onCredits());
  }

  private pageHead(kick: string, title: string, right: string): string {
    return `<div class="nm-page-head">
      <div><div class="kick">${kick}</div><h2>${title}</h2></div>
      <div class="right">${right}</div>
    </div>`;
  }

  private garageHTML(): string {
    const s = this.state;
    const car = s.cars.find((c) => c.id === s.selected) ?? s.cars[0]!;
    const owned = s.owned.includes(car.id);
    const rows = s.cars.map((c) => {
      const isOwned = s.owned.includes(c.id);
      const state = isOwned ? (c.id === s.selected ? t('equipped') : t('owned')) : `${c.price.toLocaleString()} CR`;
      return `<div class="nm-row ${c.id === s.selected ? 'sel' : ''}" data-car="${c.id}">
        <div><div class="nm">${c.name}</div><div class="cl">${c.class} · ${c.drivetrain}</div></div>
        <div class="tag ${isOwned ? '' : 'lock'}">${state}</div>
      </div>`;
    }).join('');

    const swatches = s.paints.map((p) =>
      `<i class="${p === s.paint ? 'sel' : ''}" data-paint="${p}" style="background:#${p.toString(16).padStart(6, '0')}"></i>`).join('');

    const stat = (label: string, v: number) =>
      `<div class="nm-stat"><span>${label}</span><div class="bar"><i style="width:${v * 10}%"></i></div><em>${v}</em></div>`;

    return `
      <div class="nm-veil"></div><div class="nm-scan"></div>
      <div class="nm-page">
        ${this.pageHead(t('garage'), t('selectCar'), `<div class="nm-money">${s.currency.toLocaleString()} CR</div>
          <button class="nm-btn" data-act="back">${t('back')}</button>`)}
        <div class="nm-garage">
          <div class="nm-list">${rows}</div>
          <div class="nm-detail">
            <h3>${car.name}</h3>
            <div class="cl">${car.class} · ${car.drivetrain}</div>
            <div class="blurb">${car.blurb}</div>
            ${stat(t('top'), car.stats.top)}
            ${stat(t('accel'), car.stats.accel)}
            ${stat(t('handling'), car.stats.handling)}
            ${stat(t('driftStat'), car.stats.drift)}
            <div class="nm-sw">${swatches}</div>
            <div class="acts">
              ${owned
                ? `<button class="nm-btn pri" data-act="equip" style="flex:1">${t('equipped')}</button>`
                : `<button class="nm-btn pri" data-act="buy" style="flex:1" ${s.currency < car.price ? 'disabled' : ''}>${t('buy')} · ${car.price.toLocaleString()}</button>`}
            </div>
          </div>
        </div>
      </div>
    `;
  }

  private wireGarage(): void {
    const el = this.screens.garage;
    el.querySelectorAll<HTMLElement>('[data-car]').forEach((row) => {
      row.addEventListener('click', () => {
        this.state.selected = row.dataset.car!;
        this.render(this.state);
      });
    });
    el.querySelectorAll<HTMLElement>('[data-paint]').forEach((sw) => {
      sw.addEventListener('click', () => {
        this.state.paint = Number(sw.dataset.paint);
        this.hooks.onPaint(this.state.paint);
        this.render(this.state);
      });
    });
    el.querySelector('[data-act="buy"]')?.addEventListener('click', () => this.hooks.onBuyCar(this.state.selected));
    el.querySelector('[data-act="equip"]')?.addEventListener('click', () => this.hooks.onSelectCar(this.state.selected));
    el.querySelector('[data-act="back"]')?.addEventListener('click', () => this.hooks.onBack());
  }

  private settingsHTML(): string {
    const s = this.state;
    const q = (v: string, label: string) =>
      `<button class="${s.quality === v ? 'on' : ''}" data-q="${v}">${label}</button>`;
    const w = (v: string, label: string) =>
      `<button class="${s.weather === v ? 'on' : ''}" data-w="${v}">${label}</button>`;
    const langs = LANGS.map((l) =>
      `<button class="${s.language === l.id ? 'on' : ''}" data-lang="${l.id}">${l.label}</button>`).join('');
    return `
      <div class="nm-veil"></div><div class="nm-scan"></div>
      <div class="nm-page">
        ${this.pageHead(t('settings'), t('settings'), `<button class="nm-btn" data-act="back">${t('back')}</button>`)}
        <div class="nm-grid">
          <div class="nm-card"><h4>${t('quality')}</h4><div class="nm-seg">
            ${q('auto', t('auto'))}${q('low', t('low'))}${q('medium', t('medium'))}${q('high', t('high'))}${q('ultra', t('ultra'))}
          </div></div>
          <div class="nm-card"><h4>${t('weather')}</h4><div class="nm-seg">
            ${w('clear', t('clear'))}${w('rain', t('rain'))}${w('fog', t('fog'))}
          </div></div>
          <div class="nm-card"><h4>${t('assists')}</h4>
            <div class="nm-tgl"><span>${t('assists')}</span>
              <div class="nm-switch ${s.assists ? 'on' : ''}" data-act="assists"><i></i></div></div>
            <div class="nm-tgl"><span>${t('audio')}</span>
              <div class="nm-switch ${s.muted ? '' : 'on'}" data-act="mute"><i></i></div></div>
          </div>
          <div class="nm-card"><h4>${t('language')}</h4><div class="nm-seg">${langs}</div></div>
        </div>
      </div>
    `;
  }

  private wireSettings(): void {
    const el = this.screens.settings;
    el.querySelectorAll<HTMLElement>('[data-q]').forEach((b) =>
      b.addEventListener('click', () => { this.hooks.onQuality(b.dataset.q as MenuState['quality']); }));
    el.querySelectorAll<HTMLElement>('[data-w]').forEach((b) =>
      b.addEventListener('click', () => { this.hooks.onWeather(b.dataset.w as MenuState['weather']); }));
    el.querySelectorAll<HTMLElement>('[data-lang]').forEach((b) =>
      b.addEventListener('click', () => { this.hooks.onLanguage(b.dataset.lang as Lang); }));
    el.querySelector('[data-act="assists"]')?.addEventListener('click', () => this.hooks.onAssists(!this.state.assists));
    el.querySelector('[data-act="mute"]')?.addEventListener('click', () => this.hooks.onMute(!this.state.muted));
    el.querySelector('[data-act="back"]')?.addEventListener('click', () => this.hooks.onBack());
  }

  private pauseHTML(): string {
    return `
      <div class="nm-veil"></div><div class="nm-scan"></div>
      <div class="nm-page">
        ${this.pageHead(t('paused'), 'PAUSED', '')}
        <div class="nm-modes" style="justify-content:flex-start;margin-top:0">
          <button class="nm-btn pri" data-act="resume">${t('resume')} ${kb('ESC')}</button>
          <button class="nm-btn" data-act="restart">${t('restart')}</button>
          <button class="nm-btn" data-act="settings">${t('settings')}</button>
          <button class="nm-btn" data-act="quit">${t('quit')}</button>
        </div>
      </div>
    `;
  }

  private wirePause(): void {
    const el = this.screens.pause;
    el.querySelector('[data-act="resume"]')?.addEventListener('click', () => this.hooks.onResume());
    el.querySelector('[data-act="restart"]')?.addEventListener('click', () => this.hooks.onRestart());
    el.querySelector('[data-act="settings"]')?.addEventListener('click', () => this.hooks.onSettings());
    el.querySelector('[data-act="quit"]')?.addEventListener('click', () => this.hooks.onQuit());
  }

  private resultsHTML(): string {
    const s = this.state;
    const time = s.bestTime != null ? formatTime(s.bestTime) : '—';
    return `
      <div class="nm-veil"></div><div class="nm-scan"></div>
      <div class="nm-page">
        <div class="nm-center"><div class="nm-result">
          <div class="kick">${t('timeTrial')}</div>
          <h2>${t('finish')}</h2>
          <div class="big">${time}</div>
          <div class="sub">${t('best')} · ${s.bestDrift.toLocaleString()} ${t('score')}</div>
          <div class="acts">
            <button class="nm-btn pri" data-act="retry" style="flex:1">${t('retry')}</button>
            <button class="nm-btn" data-act="quit" style="flex:1">${t('quit')}</button>
          </div>
        </div></div>
      </div>
    `;
  }

  private wireResults(): void {
    const el = this.screens.results;
    el.querySelector('[data-act="retry"]')?.addEventListener('click', () => this.hooks.onRestart());
    el.querySelector('[data-act="quit"]')?.addEventListener('click', () => this.hooks.onQuit());
  }

  private creditsHTML(): string {
    return `
      <div class="nm-veil"></div><div class="nm-scan"></div>
      <div class="nm-page">
        ${this.pageHead(t('credits'), 'NEON MERIDIAN', `<button class="nm-btn" data-act="back">${t('back')}</button>`)}
        <p class="nm-body" style="max-width:660px">${t('creditsBody')}</p>
        <p class="nm-body" style="max-width:660px;color:#6d7c9c;font-size:11px;font-family:Consolas,ui-monospace,monospace;letter-spacing:.06em">
          ENGINE · Three.js + Rapier (WASM)<br>
          CITY · original procedural street graph, no third-party map data<br>
          AUDIO · synthesised at runtime<br>
          NO THIRD-PARTY MODELS, TEXTURES, AUDIO OR TRADEMARKS
        </p>
      </div>
    `;
  }

  private wireCredits(): void {
    this.screens.credits.querySelector('[data-act="back"]')?.addEventListener('click', () => this.hooks.onBack());
  }
}

export function formatTime(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  const ms = Math.floor((seconds % 1) * 1000);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(ms).padStart(3, '0')}`;
}
