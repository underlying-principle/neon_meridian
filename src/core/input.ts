/**
 * Input layer — one route from raw devices to game actions (Playgama controls guide).
 * Keyboard uses KeyboardEvent.code (physical layout), gamepad analog axes use a
 * 0.12 deadzone, all driving inputs are smoothed. Sampled once per physics step.
 * No allocations after construction: the mutable `drive` struct is reused.
 */
import type { Bridge } from '../platform/bridge.ts';

export interface DriveInput {
  /** 0..1 */
  throttle: number;
  /** 0..1 */
  brake: number;
  /** -1..1 (left negative) */
  steer: number;
  /** 0..1 */
  handbrake: number;
  /** 0..1 */
  nitro: number;
}

export type ActionId =
  | 'pause' | 'mute' | 'map' | 'photo' | 'resetCar' | 'lookBack'
  | 'headlights' | 'horn' | 'camera' | 'interact' | 'flight';

interface GamepadState { connected: boolean; steer: number; throttle: number; brake: number; handbrake: number; nitro: number }

const DEADZONE = 0.12;

function dz(v: number, dzv = DEADZONE): number {
  const a = Math.abs(v);
  if (a < dzv) return 0;
  // rescale so the deadzone edge maps to 0 and 1 stays 1
  const n = (a - dzv) / (1 - dzv);
  return n > 1 ? 1 : (n < 0 ? 0 : n) * Math.sign(v);
}

function approach(cur: number, target: number, rateUp: number, rateDown: number, dt: number): number {
  const rate = Math.abs(target) > Math.abs(cur) ? rateUp : rateDown;
  const d = target - cur;
  const step = rate * dt;
  if (Math.abs(d) <= step) return target;
  return cur + Math.sign(d) * step;
}

export class InputManager {
  /** Mutable per-step driving input, read by the vehicle. Never replaced. */
  readonly drive: DriveInput = { throttle: 0, brake: 0, steer: 0, handbrake: 0, nitro: 0 };

  /** Raw device state (pre-smoothing) — exposed for the HUD and tests. */
  keyboard = { throttle: 0, brake: 0, steerL: 0, steerR: 0, handbrake: 0, nitro: 0 };
  gamepad: GamepadState = { connected: false, steer: 0, throttle: 0, brake: 0, handbrake: 0, nitro: 0 };
  gamepadEverConnected = false;

  /** Speed-sensitive steering shaping: the vehicle sets this each step (m/s). */
  speedForSteering = 0;
  /** Tunables (set by settings). */
  steerSpeed = 3.1;        // ramp rate at standstill (1/s)
  steerReturnSpeed = 4.6;  // ramp rate when recentering
  keyboardThrottleRate = 4.2;
  keyboardBrakeRate = 5.2;

  enabled = true;
  private actions = new Set<ActionId>();
  private actionListeners = new Map<ActionId, Set<() => void>>();
  private pressed = new Set<string>();
  private padIndex = -1;
  private touch = { throttle: 0, brake: 0, steer: 0, handbrake: 0, nitro: 0, active: false };
  /** Touch controls attached from the UI layer (desktop ignores them, Playgama 1.5.4). */
  touchProvider: ((t: typeof this.touch) => void) | null = null;

  private onAction: ((a: ActionId) => void) | null = null;

  constructor(private bridge: Bridge) {
    window.addEventListener('keydown', this.keydown, { passive: false });
    window.addEventListener('keyup', this.keyup);
    window.addEventListener('blur', this.clearAll);
    window.addEventListener('gamepadconnected', this.padConnect);
    window.addEventListener('gamepaddisconnected', this.padDisconnect);
  }

  /** Call after the boot screen accepts the first click — gamepad keyboard focus etc. */
  dispose(): void {
    window.removeEventListener('keydown', this.keydown);
    window.removeEventListener('keyup', this.keyup);
    window.removeEventListener('blur', this.clearAll);
    window.removeEventListener('gamepadconnected', this.padConnect);
    window.removeEventListener('gamepaddisconnected', this.padDisconnect);
  }

  setOnAction(cb: ((a: ActionId) => void) | null): void { this.onAction = cb; }

  on(name: ActionId, cb: () => void): void {
    let s = this.actionListeners.get(name);
    if (!s) { s = new Set(); this.actionListeners.set(name, s); }
    s.add(cb);
  }

  private fire(a: ActionId): void {
    this.actions.add(a);
    this.onAction?.(a);
    this.actionListeners.get(a)?.forEach((f) => f());
  }

  /** One-shot actions consumed by gameplay systems each frame. */
  consumeActions(): Set<ActionId> { return this.actions; }
  clearActions(): void { this.actions.clear(); }

  isDown(code: string): boolean { return this.pressed.has(code); }

