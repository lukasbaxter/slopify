import type { Options } from 'audiomotion-analyzer';
import type AudioMotionAnalyzer from 'audiomotion-analyzer';
import { useEffect, useRef, useState } from 'react';
import { artUrl, deviceId } from '../../api/client.ts';
import { paletteColors } from '../../lib/color.ts';
import { N_, t } from '../../lib/i18n.ts';
import { audioTap } from '../../player/output.ts';
import { intents, isOutput, session } from '../../state/session.ts';
import { DRAWERS, type DrawnState } from './vizDraw.ts';

// The visualizer is a graphic-EQ family (audioMotion-analyzer, the spectrum
// engine Feishin ships). Settings come from the full-screen tab's ⋯ menu and
// live in the account's prefs.
//
// Audio source: this device's own sound, while it is the one playing.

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
  const elsewhere = session.use((s) => (s?.current && s.device && !isOutput(s) ? s.device.name : null));

  // Graphic EQ engine.
  useEffect(() => {
    if (!here) return undefined;
    let alive = true;
    setState('loading');
    void (async () => {
      try {
        const { default: AudioMotion } = await import('audiomotion-analyzer');
        const tap = audioTap();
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
      {here && state === 'error' && <div className="viz-msg">{t('The visualizer could not start here.')}</div>}
      {/* It draws this device's own sound: with the music on another device there is nothing here to draw. */}
      {!here && elsewhere && (
        <div className="viz-msg"><div>
          <p>{t('The music is playing on {device}. The visualizer shows the sound of the device it is on.', { device: elsewhere })}</p>
          <button type="button" className="btn-secondary" style={{ marginTop: 12 }} onClick={() => void intents.transfer(deviceId)}>{t('Play it here')}</button>
        </div></div>
      )}
    </div>
  );
}
