import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Minus, Pause, Play, Plus, RotateCcw, Wind } from 'lucide-react';

interface PacerDurations {
  inhaleSec: number;
  holdSec: number;
  exhaleSec: number;
}

type BreathPhase = 'inhale' | 'hold' | 'exhale';

interface PacerSnapshot {
  phase: BreathPhase;
  phaseLabel: string;
  phaseProgress: number; // 0..1 within current phase
  cycleProgress: number; // 0..1 within full cycle
  secondsLeft: number; // integer countdown for display
  cycleCount: number; // 1-based completed + active cycle
  orbScale: number; // compositor scale 0.62..1.0
}

const STORAGE_KEY = 'tvc_breathing_pacer_v1';

const DEFAULT_DURATIONS: PacerDurations = {
  inhaleSec: 4,
  holdSec: 4,
  exhaleSec: 6,
};

const PRESETS: { id: string; label: string; durations: PacerDurations }[] = [
  { id: 'calm', label: 'Calm 4-4-6', durations: { inhaleSec: 4, holdSec: 4, exhaleSec: 6 } },
  { id: 'box', label: 'Box 4-4-4', durations: { inhaleSec: 4, holdSec: 4, exhaleSec: 4 } },
  { id: '478', label: '4-7-8', durations: { inhaleSec: 4, holdSec: 7, exhaleSec: 8 } },
  { id: 'coherent', label: 'Coherent 5-0-5', durations: { inhaleSec: 5, holdSec: 0, exhaleSec: 5 } },
];

const PHASE_META: Record<
  BreathPhase,
  { label: string; stroke: string; fill: string; textClass: string }
> = {
  inhale: {
    label: 'Inhale',
    stroke: '#0f766e', // teal-700
    fill: 'rgba(15, 118, 110, 0.14)',
    textClass: 'text-teal-800',
  },
  hold: {
    label: 'Hold',
    stroke: '#0284c7', // sky-600
    fill: 'rgba(2, 132, 199, 0.13)',
    textClass: 'text-sky-800',
  },
  exhale: {
    label: 'Exhale',
    stroke: '#475569', // slate-600
    fill: 'rgba(71, 85, 105, 0.12)',
    textClass: 'text-slate-700',
  },
};

function clampInt(val: number, min: number, max: number): number {
  if (!Number.isFinite(val)) return min;
  return Math.max(min, Math.min(max, Math.round(val)));
}

function loadDurations(): PacerDurations {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_DURATIONS;
    const parsed = JSON.parse(raw) as Partial<PacerDurations>;
    return {
      inhaleSec: clampInt(parsed.inhaleSec ?? DEFAULT_DURATIONS.inhaleSec, 2, 10),
      holdSec: clampInt(parsed.holdSec ?? DEFAULT_DURATIONS.holdSec, 0, 10),
      exhaleSec: clampInt(parsed.exhaleSec ?? DEFAULT_DURATIONS.exhaleSec, 2, 12),
    };
  } catch {
    return DEFAULT_DURATIONS;
  }
}

function easeInOutSine(t: number): number {
  return -(Math.cos(Math.PI * Math.max(0, Math.min(1, t))) - 1) / 2;
}

