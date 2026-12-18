import { useEffect, useRef } from 'react';

type Spark = { x: number; y: number; born: number; drift: number };

export function SynapseTrail() {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const surface = canvas.current;
    const ctx = surface?.getContext('2d');
    if (!surface || !ctx) return;

    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    const sparks: Spark[] = [];
    let frame = 0;
    const lifetime = 780;

    function render(now: number) {
      if (!ctx || !surface) return;
      ctx.clearRect(0, 0, surface.width, surface.height);
      while (sparks.length && now - sparks[0].born >= lifetime) sparks.shift();
      for (const spark of sparks) {
        const age = Math.max(0, now - spark.born) / lifetime;
        const y = spark.y + age * spark.drift;
        ctx.globalAlpha = (1 - age) ** 2;
        ctx.fillStyle = spark.drift > 0 ? '#ffe2a3' : '#a8eaff';
        ctx.shadowColor = spark.drift > 0 ? '#ce8830' : '#368db8';
        ctx.shadowBlur = 9;
        ctx.beginPath();
        ctx.arc(spark.x, y, 1.9 - age, 0, Math.PI * 2);
        ctx.fill();
      }
      frame = sparks.length ? requestAnimationFrame(render) : 0;
    }

    const move = (event: PointerEvent) => {
      if (reduced.matches || event.pointerType === 'touch') return;
      const { clientX: x, clientY: y } = event;
      const born = performance.now();
      const last = sparks.at(-1);
      const distance = last ? Math.hypot(x - last.x, y - last.y) : 0;
      if (last && distance < 4 && born - last.born < 100) return;
      const count = last && born - last.born < 100 ? Math.min(24, Math.ceil(distance / 5)) : 1;
      for (let i = 1; i <= count; i++) {
        sparks.push({
          x: last ? last.x + (x - last.x) * i / count : x,
          y: last ? last.y + (y - last.y) * i / count : y,
          born, drift: (Math.random() - .5) * 70
        });
      }
      if (sparks.length > 200) sparks.splice(0, sparks.length - 200);
      if (!frame) frame = requestAnimationFrame(render);
    };
    const reset = () => {
      cancelAnimationFrame(frame);
      frame = 0;
      sparks.length = 0;
      const ratio = Math.min(devicePixelRatio, 2);
      surface.width = Math.round(surface.clientWidth * ratio);
      surface.height = Math.round(surface.clientHeight * ratio);
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    };
    const observer = new ResizeObserver(reset);
    observer.observe(surface);
    reduced.addEventListener('change', reset);
    window.addEventListener('pointermove', move, { capture: true, passive: true });
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      reduced.removeEventListener('change', reset);
      window.removeEventListener('pointermove', move, true);
    };
  }, []);
  return <canvas ref={canvas} className="rm-cursor-trail" aria-hidden="true"/>;
}
