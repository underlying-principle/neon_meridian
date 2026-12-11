/**
 * NEON MERIDIAN — entry point.
 *
 * Startup order (Playgama required steps for JS/TS games):
 * 1. Bridge initializes before the game loads anything
 * 2. Assets generate with progress reported through setGameLoadingProgress
 * 3. game_ready is sent once the first playable frame is on screen
 */
import { Bridge } from './platform/bridge.ts';
import { Game } from './core/Game.ts';

async function boot(): Promise<void> {
  const bridge = new Bridge();
  await bridge.init();

  const canvas = document.getElementById('game-canvas') as HTMLCanvasElement;
  const game = new Game(canvas, bridge);

  const bar = document.getElementById('boot-bar');
  const status = document.getElementById('boot-status');
  await game.init((pct) => {
    bridge.setLoadProgress(pct);
    if (bar) bar.style.width = `${pct}%`;
    if (status) {
      status.textContent = pct < 46 ? 'generating textures'
        : pct < 66 ? 'building the city'
          : pct < 86 ? 'assembling the car'
            : pct < 99 ? 'compiling shaders' : 'ready';
    }
  });

  game.start();
  (window as unknown as { __bootMs?: number }).__bootMs = performance.now();

  if (new URLSearchParams(location.search).get('autostart') === '1') {
    (window as unknown as { __play?: (m?: string) => void }).__play?.('free');
  }

  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      bridge.gameReady();
      const boot = document.getElementById('boot');
      if (boot) {
        boot.classList.add('hidden');
        setTimeout(() => boot.remove(), 600);
      }
    });
  });
}

boot().catch((err) => {
  console.error('NEON MERIDIAN boot failed:', err);
  const status = document.getElementById('boot-status');
  if (status) status.textContent = 'Failed to start — please refresh';
});