function computeSnapshot(elapsedMs: number, durations: PacerDurations): PacerSnapshot {
  const inhaleMs = durations.inhaleSec * 1000;
  const holdMs = durations.holdSec * 1000;
  const exhaleMs = durations.exhaleSec * 1000;
  const cycleMs = Math.max(1000, inhaleMs + holdMs + exhaleMs);

  const cycleCount = Math.floor(elapsedMs / cycleMs) + 1;
  const pos = elapsedMs % cycleMs;
  const cycleProgress = pos / cycleMs;

  if (pos < inhaleMs) {
    const phaseProgress = pos / inhaleMs;
    const eased = easeInOutSine(phaseProgress);
    return {
      phase: 'inhale',
      phaseLabel: 'Inhale',
      phaseProgress,
      cycleProgress,
      secondsLeft: Math.max(1, Math.ceil((inhaleMs - pos) / 1000)),
      cycleCount,
      orbScale: 0.62 + 0.38 * eased,
    };
  }

  if (holdMs > 0 && pos < inhaleMs + holdMs) {
    const intoHold = pos - inhaleMs;
    const phaseProgress = intoHold / holdMs;
    return {
      phase: 'hold',
      phaseLabel: 'Hold',
      phaseProgress,
      cycleProgress,
      secondsLeft: Math.max(1, Math.ceil((holdMs - intoHold) / 1000)),
      cycleCount,
      orbScale: 1.0,
    };
  }

  const intoExhale = pos - inhaleMs - holdMs;
  const phaseProgress = intoExhale / exhaleMs;
  const eased = easeInOutSine(phaseProgress);
  return {
    phase: 'exhale',
    phaseLabel: 'Exhale',
    phaseProgress,
    cycleProgress,
    secondsLeft: Math.max(1, Math.ceil((exhaleMs - intoExhale) / 1000)),
    cycleCount,
    orbScale: 1.0 - 0.38 * eased,
  };
}

