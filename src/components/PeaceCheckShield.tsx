import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Check,
  Chrome,
  Copy,
  EyeOff,
  Play,
  Radio,
  RefreshCw,
  Send,
  Shield,
  Volume2,
  Wind,
  X,
  Zap,
} from 'lucide-react';
import { CLOUDFRONT_AUDIO_BASE_URL, CLOUDFRONT_AUDIO_TRACKS } from '../data/defaults';
import { AlexaSyncSnapshot, CloudFrontAudioTrack, PeaceCheckResponse } from '../types';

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
    CLOUDFRONT_AUDIO_TRACKS.find((t) => t.dropId === 1) ?? CLOUDFRONT_AUDIO_TRACKS[0]
  );
  const [audioError, setAudioError] = useState<string | null>(null);
  const [lastHandshakeJson, setLastHandshakeJson] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [demoTriggered, setDemoTriggered] = useState<boolean>(false);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const hermitOverlayRef = useRef<HTMLDivElement | null>(null);

  const origin =
    typeof window !== 'undefined' && window.location.origin
      ? window.location.origin
      : 'http://localhost:3000';
  const localEndpoint = 'http://localhost:3000/api/peace-check';
  const previewEndpoint = `${origin}/api/peace-check`;
  const alexaSyncEndpoint = `${origin}/api/alexa-sync`;

  const popupSnippet = useMemo(() => buildPopupSnippet('http://localhost:3000'), []);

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

  const handleSelectAndPlayTrack = async (track: CloudFrontAudioTrack, autoPlay = true) => {
    setSelectedTrack(track);
    setAudioError(null);

    if (track.dropId !== null && track.dropId !== status?.recommendedDropId) {
      void updateSettings({ recommendedDropId: track.dropId });
    }

    if (autoPlay && audioRef.current) {
      audioRef.current.src = track.url;
      audioRef.current.load();
      try {
        await audioRef.current.play();
      } catch {
        setAudioError(
          `Could not auto-play ${track.fileName}. Press play in the audio bar below to stream from CloudFront.`
        );
      }
    }

    await logSyncEvent({
      channel: 'dashboard',
      event: 'affirmation_played',
      dropId: track.dropId,
      audioFile: track.fileName,
    });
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

  const recommendedTrack =
    CLOUDFRONT_AUDIO_TRACKS.find((t) => t.dropId === (status?.recommendedDropId ?? 1)) ??
    selectedTrack;

  const handleRunFullSimulation = async () => {
    const track = recommendedTrack;
    const dropId = track.dropId ?? status?.recommendedDropId ?? 1;
    setBusyAction('demo');
    setDemoTriggered(true);
    setSelectedTrack(track);
    setAudioError(null);

    // Start CloudFront playback immediately inside the click gesture
    if (audioRef.current) {
      audioRef.current.src = track.url;
      audioRef.current.load();
      audioRef.current.play().catch(() => {
        setAudioError(
          `Could not auto-play ${track.fileName}. Press play in the audio bar below to stream from CloudFront.`
        );
      });
    }

    try {
      const res = await fetch('/api/peace-check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          source: 'chrome-extension',
          dropId,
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
    audioRef.current?.pause();
    setDemoTriggered(false);
    await updateSettings({ simulateElevatedStress: false, hermitMode: false });
  };

  const isElevated = status?.elevatedStress ?? false;
  const isHermit = status?.hermitMode ?? false;
  const isSimulating = status?.simulateElevatedStress ?? false;

  return (
    <div className="space-y-6">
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
            Bridge connecting local SmartSpectra cues, the Manifest V3 Chrome extension,
            CloudFront audio drops, and your live Tiffany&apos;s Voice Alexa skill.
          </p>
          <p className="text-xs text-slate-500 flex flex-wrap items-center gap-x-2 gap-y-1 pt-0.5">
            <span>
              PRESAGE_API_KEY:{' '}
              <strong
                className={
                  status?.presageApiKeyConfigured ? 'text-teal-700 font-semibold' : 'text-amber-700 font-semibold'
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
              Source:{' '}
              <span className="font-medium text-slate-700 capitalize">
                {status?.source ?? 'baseline'}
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
            onClick={() => {
              const nextSim = !isSimulating;
              void updateSettings({ simulateElevatedStress: nextSim });
              if (nextSim) {
                void handleSelectAndPlayTrack(recommendedTrack, true);
              } else {
                audioRef.current?.pause();
              }
            }}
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
              const nextHermit = !isHermit;
              void updateSettings({ hermitMode: nextHermit });
              if (nextHermit) {
                void handleSelectAndPlayTrack(recommendedTrack, true);
              } else {
                audioRef.current?.pause();
              }
            }}
            className="inline-flex items-center gap-1.5 rounded-lg bg-teal-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-teal-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
          >
            <EyeOff className="h-3.5 w-3.5" />
            {isHermit ? 'Exit Hermit Mode' : 'Test Hermit Mode'}
          </button>
        </div>
      </section>

      {/* Dedicated One-Click Simulation Trigger */}
      <section className="rounded-xl border border-teal-200 bg-teal-50/50 px-5 py-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div className="space-y-0.5 min-w-0">
          <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
            <Zap className="h-4 w-4 text-teal-700 shrink-0" />
            One-Click Stress Simulation
          </h3>
          <p className="text-xs text-slate-600">
            Instantly flips <span className="font-mono">elevatedStress: true</span> for the Chrome extension Hermit Mode blur, starts{' '}
            <span className="font-medium text-slate-800">{recommendedTrack.label}</span> from CloudFront, and opens the reset screen—no camera needed.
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

      {/* 4-Column Status & Vitals Strip */}
      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-1.5">
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>Pulse</span>
            <Activity className="h-4 w-4 text-teal-700" />
          </div>
          <p className="font-mono text-2xl font-semibold text-slate-900 tabular-nums">
            {status?.pulseRate !== null && status?.pulseRate !== undefined
              ? Math.round(status.pulseRate)
              : '--'}{' '}
            <span className="text-xs font-sans font-normal text-slate-500">BPM</span>
          </p>
          <p className="text-xs text-slate-500">
            {status?.pulseRate != null
              ? 'Live from SmartSpectra session'
              : isSimulating
              ? 'Simulation cue active'
              : 'Start monitor for live feed'}
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-1.5">
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>Breathing Rate</span>
            <Wind className="h-4 w-4 text-teal-700" />
          </div>
          <p className="font-mono text-2xl font-semibold text-slate-900 tabular-nums">
            {status?.breathingRate !== null && status?.breathingRate !== undefined
              ? Math.round(status.breathingRate)
              : '--'}{' '}
            <span className="text-xs font-sans font-normal text-slate-500">RPM</span>
          </p>
          <p className="text-xs text-slate-500">
            {status?.breathingRate != null
              ? 'Live from SmartSpectra session'
              : 'Standby — no active session'}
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
            Drop #{String(status?.recommendedDropId ?? 1).padStart(2, '0')} recommended
          </p>
        </div>
      </section>

      {/* Main Two-Column Grid: CloudFront Player & Chrome Extension Bridge */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* CloudFront Affirmation Audio Player */}
        <section className="lg:col-span-6 rounded-xl border border-slate-200 bg-white p-5 space-y-4">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h3 className="font-display text-base font-semibold text-slate-900 flex items-center gap-2">
                <Volume2 className="h-4 w-4 text-teal-700 shrink-0" />
                CloudFront Affirmation Player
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

          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3.5 space-y-2.5">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-sm font-semibold text-slate-900 truncate">
                  {selectedTrack.label}
                </p>
                <p className="font-mono text-xs text-slate-500 truncate">
                  {selectedTrack.fileName}
                </p>
              </div>
              <span className="text-xs font-medium text-slate-500 capitalize shrink-0">
                {selectedTrack.category}
              </span>
            </div>

            <audio
              ref={audioRef}
              controls
              preload="none"
              src={selectedTrack.url}
              onError={() =>
                setAudioError(
                  `Stream unavailable for ${selectedTrack.fileName}. Verify the file exists on CloudFront and allows browser playback.`
                )
              }
              className="w-full h-9"
            />

            {audioError && (
              <p className="text-xs text-amber-800">{audioError}</p>
            )}
          </div>

          <div className="max-h-72 overflow-y-auto divide-y divide-slate-100 border border-slate-200 rounded-lg">
            {CLOUDFRONT_AUDIO_TRACKS.map((track) => {
              const active = track.id === selectedTrack.id;
              return (
                <button
                  key={track.id}
                  type="button"
                  onClick={() => void handleSelectAndPlayTrack(track, true)}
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
                {copiedId === 'local-ep' ? <Check className="h-3 w-3 text-teal-700" /> : <Copy className="h-3 w-3" />}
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
                  {copiedId === 'preview-ep' ? <Check className="h-3 w-3 text-teal-700" /> : <Copy className="h-3 w-3" />}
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
            <pre className="rounded-lg border border-slate-200 bg-slate-50 p-3 font-mono text-[11px] leading-relaxed text-slate-800 overflow-x-auto max-h-44">
              {lastHandshakeJson ??
                (status
                  ? JSON.stringify(
                      {
                        ok: status.ok,
                        elevatedStress: status.elevatedStress,
                        recommendedDropId: status.recommendedDropId,
                        audioUrl: status.audioUrl,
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
              Drop this helper into your extension&apos;s <span className="font-mono">popup.js</span> to align with CloudFront.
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
            No sync events yet. Send a test handshake, play a CloudFront drop, or log a test Alexa event above.
          </div>
        )}
      </section>

      {/* Hermit Mode Full-Screen Calm Reset Overlay */}
      {isHermit && (
        <div
          ref={hermitOverlayRef}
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
              <p className="text-sm text-slate-600 leading-relaxed">
                Pause here for one slow breath in and a gentle exhale out. Your active tab
                is softened while you reset with{' '}
                <span className="font-medium text-slate-900">{recommendedTrack.label}</span>.
              </p>
            </div>

            <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
              <button
                type="button"
                onClick={() => void handleSelectAndPlayTrack(recommendedTrack, true)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-teal-700 px-4 py-2.5 text-sm font-medium text-white hover:bg-teal-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Play className="h-4 w-4" />
                Play {recommendedTrack.label}
              </button>

              <button
                type="button"
                onClick={() => {
                  audioRef.current?.pause();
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
    </div>
  );
};
