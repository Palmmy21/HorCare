import { useRef, useState } from 'react';

interface Point { x: number; y: number }
const W = 320, H = 96, PAD = 4;

/** A round number at or above the highest value, so the axis reads 10, 20, 50 … */
function niceMax(v: number): number {
    if (v <= 0) return 1;
    const p = 10 ** Math.floor(Math.log10(v));
    return [1, 2, 5, 10].map(m => m * p).find(m => m >= v)!;
}

/**
 * One measure over the last 24 hours. A stretch without reports is a gap in the line, never a line drawn across it.
 * Pointer or arrow keys read one moment out; the same numbers are in the table below.
 */
export function TimeChart({ title, points, from, to, gapMs, format, headline }: {
    title: string; points: Point[]; from: number; to: number; gapMs: number; format: (n: number) => string; headline: string;
}) {
    const box = useRef<HTMLDivElement>(null);
    const [at, setAt] = useState<number | null>(null);
    const max = niceMax(Math.max(0, ...points.map(p => p.y)));
    const sx = (x: number) => ((x - from) / (to - from)) * W;
    const sy = (y: number) => H - PAD - (y / max) * (H - PAD * 2);
    const runs: Point[][] = [];
    for (const p of points) {
        const run = runs[runs.length - 1];
        if (run && p.x - run[run.length - 1].x <= gapMs) run.push(p); else runs.push([p]);
    }
    const time = (ms: number) => new Date(ms).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' });
    const onMove = (clientX: number) => {
        const r = box.current?.getBoundingClientRect();
        if (!r || !points.length) return;
        const x = from + ((clientX - r.left) / r.width) * (to - from);
        setAt(points.reduce((best, p, i) => (Math.abs(p.x - x) < Math.abs(points[best].x - x) ? i : best), 0));
    };
    const hit = at === null ? null : points[at];
    return (
        <figure className="nt-chart">
            <figcaption><span>{title}</span><strong>{hit ? format(hit.y) : headline}</strong></figcaption>
            <div className="nt-plot" ref={box} tabIndex={0} role="img" aria-label={`${title} 24 ชั่วโมงที่ผ่านมา สูงสุด ${format(Math.max(0, ...points.map(p => p.y)))}`}
                onPointerMove={e => onMove(e.clientX)} onPointerDown={e => onMove(e.clientX)} onPointerLeave={() => setAt(null)} onBlur={() => setAt(null)}
                onKeyDown={e => {
                    const step = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0;
                    if (!step || !points.length) return;
                    e.preventDefault();
                    setAt(Math.min(points.length - 1, Math.max(0, (at ?? points.length) + step)));
                }}>
                <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden>
                    {[0, 0.5, 1].map(f => <line key={f} x1={0} x2={W} y1={sy(max * f)} y2={sy(max * f)} className="nt-grid" vectorEffect="non-scaling-stroke" />)}
                    {runs.map(run => {
                        // a lone report still shows as a short mark
                        const pts = run.length === 1 ? [run[0], { x: run[0].x + gapMs / 3, y: run[0].y }] : run;
                        const line = pts.map(p => `${sx(p.x).toFixed(1)},${sy(p.y).toFixed(1)}`).join(' ');
                        return (
                            <g key={run[0].x}>
                                <polygon className="nt-area" points={`${sx(pts[0].x)},${sy(0)} ${line} ${sx(pts[pts.length - 1].x)},${sy(0)}`} />
                                <polyline className="nt-line" points={line} vectorEffect="non-scaling-stroke" />
                            </g>
                        );
                    })}
                    {hit && <line x1={sx(hit.x)} x2={sx(hit.x)} y1={0} y2={H} className="nt-cross" vectorEffect="non-scaling-stroke" />}
                </svg>
                <span className="nt-axis-max">{format(max)}</span>
                {hit && <span className="nt-dot" style={{ left: `${(sx(hit.x) / W) * 100}%`, top: `${(sy(hit.y) / H) * 100}%` }} />}
            </div>
            <div className="nt-axis"><span>{time(from)}</span><span>{hit ? time(hit.x) : ''}</span><span>ตอนนี้</span></div>
        </figure>
    );
}

export interface DayPoint { date: string; down: number; up: number }

/** Traffic per day; hover, tap or focus a day for its numbers. */
export function DayBars({ days, format }: { days: DayPoint[]; format: (n: number) => string }) {
    const [at, setAt] = useState<number | null>(null);
    const total = (d: DayPoint) => d.down + d.up;
    const max = Math.max(1, ...days.map(total));
    const label = (d: DayPoint) => new Date(`${d.date}T00:00:00+07:00`).toLocaleDateString('th-TH', { day: 'numeric', month: 'short' });
    const shown = at === null ? null : days[at];
    return (
        <div>
            <p className="nt-bars-read" aria-live="polite">
                {shown ? <><strong>{format(total(shown))}</strong> {label(shown)} · ดาวน์โหลด {format(shown.down)} · อัปโหลด {format(shown.up)}</>
                    : <><strong>{format(days.reduce((n, d) => n + total(d), 0))}</strong> รวม {days.length} วัน</>}
            </p>
            <div className="nt-bars" onPointerLeave={() => setAt(null)}>
                {days.map((d, i) => (
                    <button key={d.date} type="button" className="nt-bar" aria-label={`${label(d)} ${format(total(d))}`}
                        onPointerEnter={() => setAt(i)} onFocus={() => setAt(i)} onBlur={() => setAt(null)} onClick={() => setAt(i)}>
                        <span style={{ height: total(d) ? `max(2px, ${(total(d) / max) * 100}%)` : 0 }} />
                    </button>
                ))}
            </div>
            <div className="nt-axis"><span>{days[0] && label(days[0])}</span><span>วันนี้</span></div>
        </div>
    );
}