  setTouch(throttle: number, brake: number, steer: number, handbrake: number, nitro: number): void {
    this.touch.active = true;
    this.touch.throttle = throttle; this.touch.brake = brake;
    this.touch.steer = steer; this.touch.handbrake = handbrake; this.touch.nitro = nitro;
  }
  clearTouch(): void { this.touch.active = false; }

  private keydown = (e: KeyboardEvent): void => {
    if (e.repeat) { e.preventDefault(); return; }
    this.pressed.add(e.code);
    // Playgama guide: preventDefault on Space/arrows so the page never scrolls.
    switch (e.code) {
      case 'Space': case 'ArrowUp': case 'ArrowDown': case 'ArrowLeft': case 'ArrowRight':
      case 'Tab': case 'KeyP': case 'KeyM': case 'KeyN': case 'KeyR': case 'KeyH':
      case 'KeyL': case 'KeyC': case 'KeyE': case 'KeyV': case 'KeyF':
        e.preventDefault();
        break;
      default: break;
    }
    this.syncKeyboardHeld();
    switch (e.code) {
      case 'KeyP': this.fire('pause'); break;
      case 'KeyM': this.fire('mute'); break;
      case 'KeyN': this.fire('map'); break;
      case 'KeyV': this.fire('photo'); break;
      case 'KeyR': this.fire('resetCar'); break;
      case 'KeyC': this.fire('lookBack'); break;
      case 'KeyL': this.fire('headlights'); break;
      case 'KeyH': this.fire('horn'); break;
      case 'KeyV2': break;
      case 'KeyB': this.fire('camera'); break;
      case 'KeyE': this.fire('interact'); break;
      case 'KeyF': this.fire('flight'); break;
      default: break;
    }
  };

  private keyup = (e: KeyboardEvent): void => {
    this.pressed.delete(e.code);
    this.syncKeyboardHeld();
  };

  private syncKeyboardHeld(): void {
    const p = this.pressed;
    this.keyboard.throttle = (p.has('KeyW') || p.has('ArrowUp')) ? 1 : 0;
    this.keyboard.brake = (p.has('KeyS') || p.has('ArrowDown')) ? 1 : 0;
    this.keyboard.steerL = (p.has('KeyA') || p.has('ArrowLeft')) ? 1 : 0;
    this.keyboard.steerR = (p.has('KeyD') || p.has('ArrowRight')) ? 1 : 0;
    this.keyboard.handbrake = p.has('Space') ? 1 : 0;
    this.keyboard.nitro = p.has('ShiftLeft') || p.has('ShiftRight') ? 1 : 0;
  }

  private padConnect = (e: GamepadEvent): void => {
    this.padIndex = e.gamepad.index;
    this.gamepadEverConnected = true;
    this.gamepad.connected = true;
  };
  private padDisconnect = (e: GamepadEvent): void => {
    if (e.gamepad.index === this.padIndex) {
      this.padIndex = -1;
      this.gamepad.connected = false;
      this.gamepad.steer = 0; this.gamepad.throttle = 0; this.gamepad.brake = 0;
      this.gamepad.handbrake = 0; this.gamepad.nitro = 0;
    }
  };

  private pollGamepad(dt: number): boolean {
    const nav = navigator as Navigator & { getGamepads?(): (Gamepad | null)[] };
    if (!nav.getGamepads || this.padIndex < 0) return false;
    const pads = nav.getGamepads();
    const pad = pads && this.padIndex < pads.length ? pads[this.padIndex] : null;
    if (!pad) { this.gamepad.connected = false; return false; }
    this.gamepad.connected = true;
    const steerRaw = pad.axes.length > 0 ? dz(pad.axes[0]!) : 0;

    // Prefer analog triggers; fall back to stick Y for pads without them.
    const rt = pad.buttons.length > 7 ? pad.buttons[7]!.value : 0;
    const lt = pad.buttons.length > 6 ? pad.buttons[6]!.value : 0;
    const stickY = pad.axes.length > 1 ? dz(pad.axes[1]!) : 0;
    let throttle = rt, brake = lt;
    if (rt < 0.04 && lt < 0.04 && Math.abs(stickY) > 0.02) {
      throttle = stickY < 0 ? -stickY : 0;
      brake = stickY > 0 ? stickY : 0;
    }
    // A = handbrake, B = nitro (standard mapping buttons 0/1)
    const handbrake = pad.buttons.length > 0 ? (pad.buttons[0]!.pressed ? 1 : 0) : 0;
    const nitro = pad.buttons.length > 1 ? (pad.buttons[1]!.pressed ? 1 : 0) : 0;

    this.gamepad.steer = steerRaw;
    this.gamepad.throttle = throttle;
    this.gamepad.brake = brake;
    this.gamepad.handbrake = handbrake;
    this.gamepad.nitro = nitro;

    // Edge-detected pad actions.
    this.pollPadButton(pad, 9, 'pause', dt);       // Start
    this.pollPadButton(pad, 8, 'map', dt);         // Back/Select
    this.pollPadButton(pad, 3, 'headlights', dt);  // Y/Triangle
    this.pollPadButton(pad, 2, 'lookBack', dt);    // X/Square
    this.pollPadButton(pad, 5, 'horn', dt);        // RB
    this.pollPadButton(pad, 4, 'resetCar', dt);    // LB
    this.pollPadButton(pad, 6, 'camera', dt);      // LT click-ish (view)
    return true;
  }

