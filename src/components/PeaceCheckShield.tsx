import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Camera,
  CameraOff,
  Check,
  Chrome,
  Copy,
  Download,
  EyeOff,
  Mic,
  Play,
  Radio,
  RefreshCw,
  Send,
  Shield,
  SkipForward,
  Square,
  Volume2,
  Wind,
  X,
  Zap,
} from 'lucide-react';
import { CLOUDFRONT_AUDIO_BASE_URL, CLOUDFRONT_AUDIO_TRACKS } from '../data/defaults';
import {
  AlexaSyncSnapshot,
  CloudFrontAudioTrack,
  PeaceCheckResponse,
  SmartSpectraSessionSnapshot,
} from '../types';
import { estimateOpticalPeriodRate } from '../utils/opticalEstimator';
import { DemoVoiceoverModal } from './DemoVoiceoverModal';

const AFFIRMATION_TRACKS = CLOUDFRONT_AUDIO_TRACKS.filter(
  (t): t is CloudFrontAudioTrack & { dropId: number } =>
    t.category === 'affirmation' && typeof t.dropId === 'number'
);

const PULSE_STRESS_THRESHOLD_BPM = 95;
const BREATHING_STRESS_THRESHOLD_RPM = 20;
const AUTO_TRIGGER_COOLDOWN_MS = 20000;

const CHANNEL_LABEL: Record<'dashboard' | 'chrome-extension' | 'alexa-lambda', string> = {
  dashboard: 'Dashboard',
  'chrome-extension': 'Chrome Extension',
  'alexa-lambda': 'Alexa Lambda',
};

