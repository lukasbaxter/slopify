import type { Options } from 'audiomotion-analyzer';
import type AudioMotionAnalyzer from 'audiomotion-analyzer';
import { useEffect, useRef, useState } from 'react';
import { address, artUrl, routes } from '../../api/client.ts';
import { paletteColors } from '../../lib/color.ts';
import { N_, t } from '../../lib/i18n.ts';
import { audioTap } from '../../player/output.ts';
import { Shadow, shadowContext } from '../../player/shadow.ts';
import { isOutput, mediaTicket, positionNow, session } from '../../state/session.ts';
import { DRAWERS, type DrawnState } from './vizDraw.ts';

// The visualizer is a graphic-EQ family (audioMotion-analyzer, the spectrum
// engine Feishin ships). Settings come from the full-screen tab's ⋯ menu and
// live in the account's prefs.
//
// Audio source: this device's own sound while it is the one playing. With the
// sound on another device of the session, a silent copy of the same song is
// decoded in step with the session's playhead and analysed instead
// (player/shadow.ts), so the visualizer works on every device in the session.

// Bars further than this from the sound read as late (or early): the copy is lined up again.
const DRIFT_MAX = 0.1;

interface Style {
  id: string;
  name: string;
  opts: Options;
  /** Drawn here (DRAWERS) from the engine's bands. */
  draw?: keyof typeof DRAWERS;
}

// Clean and glassy: thin lines, faint fills, no LEDs or spinning.
export const EQ_STYLES: Style[] = [
  // "Line": Feishin's default preset (mode 10 line graph, 1.9px, prism, faint reflection).
  { id: 'line', name: N_('Line'), opts: { mode: 10, lineWidth: 1.9, fillAlpha: 0, barSpace: .7, reflexRatio: .5, reflexAlpha: .1, reflexBright: 1, showPeaks: false, ledBars: false, lumiBars: false, radial: false, mirror: 0, smoothing: .6, fftSize: 8192, maxFreq: 22050, minFreq: 20, gravity: 11, linearBoost: 4, maxDecibels: -25, minDecibels: -85 } },
  { id: 'mirror', name: N_('Mirror'), opts: { mode: 4, ledBars: false, barSpace: .2, reflexRatio: .5, reflexAlpha: .25, showPeaks: false, radial: false, mirror: -1, fillAlpha: 1, lineWidth: 0 } },
  // Glass panes: outlined, a faint fill that grows with the level.
  { id: 'glass', name: N_('Glass bars'), opts: { mode: 3, outlineBars: true, alphaBars: true, roundBars: false, lineWidth: 1.2, fillAlpha: .22, barSpace: .45, reflexRatio: .25, reflexAlpha: .12, reflexBright: 1, showPeaks: false, ledBars: false, lumiBars: false, radial: false, mirror: 0, channelLayout: 'single' } },
  // Left and right side by side, bass meeting in the middle: how wide the mix is.
  { id: 'stereo', name: N_('Stereo'), opts: { mode: 10, channelLayout: 'dual-horizontal', lineWidth: 1.6, fillAlpha: .14, reflexRatio: .35, reflexAlpha: .1, reflexBright: 1, showPeaks: false, ledBars: false, lumiBars: false, radial: false, mirror: 0, smoothing: .65, fftSize: 8192 } },
  // A still ring: the line graph bent into a circle.
  { id: 'halo', name: N_('Halo'), opts: { mode: 10, radial: true, radius: .38, spinSpeed: 0, mirror: -1, frequencyScale: 'log', fftSize: 4096, minFreq: 30, maxFreq: 16000, lineWidth: 1.4, fillAlpha: .1, reflexRatio: 0, showPeaks: false, ledBars: false, lumiBars: false, channelLayout: 'single', smoothing: .78 } },
  // Drawn here (DRAWERS) from audioMotion's 1/6-octave bands: smooth shapes, soft glow.
  { id: 'aurora', name: N_('Aurora'), opts: { useCanvas: false, mode: 4, minFreq: 30, maxFreq: 16000, smoothing: .8, channelLayout: 'single' }, draw: 'aurora' },
  { id: 'orb', name: N_('Orb'), opts: { useCanvas: false, mode: 4, minFreq: 30, maxFreq: 16000, smoothing: .82, channelLayout: 'single' }, draw: 'orb' },
];
const NAMED_STOPS: Record<string, string[]> = { prism: ['#a35', '#e94', '#9d5', '#2cb', '#09c', '#36b'], classic: ['#0f0', '#ff0', '#f00'], rainbow: ['#817', '#f00', '#f80', '#ff0', '#0c0', '#08f', '#80f'], orangered: ['#f50', '#f30'], steelblue: ['#2a7ab0', '#a9cbe0'] };