  private padPrev = new Map<number, boolean>();
  private padHoldMs = new Map<number, number>();
  private pollPadButton(pad: Gamepad, index: number, action: ActionId, dt: number): void {
    const pressed = pad.buttons.length > index && pad.buttons[index]!.pressed;
    const prev = this.padPrev.get(index) ?? false;
    if (pressed && !prev) { this.fire(action); this.padHoldMs.set(index, 0); }
    if (pressed) this.padHoldMs.set(index, (this.padHoldMs.get(index) ?? 0) + dt * 1000);
    this.padPrev.set(index, pressed);
  }

  /**
   * Sample once per physics step. Produces the smoothed `drive` values.
   * `dt` is the fixed sim step, so smoothing is frame-rate independent.
   */
  sample(dt: number): void {
    if (!this.enabled) {
      const d = this.drive;
      d.throttle = 0; d.brake = 0; d.steer = 0; d.handbrake = 0; d.nitro = 0;
      this.clearAll();
      return;
    }
    const padActive = this.pollGamepad(dt);
    const k = this.keyboard;

    // Steering target: analog stick wins; else keyboard digital, speed-shaped.
    let steerTarget = 0;
    if (padActive && this.gamepad.connected) steerTarget = this.gamepad.steer;
    else if (this.touch.active) steerTarget = dz(this.touch.steer, 0.06);
    else steerTarget = (k.steerL > 0 ? -1 : 0) + (k.steerR > 0 ? 1 : 0);

    // Speed-sensitive: cap the raw target at high speed so full-lock flicks are impossible.
    const kmh = Math.abs(this.speedForSteering) * 3.6;
    const highSpeedDamp = kmh > 60 ? 1 - Math.min(0.55, (kmh - 60) / 220) : 1;
    steerTarget *= highSpeedDamp;

    // Keyboard gets smoothing; analog is trusted directly (with a tiny low-pass to kill jitter).
    if (padActive && this.gamepad.connected) {
      this.drive.steer += (steerTarget - this.drive.steer) * Math.min(1, 14 * dt);
    } else {
      const rate = Math.abs(steerTarget) < Math.abs(this.drive.steer) && steerTarget === 0
        ? this.steerReturnSpeed : this.steerSpeed;
      this.drive.steer = approach(this.drive.steer, steerTarget, rate, this.steerReturnSpeed, dt);
    }

    // Throttle/brake: highest of the sources.
    const rawThrottle = Math.max(k.throttle, this.gamepad.throttle, this.touch.active ? this.touch.throttle : 0);
    const rawBrake = Math.max(k.brake, this.gamepad.brake, this.touch.active ? this.touch.brake : 0);
    this.drive.throttle = approach(this.drive.throttle, rawThrottle, this.keyboardThrottleRate, 8, dt);
    this.drive.brake = approach(this.drive.brake, rawBrake, this.keyboardBrakeRate, 9, dt);

    this.drive.handbrake = Math.max(k.handbrake, this.gamepad.handbrake, this.touch.active ? this.touch.handbrake : 0);
    this.drive.nitro = Math.max(k.nitro, this.gamepad.nitro, this.touch.active ? this.touch.nitro : 0);
  }

  /** Platform pause / ad / tab hidden: drop everything held so nothing sticks (Playgama guide). */
  clearAll = (): void => {
    this.pressed.clear();
    this.keyboard.throttle = 0; this.keyboard.brake = 0;
    this.keyboard.steerL = 0; this.keyboard.steerR = 0;
    this.keyboard.handbrake = 0; this.keyboard.nitro = 0;
    this.gamepad.steer = 0; this.gamepad.throttle = 0; this.gamepad.brake = 0;
    this.gamepad.handbrake = 0; this.gamepad.nitro = 0;
    const d = this.drive;
    d.throttle = 0; d.brake = 0; d.steer = 0; d.handbrake = 0; d.nitro = 0;
    this.touch.throttle = 0; this.touch.brake = 0; this.touch.steer = 0;
    this.touch.handbrake = 0; this.touch.nitro = 0;
  };

  get isTouchDevice(): boolean { return this.bridge.deviceType === 'mobile' || this.bridge.deviceType === 'tablet'; }
}
