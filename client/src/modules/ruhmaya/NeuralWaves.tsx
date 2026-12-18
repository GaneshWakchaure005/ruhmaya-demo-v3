import { useEffect, useRef } from 'react';

/**
 * Decorative animated wave fields drawn on a canvas (aria-hidden).
 * - hero: soft white "sound mountains" on black — many fine white lines over misty peaks that slowly rise and fall,
 *   in the style of the reference hero (original drawing, no reference media).
 * - band: a slowly twisting gold ribbon of fine lines for the dark bands.
 * - foreground: shallow gold waves that pass in front of the meditating figure.
 * The background fields respond to mouse and touch movement.
 * A single still frame (no pointer effect) is drawn when the visitor prefers reduced motion; the loop pauses off-screen.
 */
type Variant = 'hero' | 'band' | 'foreground';

// Eased pointer position in canvas pixels; strength fades 0..1 as the pointer enters or leaves the field.
type Pointer = { x: number; y: number; strength: number };
const pointerRadius = 130;

// Push a line point away from the pointer vertically. Monotonic in y, so neighbouring lines never cross.
function bend(pointer: Pointer, x: number, y: number) {
  if (pointer.strength < .01) return y;
  const dx = x - pointer.x, dy = y - pointer.y;
  return y + dy * pointer.strength * Math.exp(-(dx * dx + dy * dy) / (pointerRadius * pointerRadius));
}

// Peaks of the hero field: centre (fraction of width), width (fraction), height (fraction of canvas height), speed, phase.
const peaks = [
  [.13, .07, .62, .23, 0], [.3, .06, .36, .31, 1.7], [.47, .09, .18, .19, 3.1],
  [.69, .09, .5, .27, .6], [.86, .06, .3, .35, 2.4], [.97, .05, .22, .29, 4.2]
];

function heroHeight(u: number, line: number, time: number) {
  let lift = 0;
  for (let k = 0; k < peaks.length; k++) {
    const [centre, width, height, speed, phase] = peaks[k];
    const drift = centre + Math.sin(time * speed * .35 + phase) * .015;
    const breathe = .72 + .28 * Math.sin(time * speed + phase + line * .21);
    const spread = width * (1 + .5 * Math.sin(line * .37 + k));
    lift += height * breathe * Math.exp(-(((u - drift) / spread) ** 2));
  }
  return lift;
}

