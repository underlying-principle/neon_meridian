import { useEffect, useRef, useState } from 'react';
import { Bridge } from './platform/bridge.ts';
import type { Game } from './core/Game.ts';

export default function App() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const gameRef = useRef<Game | null>(null);
  const [progress, setProgress] = useState(0);
  const [status, setStatus] = useState('INITIALIZING CITY SYSTEMS');
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    const boot = async () => {
      try {
        // The SDK runtime is injected as the first <head> script by the Playgama Vite
        // plugin; the wrapper picks it up from `window.bridge`.
        const bridge = new Bridge();
        await bridge.init();
        if (cancelled || !canvasRef.current) return;
        const { Game: MeridianGame } = await import('./core/Game.ts');
        const game = new MeridianGame(canvasRef.current, bridge);
        gameRef.current = game;
        await game.init((pct) => {
          if (cancelled) return;
          bridge.setLoadProgress(pct);
          setProgress(pct);
          setStatus(
            pct < 40 ? 'LOADING PHOTOGRAPHIC PBR + NIGHT HDRI'
              : pct < 66 ? 'STREAMING MERIDIAN CITY'
                : pct < 86 ? 'ASSEMBLING VEHICLES + AI'
                  : pct < 99 ? 'PREWARMING RENDER PIPELINE' : 'CITY ONLINE',
          );
        });
        if (cancelled) return;
        game.start();
        requestAnimationFrame(() => requestAnimationFrame(() => {
          bridge.gameReady();
          setReady(true);
        }));
      } catch (err) {
        console.error('NEON MERIDIAN boot failed', err);
        if (!cancelled) setError(err instanceof Error ? err.message : 'WebGL2 initialization failed');
      }
    };
    void boot();
    return () => {
      cancelled = true;
      gameRef.current?.dispose();
      gameRef.current = null;
    };
  }, []);

  return (
    <main id="app">
      <div id="underlay" />
      <canvas ref={canvasRef} id="game-canvas" aria-label="Neon Meridian 3D driving game" />
      {!ready && (
        <section id="boot" aria-live="polite">
          <div className="boot-mark" aria-hidden="true"><i /><b>NM</b><i /></div>
          <div id="boot-title">NEON <span>MERIDIAN</span></div>
          <div id="boot-sub">AFTERDARK // SIGNAL CITY</div>
          <div id="boot-bar-wrap"><div id="boot-bar" style={{ width: `${progress}%` }} /></div>
          <div id="boot-status">{error || status}</div>
          <div className="boot-meta">THREE.JS · RAPIER 120 HZ · PLAYGAMA READY</div>
        </section>
      )}
    </main>
  );
}