// 'album' = three colours pulled from the current cover (registered per track).
export const GRADIENTS = ['album', 'prism', 'classic', 'rainbow', 'orangered', 'steelblue'];
// Shown names of the gradients ('album' is labelled where the menu is built).
export const GRADIENT_NAMES: Record<string, string> = { prism: N_('Prism'), classic: N_('Classic'), rainbow: N_('Rainbow'), orangered: N_('Orangered'), steelblue: N_('Steelblue') };

export interface VizSettings { style: string; gradient: string; smoothing: number }
// `smoothing` 0..0.95: 0 = every frame raw (real time), higher = calmer bars.
export const DEFAULT_VIZ: VizSettings = { style: 'line', gradient: 'prism', smoothing: 0.6 };

export function Visualizer({ settings: cfg }: { settings: VizSettings }) {
  const stageRef = useRef<HTMLDivElement>(null);
  const amRef = useRef<AudioMotionAnalyzer | null>(null);
  const bandColorsRef = useRef<string[]>(NAMED_STOPS.prism!); // the hand-drawn styles use the chosen gradient's colours
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const style = EQ_STYLES.find((x) => x.id === cfg.style) ?? EQ_STYLES[0]!;
  // Sound comes out of this client only when it is the session's device.
  const here = session.use((s) => isOutput(s) && !!s?.current);
  const trackId = session.use((s) => s?.current?.track.id ?? null);
  const playing = session.use((s) => !!s?.playing);
  // This device's own sound can be listened to where the browser routes it through
  // Web Audio (not iOS); everywhere else, and for sound on another device, the copy.
  const [mode, setMode] = useState<'tap' | 'shadow' | null>(null); // null until the engine has picked
  const shadowRef = useRef<Shadow | null>(null);
  useEffect(() => () => { shadowRef.current?.close(); shadowRef.current = null; }, []);
  const shadow = (): Shadow | null => {
    if (shadowRef.current) return shadowRef.current;
    const ctx = shadowContext();
    if (ctx) shadowRef.current = new Shadow(ctx);
    return shadowRef.current;
  };

  // The copy, kept in step with the session's playhead.
  useEffect(() => {
    if (mode !== 'shadow' || !trackId) { shadowRef.current?.stop(); return undefined; }
    const sh = shadow();
    if (!sh) return undefined;
    const want = () => positionNow() / 1000;
    // Every (re)start is a fresh encode that begins exactly where asked; from
    // there the copy's clock is exact, and drift is another fresh encode.
    const load = () => {
      const at = Math.max(0, want() + sh.lead);
      if (sh.id !== trackId) sh.retried = false;
      sh.loadedAt = Date.now();
      sh.id = trackId;
      void mediaTicket().then((ticket) => {
        if (sh.id !== trackId || sh.paused) return;
        sh.load(`${address(routes.streamMp3, { params: { id: trackId } })}?t=${encodeURIComponent(ticket)}&bitrate=192000&startAt=${at.toFixed(3)}`, at, want);
      });
      sh.paused = false; sh.loading = true;
    };
    sh.onPlaying = () => {
      // Behind at the start means asking further ahead next time; one retry with what it learned.
      const drift = sh.position - want();
      sh.lead = Math.min(3, Math.max(0.2, sh.lead - drift));
      if (Math.abs(drift) > DRIFT_MAX && !sh.retried) { sh.retried = true; load(); } else sh.retried = false;
    };
    const tick = () => {
      if (!playing) { if (!sh.paused) sh.stop(); return; }
      if (sh.ctx.state !== 'running') { void sh.ctx.resume().catch(() => {}); return; }
      if (sh.id !== trackId || sh.paused) { load(); return; }
      if (sh.loading) return;
      const drift = sh.position - want();
      if (Math.abs(drift) > 0.6 || (Math.abs(drift) > DRIFT_MAX && Date.now() - sh.loadedAt > 5000)) load();
    };
    tick();
    const timer = setInterval(tick, 250);
    return () => { clearInterval(timer); sh.onPlaying = null; };
  }, [mode, trackId, playing]); // eslint-disable-line react-hooks/exhaustive-deps

  // Graphic EQ engine.
  useEffect(() => {
    let alive = true;
    setState('loading');
    void (async () => {
      try {
        const { default: AudioMotion } = await import('audiomotion-analyzer');
        const own = here ? audioTap() : null;
        const sh = own ? null : shadow();
        const tap = own ?? (sh ? { context: sh.ctx, source: sh.source } : null);
        setMode(own ? 'tap' : 'shadow');
        // A superseded run (the effect re-ran while the module loaded) must
        // just stop -- it used to mark the NEW, working analyser as an error.
        if (!alive) return;
        const stage = stageRef.current;
        if (!tap || !stage) { setState('error'); return; }
        stage.innerHTML = '';
        const am = new AudioMotion(stage, {
          audioCtx: tap.context, source: tap.source, connectSpeakers: false,
          overlay: true, bgAlpha: 0, showBgColor: false, showScaleX: false, showScaleY: false,
          minFreq: 30, maxFreq: 16000, weightingFilter: 'D', maxFPS: 0,
          ...style.opts, gradient: cfg.gradient === 'album' ? 'classic' : cfg.gradient, smoothing: cfg.smoothing ?? style.opts.smoothing ?? .6,
        });
        amRef.current = am;
        if (style.draw) {
          // Drawn here: audioMotion analyses, this canvas shows it.
          const canvas = document.createElement('canvas'); canvas.className = 'viz-drawn';
          stage.appendChild(canvas);
          const draw = DRAWERS[style.draw], st: DrawnState = {};
          am.onCanvasDraw = (inst) => {
            const dpr = window.devicePixelRatio || 1, w = stage.clientWidth, h = stage.clientHeight;
            if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); }
            const cx = canvas.getContext('2d'); if (!cx) return;
            cx.setTransform(dpr, 0, 0, dpr, 0, 0);
            draw(cx, w, h, inst.getBars().map((b) => b.value[0] || 0), st, bandColorsRef.current);
          };
        }
        setState('ready');
      } catch (e) { if (alive) { console.error('visualizer', e); setState('error'); } }
    })();
    return () => { alive = false; try { amRef.current?.destroy(); } catch { /* already gone */ } amRef.current = null; };
  }, [here, style.id, cfg.gradient]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (cfg.gradient !== 'album') bandColorsRef.current = NAMED_STOPS[cfg.gradient] ?? NAMED_STOPS.prism!; }, [cfg.gradient]);
  // "Match album art": three colours from the cover, re-registered on every track.
  const art = session.use((s) => artUrl(s?.current?.track.art, 160));
  useEffect(() => {
    if (!amRef.current || cfg.gradient !== 'album' || state !== 'ready') return undefined;
    let alive = true;
    void paletteColors(art).then((cols) => {
      const am = amRef.current;
      if (!alive || !am) return;
      // audioMotion rewrites the stops it is given (strings become objects): it gets its own copy.
      if (cols) { bandColorsRef.current = [...cols]; try { am.registerGradient('album', { bgColor: 'transparent', colorStops: [...cols] }); am.gradient = 'album'; } catch { /* keep current */ } }
      else am.gradient = 'classic';
    });
    return () => { alive = false; };
  }, [art, cfg.gradient, state]);
  // Smoothing changes apply live to the running analyser.
  useEffect(() => { if (amRef.current && cfg.smoothing != null) amRef.current.smoothing = cfg.smoothing; }, [cfg.smoothing]);

  return (
    <div className="viz">
      <div ref={stageRef} className="viz-stage" />
      {state === 'error' && <div className="viz-msg">{t('The visualizer could not start here.')}</div>}
    </div>
  );
}