function drawHero(ctx: CanvasRenderingContext2D, width: number, height: number, time: number, pointer: Pointer) {
  const narrow = width < 720;
  const lines = narrow ? 16 : 26;
  const step = narrow ? 6 : 5;
  const base = height * .78;
  // Mist under the peaks.
  ctx.save();
  ctx.filter = `blur(${narrow ? 10 : 18}px)`;
  ctx.fillStyle = 'rgba(255,255,255,.07)';
  for (let layer = 0; layer < 3; layer++) {
    ctx.beginPath(); ctx.moveTo(0, base);
    for (let x = 0; x <= width + step; x += step) ctx.lineTo(x, bend(pointer, x, base - heroHeight(x / width, layer * 7, time) * height * (.9 - layer * .15)));
    ctx.lineTo(width, base); ctx.closePath(); ctx.fill();
  }
  ctx.restore();
  // Fine lines over the mist.
  ctx.lineWidth = narrow ? .8 : 1;
  for (let i = 0; i < lines; i++) {
    const t = i / (lines - 1);
    ctx.strokeStyle = `rgba(255,255,255,${.12 + .5 * Math.sin(t * Math.PI) ** 3})`;
    ctx.beginPath();
    for (let x = -step; x <= width + step; x += step) {
      const u = x / width;
      const y = bend(pointer, x, base + (t - .5) * 18 - heroHeight(u, i, time) * height * (.55 + .45 * t)
        + Math.sin(u * 9 + time * .6 + i * .5) * 4);
      if (x === -step) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
}

function drawBand(ctx: CanvasRenderingContext2D, width: number, height: number, time: number, pointer: Pointer) {
  const narrow = width < 720;
  const lines = narrow ? 54 : 96;
  const step = narrow ? 5 : 4;
  const centre = height * .5, reach = height * .34;
  ctx.lineWidth = narrow ? .7 : .6;
  for (let i = 0; i < lines; i++) {
    const v = i / (lines - 1) * 2 - 1;
    ctx.strokeStyle = `rgba(224,188,97,${.1 + .25 * (1 - Math.abs(v))})`;
    ctx.beginPath();
    for (let x = -step; x <= width + step; x += step) {
      const u = x / width;
      const twist = u * Math.PI * 2.3 - time * .35 + v * .35;
      const swell = reach * (.25 + .75 * Math.sin(Math.min(1, Math.max(0, u)) * Math.PI * .92));
      const drift = Math.sin(u * Math.PI * 1.6 + time * .25) * reach * .45;
      const y = bend(pointer, x, centre + drift + v * swell * Math.cos(twist) + Math.sin(twist * .5 + v) * reach * .12);
      if (x === -step) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
}

function drawForeground(ctx: CanvasRenderingContext2D, width: number, height: number, time: number) {
  const gold = ctx.createLinearGradient(0, 0, width, 0);
  gold.addColorStop(0, 'rgba(176, 123, 57, 0)');
  gold.addColorStop(.2, '#bc863f');
  gold.addColorStop(.52, '#f8d58c');
  gold.addColorStop(.78, '#dfad61');
  gold.addColorStop(1, 'rgba(176, 123, 57, 0)');
  ctx.save();
  ctx.strokeStyle = gold;
  for (let line = 0; line < 15; line++) {
    const depth = line / 14;
    ctx.globalAlpha = Math.sin(Math.PI * (.12 + .88 * depth)) * .56;
    ctx.lineWidth = 1.05 - depth * .45;
    ctx.beginPath();
    for (let x = 0; x <= width + 4; x += 4) {
      const u = x / width;
      const swell = Math.sin(u * Math.PI * 2.6 + .7 - time * .32 + depth * .85) * .065;
      const ripple = Math.sin(u * Math.PI * 5 + time * .28 + depth * 1.5) * .022;
      const y = height * (.68 + depth * .29 + (swell + ripple) * (1 - depth * .45));
      if (x === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
  ctx.restore();
}

function draw(ctx: CanvasRenderingContext2D, width: number, height: number, time: number, variant: Variant, pointer: Pointer) {
  ctx.clearRect(0, 0, width, height);
  if (variant === 'hero') drawHero(ctx, width, height, time, pointer);
  else if (variant === 'band') drawBand(ctx, width, height, time, pointer);
  else drawForeground(ctx, width, height, time);
}

export function NeuralWaves({ variant = 'hero', className }: { variant?: Variant; className?: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const element = canvas.current;
    const ctx = element?.getContext('2d');
    if (!element || !ctx) return;
    const still = window.matchMedia('(prefers-reduced-motion: reduce)');
    let width = 0, height = 0, frame = 0, visible = true;
    const begin = performance.now();
    // The canvas sits under the page copy (pointer-events: none), so the pointer is tracked on the window.
    const pointer: Pointer = { x: 0, y: 0, strength: 0 };
    const target = { x: 0, y: 0, inside: false };
    const track = (event: PointerEvent) => {
      const box = element.getBoundingClientRect();
      target.x = event.clientX - box.left; target.y = event.clientY - box.top;
      const inside = target.x >= 0 && target.y >= 0 && target.x <= box.width && target.y <= box.height;
      if (inside && !target.inside && pointer.strength < .01) { pointer.x = target.x; pointer.y = target.y; }
      target.inside = inside;
    };
    const leave = () => { target.inside = false; };
    // A touch has no hover: let the lines settle once the finger lifts or the browser takes over to scroll.
    const lift = (event: PointerEvent) => { if (event.pointerType !== 'mouse') leave(); };
    const render = (now: number) => {
      const moving = !still.matches;
      pointer.strength = moving ? pointer.strength + ((target.inside ? 1 : 0) - pointer.strength) * .06 : 0;
      pointer.x += (target.x - pointer.x) * .12; pointer.y += (target.y - pointer.y) * .12;
      draw(ctx, width, height, 2 + (moving ? (now - begin) / 1000 : 0), variant, pointer);
    };
    const resize = () => {
      const ratio = Math.min(2, window.devicePixelRatio || 1);
      width = element.clientWidth; height = element.clientHeight;
      element.width = Math.round(width * ratio); element.height = Math.round(height * ratio);
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      render(performance.now());
    };
    const loop = (now: number) => {
      render(now);
      frame = visible && !still.matches ? requestAnimationFrame(loop) : 0;
    };
    const wake = () => { if (!frame && visible && !still.matches) frame = requestAnimationFrame(loop); };
    const motionChanged = () => {
      if (still.matches) {
        cancelAnimationFrame(frame);
        frame = 0;
        render(performance.now());
      } else {
        wake();
      }
    };
    const size = new ResizeObserver(resize);
    const seen = new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; wake(); });
    size.observe(element); seen.observe(element);
    still.addEventListener('change', motionChanged);
    const pointerEvents = new AbortController();
    if (variant !== 'foreground') {
      const { signal } = pointerEvents;
      window.addEventListener('pointermove', track, { passive: true, signal });
      window.addEventListener('pointerdown', track, { passive: true, signal });
      document.documentElement.addEventListener('pointerleave', leave, { signal });
      window.addEventListener('pointerup', lift, { signal });
      window.addEventListener('pointercancel', lift, { signal });
    }
    resize(); wake();
    return () => {
      cancelAnimationFrame(frame); size.disconnect(); seen.disconnect();
      still.removeEventListener('change', motionChanged);
      pointerEvents.abort();
    };
  }, [variant]);
  return <canvas ref={canvas} className={'rm-waves' + (className ? ' ' + className : '')} aria-hidden="true"/>;
}
