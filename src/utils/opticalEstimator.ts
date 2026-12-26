export interface OpticalSamplePoint {
  t: number;
  v: number;
}

/**
 * Estimates a periodic cadence (beats/min or breaths/min) from a rolling optical
 * ROI signal using rolling-mean detrending, light smoothing, and normalized
 * autocorrelation. Used as a live fallback when server-side Vulkan GPU pulse
 * inference is unavailable.
 */
export function estimateOpticalPeriodRate(
  points: OpticalSamplePoint[],
  minPeriodSec: number,
  maxPeriodSec: number,
  detrendWindowSec: number,
  smoothAlpha = 0.35
): { ratePerMin: number | null; confidence: number } {
  if (points.length < 16) return { ratePerMin: null, confidence: 0 };
  const durationSec = (points[points.length - 1].t - points[0].t) / 1000;
  if (durationSec < minPeriodSec * 2.2) return { ratePerMin: null, confidence: 0 };

  const targetDtSec = maxPeriodSec <= 2 ? 0.066 : 0.2;
  const n = Math.floor(durationSec / targetDtSec);
  if (n < 16) return { ratePerMin: null, confidence: 0 };

  const startMs = points[0].t;
  const uniform = new Float64Array(n);
  let pIdx = 0;
  for (let i = 0; i < n; i += 1) {
    const tTarget = startMs + i * targetDtSec * 1000;
    while (pIdx < points.length - 2 && points[pIdx + 1].t < tTarget) {
      pIdx += 1;
    }
    const p0 = points[pIdx];
    const p1 = points[Math.min(points.length - 1, pIdx + 1)];
    const span = Math.max(1, p1.t - p0.t);
    const frac = Math.max(0, Math.min(1, (tTarget - p0.t) / span));
    uniform[i] = p0.v + (p1.v - p0.v) * frac;
  }

  const winHalf = Math.max(2, Math.floor((detrendWindowSec / targetDtSec) / 2));
  const detrended = new Float64Array(n);
  for (let i = 0; i < n; i += 1) {
    const lo = Math.max(0, i - winHalf);
    const hi = Math.min(n - 1, i + winHalf);
    let sum = 0;
    for (let j = lo; j <= hi; j += 1) sum += uniform[j];
    detrended[i] = uniform[i] - sum / (hi - lo + 1);
  }

  const filtered = new Float64Array(n);
  let acc = detrended[0];
  for (let i = 0; i < n; i += 1) {
    acc = acc + smoothAlpha * (detrended[i] - acc);
    filtered[i] = acc;
  }

  let energy = 0;
  for (let i = 0; i < n; i += 1) energy += filtered[i] * filtered[i];
  if (energy < 1e-6) return { ratePerMin: null, confidence: 0 };

  const minLag = Math.max(2, Math.floor(minPeriodSec / targetDtSec));
  const maxLag = Math.min(Math.floor(n * 0.65), Math.ceil(maxPeriodSec / targetDtSec));
  if (maxLag <= minLag) return { ratePerMin: null, confidence: 0 };

  let bestLag = -1;
  let bestCorr = -Infinity;
  for (let lag = minLag; lag <= maxLag; lag += 1) {
    let dot = 0;
    let e0 = 0;
    let e1 = 0;
    const count = n - lag;
    for (let i = 0; i < count; i += 1) {
      const a = filtered[i];
      const b = filtered[i + lag];
      dot += a * b;
      e0 += a * a;
      e1 += b * b;
    }
    const denom = Math.sqrt(e0 * e1);
    const corr = denom > 1e-8 ? dot / denom : 0;
    if (corr > bestCorr) {
      bestCorr = corr;
      bestLag = lag;
    }
  }

  if (bestLag <= 0 || bestCorr <= 0.12) {
    return { ratePerMin: null, confidence: Math.max(0, Number(bestCorr.toFixed(2))) };
  }

  const periodSec = bestLag * targetDtSec;
  const ratePerMin = 60 / periodSec;
  const confidence = Math.max(0.15, Math.min(0.85, Number((0.25 + bestCorr * 0.65).toFixed(2))));
  return { ratePerMin: Number(ratePerMin.toFixed(1)), confidence };
}