function formatClockTime(iso: string | null): string {
  if (!iso) return 'Never';
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return '—';
  return new Date(parsed).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function buildPopupSnippet(baseUrl: string): string {
  return `// popup.js — Peace Check & Reframe (Manifest V3)
const PEACE_CHECK_URL = '${baseUrl}/api/peace-check';
const CLOUDFRONT_BASE = '${CLOUDFRONT_AUDIO_BASE_URL}';

export async function runPeaceCheck(dropId = 1, hermitMode = false) {
  const res = await fetch(PEACE_CHECK_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      source: 'chrome-extension',
      dropId,
      hermitMode,
      timestamp: new Date().toISOString(),
    }),
  });
  const data = await res.json();
  // data.elevatedStress === true -> blur active tab & play data.audioUrl
  const audioUrl = data.audioUrl || \`\${CLOUDFRONT_BASE}/affirmation_01.mp3\`;
  return { ...data, audioUrl };
}`;
}

export const PeaceCheckShield: React.FC = () => {
  const [status, setStatus] = useState<PeaceCheckResponse | null>(null);
  const [syncData, setSyncData] = useState<AlexaSyncSnapshot | null>(null);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);

  const [selectedTrack, setSelectedTrack] = useState<CloudFrontAudioTrack>(
    AFFIRMATION_TRACKS[0] ?? CLOUDFRONT_AUDIO_TRACKS[0]
  );
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [audioUnlocked, setAudioUnlocked] = useState<boolean>(false);
  const [audioError, setAudioError] = useState<string | null>(null);
  const [lastHandshakeJson, setLastHandshakeJson] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [demoTriggered, setDemoTriggered] = useState<boolean>(false);
  const [voiceoverOpen, setVoiceoverOpen] = useState<boolean>(false);

  // Explicit opt-in live camera & SmartSpectra state on the main screen
  const [consentChecked, setConsentChecked] = useState<boolean>(false);
  const [cameraActive, setCameraActive] = useState<boolean>(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [sdkSnapshot, setSdkSnapshot] = useState<SmartSpectraSessionSnapshot | null>(null);
  const [localEstimate, setLocalEstimate] = useState<{
    pulseBpm: number | null;
    pulseConfidence: number;
    breathingRate: number | null;
    breathingConfidence: number;
    elapsedSec: number;
  }>({
    pulseBpm: null,
    pulseConfidence: 0,
    breathingRate: null,
    breathingConfidence: 0,
    elapsedSec: 0,
  });

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const opticalCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const sdkCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const sdkSnapshotRef = useRef<SmartSpectraSessionSnapshot | null>(null);
  sdkSnapshotRef.current = sdkSnapshot;
  const framePushInFlightRef = useRef<boolean>(false);
  const rppgBufferRef = useRef<{ t: number; v: number }[]>([]);
  const breathBufferRef = useRef<{ t: number; v: number }[]>([]);
  const cameraStartMsRef = useRef<number | null>(null);

  const lastDropIndexRef = useRef<number>(0);
  const prevLiveElevatedRef = useRef<boolean>(false);
  const lastAutoTriggerMsRef = useRef<number>(0);

  const origin =
    typeof window !== 'undefined' && window.location.origin
      ? window.location.origin
      : 'http://localhost:3000';
  const localEndpoint = 'http://localhost:3000/api/peace-check';
  const previewEndpoint = `${origin}/api/peace-check`;
  const alexaSyncEndpoint = `${origin}/api/alexa-sync`;

  const popupSnippet = useMemo(() => buildPopupSnippet('http://localhost:3000'), []);

  // Unlock both HTML5 <audio> and Web Audio API synchronously inside a user gesture
  const unlockAudioContext = useCallback(() => {
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (AudioCtx) {
        if (!audioContextRef.current) {
          audioContextRef.current = new AudioCtx();
        }
        if (audioContextRef.current.state === 'suspended') {
          void audioContextRef.current.resume().catch(() => {});
        }
      }
      if (audioRef.current) {
        const el = audioRef.current;
        const wasMuted = el.muted;
        el.muted = true;
        if (!el.src) {
          el.src = AFFIRMATION_TRACKS[0]?.url ?? `${CLOUDFRONT_AUDIO_BASE_URL}/affirmation_01.mp3`;
        }
        const playPromise = el.play();
        if (playPromise) {
          void playPromise
            .then(() => {
              el.pause();
              el.currentTime = 0;
              el.muted = wasMuted;
            })
            .catch(() => {
              el.muted = wasMuted;
            });
        } else {
          el.muted = wasMuted;
        }
      }
      setAudioUnlocked(true);
    } catch {
      setAudioUnlocked(true);
    }
  }, []);

  const loadSnapshot = useCallback(async (signal?: AbortSignal) => {
    try {
      const [peaceRes, syncRes] = await Promise.all([
        fetch('/api/peace-check', { signal }),
        fetch('/api/alexa-sync', { signal }),
      ]);

      if (!peaceRes.ok || !syncRes.ok) {
        throw new Error('Bridge routes returned a non-OK response.');
      }

      const contentType = peaceRes.headers.get('content-type') || '';
      if (!contentType.includes('application/json')) {
        throw new Error('Preview server has not reloaded the new API routes yet.');
      }

      const [peaceJson, syncJson] = (await Promise.all([
        peaceRes.json(),
        syncRes.json(),
      ])) as [PeaceCheckResponse, AlexaSyncSnapshot];

      setStatus(peaceJson);
      setSyncData(syncJson);
      setFetchError(null);
    } catch (err) {
      if (signal?.aborted) return;
      setFetchError(
        err instanceof Error
          ? err.message
          : 'Unable to reach /api/peace-check. Refresh the preview server if routes were just added.'
      );
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadSnapshot(controller.signal);

    const timer = window.setInterval(() => {
      void loadSnapshot(controller.signal);
    }, 4000);

    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [loadSnapshot]);

  const updateSettings = useCallback(
    async (patch: {
      simulateElevatedStress?: boolean;
      hermitMode?: boolean;
      recommendedDropId?: number;
    }) => {
      setBusyAction('settings');
      try {
        const res = await fetch('/api/peace-check/settings', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(patch),
        });
        if (!res.ok) throw new Error('Failed to update shield settings.');
        const data = (await res.json()) as PeaceCheckResponse;
        setStatus(data);
        setFetchError(null);
      } catch (err) {
        setFetchError(err instanceof Error ? err.message : 'Failed to update settings.');
      } finally {
        setBusyAction(null);
      }
    },
    []
  );

  const stopSmartSpectraSession = useCallback(async (keepalive = false) => {
    try {
      await fetch('/api/smartspectra/session/stop', {
        method: 'POST',
        keepalive,
      });
    } catch {
      // Ignore cleanup errors
    }
    sdkSnapshotRef.current = null;
    setSdkSnapshot(null);
  }, []);

  const stopCamera = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraActive(false);
    cameraStartMsRef.current = null;
    rppgBufferRef.current = [];
    breathBufferRef.current = [];
    prevLiveElevatedRef.current = false;
    setLocalEstimate({
      pulseBpm: null,
      pulseConfidence: 0,
      breathingRate: null,
      breathingConfidence: 0,
      elapsedSec: 0,
    });
    void stopSmartSpectraSession();
  }, [stopSmartSpectraSession]);

  useEffect(() => {
    return () => {
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
      }
      void stopSmartSpectraSession(true);
    };
  }, [stopSmartSpectraSession]);

  // Capture 240x180 JPEG batches to @smartspectra/node-sdk while main-screen camera is active
  useEffect(() => {
    if (!cameraActive) return;

    let cancelled = false;
    let encodeInFlight = false;
    const width = 240;
    const height = 180;
    const frameQueue: { bytes: Uint8Array; tsMs: number }[] = [];

    const flushBatch = async () => {
      if (cancelled || framePushInFlightRef.current || frameQueue.length === 0) return;
      const snap = sdkSnapshotRef.current;
      if (snap && snap.processingStatus === 5) {
        frameQueue.length = 0;
        return;
      }

      const batch = frameQueue.splice(0, Math.min(12, frameQueue.length));
      let totalBytes = 0;
      for (const item of batch) totalBytes += 4 + item.bytes.byteLength;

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
        // Ignore transient hiccups
      } finally {
        framePushInFlightRef.current = false;
        if (!cancelled && frameQueue.length >= 4) {
          void flushBatch();
        }
      }
    };

    const timer = window.setInterval(() => {
      if (cancelled || encodeInFlight) return;
      const video = videoRef.current;
      if (!video || video.readyState < 2 || video.videoWidth === 0) return;

      const snap = sdkSnapshotRef.current;
      if (snap && snap.processingStatus === 5) return;

      if (!sdkCanvasRef.current) {
        sdkCanvasRef.current = document.createElement('canvas');
      }
      const canvas = sdkCanvasRef.current;
      if (canvas.width !== width) canvas.width = width;
      if (canvas.height !== height) canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const tsMs = Number(performance.now().toFixed(2));
      ctx.drawImage(video, 0, 0, width, height);
      encodeInFlight = true;

      canvas.toBlob(
        (blob) => {
          if (!blob || cancelled) {
            encodeInFlight = false;
            return;
          }
          void blob
            .arrayBuffer()
            .then((buf) => {
              if (cancelled) return;
              if (frameQueue.length >= 48) frameQueue.shift();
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
    }, 55);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
      framePushInFlightRef.current = false;
    };
  }, [cameraActive]);

  // Browser optical rPPG & chest cadence fallback so live BPM/RPM appear even without Vulkan GPU
  useEffect(() => {
    if (!cameraActive) return;

    let tickCount = 0;
    const opticalTimer = window.setInterval(() => {
      const video = videoRef.current;
      const canvas = opticalCanvasRef.current;
      if (!video || !canvas || video.readyState < 2) return;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return;

      const w = 160;
      const h = 120;
      if (canvas.width !== w) canvas.width = w;
      if (canvas.height !== h) canvas.height = h;
      ctx.drawImage(video, 0, 0, w, h);

      const forehead = ctx.getImageData(
        Math.floor(w * 0.35),
        Math.floor(h * 0.2),
        Math.floor(w * 0.3),
        Math.floor(h * 0.22)
      ).data;
      let rSum = 0;
      let gSum = 0;
      let bSum = 0;
      const fPx = forehead.length / 4;
      for (let i = 0; i < forehead.length; i += 4) {
        rSum += forehead[i];
        gSum += forehead[i + 1];
        bSum += forehead[i + 2];
      }
      const gMean = gSum / fPx;
      const rgbMean = (rSum + gSum + bSum) / (3 * fPx) || 1;
      const rppgVal = gMean / rgbMean;

      const chest = ctx.getImageData(
        Math.floor(w * 0.25),
        Math.floor(h * 0.72),
        Math.floor(w * 0.5),
        Math.floor(h * 0.22)
      ).data;
      let chestLumaSum = 0;
      const cPx = chest.length / 4;
      for (let i = 0; i < chest.length; i += 4) {
        chestLumaSum += 0.299 * chest[i] + 0.587 * chest[i + 1] + 0.114 * chest[i + 2];
      }

      const now = Date.now();
      rppgBufferRef.current.push({ t: now, v: rppgVal });
      while (rppgBufferRef.current.length > 0 && now - rppgBufferRef.current[0].t > 14000) {
        rppgBufferRef.current.shift();
      }
      breathBufferRef.current.push({ t: now, v: chestLumaSum / cPx });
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
            ? estimateOpticalPeriodRate(rppgBufferRef.current, 0.43, 1.25, 1.6, 0.45)
            : { ratePerMin: null, confidence: 0 };
        const breathEst =
          elapsedSec >= 7
            ? estimateOpticalPeriodRate(breathBufferRef.current, 2.0, 9.0, 5.5, 0.22)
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
        });
      }
    }, 67);

    return () => window.clearInterval(opticalTimer);
  }, [cameraActive]);

  const handleStartPeaceCheck = async () => {
    // 1. Always unlock HTML5 audio context synchronously inside the click gesture
    unlockAudioContext();
    setCameraError(null);

    if (!consentChecked) {
      setCameraError('Please check the camera consent box before starting live sensing.');
      return;
    }

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setCameraError(
        'Camera API is unavailable in this browser context. Use Trigger Demo Simulation below to test auto-play and Hermit Mode.'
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

      try {
        const res = await fetch('/api/smartspectra/session/start', { method: 'POST' });
        if (res.ok) {
          const snap = (await res.json()) as SmartSpectraSessionSnapshot;
          sdkSnapshotRef.current = snap;
          setSdkSnapshot(snap);
        }
      } catch {
        // Keep optical fallback active if backend session start fails
      }

      cameraStartMsRef.current = Date.now();
      rppgBufferRef.current = [];
      breathBufferRef.current = [];
      prevLiveElevatedRef.current = false;
      setCameraActive(true);
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Unable to access webcam device.';
      setCameraError(
        `Camera access was blocked or unavailable (${message}). You can still test with Trigger Demo Simulation.`
      );
      setCameraActive(false);
    }
  };

  useEffect(() => {
    if (!status?.hermitMode) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        audioRef.current?.pause();
        const resetPatch = demoTriggered
          ? { hermitMode: false, simulateElevatedStress: false }
          : { hermitMode: false };
        setDemoTriggered(false);
        void updateSettings(resetPatch);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [status?.hermitMode, demoTriggered, updateSettings]);

  const logSyncEvent = useCallback(
    async (payload: {
      channel: 'dashboard' | 'chrome-extension' | 'alexa-lambda';
      event: string;
      dropId: number | null;
      audioFile: string;
    }) => {
      try {
        const res = await fetch('/api/alexa-sync', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...payload,
            hermitMode: status?.hermitMode ?? false,
            elevatedStress: status?.elevatedStress ?? false,
            timestamp: new Date().toISOString(),
          }),
        });
        if (!res.ok) return;
        const json = (await res.json()) as AlexaSyncSnapshot;
        setSyncData(json);
      } catch {
        // Non-fatal: audio can still play even if sync logging is unreachable.
      }
    },
    [status?.elevatedStress, status?.hermitMode]
  );

  const playTrack = useCallback(
    async (track: CloudFrontAudioTrack, eventName = 'affirmation_played') => {
      setSelectedTrack(track);
      setAudioError(null);

      if (track.dropId !== null) {
        const idx = AFFIRMATION_TRACKS.findIndex((t) => t.dropId === track.dropId);
        if (idx >= 0) lastDropIndexRef.current = idx;
        void updateSettings({ recommendedDropId: track.dropId });
      }

      if (audioRef.current) {
        const el = audioRef.current;
        el.muted = false;
        el.src = track.url;
        el.load();
        try {
          await el.play();
          setIsPlaying(true);
        } catch (err) {
          if (err instanceof DOMException && err.name === 'AbortError') {
            return;
          }
          setIsPlaying(false);
          setAudioError(
            `Auto-play was blocked for ${track.fileName}. Click Start Peace Check or Play / Next Affirmation to unlock audio.`
          );
        }
      }

      await logSyncEvent({
        channel: 'dashboard',
        event: eventName,
        dropId: track.dropId,
        audioFile: track.fileName,
      });
    },
    [logSyncEvent, updateSettings]
  );

  const pickNextAffirmationTrack = useCallback((): CloudFrontAudioTrack & { dropId: number } => {
    const nextIdx = (lastDropIndexRef.current + 1) % AFFIRMATION_TRACKS.length;
    lastDropIndexRef.current = nextIdx;
    return AFFIRMATION_TRACKS[nextIdx];
  }, []);

  const handlePlayNextAffirmation = useCallback(async () => {
    unlockAudioContext();
    const next = pickNextAffirmationTrack();
    await playTrack(next, 'affirmation_played');
  }, [pickNextAffirmationTrack, playTrack, unlockAudioContext]);

  const handleStopAudio = useCallback(() => {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.currentTime = 0;
    }
    setIsPlaying(false);
  }, []);

  // Derive live pulse & breathing (prefer SmartSpectra SDK, fall back to browser optical estimate)
  const displayPulse =
    sdkSnapshot?.latestPulseRate?.value ??
    (cameraActive ? localEstimate.pulseBpm : null) ??
    status?.pulseRate ??
    null;
  const pulseSource =
    sdkSnapshot?.latestPulseRate != null
      ? 'SmartSpectra SDK'
      : cameraActive && localEstimate.pulseBpm !== null
      ? 'Optical fallback'
      : status?.pulseRate != null
      ? 'SmartSpectra SDK'
      : cameraActive
      ? `Sampling (${localEstimate.elapsedSec}s)…`
      : 'Standby';

  const displayBreathing =
    sdkSnapshot?.latestBreathingRate?.value ??
    (cameraActive ? localEstimate.breathingRate : null) ??
    status?.breathingRate ??
    null;
  const breathingSource =
    sdkSnapshot?.latestBreathingRate != null
      ? 'SmartSpectra SDK'
      : cameraActive && localEstimate.breathingRate !== null
      ? 'Optical fallback'
      : status?.breathingRate != null
      ? 'SmartSpectra SDK'
      : cameraActive
      ? `Sampling (${localEstimate.elapsedSec}s)…`
      : 'Standby';

  const liveThresholdCrossed =
    cameraActive &&
    ((displayPulse !== null && displayPulse >= PULSE_STRESS_THRESHOLD_BPM) ||
      (displayBreathing !== null && displayBreathing >= BREATHING_STRESS_THRESHOLD_RPM));

  // Auto-play the next CloudFront affirmation when live SmartSpectra/optical readings cross the threshold
  useEffect(() => {
    const wasElevated = prevLiveElevatedRef.current;
    prevLiveElevatedRef.current = liveThresholdCrossed;
    if (!liveThresholdCrossed || wasElevated) return;
    const now = Date.now();
    if (now - lastAutoTriggerMsRef.current < AUTO_TRIGGER_COOLDOWN_MS) return;
    lastAutoTriggerMsRef.current = now;

    const next = pickNextAffirmationTrack();
    void updateSettings({ simulateElevatedStress: true, recommendedDropId: next.dropId });
    void playTrack(next, 'live_stress_auto_triggered');
  }, [liveThresholdCrossed, pickNextAffirmationTrack, playTrack, updateSettings]);

  const handleToggleSimulatedStress = async () => {
    unlockAudioContext();
    const nextSim = !(status?.simulateElevatedStress ?? false);
    if (nextSim) {
      const next = pickNextAffirmationTrack();
      await Promise.all([
        updateSettings({ simulateElevatedStress: true, recommendedDropId: next.dropId }),
        playTrack(next, 'simulated_stress_auto_played'),
      ]);
    } else {
      handleStopAudio();
      await updateSettings({ simulateElevatedStress: false });
    }
  };

  const handleRunFullSimulation = async () => {
    unlockAudioContext();
    const next = pickNextAffirmationTrack();
    setBusyAction('demo');
    setDemoTriggered(true);
    setSelectedTrack(next);
    setAudioError(null);

    if (audioRef.current) {
      const el = audioRef.current;
      el.muted = false;
      el.src = next.url;
      el.load();
      el.play()
        .then(() => setIsPlaying(true))
        .catch((err) => {
          if (err instanceof DOMException && err.name === 'AbortError') {
            return;
          }
          setIsPlaying(false);
          setAudioError(
            `Could not auto-play ${next.fileName}. Click Play / Next Affirmation to stream from CloudFront.`
          );
        });
    }

    try {
      const res = await fetch('/api/peace-check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          source: 'chrome-extension',
          dropId: next.dropId,
          hermitMode: true,
          simulateElevatedStress: true,
          timestamp: new Date().toISOString(),
        }),
      });
      if (!res.ok) throw new Error('Simulation trigger failed.');
      const data = (await res.json()) as PeaceCheckResponse;
      setStatus(data);
      setLastHandshakeJson(JSON.stringify(data, null, 2));
      setFetchError(null);
      await loadSnapshot();
    } catch (err) {
      setDemoTriggered(false);
      setFetchError(err instanceof Error ? err.message : 'Simulation trigger failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleResetSimulation = async () => {
    handleStopAudio();
    setDemoTriggered(false);
    await updateSettings({ simulateElevatedStress: false, hermitMode: false });
  };

  const handleSendTestHandshake = async () => {
    setBusyAction('handshake');
    try {
      const res = await fetch('/api/peace-check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          source: 'chrome-extension',
          dropId: selectedTrack.dropId ?? status?.recommendedDropId ?? 1,
          hermitMode: status?.hermitMode ?? false,
          timestamp: new Date().toISOString(),
        }),
      });
      if (!res.ok) throw new Error('Handshake request failed.');
      const data = (await res.json()) as PeaceCheckResponse;
      setStatus(data);
      setLastHandshakeJson(JSON.stringify(data, null, 2));
      setFetchError(null);
      await loadSnapshot();
    } catch (err) {
      setFetchError(err instanceof Error ? err.message : 'Handshake request failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleTestAlexaSync = async () => {
    setBusyAction('alexa');
    try {
      await logSyncEvent({
        channel: 'alexa-lambda',
        event: 'alexa_affirmation_served',
        dropId: selectedTrack.dropId ?? status?.recommendedDropId ?? 1,
        audioFile: selectedTrack.fileName,
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleCopy = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1800);
    } catch {
      // Clipboard may be unavailable inside restricted iframes.
    }
  };

  const isElevated = (status?.elevatedStress ?? false) || liveThresholdCrossed;
  const isHermit = status?.hermitMode ?? false;
  const isSimulating = status?.simulateElevatedStress ?? false;

  return (
    <div className="space-y-6">
      {/* Persistent shared HTML5 audio element unlocked inside user gesture */}
      <audio
        ref={audioRef}
        preload="none"
        onPlay={() => setIsPlaying(true)}
        onPause={() => setIsPlaying(false)}
        onEnded={() => setIsPlaying(false)}
        onError={() => {
          setIsPlaying(false);
          setAudioError(
            `Stream unavailable for ${selectedTrack.fileName}. Verify the CloudFront file allows browser playback.`
          );
        }}
        className="hidden"
      />

      {/* Header Control Bar */}
      <section className="rounded-xl border border-slate-200 bg-white p-5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div className="space-y-1 min-w-0">
          <div className="flex items-center gap-2">
            <Shield className="h-5 w-5 text-teal-700 shrink-0" />
            <h2 className="font-display text-lg font-semibold text-slate-900 truncate">
              Peace Check • SmartSpectra Shield
            </h2>
          </div>
          <p className="text-sm text-slate-600">
            Live SmartSpectra sensing, auto-playing CloudFront affirmations with scripture, Chrome extension Hermit Mode bridge, and Alexa sync.
          </p>
          <p className="text-xs text-slate-500 flex flex-wrap items-center gap-x-2 gap-y-1 pt-0.5">
            <span>
              PRESAGE_API_KEY:{' '}
              <strong
                className={
                  status?.presageApiKeyConfigured
                    ? 'text-teal-700 font-semibold'
                    : 'text-amber-700 font-semibold'
                }
              >
                {status === null
                  ? 'Checking…'
                  : status.presageApiKeyConfigured
                  ? 'Configured (server-side)'
                  : 'Not set — Simulation ready'}
              </strong>
            </span>
            <span aria-hidden="true">·</span>
            <span>
              Audio:{' '}
              <span className={audioUnlocked ? 'text-teal-700 font-medium' : 'text-slate-700 font-medium'}>
                {audioUnlocked ? 'Unlocked for auto-play' : 'Ready (unlocks on Start)'}
              </span>
            </span>
            <span aria-hidden="true">·</span>
            <span>
              Stress State:{' '}
              <span
                className={
                  isElevated ? 'font-semibold text-amber-700' : 'font-medium text-teal-700'
                }
              >
                {isElevated ? 'Elevated (blur active tabs)' : 'Calm baseline'}
              </span>
            </span>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            disabled={busyAction === 'settings'}
            onClick={() => void handleToggleSimulatedStress()}
            className={`rounded-lg border px-3.5 py-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60 ${
              isSimulating
                ? 'border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100'
                : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
            }`}
          >
            {isSimulating ? 'Elevated Stress: Simulated ON' : 'Simulate Elevated Stress'}
          </button>

          <button
            type="button"
            disabled={busyAction === 'settings'}
            onClick={() => {
              unlockAudioContext();
              const nextHermit = !isHermit;
              if (nextHermit) {
                const next = pickNextAffirmationTrack();
                void updateSettings({ hermitMode: true, recommendedDropId: next.dropId });
                void playTrack(next, 'hermit_mode_started');
              } else {
                handleStopAudio();
                void updateSettings({ hermitMode: false });
              }
            }}
            className="inline-flex items-center gap-1.5 rounded-lg bg-teal-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-teal-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
          >
            <EyeOff className="h-3.5 w-3.5" />
            {isHermit ? 'Exit Hermit Mode' : 'Test Hermit Mode'}
          </button>
        </div>
      </section>

      {/* One-Click Demo Simulation Trigger */}
      <section className="rounded-xl border border-teal-200 bg-teal-50/50 px-5 py-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div className="space-y-0.5 min-w-0">
          <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
            <Zap className="h-4 w-4 text-teal-700 shrink-0" />
            One-Click Stress Simulation
          </h3>
          <p className="text-xs text-slate-600">
            Instantly flips <span className="font-mono">elevatedStress: true</span> for Chrome extension Hermit Mode blur, cycles to the next CloudFront affirmation (`01`–`09`), displays its text &amp; Bible verse, and opens the reset screen.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {(isSimulating || isHermit) && (
            <button
              type="button"
              disabled={busyAction === 'settings' || busyAction === 'demo'}
              onClick={() => void handleResetSimulation()}
              className="rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
            >
              Reset Simulation
            </button>
          )}
          <a
            href="/src/assets/demo/peace-check-full-demo-with-voiceover.mp4"
            download="peace-check-full-demo-with-voiceover.mp4"
            className="inline-flex items-center gap-1.5 rounded-lg border border-teal-300 bg-white px-3.5 py-2 text-xs font-medium text-teal-800 hover:bg-teal-50 transition-colors whitespace-nowrap shrink-0"
          >
            <Download className="h-3.5 w-3.5" />
            Download Full Demo (.mp4)
          </a>
          <button
            type="button"
            onClick={() => setVoiceoverOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-teal-300 bg-teal-50 px-3.5 py-2 text-xs font-semibold text-teal-900 hover:bg-teal-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Mic className="h-3.5 w-3.5" />
            Add Voiceover
          </button>
          <button
            type="button"
            disabled={busyAction === 'demo'}
            onClick={() => void handleRunFullSimulation()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-teal-700 px-4 py-2 text-xs font-semibold text-white hover:bg-teal-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
          >
            <Zap className="h-3.5 w-3.5" />
            {busyAction === 'demo' ? 'Triggering…' : 'Trigger Demo Simulation'}
          </button>
        </div>
      </section>

      {fetchError && (
        <div
          role="alert"
          className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 flex items-center justify-between gap-4"
        >
          <span>{fetchError}</span>
          <button
            type="button"
            onClick={() => void loadSnapshot()}
            className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-white px-2.5 py-1 text-xs font-medium text-amber-900 hover:bg-amber-100 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Retry
          </button>
        </div>
      )}

      {/* 4-Column Live Vitals & Status Strip */}
      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-1.5">
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>Pulse</span>
            <Activity className="h-4 w-4 text-teal-700" />
          </div>
          <p className="font-mono text-2xl font-semibold text-slate-900 tabular-nums">
            {displayPulse !== null ? Math.round(displayPulse) : '--'}{' '}
            <span className="text-xs font-sans font-normal text-slate-500">BPM</span>
          </p>
          <p className="text-xs text-slate-500">
            {pulseSource} · Trigger ≥ {PULSE_STRESS_THRESHOLD_BPM} BPM
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-1.5">
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>Breathing Rate</span>
            <Wind className="h-4 w-4 text-teal-700" />
          </div>
          <p className="font-mono text-2xl font-semibold text-slate-900 tabular-nums">
            {displayBreathing !== null ? Math.round(displayBreathing) : '--'}{' '}
            <span className="text-xs font-sans font-normal text-slate-500">RPM</span>
          </p>
          <p className="text-xs text-slate-500">
            {breathingSource} · Trigger ≥ {BREATHING_STRESS_THRESHOLD_RPM} RPM
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-1.5">
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>Chrome Extension Link</span>
            <Chrome className="h-4 w-4 text-teal-700" />
          </div>
          <p
            className={`text-lg font-semibold ${
              status?.extensionConnected ? 'text-teal-700' : 'text-slate-800'
            }`}
          >
            {status?.extensionConnected ? 'Connected' : 'Waiting for ping'}
          </p>
          <p className="text-xs text-slate-500 tabular-nums">
            {status?.totalExtensionPings ?? 0} pings · Last:{' '}
            {formatClockTime(status?.lastExtensionPingAt ?? null)}
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-1.5">
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>Hermit Mode</span>
            <EyeOff className="h-4 w-4 text-teal-700" />
          </div>
          <p
            className={`text-lg font-semibold ${
              isHermit ? 'text-amber-700' : 'text-slate-800'
            }`}
          >
            {isHermit ? 'Active' : 'Standby'}
          </p>
          <p className="text-xs text-slate-500">
            Drop #{String(selectedTrack.dropId ?? status?.recommendedDropId ?? 1).padStart(2, '0')} active
          </p>
        </div>
      </section>

      {/* Main Screen Live Camera Sensing + Active Affirmation & Bible Verse Showcase */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        {/* Live SmartSpectra Camera Feed & Opt-In Consent */}
        <section className="lg:col-span-5 rounded-xl border border-slate-200 bg-white p-5 flex flex-col justify-between gap-4">
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-display text-base font-semibold text-slate-900 flex items-center gap-2">
                <Camera className="h-4 w-4 text-teal-700 shrink-0" />
                Live SmartSpectra Camera
              </h3>
              <span className="font-mono text-xs text-slate-500">
                {cameraActive
                  ? sdkSnapshot?.processingStatusName ?? 'Running'
                  : 'Standby'}
              </span>
            </div>

            <div className="relative aspect-4/3 w-full overflow-hidden rounded-lg border border-slate-200 bg-slate-900 flex items-center justify-center">
              <video
                ref={videoRef}
                muted
                playsInline
                className={`h-full w-full object-cover ${cameraActive ? 'block' : 'hidden'}`}
              />
              <canvas ref={opticalCanvasRef} className="hidden" />

              {cameraActive ? (
                <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                  <div className="h-20 w-28 -translate-y-5 rounded-md border border-teal-400/80 bg-teal-400/10" />
                </div>
              ) : (
                <div className="px-6 text-center space-y-2">
                  <CameraOff className="h-7 w-7 text-slate-400 mx-auto" />
                  <p className="text-xs text-slate-300 leading-relaxed">
                    Camera stays off until you check consent below and click{' '}
                    <span className="font-semibold text-white">
                      Start Peace Check / Camera Consent
                    </span>
                    .
                  </p>
                </div>
              )}
            </div>

            {cameraActive && sdkSnapshot?.vulkanAvailable === false && (
              <p className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-1.5">
                Server lacks Vulkan GPU drivers for SmartSpectra pulse; showing live browser optical pulse/breathing fallback while SmartSpectra runs CPU breathing analysis.
              </p>
            )}

            {cameraError && (
              <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                {cameraError}
              </p>
            )}
          </div>

          <div className="space-y-3">
            <label className="flex items-start gap-2.5 text-xs text-slate-700 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={consentChecked}
                onChange={(e) => {
                  const next = e.target.checked;
                  setConsentChecked(next);
                  if (!next && cameraActive) stopCamera();
                  if (next) setCameraError(null);
                }}
                className="mt-0.5 h-4 w-4 accent-teal-700 shrink-0 cursor-pointer"
              />
              <span>
                I consent to temporary in-memory webcam processing for wellness monitoring. No video, images, or biometric data are saved.
              </span>
            </label>

            {cameraActive ? (
              <button
                type="button"
                onClick={stopCamera}
                className="w-full inline-flex items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm font-medium text-slate-800 hover:bg-slate-50 transition-colors cursor-pointer"
              >
                <CameraOff className="h-4 w-4" />
                Stop Camera Session
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void handleStartPeaceCheck()}
                className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-teal-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-teal-800 transition-colors cursor-pointer"
              >
                <Camera className="h-4 w-4" />
                Start Peace Check / Camera Consent
              </button>
            )}
          </div>
        </section>

        {/* Active Affirmation Text, Bible Verse & Auto-Play Backup */}
        <section className="lg:col-span-7 rounded-xl border border-slate-200 bg-white p-5 flex flex-col justify-between gap-5">
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="font-display text-base font-semibold text-slate-900 flex items-center gap-2">
                  <Volume2 className="h-4 w-4 text-teal-700 shrink-0" />
                  Current Affirmation &amp; Scripture
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Auto-plays the next CloudFront track (<span className="font-mono">affirmation_01.mp3</span>–<span className="font-mono">affirmation_09.mp3</span>) when stress rises or during simulation.
                </p>
              </div>
              <span className="font-mono text-xs text-slate-500 shrink-0">
                {selectedTrack.fileName}
              </span>
            </div>

            <div className="rounded-xl border border-slate-200 bg-slate-50 p-5 space-y-3">
              <p className="text-xs font-medium text-teal-800">
                {selectedTrack.label}
                {isPlaying ? ' · Playing now' : ''}
              </p>
              <p className="font-display text-lg font-medium leading-relaxed text-slate-900">
                {selectedTrack.affirmationText ??
                  'Pause, breathe in slowly, and let this moment soften.'}
              </p>
              {selectedTrack.scripture && (
                <p className="text-sm italic text-slate-600 leading-relaxed border-t border-slate-200 pt-3">
                  {selectedTrack.scripture}
                </p>
              )}
            </div>

            {audioError && (
              <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                {audioError}
              </p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={() => void handlePlayNextAffirmation()}
              className="inline-flex items-center gap-2 rounded-lg bg-teal-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-teal-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <SkipForward className="h-4 w-4" />
              Play / Next Affirmation
            </button>

            <button
              type="button"
              onClick={() => {
                unlockAudioContext();
                void playTrack(selectedTrack, 'affirmation_replayed');
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Play className="h-4 w-4" />
              Replay Current
            </button>

            {isPlaying && (
              <button
                type="button"
                onClick={handleStopAudio}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Square className="h-3.5 w-3.5" />
                Stop
              </button>
            )}
          </div>
        </section>
      </div>

      {/* CloudFront Track Library & Chrome Extension Handshake */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <section className="lg:col-span-6 rounded-xl border border-slate-200 bg-white p-5 space-y-4">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h3 className="font-display text-base font-semibold text-slate-900 flex items-center gap-2">
                <Volume2 className="h-4 w-4 text-teal-700 shrink-0" />
                CloudFront Audio Library (11 Tracks)
              </h3>
              <p className="text-xs text-slate-500 mt-0.5 break-all">
                {CLOUDFRONT_AUDIO_BASE_URL}
              </p>
            </div>
            <button
              type="button"
              onClick={() => void handleCopy('cf-base', CLOUDFRONT_AUDIO_BASE_URL)}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
            >
              {copiedId === 'cf-base' ? (
                <>
                  <Check className="h-3.5 w-3.5 text-teal-700" />
                  Copied
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" />
                  Copy URL
                </>
              )}
            </button>
          </div>

          <div className="max-h-72 overflow-y-auto divide-y divide-slate-100 border border-slate-200 rounded-lg">
            {CLOUDFRONT_AUDIO_TRACKS.map((track) => {
              const active = track.id === selectedTrack.id;
              return (
                <button
                  key={track.id}
                  type="button"
                  onClick={() => {
                    unlockAudioContext();
                    void playTrack(track, 'affirmation_played');
                  }}
                  className={`w-full flex items-center justify-between gap-3 px-3.5 py-2.5 text-left transition-colors cursor-pointer ${
                    active ? 'bg-teal-50/80' : 'hover:bg-slate-50'
                  }`}
                >
                  <div className="min-w-0">
                    <p
                      className={`text-sm font-medium truncate ${
                        active ? 'text-teal-900' : 'text-slate-900'
                      }`}
                    >
                      {track.label}
                    </p>
                    <p className="font-mono text-xs text-slate-500 truncate">
                      {track.fileName}
                    </p>
                  </div>
                  <Play
                    className={`h-3.5 w-3.5 shrink-0 ${
                      active ? 'text-teal-700' : 'text-slate-400'
                    }`}
                  />
                </button>
              );
            })}
          </div>
        </section>

        {/* Chrome Extension Handshake Panel */}
        <section className="lg:col-span-6 rounded-xl border border-slate-200 bg-white p-5 space-y-4">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h3 className="font-display text-base font-semibold text-slate-900 flex items-center gap-2">
                <Chrome className="h-4 w-4 text-teal-700 shrink-0" />
                Chrome Extension Handshake
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                CORS-enabled JSON bridge for Manifest V3 popups (`OPTIONS`, `GET`, `POST`).
              </p>
            </div>
            <button
              type="button"
              disabled={busyAction === 'handshake'}
              onClick={() => void handleSendTestHandshake()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-teal-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-teal-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
            >
              <Send className="h-3.5 w-3.5" />
              Send Test Handshake
            </button>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
              <div className="min-w-0">
                <p className="text-[11px] font-medium text-slate-500">Local Extension URL</p>
                <p className="font-mono text-xs text-slate-800 truncate">{localEndpoint}</p>
              </div>
              <button
                type="button"
                onClick={() => void handleCopy('local-ep', localEndpoint)}
                className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
              >
                {copiedId === 'local-ep' ? (
                  <Check className="h-3 w-3 text-teal-700" />
                ) : (
                  <Copy className="h-3 w-3" />
                )}
                {copiedId === 'local-ep' ? 'Copied' : 'Copy'}
              </button>
            </div>

            {previewEndpoint !== localEndpoint && (
              <div className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
                <div className="min-w-0">
                  <p className="text-[11px] font-medium text-slate-500">Preview Origin URL</p>
                  <p className="font-mono text-xs text-slate-800 truncate">{previewEndpoint}</p>
                </div>
                <button
                  type="button"
                  onClick={() => void handleCopy('preview-ep', previewEndpoint)}
                  className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {copiedId === 'preview-ep' ? (
                    <Check className="h-3 w-3 text-teal-700" />
                  ) : (
                    <Copy className="h-3 w-3" />
                  )}
                  {copiedId === 'preview-ep' ? 'Copied' : 'Copy'}
                </button>
              </div>
            )}
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-slate-700">Live JSON Response</span>
              <span className="text-xs text-slate-500 tabular-nums">
                {status ? formatClockTime(status.checkedAt) : '—'}
              </span>
            </div>
            <pre className="rounded-lg border border-slate-200 bg-slate-50 p-3 font-mono text-[11px] leading-relaxed text-slate-800 overflow-x-auto max-h-40">
              {lastHandshakeJson ??
                (status
                  ? JSON.stringify(
                      {
                        ok: status.ok,
                        elevatedStress: isElevated,
                        recommendedDropId: selectedTrack.dropId ?? status.recommendedDropId,
                        audioUrl: selectedTrack.url,
                        hermitMode: status.hermitMode,
                        source: status.source,
                      },
                      null,
                      2
                    )
                  : 'Waiting for /api/peace-check response...')}
            </pre>
          </div>

          <div className="flex items-center justify-between gap-3 pt-1">
            <p className="text-xs text-slate-500">
              Helper for <span className="font-mono">chrome-extension/popup.js</span>.
            </p>
            <button
              type="button"
              onClick={() => void handleCopy('popup-js', popupSnippet)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
            >
              {copiedId === 'popup-js' ? (
                <>
                  <Check className="h-3.5 w-3.5 text-teal-700" />
                  Snippet Copied
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" />
                  Copy popup.js Snippet
                </>
              )}
            </button>
          </div>
        </section>
      </div>

      {/* Alexa Sync Session Feed */}
      <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h3 className="font-display text-base font-semibold text-slate-900 flex items-center gap-2">
              <Radio className="h-4 w-4 text-teal-700 shrink-0" />
              Alexa Skill Sync Feed
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Logs dashboard, Chrome extension, and Tiffany&apos;s Voice AWS Lambda events without modifying your published skill.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void handleCopy('alexa-ep', alexaSyncEndpoint)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
            >
              {copiedId === 'alexa-ep' ? (
                <>
                  <Check className="h-3.5 w-3.5 text-teal-700" />
                  URL Copied
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" />
                  Copy /api/alexa-sync
                </>
              )}
            </button>
            <button
              type="button"
              disabled={busyAction === 'alexa'}
              onClick={() => void handleTestAlexaSync()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-teal-200 bg-teal-50 px-3 py-1.5 text-xs font-medium text-teal-800 hover:bg-teal-100 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
            >
              <Send className="h-3.5 w-3.5" />
              Sync Test Alexa Event
            </button>
          </div>
        </div>

        {syncData?.history && syncData.history.length > 0 ? (
          <ul className="divide-y divide-slate-100 border-t border-slate-100">
            {syncData.history.map((entry) => (
              <li
                key={entry.id}
                className="py-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 text-sm"
              >
                <div className="min-w-0">
                  <p className="font-medium text-slate-900">
                    {entry.event.replace(/_/g, ' ')}
                  </p>
                  <p className="text-xs text-slate-500 flex flex-wrap items-center gap-x-2 gap-y-0.5 mt-0.5">
                    <span>{CHANNEL_LABEL[entry.channel]}</span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono">{entry.audioFile}</span>
                    {entry.elevatedStress && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="text-amber-700 font-medium">Elevated</span>
                      </>
                    )}
                    {entry.hermitMode && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="text-teal-700 font-medium">Hermit Mode</span>
                      </>
                    )}
                  </p>
                </div>
                <span className="font-mono text-xs text-slate-500 tabular-nums shrink-0">
                  {formatClockTime(entry.timestamp)}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <div className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-6 text-center text-sm text-slate-500">
            No sync events yet. Start camera sensing, trigger a simulation, or play a CloudFront drop above.
          </div>
        )}
      </section>

      {/* Hermit Mode Full-Screen Calm Reset Overlay */}
      {isHermit && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Hermit Mode screen reset"
          className="fixed inset-0 z-50 flex items-center justify-center p-6 backdrop-blur-md bg-slate-900/55"
        >
          <div className="w-full max-w-lg rounded-2xl border border-slate-200 bg-white p-8 text-center space-y-5">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-teal-50 text-teal-700">
              <EyeOff className="h-6 w-6" />
            </div>

            <div className="space-y-2">
              <h2 className="font-display text-2xl font-semibold text-slate-900">
                Hermit Mode Active
              </h2>
              <p className="text-sm font-medium text-slate-800 leading-relaxed">
                {selectedTrack.affirmationText}
              </p>
              {selectedTrack.scripture && (
                <p className="text-xs italic text-slate-600 leading-relaxed">
                  {selectedTrack.scripture}
                </p>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
              <button
                type="button"
                onClick={() => void handlePlayNextAffirmation()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-teal-700 px-4 py-2.5 text-sm font-medium text-white hover:bg-teal-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <SkipForward className="h-4 w-4" />
                Play / Next Affirmation
              </button>

              <button
                type="button"
                onClick={() => {
                  handleStopAudio();
                  const resetPatch = demoTriggered
                    ? { hermitMode: false, simulateElevatedStress: false }
                    : { hermitMode: false };
                  setDemoTriggered(false);
                  void updateSettings(resetPatch);
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <X className="h-4 w-4" />
                {demoTriggered ? 'Reset & Exit Simulation' : 'Exit Hermit Mode'}
              </button>
            </div>

            <p className="text-xs text-slate-500">
              Press <kbd className="rounded border border-slate-300 px-1.5 py-0.5 font-mono text-[11px]">Esc</kbd> anytime to return to your workspace.
            </p>
          </div>
        </div>
      )}

      <DemoVoiceoverModal open={voiceoverOpen} onClose={() => setVoiceoverOpen(false)} />
    </div>
  );
};
