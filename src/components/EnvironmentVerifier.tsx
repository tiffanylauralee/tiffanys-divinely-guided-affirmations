import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  Check,
  CheckCircle2,
  Copy,
  Cpu,
  ExternalLink,
  Laptop,
  Play,
  RefreshCw,
  Terminal,
  XCircle,
} from 'lucide-react';
import { CHROMEBOOK_DIAGNOSTIC_COMMANDS } from '../data/defaults';
import { EnvironmentCheckState, SmartSpectraVerificationResult } from '../types';

interface EnvironmentVerifierProps {
  envState: EnvironmentCheckState;
  onUpdateEnvState: (next: EnvironmentCheckState) => void;
}

interface BrowserProbeResult {
  platformHint: string;
  archHint: string;
  cores: number;
  wasmSupported: boolean;
  videoInputCount: number;
  audioInputCount: number;
  probedAt: string;
}

interface ServerProbeResult {
  platform: string;
  osRelease: string;
  isCloudContainer?: boolean;
  nodeVersion: string;
  nodeMajorSupported: boolean;
  cpuArch: string;
  archSupported: boolean;
  videoDevices: string[];
  cameraHint?: string | null;
  smartSpectraSdkInstalled: boolean;
  smartSpectraSdkVersion?: string | null;
  nativeRuntimeLoaded?: boolean;
  nativeLoadError?: string | null;
  nativeCameras?: { id: string; name: string | null; facing: string; lensType: string }[];
  vulkanAvailable?: boolean;
  vulkanHint?: string | null;
  presageApiKeyConfigured: boolean;
  envFileExists?: boolean;
  presageApiKeyIssue?: string | null;
  checkedAt: string;
}

function parseSemverMajor(versionText: string): number | null {
  const match = versionText.trim().match(/v?(\d+)(?:\.\d+)?/);
  return match ? Number(match[1]) : null;
}