export const BreathingPacer: React.FC = () => {
  const [durations, setDurations] = useState<PacerDurations>(loadDurations);
  const [isRunning, setIsRunning] = useState(false);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [reducedMotion, setReducedMotion] = useState(false);

  const rafRef = useRef<number | null>(null);
  const lastFrameMsRef = useRef<number | null>(null);
  const elapsedRef = useRef<number>(0);

  useEffect(() => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(durations));
  }, [durations]);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    setReducedMotion(mq.matches);
    const onChange = (ev: MediaQueryListEvent) => setReducedMotion(ev.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    if (!isRunning) {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      lastFrameMsRef.current = null;
      return;
    }

    const tick = (nowMs: number) => {
      if (lastFrameMsRef.current !== null) {
        const delta = Math.min(250, Math.max(0, nowMs - lastFrameMsRef.current));
        elapsedRef.current += delta;
        setElapsedMs(elapsedRef.current);
      }
      lastFrameMsRef.current = nowMs;
      rafRef.current = requestAnimationFrame(tick);
    };

    rafRef.current = requestAnimationFrame(tick);
    return () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      lastFrameMsRef.current = null;
    };
  }, [isRunning]);

  const handleReset = () => {
    setIsRunning(false);
    elapsedRef.current = 0;
    setElapsedMs(0);
  };

  const handleApplyPreset = (next: PacerDurations) => {
    setDurations(next);
    elapsedRef.current = 0;
    setElapsedMs(0);
  };

  const updateDuration = (key: keyof PacerDurations, nextVal: number) => {
    const bounds: Record<keyof PacerDurations, [number, number]> = {
      inhaleSec: [2, 10],
      holdSec: [0, 10],
      exhaleSec: [2, 12],
    };
    const [min, max] = bounds[key];
    const clamped = clampInt(nextVal, min, max);
    setDurations((prev) => ({ ...prev, [key]: clamped }));
  };

  const totalCycleSec = durations.inhaleSec + durations.holdSec + durations.exhaleSec;
  const breathsPerMin = totalCycleSec > 0 ? (60 / totalCycleSec).toFixed(1) : '0.0';
  const snapshot = useMemo(() => computeSnapshot(elapsedMs, durations), [elapsedMs, durations]);
  const hasStarted = isRunning || elapsedMs > 0;
  const phaseMeta = PHASE_META[snapshot.phase];

  const activePresetId = PRESETS.find(
    (p) =>
      p.durations.inhaleSec === durations.inhaleSec &&
      p.durations.holdSec === durations.holdSec &&
      p.durations.exhaleSec === durations.exhaleSec
  )?.id;

  // SVG Ring Geometry
  const ringSize = 220;
  const center = ringSize / 2;
  const radius = 88;
  const circumference = 2 * Math.PI * radius;
  const strokeDashoffset = hasStarted
    ? circumference * (1 - snapshot.phaseProgress)
    : circumference;

  const inhalePct = (durations.inhaleSec / totalCycleSec) * 100;
  const holdPct = (durations.holdSec / totalCycleSec) * 100;
  const exhalePct = (durations.exhaleSec / totalCycleSec) * 100;

  const sliders: {
    key: keyof PacerDurations;
    label: string;
    min: number;
    max: number;
    accentClass: string;
    active: boolean;
    helper?: string;
  }[] = [
    {
      key: 'inhaleSec',
      label: 'Inhale',
      min: 2,
      max: 10,
      accentClass: 'accent-teal-700',
      active: hasStarted && snapshot.phase === 'inhale',
    },
    {
      key: 'holdSec',
      label: 'Hold',
      min: 0,
      max: 10,
      accentClass: 'accent-sky-600',
      active: hasStarted && snapshot.phase === 'hold',
      helper: durations.holdSec === 0 ? 'Skipped' : undefined,
    },
    {
      key: 'exhaleSec',
      label: 'Exhale',
      min: 2,
      max: 12,
      accentClass: 'accent-slate-600',
      active: hasStarted && snapshot.phase === 'exhale',
    },
  ];

  return (
    <section
      aria-label="Guided breathing pacer"
      className="rounded-xl border border-slate-200 bg-white p-5 space-y-5"
    >
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-slate-100">
        <div className="flex items-start gap-3">
          <Wind className="h-5 w-5 text-teal-700 shrink-0 mt-0.5" />
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Guided Breathing Pacer
            </h2>
            <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
              {durations.inhaleSec}-{durations.holdSec}-{durations.exhaleSec} pattern · {totalCycleSec}s cycle · {breathsPerMin} breaths/min
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setIsRunning((r) => !r)}
            className="inline-flex items-center gap-2 rounded-lg bg-teal-700 px-4 py-2 text-xs font-medium text-white hover:bg-teal-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 focus-visible:ring-offset-2"
          >
            {isRunning ? (
              <>
                <Pause className="h-3.5 w-3.5" />
                Pause
              </>
            ) : (
              <>
                <Play className="h-3.5 w-3.5" />
                {elapsedMs > 0 ? 'Resume' : 'Start Pacer'}
              </>
            )}
          </button>
          <button
            type="button"
            onClick={handleReset}
            disabled={elapsedMs === 0 && !isRunning}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 focus-visible:ring-offset-2"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Reset
          </button>
        </div>
      </div>

      {/* Main Split: Visual Ring + Custom Timing Controls */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-center">
        {/* Visual Pacer Ring */}
        <div className="lg:col-span-5 flex flex-col items-center justify-center py-2">
          <div className="relative flex items-center justify-center" style={{ width: ringSize, height: ringSize }}>
            <svg
              width={ringSize}
              height={ringSize}
              viewBox={`0 0 ${ringSize} ${ringSize}`}
              className="absolute inset-0 -rotate-90"
              aria-hidden="true"
            >
              {/* Outer background track */}
              <circle
                cx={center}
                cy={center}
                r={radius}
                fill="none"
                stroke="#e2e8f0"
                strokeWidth="8"
              />
              {/* Active phase arc */}
              <circle
                cx={center}
                cy={center}
                r={radius}
                fill="none"
                stroke={hasStarted ? phaseMeta.stroke : '#cbd5e1'}
                strokeWidth="8"
                strokeLinecap="round"
                strokeDasharray={circumference}
                strokeDashoffset={strokeDashoffset}
              />
            </svg>

            {/* Expanding/contracting inner orb (compositor transform only) */}
            <div
              className="absolute h-36 w-36 rounded-full"
              style={{
                backgroundColor: hasStarted ? phaseMeta.fill : 'rgba(15, 118, 110, 0.08)',
                transform: `scale(${reducedMotion ? 0.9 : hasStarted ? snapshot.orbScale : 0.72})`,
                willChange: 'transform',
              }}
              aria-hidden="true"
            />

            {/* Center phase cue & countdown */}
            <div className="relative z-10 text-center select-none px-3">
              <p
                className={`text-sm font-semibold tracking-tight ${
                  hasStarted ? phaseMeta.textClass : 'text-slate-600'
                }`}
              >
                {hasStarted ? phaseMeta.label : 'Ready'}
              </p>
              <p className="mt-0.5 text-3xl font-semibold font-mono tabular-nums text-slate-900">
                {hasStarted ? `${snapshot.secondsLeft}s` : `${totalCycleSec}s`}
              </p>
              <p className="mt-0.5 text-xs text-slate-500 tabular-nums">
                {hasStarted ? `Cycle ${snapshot.cycleCount}` : 'Press Start'}
              </p>
            </div>
          </div>

          {/* Subtle Cycle Timeline Bar */}
          <div className="w-full max-w-xs mt-3 space-y-1.5">
            <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
              <div
                className="h-full bg-teal-700/80 transition-opacity"
                style={{
                  width: `${inhalePct}%`,
                  opacity: !hasStarted || snapshot.phase === 'inhale' ? 1 : 0.35,
                }}
              />
              {durations.holdSec > 0 && (
                <div
                  className="h-full bg-sky-600/80 transition-opacity"
                  style={{
                    width: `${holdPct}%`,
                    opacity: !hasStarted || snapshot.phase === 'hold' ? 1 : 0.35,
                  }}
                />
              )}
              <div
                className="h-full bg-slate-600/75 transition-opacity"
                style={{
                  width: `${exhalePct}%`,
                  opacity: !hasStarted || snapshot.phase === 'exhale' ? 1 : 0.35,
                }}
              />
            </div>
            <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-slate-500">
              <span>In {durations.inhaleSec}s</span>
              <span>Hold {durations.holdSec}s</span>
              <span>Out {durations.exhaleSec}s</span>
            </div>
          </div>
        </div>

        {/* Presets & Duration Controls */}
        <div className="lg:col-span-7 space-y-5">
          {/* Quick Presets */}
          <div className="space-y-2">
            <p className="text-xs font-medium text-slate-600">Breathing Presets</p>
            <div className="inline-flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg">
              {PRESETS.map((preset) => {
                const active = activePresetId === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => handleApplyPreset(preset.durations)}
                    className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      active
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Phase Duration Sliders + Steppers */}
          <div className="divide-y divide-slate-100">
            {sliders.map((item) => {
              const value = durations[item.key];
              return (
                <div key={item.key} className="py-3 first:pt-0 last:pb-0 space-y-2">
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2 min-w-0">
                      <label
                        htmlFor={`pacer-${item.key}`}
                        className={`text-sm font-medium ${
                          item.active ? 'text-slate-900' : 'text-slate-700'
                        }`}
                      >
                        {item.label}
                      </label>
                      {item.helper && (
                        <span className="text-xs text-slate-400">· {item.helper}</span>
                      )}
                      {item.active && (
                        <span className="text-xs text-teal-700 font-medium">· Active</span>
                      )}
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => updateDuration(item.key, value - 1)}
                        disabled={value <= item.min}
                        aria-label={`Decrease ${item.label} seconds`}
                        className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                      >
                        <Minus className="h-3.5 w-3.5" />
                      </button>
                      <span className="w-9 text-center text-sm font-mono tabular-nums font-medium text-slate-900">
                        {value}s
                      </span>
                      <button
                        type="button"
                        onClick={() => updateDuration(item.key, value + 1)}
                        disabled={value >= item.max}
                        aria-label={`Increase ${item.label} seconds`}
                        className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                      >
                        <Plus className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>

                  <input
                    id={`pacer-${item.key}`}
                    type="range"
                    min={item.min}
                    max={item.max}
                    step={1}
                    value={value}
                    onChange={(e) => updateDuration(item.key, Number(e.target.value))}
                    className={`w-full cursor-pointer ${item.accentClass}`}
                  />
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </section>
  );
};
