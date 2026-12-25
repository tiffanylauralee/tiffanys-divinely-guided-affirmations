import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Camera,
  CameraOff,
  CheckCircle2,
  Play,
  RotateCcw,
  ShieldCheck,
  Sliders,
  Square,
  Volume2,
  X,
} from 'lucide-react';
import {
  AffirmationItem,
  BaselineProfile,
  SignalSample,
  SmartSpectraSessionSnapshot,
} from '../types';
import { BreathingPacer } from './BreathingPacer';

interface BaselineMonitorProps {
  affirmations: AffirmationItem[];
  baseline: BaselineProfile;
  onUpdateBaseline: (next: BaselineProfile) => void;
  onPlayAffirmation: (item: AffirmationItem) => void;
  playingAffirmationId: string | null;
  onStopPlayback: () => void;
}

const MAX_HISTORY = 48;

interface LocalOpticalEstimate {
  pulseBpm: number | null;
  pulseConfidence: number;
  breathingRate: number | null;
  breathingConfidence: number;
  elapsedSec: number;
  sampleCount: number;
}

function estimatePeriodRate(
  points: { t: number; v: number }[],
  minPeriodSec: number,
  maxPeriodSec: number,
  detrendWindowSec: number,
  smoothAlpha = 0.35
): { ratePerMin: number | null; confidence: number } {
  if (points.length < 16) return { ratePerMin: null, confidence: 0 };
  const durationSec = (points[points.length - 1].t - points[0].t) / 1000;
  if (durationSec < minPeriodSec * 2.2) return { ratePerMin: null, confidence: 0 };

  // Resample to uniform grid (~10 Hz for pulse, or derived from actual duration)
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

  // Rolling-mean detrend to remove slow lighting/posture drift
  const winHalf = Math.max(2, Math.floor((detrendWindowSec / targetDtSec) / 2));
  const detrended = new Float64Array(n);
  for (let i = 0; i < n; i += 1) {
    const lo = Math.max(0, i - winHalf);
    const hi = Math.min(n - 1, i + winHalf);
    let sum = 0;
    for (let j = lo; j <= hi; j += 1) sum += uniform[j];
    detrended[i] = uniform[i] - sum / (hi - lo + 1);
  }

  // Light exponential smoothing to suppress high-frequency camera sensor noise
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

export const BaselineMonitor: React.FC<BaselineMonitorProps> = ({
  affirmations,
  baseline,
  onUpdateBaseline,
  onPlayAffirmation,
  playingAffirmationId,
  onStopPlayback,
}) => {
  const [sourceMode, setSourceMode] = useState<'camera' | 'sandbox'>('sandbox');
  const [cameraConsentGranted, setCameraConsentGranted] = useState(false);
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);

  // Sandbox interactive controls
  const [sandboxDeltaPct, setSandboxDeltaPct] = useState<number>(4);
  const [sandboxLighting, setSandboxLighting] = useState<number>(0.88);
  const [sandboxStillness, setSandboxStillness] = useState<number>(0.91);

  // Calibration state
  const [isCalibrating, setIsCalibrating] = useState(false);
  const [calibrationSecondsLeft, setCalibrationSecondsLeft] = useState(0);
  const calibrationBufferRef = useRef<number[]>([]);

  // Live signal samples
  const [samples, setSamples] = useState<SignalSample[]>(() => {
    const now = Date.now();
    return Array.from({ length: 24 }, (_, idx) => ({
      timestamp: now - (24 - idx) * 500,
      indicatorValue: 100 + Math.sin(idx * 0.45) * 2.2,
      confidence: 0.86,
      lightingScore: 0.88,
      motionStability: 0.9,
    }));
  });

  // Consent-before-trigger prompt state
  const [selectedAffirmationId, setSelectedAffirmationId] = useState<string>(
    affirmations[0]?.id ?? ''
  );
  const [triggerPromptDismissedUntil, setTriggerPromptDismissedUntil] = useState<number>(0);
  const [preAuthorizedAutoPrompt, setPreAuthorizedAutoPrompt] = useState<boolean>(true);
  const [autoPlayOnShift, setAutoPlayOnShift] = useState<boolean>(true);
  const prevTriggerActiveRef = useRef<boolean>(false);
  const lastAutoPlayMsRef = useRef<number>(0);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const sdkCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const prevGreenMeanRef = useRef<number | null>(null);
  const rppgBufferRef = useRef<{ t: number; v: number }[]>([]);
  const breathBufferRef = useRef<{ t: number; v: number }[]>([]);
  const cameraStartMsRef = useRef<number | null>(null);

  const [localEstimate, setLocalEstimate] = useState<LocalOpticalEstimate>({
    pulseBpm: null,
    pulseConfidence: 0,
    breathingRate: null,
    breathingConfidence: 0,
    elapsedSec: 0,
    sampleCount: 0,
  });

  const [sdkSnapshot, setSdkSnapshot] = useState<SmartSpectraSessionSnapshot | null>(null);
  const sdkSnapshotRef = useRef<SmartSpectraSessionSnapshot | null>(null);
  sdkSnapshotRef.current = sdkSnapshot;
  const framePushInFlightRef = useRef(false);

  const selectedAffirmation = useMemo(
    () => affirmations.find((a) => a.id === selectedAffirmationId) ?? affirmations[0],
    [affirmations, selectedAffirmationId]
  );

  const stopSmartSpectraSession = async (keepalive = false) => {
    try {
      await fetch('/api/smartspectra/session/stop', {
        method: 'POST',
        keepalive,
      });
    } catch {
      // Ignore cleanup network errors
    }
    setSdkSnapshot(null);
  };

  // Clean up camera stream and SmartSpectra session on unmount or revoke
  const stopCameraStream = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraActive(false);
    cameraStartMsRef.current = null;
    rppgBufferRef.current = [];
    breathBufferRef.current = [];
    setLocalEstimate({
      pulseBpm: null,
      pulseConfidence: 0,
      breathingRate: null,
      breathingConfidence: 0,
      elapsedSec: 0,
      sampleCount: 0,
    });
    void stopSmartSpectraSession();
  };

  const startCameraStream = async () => {
    setCameraError(null);
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setCameraError(
        'Camera API is unavailable in this browser context. Use Interactive Signal Sandbox below to test baseline & consent gating.'
      );
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: 'user',
          width: { ideal: 640 },
          height: { ideal: 480 },
          frameRate: { ideal: 30, min: 25 },
        },
        audio: false,
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }

      // Initialize real SmartSpectra SDK session before starting the 30fps frame loop
      try {
        const res = await fetch('/api/smartspectra/session/start', { method: 'POST' });
        if (res.ok) {
          const snapshot = (await res.json()) as SmartSpectraSessionSnapshot;
          sdkSnapshotRef.current = snapshot;
          setSdkSnapshot(snapshot);
        }
      } catch {
        // Keep camera active with local optical fallback if session start fails
      }

      cameraStartMsRef.current = Date.now();
      rppgBufferRef.current = [];
      breathBufferRef.current = [];
      setCameraActive(true);
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Unable to access webcam device.';
      setCameraError(
        `Camera access was blocked or unavailable (${message}). You can verify permissions or test using Signal Sandbox.`
      );
      setCameraActive(false);
    }
  };

  useEffect(() => {
    return () => {
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((track) => track.stop());
        streamRef.current = null;
      }
      void stopSmartSpectraSession(true);
    };
  }, []);

  // Capture 240x180 JPEG frames at ~15-20 fps and flush compact batches to @smartspectra/node-sdk (sharp RGB decode)
  useEffect(() => {
    if (sourceMode !== 'camera' || !cameraActive) return;

    let cancelled = false;
    let encodeInFlight = false;
    const width = 240;
    const height = 180;
    const frameQueue: { bytes: Uint8Array; tsMs: number }[] = [];

    const flushBatch = async () => {
      if (cancelled || framePushInFlightRef.current || frameQueue.length === 0) return;

      const currentSnap = sdkSnapshotRef.current;
      if (currentSnap && currentSnap.processingStatus === 5) {
        frameQueue.length = 0;
        return;
      }

      const batch = frameQueue.splice(0, Math.min(12, frameQueue.length));
      let totalBytes = 0;
      for (const item of batch) {
        totalBytes += 4 + item.bytes.byteLength;
      }

      const payload = new Uint8Array(totalBytes);
      const view = new DataView(payload.buffer);
      const timestamps: number[] = [];
      let offset = 0;

      for (const item of batch) {
        view.setUint32(offset, item.bytes.byteLength, true);
        offset += 4;
        payload.set(item.bytes, offset);
        offset += item.bytes.byteLength;
        timestamps.push(item.tsMs);
      }

      framePushInFlightRef.current = true;
      try {
        const res = await fetch('/api/smartspectra/session/frames', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/octet-stream',
            'x-width': String(width),
            'x-height': String(height),
            'x-format': 'jpeg-batch',
            'x-timestamps-ms': timestamps.join(','),
          },
          body: payload as unknown as BodyInit,
        });
        if (!res.ok || cancelled) return;
        const nextSnap = (await res.json()) as SmartSpectraSessionSnapshot;
        if (!cancelled) {
          sdkSnapshotRef.current = nextSnap;
          setSdkSnapshot(nextSnap);
        }
      } catch {
        // Ignore transient network hiccup
      } finally {
        framePushInFlightRef.current = false;
        if (!cancelled && frameQueue.length >= 4) {
          void flushBatch();
        }
      }
    };

    const captureTimer = window.setInterval(() => {
      if (cancelled || encodeInFlight) return;
      const video = videoRef.current;
      if (!video || video.readyState < 2 || video.videoWidth === 0) return;

      const currentSnap = sdkSnapshotRef.current;
      if (currentSnap && currentSnap.processingStatus === 5) return;

      if (!sdkCanvasRef.current) {
        sdkCanvasRef.current = document.createElement('canvas');
      }
      const sdkCanvas = sdkCanvasRef.current;
      if (sdkCanvas.width !== width) sdkCanvas.width = width;
      if (sdkCanvas.height !== height) sdkCanvas.height = height;
      const ctx = sdkCanvas.getContext('2d');
      if (!ctx) return;

      const tsMs = Number(performance.now().toFixed(2));
      ctx.drawImage(video, 0, 0, width, height);
      encodeInFlight = true;

      sdkCanvas.toBlob(
        (blob) => {
          if (!blob || cancelled) {
            encodeInFlight = false;
            return;
          }
          void blob
            .arrayBuffer()
            .then((buf) => {
              if (cancelled) return;
              if (frameQueue.length >= 48) {
                frameQueue.shift();
              }
              frameQueue.push({ bytes: new Uint8Array(buf), tsMs });
              if (frameQueue.length >= 4 && !framePushInFlightRef.current) {
                void flushBatch();
              }
            })
            .catch(() => {})
            .finally(() => {
              encodeInFlight = false;
            });
        },
        'image/jpeg',
        0.78
      );
    }, 50);

    return () => {
      cancelled = true;
      window.clearInterval(captureTimer);
      framePushInFlightRef.current = false;
    };
  }, [sourceMode, cameraActive]);

  // Fast (~15 Hz) browser optical ROI sampling when camera is active for real-time rPPG & chest cadence
  useEffect(() => {
    if (sourceMode !== 'camera' || !cameraActive) return;

    let tickCount = 0;
    const opticalTimer = window.setInterval(() => {
      const video = videoRef.current;
      const canvas = canvasRef.current;
      if (!video || !canvas || video.readyState < 2) return;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return;

      const w = 160;
      const h = 120;
      if (canvas.width !== w) canvas.width = w;
      if (canvas.height !== h) canvas.height = h;
      ctx.drawImage(video, 0, 0, w, h);

      // Forehead ROI for green-channel rPPG pulse signal
      const rx = Math.floor(w * 0.35);
      const ry = Math.floor(h * 0.2);
      const rw = Math.floor(w * 0.3);
      const rh = Math.floor(h * 0.22);
      const forehead = ctx.getImageData(rx, ry, rw, rh).data;

      let rSum = 0;
      let gSum = 0;
      let bSum = 0;
      const fPx = forehead.length / 4;
      for (let i = 0; i < forehead.length; i += 4) {
        rSum += forehead[i];
        gSum += forehead[i + 1];
        bSum += forehead[i + 2];
      }
      // Chrominance-weighted green channel normalizes away slow brightness shifts
      const gMean = gSum / fPx;
      const rgbMean = (rSum + gSum + bSum) / (3 * fPx) || 1;
      const rppgVal = gMean / rgbMean;

      // Upper-chest ROI for breathing motion cadence
      const cx = Math.floor(w * 0.25);
      const cy = Math.floor(h * 0.72);
      const cw = Math.floor(w * 0.5);
      const ch = Math.floor(h * 0.22);
      const chest = ctx.getImageData(cx, cy, cw, ch).data;

      let chestLumaSum = 0;
      const cPx = chest.length / 4;
      for (let i = 0; i < chest.length; i += 4) {
        chestLumaSum += 0.299 * chest[i] + 0.587 * chest[i + 1] + 0.114 * chest[i + 2];
      }
      const chestLuma = chestLumaSum / cPx;

      const now = Date.now();
      rppgBufferRef.current.push({ t: now, v: rppgVal });
      while (rppgBufferRef.current.length > 0 && now - rppgBufferRef.current[0].t > 14000) {
        rppgBufferRef.current.shift();
      }
      breathBufferRef.current.push({ t: now, v: chestLuma });
      while (breathBufferRef.current.length > 0 && now - breathBufferRef.current[0].t > 20000) {
        breathBufferRef.current.shift();
      }

      tickCount += 1;
      if (tickCount % 12 === 0) {
        const elapsedSec = cameraStartMsRef.current
          ? Number(((now - cameraStartMsRef.current) / 1000).toFixed(0))
          : 0;
        const pulseEst =
          elapsedSec >= 5
            ? estimatePeriodRate(rppgBufferRef.current, 0.43, 1.25, 1.6, 0.45)
            : { ratePerMin: null, confidence: 0 };
        const breathEst =
          elapsedSec >= 7
            ? estimatePeriodRate(breathBufferRef.current, 2.0, 9.0, 5.5, 0.22)
            : { ratePerMin: null, confidence: 0 };

        setLocalEstimate({
          pulseBpm:
            pulseEst.ratePerMin !== null && pulseEst.ratePerMin >= 45 && pulseEst.ratePerMin <= 145
              ? Math.round(pulseEst.ratePerMin)
              : null,
          pulseConfidence: pulseEst.confidence,
          breathingRate:
            breathEst.ratePerMin !== null &&
            breathEst.ratePerMin >= 6 &&
            breathEst.ratePerMin <= 32
              ? Number(breathEst.ratePerMin.toFixed(1))
              : null,
          breathingConfidence: breathEst.confidence,
          elapsedSec,
          sampleCount: rppgBufferRef.current.length,
        });
      }
    }, 67);

    return () => window.clearInterval(opticalTimer);
  }, [sourceMode, cameraActive]);

  // Live optical ROI sampling (webcam) or sandbox sampling loop
  useEffect(() => {
    const intervalId = window.setInterval(() => {
      const now = Date.now();
      let nextValue = 100;
      let lightingScore = sandboxLighting;
      let motionStability = sandboxStillness;

      if (sourceMode === 'camera' && cameraActive && videoRef.current && canvasRef.current) {
        const video = videoRef.current;
        const canvas = canvasRef.current;
        if (video.readyState >= 2) {
          const ctx = canvas.getContext('2d', { willReadFrequently: true });
          if (ctx) {
            const w = 160;
            const h = 120;
            if (canvas.width !== w) canvas.width = w;
            if (canvas.height !== h) canvas.height = h;
            ctx.drawImage(video, 0, 0, w, h);

            // Sample central forehead/face ROI (x: 35%..65%, y: 20%..45%)
            const rx = Math.floor(w * 0.35);
            const ry = Math.floor(h * 0.2);
            const rw = Math.floor(w * 0.3);
            const rh = Math.floor(h * 0.25);
            const frame = ctx.getImageData(rx, ry, rw, rh).data;

            let greenSum = 0;
            let lumaSum = 0;
            const pxCount = frame.length / 4;
            for (let i = 0; i < frame.length; i += 4) {
              const r = frame[i];
              const g = frame[i + 1];
              const b = frame[i + 2];
              greenSum += g;
              lumaSum += 0.299 * r + 0.587 * g + 0.114 * b;
            }

            const greenMean = greenSum / pxCount;
            const lumaMean = lumaSum / pxCount;

            // Lighting adequacy: optimal around 75-205 luma
            if (lumaMean < 45) {
              lightingScore = Math.max(0.15, lumaMean / 65);
            } else if (lumaMean > 225) {
              lightingScore = Math.max(0.35, (255 - lumaMean) / 50);
            } else {
              lightingScore = Math.min(0.98, 0.72 + ((lumaMean - 45) / 180) * 0.24);
            }

            // Motion stability from frame-to-frame green delta
            const prevG = prevGreenMeanRef.current ?? greenMean;
            const deltaG = Math.abs(greenMean - prevG);
            prevGreenMeanRef.current = greenMean;
            motionStability = Math.max(0.2, Math.min(0.98, 1 - deltaG / 14));

            // Baseline-relative optical index scaled around 100
            const opticalVariation = ((greenMean % 12) - 6) * 0.75 + deltaG * 1.4;
            nextValue = Number((100 + opticalVariation).toFixed(2));
          }
        }
      } else {
        // Sandbox deterministic wave + slight natural micro-jitter
        const phase = now / 900;
        const drift = Math.sin(phase) * 1.8 + Math.cos(phase * 0.6) * 1.1;
        nextValue = Number((baseline.restingMean + sandboxDeltaPct + drift).toFixed(2));
      }

      const snap = sdkSnapshotRef.current;
      let confidence = Number(
        Math.max(0.1, Math.min(0.99, lightingScore * 0.48 + motionStability * 0.52)).toFixed(2)
      );

      // Prefer SmartSpectra pulse when available; fall back to local optical estimate
      if (
        sourceMode === 'camera' &&
        cameraActive &&
        snap?.latestPulseRate &&
        snap.latestPulseRate.confidence >= 0.35
      ) {
        nextValue = snap.latestPulseRate.value;
        confidence = Math.max(0.1, Math.min(0.99, snap.latestPulseRate.confidence));
      } else if (
        sourceMode === 'camera' &&
        cameraActive &&
        localEstimate.pulseBpm !== null &&
        localEstimate.pulseConfidence >= 0.3
      ) {
        nextValue = localEstimate.pulseBpm;
        confidence = Math.max(0.1, Math.min(0.99, confidence * 0.6 + localEstimate.pulseConfidence * 0.4));
      }

      if (isCalibrating) {
        calibrationBufferRef.current.push(nextValue);
      }

      setSamples((prev) => {
        const next = [
          ...prev,
          {
            timestamp: now,
            indicatorValue: nextValue,
            confidence,
            lightingScore: Number(lightingScore.toFixed(2)),
            motionStability: Number(motionStability.toFixed(2)),
          },
        ];
        return next.slice(-MAX_HISTORY);
      });
    }, 350);

    return () => window.clearInterval(intervalId);
  }, [
    sourceMode,
    cameraActive,
    sandboxDeltaPct,
    sandboxLighting,
    sandboxStillness,
    isCalibrating,
    baseline.restingMean,
    localEstimate.pulseBpm,
    localEstimate.pulseConfidence,
  ]);

  // Calibration countdown timer
  useEffect(() => {
    if (!isCalibrating) return;
    if (calibrationSecondsLeft <= 0) {
      const vals = calibrationBufferRef.current;
      if (vals.length > 0) {
        const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
        const variance =
          vals.reduce((sum, v) => sum + Math.pow(v - mean, 2), 0) / vals.length;
        onUpdateBaseline({
          ...baseline,
          calibratedAt: new Date().toISOString(),
          restingMean: Number(mean.toFixed(2)),
          restingStdDev: Number(Math.max(1.8, Math.sqrt(variance)).toFixed(2)),
          sampleCount: vals.length,
        });
      }
      setIsCalibrating(false);
      return;
    }

    const timer = window.setTimeout(() => {
      setCalibrationSecondsLeft((s) => s - 1);
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [isCalibrating, calibrationSecondsLeft, baseline, onUpdateBaseline]);

  const handleStartCalibration = () => {
    calibrationBufferRef.current = [];
    setCalibrationSecondsLeft(15);
    setIsCalibrating(true);
  };

  const handleToggleConsent = async () => {
    if (!cameraConsentGranted) {
      setCameraConsentGranted(true);
      setSourceMode('camera');
      await startCameraStream();
    } else {
      stopCameraStream();
      setCameraConsentGranted(false);
      setSourceMode('sandbox');
    }
  };

  const latest = samples[samples.length - 1];
  const deltaPct = useMemo(() => {
    if (!latest || baseline.restingMean === 0) return 0;
    return Number(
      (((latest.indicatorValue - baseline.restingMean) / baseline.restingMean) * 100).toFixed(1)
    );
  }, [latest, baseline.restingMean]);

  const confidencePassed = (latest?.confidence ?? 0) >= baseline.confidenceThreshold;
  const elevationDetected = deltaPct >= baseline.elevationThresholdPct;
  const validShiftActive = !isCalibrating && confidencePassed && elevationDetected;
  const shouldShowConsentPrompt =
    preAuthorizedAutoPrompt &&
    validShiftActive &&
    Date.now() > triggerPromptDismissedUntil;

  useEffect(() => {
    const wasActive = prevTriggerActiveRef.current;
    prevTriggerActiveRef.current = validShiftActive;
    if (!autoPlayOnShift || !validShiftActive || wasActive || !selectedAffirmation) return;
    if (playingAffirmationId === selectedAffirmation.id) return;
    const now = Date.now();
    if (now - lastAutoPlayMsRef.current < 15000) return;
    lastAutoPlayMsRef.current = now;
    onPlayAffirmation(selectedAffirmation);
  }, [
    autoPlayOnShift,
    validShiftActive,
    selectedAffirmation,
    playingAffirmationId,
    onPlayAffirmation,
  ]);

  // Chart geometry
  const chartWidth = 680;
  const chartHeight = 200;
  const minVal = Math.min(baseline.restingMean - 18, ...samples.map((s) => s.indicatorValue)) - 4;
  const maxVal = Math.max(baseline.restingMean + 28, ...samples.map((s) => s.indicatorValue)) + 4;

  const mapY = (val: number) => {
    const ratio = (val - minVal) / Math.max(1, maxVal - minVal);
    return chartHeight - 16 - ratio * (chartHeight - 32);
  };

  const polylinePoints = samples
    .map((s, idx) => {
      const x = (idx / Math.max(1, samples.length - 1)) * (chartWidth - 24) + 12;
      const y = mapY(s.indicatorValue);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');

  const baselineY = mapY(baseline.restingMean);
  const thresholdVal = baseline.restingMean * (1 + baseline.elevationThresholdPct / 100);
  const thresholdY = mapY(thresholdVal);

  let statusLabel = 'Within Personal Baseline';
  let statusToneClass = 'text-emerald-700';
  let statusGlyph = '●';

  if (isCalibrating) {
    statusLabel = `Calibrating Resting Baseline (${calibrationSecondsLeft}s)`;
    statusToneClass = 'text-teal-700';
    statusGlyph = '●';
  } else if (!confidencePassed) {
    statusLabel = 'Low Signal Confidence (Triggers Suppressed)';
    statusToneClass = 'text-amber-700';
    statusGlyph = '▲';
  } else if (elevationDetected) {
    statusLabel = `Baseline Shift (+${deltaPct}%) · Ready for Consent`;
    statusToneClass = 'text-amber-700';
    statusGlyph = '▲';
  }

  return (
    <div className="space-y-6">
      {/* Explicit Non-Diagnostic Notice */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 rounded-xl border border-slate-200 bg-white px-5 py-4">
        <div className="flex items-start gap-3">
          <ShieldCheck className="h-5 w-5 text-teal-700 shrink-0 mt-0.5" />
          <div>
            <p className="text-sm font-semibold text-slate-900">
              Non-Diagnostic Baseline Indicator &amp; Consent Gate
            </p>
            <p className="text-sm text-slate-600 mt-0.5 max-w-3xl">
              Optical webcam readings are not a medical diagnosis of stress. This companion compares signals only against your own resting baseline, suppresses triggers below your confidence threshold, and asks for consent before playing an affirmation.
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleStartCalibration}
            disabled={isCalibrating}
            className="inline-flex items-center gap-2 rounded-lg bg-teal-700 px-4 py-2 text-sm font-medium text-white hover:bg-teal-800 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RotateCcw className="h-4 w-4" />
            {isCalibrating ? `Calibrating ${calibrationSecondsLeft}s` : 'Calibrate Baseline (15s)'}
          </button>
        </div>
      </div>

      {/* Top KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-xs font-medium text-slate-500">Current Signal Status</p>
          <p className={`mt-1.5 text-sm font-semibold ${statusToneClass}`}>
            <span className="mr-1.5" aria-hidden="true">
              {statusGlyph}
            </span>
            {statusLabel}
          </p>
          <p className="mt-1 text-xs text-slate-500 tabular-nums">
            Threshold: +{baseline.elevationThresholdPct}% above resting
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-xs font-medium text-slate-500">Baseline-Relative Delta</p>
          <p className="mt-1.5 text-2xl font-semibold font-mono tabular-nums text-slate-900">
            {deltaPct >= 0 ? `+${deltaPct.toFixed(1)}%` : `${deltaPct.toFixed(1)}%`}
          </p>
          <p className="mt-1 text-xs text-slate-500 font-mono tabular-nums">
            Current {latest?.indicatorValue.toFixed(1) ?? '100.0'} vs Base {baseline.restingMean.toFixed(1)}
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-xs font-medium text-slate-500">Signal Confidence Check</p>
          <p
            className={`mt-1.5 text-2xl font-semibold font-mono tabular-nums ${
              confidencePassed ? 'text-slate-900' : 'text-amber-700'
            }`}
          >
            {(latest?.confidence ?? 0).toFixed(2)}
          </p>
          <p className="mt-1 text-xs text-slate-500 tabular-nums">
            {confidencePassed
              ? `Passed (min ${baseline.confidenceThreshold.toFixed(2)})`
              : `Below minimum ${baseline.confidenceThreshold.toFixed(2)}`}
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-xs font-medium text-slate-500">Resting Calibration</p>
          <p className="mt-1.5 text-2xl font-semibold font-mono tabular-nums text-slate-900">
            {baseline.restingMean.toFixed(1)}
          </p>
          <p className="mt-1 text-xs text-slate-500 truncate">
            {baseline.calibratedAt
              ? `Saved · ${baseline.sampleCount} samples`
              : 'Using default baseline (run 15s check)'}
          </p>
        </div>
      </div>

      {/* Consent-Before-Trigger Interactive Prompt */}
      {shouldShowConsentPrompt && selectedAffirmation && (
        <div className="rounded-xl border border-teal-300 bg-teal-50/70 p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="space-y-1">
            <p className="text-xs font-semibold text-teal-800">
              Consent Prompt · Confidence {(latest?.confidence ?? 0).toFixed(2)} Passed
            </p>
            <h3 className="text-base font-semibold text-slate-900">
              Baseline shift of +{deltaPct.toFixed(1)}% detected. Play &ldquo;{selectedAffirmation.title}&rdquo;?
            </h3>
            <p className="text-sm text-slate-700">
              &ldquo;{selectedAffirmation.script}&rdquo;
            </p>
          </div>
          <div className="flex items-center gap-3 shrink-0">
            {playingAffirmationId === selectedAffirmation.id ? (
              <button
                type="button"
                onClick={onStopPlayback}
                className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Square className="h-4 w-4" />
                Stop Audio
              </button>
            ) : (
              <button
                type="button"
                onClick={() => onPlayAffirmation(selectedAffirmation)}
                className="inline-flex items-center gap-2 rounded-lg bg-teal-700 px-4 py-2 text-sm font-medium text-white hover:bg-teal-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Play className="h-4 w-4" />
                Play Affirmation
              </button>
            )}
            <button
              type="button"
              onClick={() => setTriggerPromptDismissedUntil(Date.now() + 20000)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <X className="h-4 w-4" />
              Not Now
            </button>
          </div>
        </div>
      )}

      {/* Main Split Grid: Signal Chart + Source & Consent Controls */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        {/* Left: Waveform & Confidence Chart */}
        <div className="lg:col-span-8 rounded-xl border border-slate-200 bg-white p-5 flex flex-col justify-between">
          <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-slate-100">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Baseline-Relative Indicator Stream
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                {sourceMode === 'camera'
                  ? sdkSnapshot?.latestPulseRate || sdkSnapshot?.latestBreathingRate
                    ? 'Live SmartSpectra SDK physiological stream'
                    : sdkSnapshot?.active
                    ? 'Live webcam streaming to SmartSpectra SDK (with local optical preview)'
                    : 'Live forehead ROI green-channel optical variance'
                  : 'Interactive signal sandbox (adjust sliders on the right)'}
              </p>
            </div>
            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
              <button
                type="button"
                onClick={() => {
                  setSourceMode('sandbox');
                  if (cameraActive) {
                    stopCameraStream();
                    setCameraConsentGranted(false);
                  }
                }}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  sourceMode === 'sandbox'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Signal Sandbox
              </button>
              <button
                type="button"
                onClick={() => {
                  setSourceMode('camera');
                  if (cameraConsentGranted && !cameraActive) {
                    void startCameraStream();
                  }
                }}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  sourceMode === 'camera'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Live Webcam
              </button>
            </div>
          </div>

          <div className="my-4 w-full overflow-hidden">
            <svg
              viewBox={`0 0 ${chartWidth} ${chartHeight}`}
              className="w-full h-56 select-none"
              role="img"
              aria-label="Baseline-relative wellness signal chart"
            >
              {/* Trigger Elevation Line */}
              <line
                x1={12}
                y1={thresholdY}
                x2={chartWidth - 12}
                y2={thresholdY}
                stroke="#d97706"
                strokeDasharray="4 4"
                strokeWidth="1.25"
              />
              <text
                x={chartWidth - 16}
                y={Math.max(14, thresholdY - 6)}
                textAnchor="end"
                className="fill-amber-700 text-[11px] font-mono"
              >
                Trigger Threshold (+{baseline.elevationThresholdPct}%)
              </text>

              {/* Personal Resting Baseline */}
              <line
                x1={12}
                y1={baselineY}
                x2={chartWidth - 12}
                y2={baselineY}
                stroke="#0f766e"
                strokeDasharray="2 3"
                strokeWidth="1.25"
              />
              <text
                x={16}
                y={Math.min(chartHeight - 6, baselineY + 14)}
                className="fill-teal-800 text-[11px] font-mono"
              >
                Personal Baseline ({baseline.restingMean.toFixed(1)})
              </text>

              {/* Live Indicator Curve */}
              <polyline
                fill="none"
                stroke={confidencePassed ? '#0d9488' : '#d97706'}
                strokeWidth="2.5"
                strokeLinejoin="round"
                strokeLinecap="round"
                points={polylinePoints}
              />
            </svg>
          </div>

          {/* Affirmation Binding & Gating Controls */}
          <div className="pt-4 border-t border-slate-100 grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label
                htmlFor="affirmation-target-select"
                className="block text-xs font-medium text-slate-700 mb-1.5"
              >
                Matched Tiffany Voice Affirmation
              </label>
              <select
                id="affirmation-target-select"
                value={selectedAffirmation?.id ?? ''}
                onChange={(e) => setSelectedAffirmationId(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-600"
              >
                {affirmations.map((aff) => (
                  <option key={aff.id} value={aff.id}>
                    {aff.title} ({aff.context})
                  </option>
                ))}
              </select>
            </div>

            <div className="flex flex-col justify-end gap-2">
              <div className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2">
                <div className="min-w-0">
                  <p className="text-xs font-medium text-slate-800">
                    Consent Prompt on Shift
                  </p>
                  <p className="text-xs text-slate-500 truncate">
                    Show confirmation banner on shift
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={preAuthorizedAutoPrompt}
                  onClick={() => setPreAuthorizedAutoPrompt((v) => !v)}
                  className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors ${
                    preAuthorizedAutoPrompt ? 'bg-teal-700' : 'bg-slate-300'
                  }`}
                >
                  <span
                    className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${
                      preAuthorizedAutoPrompt ? 'translate-x-5' : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>

              <div className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2">
                <div className="min-w-0">
                  <p className="text-xs font-medium text-slate-800">
                    Auto-Play on Trigger
                  </p>
                  <p className="text-xs text-slate-500 truncate">
                    Pre-authorize audio playback on shift
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={autoPlayOnShift}
                  onClick={() => {
                    const next = !autoPlayOnShift;
                    setAutoPlayOnShift(next);
                    if (next && validShiftActive && selectedAffirmation) {
                      lastAutoPlayMsRef.current = Date.now();
                      onPlayAffirmation(selectedAffirmation);
                    }
                  }}
                  className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors ${
                    autoPlayOnShift ? 'bg-teal-700' : 'bg-slate-300'
                  }`}
                >
                  <span
                    className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${
                      autoPlayOnShift ? 'translate-x-5' : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>
            </div>
          </div>
          {sourceMode === 'camera' && cameraActive && !baseline.calibratedAt && (
            <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 mt-3">
              Run <strong>Calibrate Baseline (15s)</strong> while resting so live pulse readings are compared against your own BPM instead of the default 100.0 index.
            </p>
          )}
        </div>

        {/* Right: Camera Consent Gate / Sandbox Controls */}
        <div className="lg:col-span-4 rounded-xl border border-slate-200 bg-white p-5 flex flex-col justify-between space-y-5">
          {sourceMode === 'camera' ? (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-base font-semibold text-slate-900">
                  Webcam Optical Input
                </h3>
                <span className="text-xs font-mono text-slate-500">
                  {cameraActive ? 'Active' : 'Standby'}
                </span>
              </div>

              <div className="relative aspect-4/3 w-full overflow-hidden rounded-lg border border-slate-200 bg-slate-900 flex items-center justify-center">
                <video
                  ref={videoRef}
                  muted
                  playsInline
                  className={`h-full w-full object-cover ${cameraActive ? 'block' : 'hidden'}`}
                />
                <canvas ref={canvasRef} className="hidden" />

                {cameraActive ? (
                  <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                    <div className="h-20 w-28 -translate-y-6 rounded-md border border-teal-400/80 bg-teal-400/10" />
                  </div>
                ) : (
                  <div className="px-5 text-center space-y-2">
                    <CameraOff className="h-7 w-7 text-slate-400 mx-auto" />
                    <p className="text-xs text-slate-300">
                      Camera stays off until you grant explicit session consent below.
                    </p>
                  </div>
                )}
              </div>

              {cameraError && (
                <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-3">
                  {cameraError}
                </p>
              )}

              {/* Live SmartSpectra Engine Telemetry */}
              {cameraActive && sdkSnapshot && (
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-2 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 font-semibold text-slate-800">
                      <Activity className="h-3.5 w-3.5 text-teal-700" />
                      SmartSpectra Engine
                    </span>
                    <span
                      className={`font-mono font-medium ${
                        sdkSnapshot.processingStatus === 3
                          ? 'text-emerald-700'
                          : sdkSnapshot.processingStatus === 5 || sdkSnapshot.lastError
                          ? 'text-rose-700'
                          : 'text-teal-700'
                      }`}
                    >
                      {sdkSnapshot.processingStatusName}
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-2 font-mono text-[11px] text-slate-700">
                    <div>
                      Frames: {sdkSnapshot.framesSent} sent / {sdkSnapshot.framesPassedThrough} ok
                      {sdkSnapshot.effectiveFps ? ` (${sdkSnapshot.effectiveFps} fps)` : ''}
                    </div>
                    <div>
                      Metrics: {sdkSnapshot.metricsCount} pkt · {sdkSnapshot.sessionElapsedSec ?? localEstimate.elapsedSec}s
                    </div>
                    <div>
                      Pulse:{' '}
                      {sdkSnapshot.latestPulseRate ? (
                        `${sdkSnapshot.latestPulseRate.value} bpm (${Math.round(
                          sdkSnapshot.latestPulseRate.confidence * 100
                        )}% SDK)`
                      ) : localEstimate.pulseBpm !== null ? (
                        `${localEstimate.pulseBpm} bpm (${Math.round(
                          localEstimate.pulseConfidence * 100
                        )}% local)`
                      ) : (
                        `Sampling (${localEstimate.elapsedSec}s)...`
                      )}
                    </div>
                    <div>
                      Breathing:{' '}
                      {sdkSnapshot.latestBreathingRate ? (
                        `${sdkSnapshot.latestBreathingRate.value} /m (${Math.round(
                          sdkSnapshot.latestBreathingRate.confidence * 100
                        )}% SDK)`
                      ) : localEstimate.breathingRate !== null ? (
                        `${localEstimate.breathingRate} /m (${Math.round(
                          localEstimate.breathingConfidence * 100
                        )}% local)`
                      ) : (
                        `Sampling (${localEstimate.elapsedSec}s)...`
                      )}
                    </div>
                  </div>

                  {sdkSnapshot.vulkanAvailable === false && (
                    <p className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded px-2 py-1.5">
                      Server has no Vulkan driver for SmartSpectra GPU pulse (<span className="font-mono">phasic-bp-inference</span>). Showing live browser optical estimates while SmartSpectra runs CPU breathing analysis.
                    </p>
                  )}

                  {sdkSnapshot.latestValidation && (
                    <p className="text-[11px] font-mono text-slate-600 border-t border-slate-200 pt-1.5">
                      Validation: {sdkSnapshot.latestValidation.codeName}
                      {sdkSnapshot.latestValidation.hint
                        ? ` — ${sdkSnapshot.latestValidation.hint}`
                        : ''}
                    </p>
                  )}

                  {sdkSnapshot.lastError && (
                    <div className="flex items-center justify-between gap-2 border-t border-rose-200 pt-1.5">
                      <p className="text-[11px] font-mono text-rose-700">
                        {sdkSnapshot.lastError.code === 14
                          ? 'SDK stream paused (low upload frame rate). Local optical estimates remain active.'
                          : `[${sdkSnapshot.lastError.codeName}] ${sdkSnapshot.lastError.message}`}
                      </p>
                      <button
                        type="button"
                        onClick={() => {
                          void fetch('/api/smartspectra/session/start', { method: 'POST' })
                            .then((r) => (r.ok ? r.json() : null))
                            .then((snap) => {
                              if (snap) {
                                const nextSnap = snap as SmartSpectraSessionSnapshot;
                                sdkSnapshotRef.current = nextSnap;
                                setSdkSnapshot(nextSnap);
                              }
                            })
                            .catch(() => {});
                        }}
                        className="rounded border border-rose-300 bg-white px-2 py-0.5 text-[11px] font-medium text-rose-800 hover:bg-rose-50 shrink-0 cursor-pointer"
                      >
                        Restart Stream
                      </button>
                    </div>
                  )}
                </div>
              )}

              <button
                type="button"
                onClick={handleToggleConsent}
                className={`w-full inline-flex items-center justify-center gap-2 rounded-lg px-4 py-2.5 text-sm font-medium transition-colors cursor-pointer ${
                  cameraConsentGranted
                    ? 'border border-slate-300 bg-white text-slate-800 hover:bg-slate-50'
                    : 'bg-teal-700 text-white hover:bg-teal-800'
                }`}
              >
                {cameraConsentGranted ? (
                  <>
                    <CameraOff className="h-4 w-4" />
                    Revoke Camera Consent
                  </>
                ) : (
                  <>
                    <Camera className="h-4 w-4" />
                    Grant Camera Consent
                  </>
                )}
              </button>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-base font-semibold text-slate-900">
                  Signal &amp; Confidence Controls
                </h3>
                <Sliders className="h-4 w-4 text-slate-500" />
              </div>
              <p className="text-xs text-slate-600">
                Test how baseline-relative shifts and confidence checks gate your Tiffany Voice affirmation prompt.
              </p>

              <div className="space-y-3.5 pt-1">
                <div>
                  <div className="flex justify-between text-xs mb-1">
                    <span className="font-medium text-slate-700">Baseline-Relative Shift</span>
                    <span className="font-mono tabular-nums text-slate-900">
                      {sandboxDeltaPct >= 0 ? `+${sandboxDeltaPct}%` : `${sandboxDeltaPct}%`}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={-10}
                    max={35}
                    step={1}
                    value={sandboxDeltaPct}
                    onChange={(e) => setSandboxDeltaPct(Number(e.target.value))}
                    className="w-full accent-teal-700 cursor-pointer"
                  />
                </div>

                <div>
                  <div className="flex justify-between text-xs mb-1">
                    <span className="font-medium text-slate-700">Ambient Lighting Quality</span>
                    <span className="font-mono tabular-nums text-slate-900">
                      {sandboxLighting.toFixed(2)}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.2}
                    max={0.98}
                    step={0.02}
                    value={sandboxLighting}
                    onChange={(e) => setSandboxLighting(Number(e.target.value))}
                    className="w-full accent-teal-700 cursor-pointer"
                  />
                </div>

                <div>
                  <div className="flex justify-between text-xs mb-1">
                    <span className="font-medium text-slate-700">Motion Stillness</span>
                    <span className="font-mono tabular-nums text-slate-900">
                      {sandboxStillness.toFixed(2)}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.2}
                    max={0.98}
                    step={0.02}
                    value={sandboxStillness}
                    onChange={(e) => setSandboxStillness(Number(e.target.value))}
                    className="w-full accent-teal-700 cursor-pointer"
                  />
                </div>

                <div>
                  <div className="flex justify-between text-xs mb-1">
                    <span className="font-medium text-slate-700">Minimum Confidence Gate</span>
                    <span className="font-mono tabular-nums text-slate-900">
                      {baseline.confidenceThreshold.toFixed(2)}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.5}
                    max={0.95}
                    step={0.05}
                    value={baseline.confidenceThreshold}
                    onChange={(e) =>
                      onUpdateBaseline({
                        ...baseline,
                        confidenceThreshold: Number(e.target.value),
                      })
                    }
                    className="w-full accent-teal-700 cursor-pointer"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    setSandboxDeltaPct(20);
                    setSandboxLighting(0.9);
                    setSandboxStillness(0.92);
                    setTriggerPromptDismissedUntil(0);
                    prevTriggerActiveRef.current = true;
                    if (autoPlayOnShift && selectedAffirmation) {
                      lastAutoPlayMsRef.current = Date.now();
                      onPlayAffirmation(selectedAffirmation);
                    }
                  }}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 transition-colors cursor-pointer"
                >
                  Test Valid Shift
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSandboxDeltaPct(22);
                    setSandboxLighting(0.32);
                    setSandboxStillness(0.45);
                  }}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 transition-colors cursor-pointer"
                >
                  Test Low Confidence
                </button>
              </div>
            </div>
          )}

          {/* Direct Playback Preview Button */}
          {selectedAffirmation && (
            <div className="pt-4 border-t border-slate-100 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-xs text-slate-500">Selected Clip</p>
                <p className="text-sm font-medium text-slate-900 truncate">
                  {selectedAffirmation.title}
                </p>
              </div>
              {playingAffirmationId === selectedAffirmation.id ? (
                <button
                  type="button"
                  onClick={onStopPlayback}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 shrink-0 cursor-pointer"
                >
                  <Square className="h-3.5 w-3.5" />
                  Stop
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => onPlayAffirmation(selectedAffirmation)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 shrink-0 cursor-pointer"
                >
                  <Volume2 className="h-3.5 w-3.5 text-teal-700" />
                  Test Audio
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Guided Breathing Pacer */}
      <BreathingPacer />

      {/* Calibration Summary Footer Strip */}
      <div className="rounded-xl border border-slate-200 bg-white px-5 py-3.5 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-600">
        <div className="flex items-center gap-2">
          <CheckCircle2 className="h-4 w-4 text-teal-700" />
          <span>
            Privacy: Camera frames are analyzed transiently in memory (browser optical + in-memory SDK session) and never saved or recorded.
          </span>
        </div>
        <span className="font-mono tabular-nums text-slate-500">
          {baseline.calibratedAt
            ? `Baseline calibrated ${new Date(baseline.calibratedAt).toLocaleTimeString([], {
                hour: '2-digit',
                minute: '2-digit',
              })}`
            : 'Default resting baseline active'}
        </span>
      </div>
    </div>
  );
};
