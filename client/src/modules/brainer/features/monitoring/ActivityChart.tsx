import { useEffect, useRef } from 'react';
import { number } from '../../../../shared/lib/format.js';

export function ActivityChart({ data }: { data: { day: string; total: number; errors: number }[] }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    function draw() {
      if (!canvas) return;
      const size = canvas.getBoundingClientRect();
      const scale = window.devicePixelRatio || 1;
      if (!size.width || !size.height) return;
      canvas.width = size.width * scale;
      canvas.height = size.height * scale;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.scale(scale, scale);
      const width = size.width, height = size.height;
      const left = 38, top = 16, bottom = height - 30, right = width - 22;
      const max = Math.max(4, ...data.map(row => row.total));
      const step = Math.ceil(max / 4);
      const plotY = (value: number) => bottom - (bottom - top) * value / (4 * step);
      const plotX = (index: number) => data.length <= 1 ? (left + right) / 2 : left + (right - left) * index / (data.length - 1);
      ctx.font = '11px "Space Mono", ui-monospace, monospace';
      ctx.textBaseline = 'middle';
      for (let i = 0; i <= 4; i++) {
        const y = plotY(i * step);
        ctx.beginPath(); ctx.moveTo(left, y); ctx.lineTo(right, y);
        ctx.strokeStyle = '#25272d'; ctx.lineWidth = 1; ctx.stroke();
        ctx.fillStyle = '#8d9199'; ctx.textAlign = 'right'; ctx.fillText(number(i * step), left - 8, y);
      }
      const labelCount = Math.max(1, Math.floor(width / 95) - 1);
      const visible = new Set(Array.from({ length: labelCount + 1 }, (_, index) => Math.round(index * (data.length - 1) / labelCount)));
      data.forEach((row, index) => {
        if (!visible.has(index)) return;
        ctx.fillStyle = '#8d9199'; ctx.textAlign = 'center';
        ctx.fillText(new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }).format(new Date(row.day + 'T00:00:00Z')), plotX(index), bottom + 18);
      });
      if (!data.length) return;
      const points = (key: 'total' | 'errors') => data.map((day, index) => [plotX(index), plotY(day[key])] as const);
      const primary = points('total');
      if (primary.length > 1) {
        const gradient = ctx.createLinearGradient(0, top, 0, bottom);
        gradient.addColorStop(0, 'rgba(236, 236, 236, 0.2)'); gradient.addColorStop(1, 'rgba(236, 236, 236, 0)');
        ctx.beginPath(); ctx.moveTo(primary[0][0], bottom);
        primary.forEach(([x, y]) => ctx.lineTo(x, y));
        ctx.lineTo(primary.at(-1)![0], bottom); ctx.closePath();
        ctx.fillStyle = gradient; ctx.fill();
      }
      for (const [key, color] of [['total', '#ececec'], ['errors', '#d71921']] as const) {
        if (key === 'errors' && !data.some(row => row.errors)) continue;
        const plotted = points(key);
        ctx.beginPath();
        plotted.forEach(([x, y], index) => index ? ctx.lineTo(x, y) : ctx.moveTo(x, y));
        ctx.strokeStyle = color; ctx.lineWidth = 2; ctx.stroke();
        if (plotted.length <= 31) {
          for (const [x, y] of plotted) {
            ctx.beginPath(); ctx.arc(x, y, plotted.length === 1 ? 4.5 : 2.5, 0, 2 * Math.PI);
            ctx.fillStyle = color; ctx.fill();
          }
        }
      }
    }
    const observer = new ResizeObserver(draw);
    observer.observe(canvas);
    draw();
    return () => observer.disconnect();
  }, [data]);
  return <canvas ref={ref} className="activity-canvas" role="img" aria-label={data.length ? 'Daily counts. ' + data.map(row => row.day + ' ' + row.total + ' requests, ' + row.errors + ' errors').join('. ') : 'No recorded requests'}/>;
}