export const EnvironmentVerifier: React.FC<EnvironmentVerifierProps> = ({
  envState,
  onUpdateEnvState,
}) => {
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [browserProbe, setBrowserProbe] = useState<BrowserProbeResult | null>(null);
  const [serverProbe, setServerProbe] = useState<ServerProbeResult | null>(null);
  const [isProbing, setIsProbing] = useState(false);

  const [sdkVerifyResult, setSdkVerifyResult] = useState<SmartSpectraVerificationResult | null>(null);
  const [isVerifyingSdk, setIsVerifyingSdk] = useState(false);
  const [sdkVerifyError, setSdkVerifyError] = useState<string | null>(null);

  const envStateRef = useRef(envState);
  envStateRef.current = envState;

  const handleCopy = async (id: string, text: string) => {
    await navigator.clipboard.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 1800);
  };

  const syncServerProbeToEnv = useCallback(
    (probe: ServerProbeResult, videoInputCount?: number) => {
      const current = envStateRef.current;
      const validArch =
        probe.cpuArch === 'x86_64' || probe.cpuArch === 'aarch64' || probe.cpuArch === 'armv7l'
          ? probe.cpuArch
          : current.cpuArch;

      const nextCameraFound =
        probe.videoDevices.length > 0
          ? true
          : videoInputCount && videoInputCount > 0 && current.cameraDeviceFound === null
          ? true
          : current.cameraDeviceFound;

      const nextKeyConfigured = probe.presageApiKeyConfigured;
      const nextNodeVersion = current.nodeVersion || probe.nodeVersion;
      const nextArch = current.cpuArch === 'unknown' ? validArch : current.cpuArch;

      if (
        nextCameraFound !== current.cameraDeviceFound ||
        nextKeyConfigured !== current.presageApiKeyConfigured ||
        nextNodeVersion !== current.nodeVersion ||
        nextArch !== current.cpuArch
      ) {
        onUpdateEnvState({
          ...current,
          cpuArch: nextArch,
          nodeVersion: nextNodeVersion,
          cameraDeviceFound: nextCameraFound,
          presageApiKeyConfigured: nextKeyConfigured,
          lastCheckedAt: new Date().toISOString(),
        });
      }
    },
    [onUpdateEnvState]
  );

  const fetchServerProbe = useCallback(async (): Promise<ServerProbeResult | null> => {
    try {
      const res = await fetch('/api/environment');
      if (!res.ok) return null;
      const data = (await res.json()) as ServerProbeResult;
      setServerProbe(data);
      return data;
    } catch {
      return null;
    }
  }, []);

  const collectBrowserProbe = useCallback(async (): Promise<BrowserProbeResult> => {
    let platformHint = navigator.platform || 'Unknown';
    let archHint = 'Unavailable from browser';

    const navWithUAData = navigator as Navigator & {
      userAgentData?: {
        platform?: string;
        getHighEntropyValues?: (hints: string[]) => Promise<{
          architecture?: string;
          bitness?: string;
          platform?: string;
        }>;
      };
    };

    if (navWithUAData.userAgentData?.getHighEntropyValues) {
      try {
        const entropy = await navWithUAData.userAgentData.getHighEntropyValues([
          'architecture',
          'bitness',
          'platform',
        ]);
        if (entropy.platform) platformHint = entropy.platform;
        if (entropy.architecture) {
          archHint = `${entropy.architecture}${entropy.bitness ? ` (${entropy.bitness}-bit)` : ''}`;
        }
      } catch {
        // Ignore high-entropy denial
      }
    }

    let videoInputCount = 0;
    let audioInputCount = 0;
    if (navigator.mediaDevices?.enumerateDevices) {
      try {
        const devices = await navigator.mediaDevices.enumerateDevices();
        videoInputCount = devices.filter((d) => d.kind === 'videoinput').length;
        audioInputCount = devices.filter((d) => d.kind === 'audioinput').length;
      } catch {
        // Ignore enumeration error
      }
    }

    const result: BrowserProbeResult = {
      platformHint,
      archHint,
      cores: navigator.hardwareConcurrency || 0,
      wasmSupported: typeof WebAssembly === 'object',
      videoInputCount,
      audioInputCount,
      probedAt: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    };
    setBrowserProbe(result);
    return result;
  }, []);

  const runBrowserProbe = useCallback(async () => {
    setIsProbing(true);
    try {
      const [bProbe, sProbe] = await Promise.all([collectBrowserProbe(), fetchServerProbe()]);
      if (sProbe) {
        syncServerProbeToEnv(sProbe, bProbe.videoInputCount);
      } else if (bProbe.videoInputCount > 0 && envStateRef.current.cameraDeviceFound === null) {
        onUpdateEnvState({
          ...envStateRef.current,
          cameraDeviceFound: true,
          lastCheckedAt: new Date().toISOString(),
        });
      }
    } finally {
      setIsProbing(false);
    }
  }, [collectBrowserProbe, fetchServerProbe, onUpdateEnvState, syncServerProbeToEnv]);

  useEffect(() => {
    let active = true;
    void (async () => {
      const [bProbe, sProbe] = await Promise.all([collectBrowserProbe(), fetchServerProbe()]);
      if (!active) return;
      if (sProbe) {
        syncServerProbeToEnv(sProbe, bProbe.videoInputCount);
      } else if (bProbe.videoInputCount > 0 && envStateRef.current.cameraDeviceFound === null) {
        onUpdateEnvState({
          ...envStateRef.current,
          cameraDeviceFound: true,
          lastCheckedAt: new Date().toISOString(),
        });
      }
    })();
    return () => {
      active = false;
    };
  }, [collectBrowserProbe, fetchServerProbe, onUpdateEnvState, syncServerProbeToEnv]);

  const runSmartSpectraVerification = async (withLiveCamera: boolean) => {
    setIsVerifyingSdk(true);
    setSdkVerifyError(null);
    let stream: MediaStream | null = null;

    try {
      let frameBlob: Uint8Array | null = null;
      const width = 320;
      const height = 240;

      if (withLiveCamera) {
        if (!navigator.mediaDevices?.getUserMedia) {
          throw new Error('Browser camera API (getUserMedia) is unavailable in this context.');
        }
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } },
          audio: false,
        });

        const video = document.createElement('video');
        video.muted = true;
        video.playsInline = true;
        video.srcObject = stream;
        await video.play();

        // Wait briefly for camera exposure/frame readiness
        await new Promise<void>((resolve) => {
          const checkFrame = () => {
            if (video.readyState >= 2 && video.videoWidth > 0) {
              resolve();
            } else {
              window.setTimeout(checkFrame, 50);
            }
          };
          checkFrame();
        });
        await new Promise((r) => window.setTimeout(r, 150));

        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          throw new Error('Unable to create 2D canvas context to capture camera frame.');
        }
        ctx.drawImage(video, 0, 0, width, height);
        const imgData = ctx.getImageData(0, 0, width, height);
        frameBlob = new Uint8Array(imgData.data.buffer);
      }

      const res = await fetch(
        '/api/smartspectra/verify',
        frameBlob
          ? {
              method: 'POST',
              headers: {
                'Content-Type': 'application/octet-stream',
                'x-width': String(width),
                'x-height': String(height),
              },
              body: frameBlob as unknown as BodyInit,
            }
          : {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({}),
            }
      );

      if (!res.ok) {
        throw new Error(`Verification endpoint returned HTTP ${res.status}`);
      }
      const data = (await res.json()) as SmartSpectraVerificationResult;
      setSdkVerifyResult(data);

      onUpdateEnvState({
        ...envStateRef.current,
        presageApiKeyConfigured: data.apiKeyPresent,
        cameraDeviceFound: withLiveCamera ? true : envStateRef.current.cameraDeviceFound,
        lastCheckedAt: new Date().toISOString(),
      });
    } catch (err) {
      setSdkVerifyError(err instanceof Error ? err.message : 'SmartSpectra verification failed.');
    } finally {
      if (stream) {
        stream.getTracks().forEach((t) => t.stop());
      }
      setIsVerifyingSdk(false);
    }
  };

  const parseTerminalOutput = (raw: string) => {
    const lower = raw.toLowerCase();
    let cpuArch: EnvironmentCheckState['cpuArch'] = envState.cpuArch;
    if (/\bx86_64\b|\bamd64\b/.test(lower)) cpuArch = 'x86_64';
    else if (/\baarch64\b|\barm64\b/.test(lower)) cpuArch = 'aarch64';
    else if (/\barmv7l\b|\barmhf\b/.test(lower)) cpuArch = 'armv7l';

    let osDistro = envState.osDistro;
    const nameMatch = raw.match(/NAME="?([^"\n]+)"?/i);
    const verMatch = raw.match(/VERSION_ID="?([^"\n]+)"?/i);
    if (nameMatch) {
      osDistro = verMatch ? `${nameMatch[1]} ${verMatch[1]}` : nameMatch[1];
    }

    let nodeVersion = envState.nodeVersion;
    const nodeMatch = raw.match(/NODE=(v?\d+\.\d+\.\d+|missing)/i) || raw.match(/\b(v2\d\.\d+\.\d+|v1\d\.\d+\.\d+)\b/);
    if (nodeMatch) {
      nodeVersion = nodeMatch[1] === 'missing' ? 'Not installed' : nodeMatch[1];
    }

    let electronVersion = envState.electronVersion;
    const electronMatch = raw.match(/ELECTRON=(v?\d+\.\d+\.\d+|missing)/i);
    if (electronMatch) {
      electronVersion = electronMatch[1] === 'missing' ? 'Not installed' : electronMatch[1];
    }

    let cameraDeviceFound = envState.cameraDeviceFound;
    if (/\/dev\/video\d+/i.test(raw)) {
      cameraDeviceFound = true;
    } else if (/CAM=none/i.test(raw)) {
      cameraDeviceFound = false;
    }

    onUpdateEnvState({
      ...envState,
      rawTerminalOutput: raw,
      cpuArch,
      osDistro,
      nodeVersion,
      electronVersion,
      cameraDeviceFound,
      lastCheckedAt: new Date().toISOString(),
    });
  };

  const nodeMajor = parseSemverMajor(envState.nodeVersion);
  const electronMajor = parseSemverMajor(envState.electronVersion);

  const archCheckStatus: 'pass' | 'fail' | 'pending' =
    envState.cpuArch === 'x86_64' || envState.cpuArch === 'aarch64'
      ? 'pass'
      : envState.cpuArch === 'armv7l'
      ? 'fail'
      : 'pending';

  const nodeCheckStatus: 'pass' | 'fail' | 'pending' =
    nodeMajor !== null ? (nodeMajor >= 20 ? 'pass' : 'fail') : 'pending';

  const electronCheckStatus: 'pass' | 'fail' | 'pending' =
    electronMajor !== null ? (electronMajor >= 28 ? 'pass' : 'fail') : 'pending';

  const cameraCheckStatus: 'pass' | 'fail' | 'pending' =
    envState.cameraDeviceFound === true
      ? 'pass'
      : envState.cameraDeviceFound === false
      ? 'fail'
      : 'pending';

  const allCoreChecksPassed =
    archCheckStatus === 'pass' &&
    nodeCheckStatus === 'pass' &&
    cameraCheckStatus === 'pass';

  const renderStatusLabel = (status: 'pass' | 'fail' | 'pending', passText: string, failText: string, pendingText: string) => {
    if (status === 'pass') {
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700">
          <CheckCircle2 className="h-3.5 w-3.5" />
          {passText}
        </span>
      );
    }
    if (status === 'fail') {
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-rose-700">
          <XCircle className="h-3.5 w-3.5" />
          {failText}
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500">
        <AlertTriangle className="h-3.5 w-3.5 text-amber-600" />
        {pendingText}
      </span>
    );
  };

  return (
    <div className="space-y-6">
      {/* Summary Header Card */}
      <div className="rounded-xl border border-slate-200 bg-white p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex items-start gap-3">
          <Laptop className="h-5 w-5 text-teal-700 shrink-0 mt-0.5" />
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Lenovo Chromebook &amp; Presage SmartSpectra Readiness
            </h2>
            <p className="text-sm text-slate-600 mt-0.5 max-w-3xl">
              Presage&apos;s Node.js SDK requires Node.js 20+, Electron 28+, and a supported 64-bit environment (Windows x64, macOS Apple Silicon, or Linux x64/ARM64). Verify your Chromebook&apos;s Crostini Linux container before installing packages.
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={runBrowserProbe}
          disabled={isProbing}
          className="inline-flex items-center gap-2 rounded-lg bg-teal-700 px-4 py-2 text-sm font-medium text-white hover:bg-teal-800 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <RefreshCw className={`h-4 w-4 ${isProbing ? 'animate-spin' : ''}`} />
          Run Browser Probe
        </button>
      </div>

      {/* Browser & Server Runtime Probe Output */}
      {(browserProbe || serverProbe) && (
        <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
          <div className="flex items-center justify-between pb-3 border-b border-slate-100">
            <h3 className="text-sm font-semibold text-slate-900">
              Live Hardware &amp; Node Runtime Probe
            </h3>
            <span className="text-xs font-mono tabular-nums text-slate-500">
              Checked {browserProbe?.probedAt ?? 'Just now'}
            </span>
          </div>

          {browserProbe && (
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4 text-xs">
              <div>
                <p className="text-slate-500">Browser Platform</p>
                <p className="mt-1 font-mono font-medium text-slate-900">{browserProbe.platformHint}</p>
              </div>
              <div>
                <p className="text-slate-500">Browser CPU Hint</p>
                <p className="mt-1 font-mono font-medium text-slate-900">{browserProbe.archHint}</p>
              </div>
              <div>
                <p className="text-slate-500">Logical Cores</p>
                <p className="mt-1 font-mono tabular-nums font-medium text-slate-900">
                  {browserProbe.cores || 'Unknown'}
                </p>
              </div>
              <div>
                <p className="text-slate-500">WebRTC Cameras</p>
                <p className="mt-1 font-mono tabular-nums font-medium text-slate-900">
                  {browserProbe.videoInputCount} detected
                </p>
              </div>
              <div>
                <p className="text-slate-500">Mic / WebAssembly</p>
                <p className="mt-1 font-mono tabular-nums font-medium text-slate-900">
                  {browserProbe.audioInputCount} mic · {browserProbe.wasmSupported ? 'Wasm OK' : 'No Wasm'}
                </p>
              </div>
            </div>
          )}

          {serverProbe && (
            <div className="pt-3 border-t border-slate-100 space-y-3">
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4 text-xs">
                <div>
                  <p className="text-slate-500">Server Node.js</p>
                  <p className="mt-1 font-mono font-medium text-slate-900">
                    {serverProbe.nodeVersion} ({serverProbe.nodeMajorSupported ? 'OK' : '<20'})
                  </p>
                </div>
                <div>
                  <p className="text-slate-500">Host Arch / OS</p>
                  <p className="mt-1 font-mono font-medium text-slate-900">
                    {serverProbe.cpuArch} · {serverProbe.platform}
                  </p>
                </div>
                <div>
                  <p className="text-slate-500">Camera Capture Path</p>
                  <p className="mt-1 font-mono font-medium text-slate-900">
                    {serverProbe.videoDevices.length > 0
                      ? serverProbe.videoDevices.join(', ')
                      : browserProbe && browserProbe.videoInputCount > 0
                      ? `Browser WebRTC (${browserProbe.videoInputCount} cam)`
                      : serverProbe.isCloudContainer
                      ? 'Cloud server (uses browser cam)'
                      : 'None in Linux'}
                  </p>
                </div>
                <div>
                  <p className="text-slate-500">@smartspectra/node-sdk</p>
                  <p className="mt-1 font-mono font-medium text-slate-900">
                    {serverProbe.smartSpectraSdkInstalled
                      ? `Installed${serverProbe.smartSpectraSdkVersion ? ` (v${serverProbe.smartSpectraSdkVersion})` : ''}`
                      : 'Not installed'}
                  </p>
                </div>
                <div>
                  <p className="text-slate-500">PRESAGE_API_KEY</p>
                  <p className="mt-1 font-mono font-medium text-slate-900">
                    {serverProbe.presageApiKeyConfigured ? 'Configured' : 'Not set in .env'}
                  </p>
                </div>
              </div>
              {serverProbe.cameraHint && (
                <p className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700">
                  {serverProbe.cameraHint}
                </p>
              )}
              {serverProbe.vulkanHint && (
                <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                  {serverProbe.vulkanHint}
                </p>
              )}
              {serverProbe.presageApiKeyIssue && (
                <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                  {serverProbe.presageApiKeyIssue}
                </p>
              )}
            </div>
          )}
        </div>
      )}

      {/* Real SmartSpectra SDK Initialization & Camera Pipeline Verification */}
      <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-3 border-b border-slate-100">
          <div>
            <h3 className="text-base font-semibold text-slate-900">
              SmartSpectra Live Initialization &amp; Camera Test
            </h3>
            <p className="text-xs text-slate-600 mt-0.5 max-w-3xl">
              Actually loads the native <span className="font-mono">@smartspectra/node-sdk</span> C++ runtime, starts a real <span className="font-mono">SmartSpectraSDK</span> graph (<span className="font-mono">useCustomInput()</span> + <span className="font-mono">start()</span>), pushes frames via <span className="font-mono">sendFrame()</span>, and tests your Presage API authentication and validation pipeline.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void runSmartSpectraVerification(false)}
              disabled={isVerifyingSdk}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-60 transition-colors cursor-pointer whitespace-nowrap"
            >
              <Play className="h-3.5 w-3.5 text-teal-700" />
              {isVerifyingSdk ? 'Testing SDK...' : 'Test SDK Init & Auth'}
            </button>
            <button
              type="button"
              onClick={() => void runSmartSpectraVerification(true)}
              disabled={isVerifyingSdk}
              className="inline-flex items-center gap-2 rounded-lg bg-teal-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-teal-800 disabled:opacity-60 transition-colors cursor-pointer whitespace-nowrap"
            >
              <Camera className="h-3.5 w-3.5" />
              {isVerifyingSdk ? 'Running Camera Test...' : 'Capture Webcam Frame & Test SDK'}
            </button>
          </div>
        </div>

        {sdkVerifyError && (
          <div className="rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-800">
            {sdkVerifyError}
          </div>
        )}

        {sdkVerifyResult ? (
          <div className="space-y-4">
            <div
              className={`rounded-lg border px-4 py-3 text-xs font-medium ${
                sdkVerifyResult.authenticationOk
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                  : 'border-amber-200 bg-amber-50 text-amber-900'
              }`}
            >
              {sdkVerifyResult.summary}
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 text-xs">
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                <p className="text-slate-500">Native Library</p>
                <p className="mt-1 font-mono font-semibold text-slate-900">
                  {sdkVerifyResult.nativeLoaded
                    ? `Loaded (v${sdkVerifyResult.sdkVersion ?? '?'})`
                    : 'Failed'}
                </p>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                <p className="text-slate-500">Graph Started</p>
                <p className="mt-1 font-mono font-semibold text-slate-900">
                  {sdkVerifyResult.sessionStarted ? sdkVerifyResult.reachedStatusName : 'No'}
                </p>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                <p className="text-slate-500">Presage Auth</p>
                <p
                  className={`mt-1 font-mono font-semibold ${
                    sdkVerifyResult.authenticationOk ? 'text-emerald-700' : 'text-rose-700'
                  }`}
                >
                  {sdkVerifyResult.authenticationOk
                    ? 'Authenticated'
                    : sdkVerifyResult.apiKeyPresent
                    ? 'Rejected'
                    : 'Missing Key'}
                </p>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                <p className="text-slate-500">Frame Source</p>
                <p className="mt-1 font-mono font-semibold text-slate-900">
                  {sdkVerifyResult.usedLiveCameraFrame
                    ? `Webcam (${sdkVerifyResult.frameDimensions?.width}x${sdkVerifyResult.frameDimensions?.height})`
                    : 'Synthetic 320x240'}
                </p>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                <p className="text-slate-500">sendFrame()</p>
                <p className="mt-1 font-mono font-semibold text-slate-900">
                  {sdkVerifyResult.frameAccepted
                    ? `Accepted (${sdkVerifyResult.frameSentThroughCount} processed)`
                    : 'Not accepted'}
                </p>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                <p className="text-slate-500">Native Cameras</p>
                <p className="mt-1 font-mono font-semibold text-slate-900">
                  {sdkVerifyResult.nativeCameras.length} server · {browserProbe?.videoInputCount ?? 0} browser
                </p>
              </div>
            </div>

            {sdkVerifyResult.validationEvents.length > 0 && (
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-1.5">
                <p className="text-xs font-semibold text-slate-800">
                  SmartSpectra Validation Events ({sdkVerifyResult.validationEvents.length})
                </p>
                <div className="flex flex-wrap gap-2">
                  {sdkVerifyResult.validationEvents.map((ev, idx) => (
                    <span
                      key={`${ev.code}-${idx}`}
                      className="rounded border border-slate-200 bg-white px-2.5 py-1 text-xs font-mono text-slate-700"
                    >
                      {ev.codeName}: {ev.hint || 'ok'}
                    </span>
                  ))}
                </div>
              </div>
            )}

            {sdkVerifyResult.errors.length > 0 && (
              <div className="rounded-lg border border-rose-200 bg-rose-50 p-3 space-y-1">
                <p className="text-xs font-semibold text-rose-900">
                  SmartSpectra SDK Errors Returned
                </p>
                {sdkVerifyResult.errors.map((err, idx) => (
                  <p key={`${err.code}-${idx}`} className="text-xs font-mono text-rose-800">
                    [{err.codeName} ({err.code})] {err.message}
                  </p>
                ))}
              </div>
            )}
          </div>
        ) : (
          <p className="text-xs text-slate-500">
            Click <strong>Test SDK Init &amp; Auth</strong> or <strong>Capture Webcam Frame &amp; Test SDK</strong> to run a real end-to-end SmartSpectra check instead of only checking whether the API key variable exists.
          </p>
        )}
      </div>

      {/* Compatibility Matrix + Terminal Analyzer */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Compatibility Checklist Table */}
        <div className="lg:col-span-6 rounded-xl border border-slate-200 bg-white p-5 space-y-5">
          <div className="flex items-center justify-between">
            <h3 className="text-base font-semibold text-slate-900">
              SDK Requirement Matrix
            </h3>
            <span
              className={`text-xs font-medium ${
                allCoreChecksPassed ? 'text-emerald-700' : 'text-slate-600'
              }`}
            >
              {allCoreChecksPassed ? '● Ready for SmartSpectra SDK' : 'Verification in progress'}
            </span>
          </div>

          <div className="divide-y divide-slate-100">
            {/* CPU Arch */}
            <div className="py-3.5 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Cpu className="h-4 w-4 text-slate-500" />
                  <span className="text-sm font-medium text-slate-900">
                    Linux CPU Architecture
                  </span>
                </div>
                {renderStatusLabel(
                  archCheckStatus,
                  `Supported (${envState.cpuArch})`,
                  'Unsupported 32-bit ARM (armv7l)',
                  'Awaiting uname -m'
                )}
              </div>
              <div className="flex items-center gap-3">
                <select
                  aria-label="Linux CPU Architecture"
                  value={envState.cpuArch}
                  onChange={(e) =>
                    onUpdateEnvState({
                      ...envState,
                      cpuArch: e.target.value as EnvironmentCheckState['cpuArch'],
                      lastCheckedAt: new Date().toISOString(),
                    })
                  }
                  className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-mono text-slate-800 focus:outline-none focus:ring-2 focus:ring-teal-600"
                >
                  <option value="unknown">Select uname -m output...</option>
                  <option value="x86_64">x86_64 (Intel/AMD 64-bit)</option>
                  <option value="aarch64">aarch64 (ARM64 64-bit)</option>
                  <option value="armv7l">armv7l (32-bit ARM — Unsupported)</option>
                </select>
                {envState.cpuArch === 'armv7l' && (
                  <span className="text-xs text-rose-700">
                    SmartSpectra Node.js SDK requires 64-bit Linux x64 or ARM64.
                  </span>
                )}
              </div>
            </div>

            {/* Node.js */}
            <div className="py-3.5 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-medium text-slate-900">
                  Node.js Runtime (&ge; 20.0.0)
                </span>
                {renderStatusLabel(
                  nodeCheckStatus,
                  `Verified (${envState.nodeVersion})`,
                  `Upgrade needed (${envState.nodeVersion || 'Missing'})`,
                  'Awaiting node -v'
                )}
              </div>
              <input
                type="text"
                aria-label="Node.js Version"
                value={envState.nodeVersion}
                onChange={(e) =>
                  onUpdateEnvState({
                    ...envState,
                    nodeVersion: e.target.value,
                    lastCheckedAt: new Date().toISOString(),
                  })
                }
                placeholder="e.g., v20.18.0"
                className="w-full max-w-xs rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-mono text-slate-800 focus:outline-none focus:ring-2 focus:ring-teal-600"
              />
            </div>

            {/* Electron (Optional for Desktop Packaging) */}
            <div className="py-3.5 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-medium text-slate-900">
                  Electron Runtime (&ge; 28.0.0) &mdash; Optional Desktop Wrapper
                </span>
                {renderStatusLabel(
                  electronCheckStatus,
                  `Verified (${envState.electronVersion})`,
                  `Needs >= v28 (${envState.electronVersion || 'Missing'})`,
                  'Optional (desktop app only)'
                )}
              </div>
              <p className="text-xs text-slate-500">
                Only required if packaging into an Electron desktop app on your Chromebook; not needed when running SmartSpectra via this Node.js + Browser web monitor.
              </p>
              <input
                type="text"
                aria-label="Electron Version"
                value={envState.electronVersion}
                onChange={(e) =>
                  onUpdateEnvState({
                    ...envState,
                    electronVersion: e.target.value,
                    lastCheckedAt: new Date().toISOString(),
                  })
                }
                placeholder="Optional: e.g., v31.2.0 (from npx electron -v)"
                className="w-full max-w-xs rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-mono text-slate-800 focus:outline-none focus:ring-2 focus:ring-teal-600"
              />
            </div>

            {/* Camera Passthrough */}
            <div className="py-3.5 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-medium text-slate-900">
                  Webcam Access (/dev/video* or Browser WebRTC)
                </span>
                {renderStatusLabel(
                  cameraCheckStatus,
                  serverProbe?.videoDevices.length
                    ? `Camera node available (${serverProbe.videoDevices[0]})`
                    : browserProbe && browserProbe.videoInputCount > 0
                    ? `Browser WebRTC camera ready (${browserProbe.videoInputCount})`
                    : 'Camera capture ready',
                  'No /dev/video* in Linux',
                  'Not verified yet'
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    onUpdateEnvState({
                      ...envState,
                      cameraDeviceFound: true,
                      lastCheckedAt: new Date().toISOString(),
                    })
                  }
                  className={`rounded-lg border px-3 py-1.5 text-xs font-medium cursor-pointer ${
                    envState.cameraDeviceFound === true
                      ? 'border-teal-600 bg-teal-50 text-teal-800'
                      : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  Found /dev/video0 or WebRTC
                </button>
                <button
                  type="button"
                  onClick={() =>
                    onUpdateEnvState({
                      ...envState,
                      cameraDeviceFound: false,
                      lastCheckedAt: new Date().toISOString(),
                    })
                  }
                  className={`rounded-lg border px-3 py-1.5 text-xs font-medium cursor-pointer ${
                    envState.cameraDeviceFound === false
                      ? 'border-rose-300 bg-rose-50 text-rose-800'
                      : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  Missing in Crostini
                </button>
              </div>
              {(envState.cameraDeviceFound === false ||
                (serverProbe && serverProbe.videoDevices.length === 0)) && (
                <p className="text-xs text-slate-600">
                  Tip: In cloud preview or Crostini Linux without USB passthrough, <span className="font-mono">/dev/video*</span> is hidden from Linux—use the <strong>Baseline Monitor</strong> tab&apos;s Live Webcam (WebRTC) or pass frames via <span className="font-mono">sdk.useCustomInput()</span>.
                </p>
              )}
            </div>

            {/* Presage Account & API Key */}
            <div className="pt-3.5 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-sm font-medium text-slate-900">
                  Presage Developer Account &amp; API Key
                </span>
                <div className="flex items-center gap-3">
                  <a
                    href="https://smartspectra.presagetech.com/"
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-xs font-medium text-teal-700 hover:underline"
                  >
                    Developer Portal
                    <ExternalLink className="h-3 w-3" />
                  </a>
                  <a
                    href="https://github.com/Presage-Security/SmartSpectra"
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-xs font-medium text-teal-700 hover:underline"
                  >
                    GitHub
                    <ExternalLink className="h-3 w-3" />
                  </a>
                </div>
              </div>
              <div className="flex flex-col gap-2">
                <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={envState.presageAccountReady}
                    onChange={(e) =>
                      onUpdateEnvState({
                        ...envState,
                        presageAccountReady: e.target.checked,
                      })
                    }
                    className="h-4 w-4 rounded border-slate-300 accent-teal-700"
                  />
                  Registered at smartspectra.presagetech.com
                </label>
                <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={envState.presageApiKeyConfigured}
                    onChange={(e) =>
                      onUpdateEnvState({
                        ...envState,
                        presageApiKeyConfigured: e.target.checked,
                      })
                    }
                    className="h-4 w-4 rounded border-slate-300 accent-teal-700"
                  />
                  PRESAGE_API_KEY saved in root .env (never prefixed with VITE_)
                </label>
              </div>
            </div>
          </div>
        </div>

        {/* Right: Terminal Diagnostic Commands & Output Parser */}
        <div className="lg:col-span-6 space-y-6">
          <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
            <div className="flex items-center gap-2">
              <Terminal className="h-4 w-4 text-teal-700" />
              <h3 className="text-base font-semibold text-slate-900">
                Chromebook Linux Terminal Commands
              </h3>
            </div>

            <div className="space-y-4">
              {CHROMEBOOK_DIAGNOSTIC_COMMANDS.map((cmd) => (
                <div
                  key={cmd.id}
                  className="rounded-lg border border-slate-200 bg-slate-50 p-3.5 space-y-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-xs font-semibold text-slate-900">{cmd.label}</p>
                    <button
                      type="button"
                      onClick={() => handleCopy(cmd.id, cmd.command)}
                      className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 cursor-pointer shrink-0"
                    >
                      {copiedId === cmd.id ? (
                        <>
                          <Check className="h-3 w-3 text-teal-700" />
                          Copied
                        </>
                      ) : (
                        <>
                          <Copy className="h-3 w-3" />
                          Copy
                        </>
                      )}
                    </button>
                  </div>
                  <p className="text-xs text-slate-600">{cmd.description}</p>
                  <pre className="overflow-x-auto rounded-md border border-slate-200 bg-white p-2.5 text-xs font-mono text-slate-800">
                    {cmd.command}
                  </pre>
                </div>
              ))}
            </div>
          </div>

          {/* Paste Terminal Output Auto-Parser */}
          <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                Paste Terminal Output to Auto-Verify
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Paste the output from the All-in-One Environment Check command above to automatically populate your matrix.
              </p>
            </div>
            <textarea
              rows={5}
              value={envState.rawTerminalOutput}
              onChange={(e) => parseTerminalOutput(e.target.value)}
              placeholder={`ARCH=x86_64\nNAME="Debian GNU/Linux"\nVERSION_ID="12"\nNODE=v20.18.0\nELECTRON=v31.2.0\n/dev/video0`}
              className="w-full rounded-lg border border-slate-300 bg-slate-50 p-3 text-xs font-mono text-slate-800 focus:outline-none focus:ring-2 focus:ring-teal-600"
            />
            {envState.osDistro && (
              <p className="text-xs text-slate-600">
                Detected OS: <span className="font-mono font-medium text-slate-900">{envState.osDistro}</span>
              </p>
            )}
          </div>
        </div>
      </div>

      {/* Step-by-Step Presage Developer Portal & SDK Setup Guide */}
      <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-5">
        <div>
          <h3 className="text-base font-semibold text-slate-900">
            Presage Account, API Key &amp; SmartSpectra Node.js SDK Setup
          </h3>
          <p className="text-xs text-slate-500 mt-0.5">
            Run these steps only after confirming your Chromebook Linux architecture is x86_64 or aarch64 with Node.js 20+.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 space-y-2">
            <p className="text-xs font-semibold text-teal-800">01. Register &amp; Create API Key</p>
            <p className="text-xs text-slate-600 leading-relaxed">
              Sign in at <span className="font-mono text-slate-800">smartspectra.presagetech.com</span>, create a project for your desktop companion, and copy your API key. Keep it in a root <span className="font-mono text-slate-800">.env</span> file (and add <span className="font-mono text-slate-800">.env</span> to <span className="font-mono text-slate-800">.gitignore</span>).
            </p>
            <div className="flex items-center justify-between gap-2 pt-1">
              <code className="text-xs font-mono text-slate-800">PRESAGE_API_KEY=...</code>
              <button
                type="button"
                onClick={() => handleCopy('env-snippet', 'PRESAGE_API_KEY=your_actual_api_key_here')}
                className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 cursor-pointer shrink-0"
              >
                {copiedId === 'env-snippet' ? 'Copied' : 'Copy .env'}
              </button>
            </div>
          </div>

          <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 space-y-2">
            <p className="text-xs font-semibold text-teal-800">02. Install @smartspectra/node-sdk</p>
            <p className="text-xs text-slate-600 leading-relaxed">
              Included in <span className="font-mono text-slate-800">package.json</span> (runs with <span className="font-mono text-slate-800">npm install</span>). If installing manually, keep the leading <span className="font-mono text-slate-800">@</span> symbol so npm pulls from the npm registry instead of GitHub SSH.
            </p>
            <div className="flex items-center justify-between gap-2 pt-1">
              <code className="text-xs font-mono text-slate-800 truncate">npm install @smartspectra/node-sdk</code>
              <button
                type="button"
                onClick={() => handleCopy('sdk-install', 'npm install @smartspectra/node-sdk --registry=https://registry.npmjs.org')}
                className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 cursor-pointer shrink-0"
              >
                {copiedId === 'sdk-install' ? 'Copied' : 'Copy'}
              </button>
            </div>
          </div>

          <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 space-y-2">
            <p className="text-xs font-semibold text-teal-800">03. Initialize in Electron Main Process</p>
            <p className="text-xs text-slate-600 leading-relaxed">
              Load <span className="font-mono text-slate-800">PRESAGE_API_KEY</span> in Node/Electron main—never prefix it with <span className="font-mono text-slate-800">VITE_</span>—and gate decoded metrics by baseline + confidence.
            </p>
            <div className="flex items-center justify-between gap-2 pt-1">
              <code className="text-xs font-mono text-slate-800 truncate">new SmartSpectraSDK(&#123; apiKey &#125;)</code>
              <button
                type="button"
                onClick={() =>
                  handleCopy(
                    'sdk-snippet',
                    `import 'dotenv/config';\nimport { SmartSpectraSDK, decodeMetrics } from '@smartspectra/node-sdk';\n\nconst sdk = new SmartSpectraSDK({ apiKey: process.env.PRESAGE_API_KEY });\nsdk.on('metrics', (buf) => {\n  const metrics = decodeMetrics(buf);\n  console.log(metrics);\n});\nsdk.useCustomInput();\nsdk.start();`
                  )
                }
                className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 cursor-pointer shrink-0"
              >
                {copiedId === 'sdk-snippet' ? 'Copied' : 'Copy Code'}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
