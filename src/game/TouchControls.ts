import type { InputManager } from '../core/input.ts';

const CSS = `
#nm-touch{position:fixed;inset:0;z-index:28;pointer-events:none;display:none;font-family:Consolas,ui-monospace,monospace;user-select:none;-webkit-user-select:none}
#nm-touch.available.on{display:block}.touch-steer{position:absolute;left:max(18px,env(safe-area-inset-left));bottom:max(20px,env(safe-area-inset-bottom));width:152px;height:116px;border:1px solid rgba(110,210,255,.25);border-radius:58px;background:rgba(6,14,25,.34);pointer-events:auto;touch-action:none}
.touch-steer::before{content:'STEER';position:absolute;left:0;right:0;top:12px;text-align:center;color:#7290ac;font-size:8px;letter-spacing:.28em}.touch-knob{position:absolute;left:50%;top:50%;width:54px;height:54px;margin:-18px 0 0 -27px;border-radius:50%;border:1px solid rgba(53,232,255,.55);background:rgba(15,43,58,.7);box-shadow:0 0 22px rgba(53,232,255,.12);transform:translateX(0)}
.touch-pedals{position:absolute;right:max(16px,env(safe-area-inset-right));bottom:max(18px,env(safe-area-inset-bottom));display:flex;align-items:flex-end;gap:9px;pointer-events:auto}.touch-btn{width:62px;height:62px;border-radius:50%;border:1px solid rgba(130,190,230,.35);color:#d7e8fa;background:rgba(8,17,28,.62);font:8px Consolas,monospace;letter-spacing:.08em;touch-action:none}.touch-btn.gas{height:94px;border-radius:30px;border-color:rgba(53,232,255,.5);color:#8ff4ff}.touch-btn.brake{height:76px;border-radius:28px;color:#ffb18a}.touch-btn.small{width:48px;height:48px;font-size:7px}.touch-btn.pulse{border-color:rgba(255,61,240,.55);color:#ff9de8}.touch-btn.pressed{background:rgba(53,232,255,.25);transform:scale(.96)}
.touch-actions{position:absolute;right:max(22px,env(safe-area-inset-right));bottom:132px;display:flex;gap:9px;pointer-events:auto}
@media(max-height:500px){.touch-steer{width:130px;height:96px}.touch-btn.gas{height:76px}.touch-actions{bottom:108px}}
`;

export class TouchControls {
  private root: HTMLDivElement;
  private state = { throttle: 0, brake: 0, steer: 0, handbrake: 0, nitro: 0 };
  private steerPointer = -1;
  private knob: HTMLDivElement;
  private visible = false;
  private available: boolean;

  constructor(private input: InputManager, onPulse: () => void) {
    const style = document.createElement('style');
    style.textContent = CSS;
    document.head.appendChild(style);
    this.available = matchMedia('(pointer: coarse)').matches || navigator.maxTouchPoints > 0;
    this.root = document.createElement('div');
    this.root.id = 'nm-touch';
    this.root.classList.toggle('available', this.available);
    this.root.innerHTML = `
      <div class="touch-steer" data-steer><div class="touch-knob"></div></div>
      <div class="touch-actions">
        <button class="touch-btn small" data-hold="handbrake">DRIFT</button>
        <button class="touch-btn small" data-hold="nitro">NITRO</button>
        <button class="touch-btn small pulse" data-pulse>PULSE</button>
      </div>
      <div class="touch-pedals">
        <button class="touch-btn brake" data-hold="brake">BRAKE</button>
        <button class="touch-btn gas" data-hold="throttle">THROTTLE</button>
      </div>`;
    document.body.appendChild(this.root);
    this.knob = this.root.querySelector('.touch-knob') as HTMLDivElement;
    const steer = this.root.querySelector('[data-steer]') as HTMLDivElement;
    const moveSteer = (event: PointerEvent) => {
      if (event.pointerId !== this.steerPointer) return;
      const rect = steer.getBoundingClientRect();
      this.state.steer = Math.max(-1, Math.min(1, (event.clientX - (rect.left + rect.width / 2)) / (rect.width * 0.34)));
      this.knob.style.transform = `translateX(${this.state.steer * 38}px)`;
      this.sync();
    };
    steer.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      this.steerPointer = event.pointerId;
      steer.setPointerCapture(event.pointerId);
      moveSteer(event);
    });
    steer.addEventListener('pointermove', moveSteer);
    const releaseSteer = (event: PointerEvent) => {
      if (event.pointerId !== this.steerPointer) return;
      this.steerPointer = -1;
      this.state.steer = 0;
      this.knob.style.transform = 'translateX(0)';
      this.sync();
    };
    steer.addEventListener('pointerup', releaseSteer);
    steer.addEventListener('pointercancel', releaseSteer);
    this.root.querySelectorAll<HTMLButtonElement>('[data-hold]').forEach((button) => {
      const key = button.dataset.hold as 'throttle' | 'brake' | 'handbrake' | 'nitro';
      const release = (event: PointerEvent) => {
        event.preventDefault();
        this.state[key] = 0;
        button.classList.remove('pressed');
        this.sync();
      };
      button.addEventListener('pointerdown', (event) => {
        event.preventDefault();
        button.setPointerCapture(event.pointerId);
        this.state[key] = 1;
        button.classList.add('pressed');
        this.sync();
      });
      button.addEventListener('pointerup', release);
      button.addEventListener('pointercancel', release);
    });
    this.root.querySelector('[data-pulse]')?.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      onPulse();
    });
  }

  private sync(): void {
    if (!this.visible || !this.available) return;
    this.input.setTouch(this.state.throttle, this.state.brake, this.state.steer, this.state.handbrake, this.state.nitro);
  }

  setVisible(visible: boolean): void {
    this.visible = visible;
    this.root.classList.toggle('on', visible);
    if (visible) this.sync();
    else {
      this.state.throttle = this.state.brake = this.state.steer = this.state.handbrake = this.state.nitro = 0;
      this.input.clearTouch();
      this.knob.style.transform = 'translateX(0)';
      this.root.querySelectorAll('.pressed').forEach((el) => el.classList.remove('pressed'));
    }
  }

  dispose(): void { this.root.remove(); }
}
