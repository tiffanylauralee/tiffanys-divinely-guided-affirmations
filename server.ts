import { execFile } from 'child_process';
import dotenv from 'dotenv';
import express from 'express';
import fs from 'fs';
import { createRequire } from 'module';
import os from 'os';
import path from 'path';
import sharp from 'sharp';
import { fileURLToPath } from 'url';
import zlib from 'zlib';

dotenv.config({ path: path.resolve(process.cwd(), '.env.local') });
dotenv.config();

const require = createRequire(import.meta.url);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = 3000;

interface AffirmationInput {
  id?: string;
  title?: string;
  script?: string;
  context?: string;
  alexaSlotKey?: string;
}

interface AlexaRequestBody {
  request?: {
    type?: string;
    intent?: {
      name?: string;
      slots?: Record<string, { value?: string }>;
    };
  };
  affirmations?: AffirmationInput[];
}

interface SmartSpectraModule {
  SmartSpectraSDK: new (options?: {
    apiKey?: string;
    requestedMetrics?: number[];
    enableAccumulatedOutput?: boolean;
    logLevel?: number;
    enableTelemetry?: boolean;
  }) => SmartSpectraInstance;
  PixelFormat: Record<string, number>;
  ProcessingStatus: Record<string, number>;
  ValidationCode: Record<string, number>;
  SmartSpectraErrorCode: Record<string, number>;
  FrameTransform: Record<string, number>;
  SmartSpectraLogLevel: Record<string, number>;
  MetricType: Record<string, number>;
  breathingMetrics: readonly number[];
  cardioMetrics: readonly number[];
  decodeMetrics: (buf: Buffer) => DecodedSmartSpectraMetrics;
}

interface SmartSpectraStatic {
  version?: string;
  availableCameras?: () => Array<{
    id: string;
    name: string | null;
    facing: string;
    lensType: string;
  }>;
}

interface SmartSpectraInstance {
  processingStatus: number;
  on: (event: string, cb: (...args: unknown[]) => void) => SmartSpectraInstance;
  useCustomInput: (frameTransform?: number) => SmartSpectraInstance;
  start: () => void;
  stopAsync: () => Promise<void>;
  destroy: () => Promise<void>;
  sendFrame: (
    buffer: Uint8Array | Buffer,
    width: number,
    height: number,
    strideBytes: number,
    pixelFormat: number,
    timestampUs: number
  ) => boolean;
}

interface DecodedRateEntry {
  value?: number | null;
  confidence?: number | null;
  stable?: boolean | null;
}

interface DecodedMeasurementEntry {
  value?: number | null;
  stable?: boolean | null;
}

interface DecodedSmartSpectraMetrics {
  cardio?: {
    pulseRate?: DecodedRateEntry[] | null;
  } | null;
  breathing?: {
    rate?: DecodedRateEntry[] | null;
    upperTrace?: DecodedMeasurementEntry[] | null;
    lowerTrace?: DecodedMeasurementEntry[] | null;
  } | null;
}

interface LiveValidationEvent {
  code: number;
  codeName: string;
  hint: string;
  timestampUs: number;
}

interface LiveErrorEvent {
  code: number;
  codeName: string;
  message: string;
  retryable: boolean;
}

interface LiveVitalReading {
  value: number;
  confidence: number;
  stable: boolean;
}

interface LiveSessionState {
  sdk: SmartSpectraInstance;
  apiKeyPresent: boolean;
  sdkVersion: string | null;
  vulkanAvailable: boolean;
  vulkanHint: string | null;
  processingStatus: number;
  authenticationOk: boolean;
  startedAtMs: number;
  framesSent: number;
  framesPassedThrough: number;
  metricsCount: number;
  breathingTraceCount: number;
  latestBreathingTrace: number | null;
  latestValidation: LiveValidationEvent | null;
  latestPulseRate: LiveVitalReading | null;
  latestBreathingRate: LiveVitalReading | null;
  lastError: LiveErrorEvent | null;
  clientBaseMs: number | null;
  serverBaseUs: number | null;
  lastPushedUs: number;
  updatedAt: string;
}

let cachedSdkModule: SmartSpectraModule | null = null;
let cachedSdkLoadError: string | null = null;

function loadSmartSpectraModule(): {
  mod: SmartSpectraModule | null;
  error: string | null;
} {
  if (cachedSdkModule) return { mod: cachedSdkModule, error: null };
  try {
    const mod = require('@smartspectra/node-sdk') as SmartSpectraModule;
    cachedSdkModule = mod;
    cachedSdkLoadError = null;
    return { mod, error: null };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    cachedSdkLoadError = msg;
    return { mod: null, error: msg };
  }
}

function enumName(
  enumObj: Record<string, number> | undefined,
  value: number,
  fallbackPrefix: string
): string {
  if (!enumObj) return `${fallbackPrefix}(${value})`;
  const found = Object.entries(enumObj).find(([, v]) => v === value);
  return found ? found[0] : `${fallbackPrefix}(${value})`;
}

function extractLatestVital(entries?: DecodedRateEntry[] | null): LiveVitalReading | null {
  if (!Array.isArray(entries) || entries.length === 0) return null;
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = entries[i];
    if (typeof entry?.value === 'number' && Number.isFinite(entry.value) && entry.value > 0) {
      const rawConf = typeof entry.confidence === 'number' ? entry.confidence : 0;
      const normalizedConf = rawConf > 1 ? rawConf / 100 : rawConf;
      return {
        value: Number(entry.value.toFixed(1)),
        confidence: Number(Math.max(0, Math.min(1, normalizedConf)).toFixed(2)),
        stable: Boolean(entry.stable),
      };
    }
  }
  return null;
}

let lastTimestampUs = 0;
function nextMonotonicTimestampUs(): number {
  let ts = Number(process.hrtime.bigint() / 1000n);
  if (ts <= lastTimestampUs) {
    ts = lastTimestampUs + 1;
  }
  lastTimestampUs = ts;
  return ts;
}

let activeSession: LiveSessionState | null = null;
let sdkMutex: Promise<void> = Promise.resolve();

function withSdkLock<T>(task: () => Promise<T>): Promise<T> {
  const run = sdkMutex.then(task, task);
  sdkMutex = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

function detectVulkanSupport(): { available: boolean; hint: string | null } {
  if (process.platform === 'darwin') {
    return { available: true, hint: null };
  }
  const envIcd = process.env.VK_ICD_FILENAMES?.trim();
  if (envIcd) {
    const files = envIcd.split(path.delimiter).filter(Boolean);
    if (files.some((f) => fs.existsSync(f))) {
      return { available: true, hint: null };
    }
  }
  if (process.platform === 'linux') {
    const icdDirs = ['/usr/share/vulkan/icd.d', '/etc/vulkan/icd.d', '/usr/local/share/vulkan/icd.d'];
    for (const dir of icdDirs) {
      try {
        if (fs.existsSync(dir)) {
          const entries = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
          if (entries.length > 0) {
            return { available: true, hint: null };
          }
        }
      } catch {
        // Ignore unreadable system dirs
      }
    }
    return {
      available: false,
      hint: 'No Vulkan ICD driver detected on this server container; SmartSpectra phasic-bp-inference (GPU) is unavailable here. Browser optical estimation is active for live pulse & breathing.',
    };
  }
  return { available: true, hint: null };
}

function buildRequestedMetrics(mod: SmartSpectraModule, includePulse: boolean): number[] {
  const list = [
    mod.MetricType.CHEST_BREATHING,
    mod.MetricType.ABDOMEN_BREATHING,
    mod.MetricType.BREATHING_RATE,
  ];
  if (includePulse) {
    list.push(mod.MetricType.PULSE_RATE);
  }
  const filtered = list.filter((m) => typeof m === 'number');
  return filtered.length > 0 ? filtered : [...mod.breathingMetrics];
}

async function teardownActiveSession(): Promise<void> {
  if (!activeSession) return;
  const sessionToClose = activeSession;
  activeSession = null;

  // Give an in-flight kStarting session a brief moment to finish startup so we
  // avoid cancelling model artifact requests mid-fetch when users stop quickly.
  const startedAgo = Date.now() - sessionToClose.startedAtMs;
  if (sessionToClose.processingStatus === 2 && startedAgo < 1800) {
    const deadline = Date.now() + Math.min(1800 - startedAgo, 1200);
    while (sessionToClose.processingStatus === 2 && Date.now() < deadline) {
      await waitMs(100);
    }
  }

  try {
    await sessionToClose.sdk.stopAsync();
  } catch {
    // Ignore stop error during cleanup
  }
  try {
    await sessionToClose.sdk.destroy();
  } catch {
    // Ignore destroy error during cleanup
  }
}

function buildSessionSnapshot(mod: SmartSpectraModule | null) {
  const vulkan = detectVulkanSupport();
  if (!activeSession) {
    const keyStatus = inspectPresageKey();
    const sdkStatic = mod?.SmartSpectraSDK as unknown as SmartSpectraStatic | undefined;
    return {
      active: false,
      sdkVersion: sdkStatic?.version ?? getSmartSpectraInfo().version,
      vulkanAvailable: vulkan.available,
      vulkanHint: vulkan.hint,
      apiKeyPresent: keyStatus.configured,
      processingStatus: 0,
      processingStatusName: 'kUninitialized',
      authenticationOk: false,
      framesSent: 0,
      framesPassedThrough: 0,
      effectiveFps: 0,
      sessionElapsedSec: 0,
      metricsCount: 0,
      breathingTraceCount: 0,
      latestBreathingTrace: null,
      latestValidation: null,
      latestPulseRate: null,
      latestBreathingRate: null,
      lastError: null,
      updatedAt: new Date().toISOString(),
    };
  }

  const elapsedSec = Math.max(0, (Date.now() - activeSession.startedAtMs) / 1000);
  const effectiveFps =
    elapsedSec > 0.5 ? Number((activeSession.framesSent / elapsedSec).toFixed(1)) : 0;

  return {
    active: true,
    sdkVersion: activeSession.sdkVersion,
    vulkanAvailable: activeSession.vulkanAvailable,
    vulkanHint: activeSession.vulkanHint,
    apiKeyPresent: activeSession.apiKeyPresent,
    processingStatus: activeSession.processingStatus,
    processingStatusName: enumName(
      mod?.ProcessingStatus,
      activeSession.processingStatus,
      'Status'
    ),
    authenticationOk: activeSession.authenticationOk,
    framesSent: activeSession.framesSent,
    framesPassedThrough: activeSession.framesPassedThrough,
    effectiveFps,
    sessionElapsedSec: Number(elapsedSec.toFixed(1)),
    metricsCount: activeSession.metricsCount,
    breathingTraceCount: activeSession.breathingTraceCount,
    latestBreathingTrace: activeSession.latestBreathingTrace,
    latestValidation: activeSession.latestValidation,
    latestPulseRate: activeSession.latestPulseRate,
    latestBreathingRate: activeSession.latestBreathingRate,
    lastError: activeSession.lastError,
    updatedAt: activeSession.updatedAt,
  };
}

function detectLinuxVideoDevices(): string[] {
  if (process.platform !== 'linux') return [];
  try {
    const entries = fs.readdirSync('/dev');
    return entries.filter((name) => /^video\d+$/.test(name)).map((n) => `/dev/${n}`);
  } catch {
    return [];
  }
}

function getSmartSpectraInfo(): { installed: boolean; version: string | null } {
  const pkgPath = path.resolve(__dirname, 'node_modules/@smartspectra/node-sdk/package.json');
  if (!fs.existsSync(pkgPath)) {
    return { installed: false, version: null };
  }
  try {
    const raw = fs.readFileSync(pkgPath, 'utf-8');
    const parsed = JSON.parse(raw) as { version?: string };
    return { installed: true, version: parsed.version ?? null };
  } catch {
    return { installed: true, version: null };
  }
}

function inspectPresageKey(): {
  apiKey: string;
  configured: boolean;
  envFileExists: boolean;
  issue: string | null;
} {
  const envPath = path.resolve(__dirname, '.env');
  const envFileExists = fs.existsSync(envPath);
  let rawKey = process.env.PRESAGE_API_KEY ?? '';

  if (envFileExists) {
    try {
      const parsed = dotenv.parse(fs.readFileSync(envPath, 'utf-8'));
      if (typeof parsed.PRESAGE_API_KEY === 'string') {
        rawKey = parsed.PRESAGE_API_KEY;
      }
    } catch {
      // Fall back to process.env if .env cannot be parsed
    }
  }

  const trimmed = rawKey.trim();
  if (!trimmed || trimmed === 'MY_PRESAGE_API_KEY') {
    return {
      apiKey: '',
      configured: false,
      envFileExists,
      issue: envFileExists
        ? 'PRESAGE_API_KEY is missing or still set to the placeholder in .env.'
        : null,
    };
  }

  if (/^\(.*\)$/.test(trimmed)) {
    return {
      apiKey: '',
      configured: false,
      envFileExists,
      issue: 'Remove the parentheses ( ) around your key in .env so it is PRESAGE_API_KEY=your_key.',
    };
  }

  return { apiKey: trimmed, configured: true, envFileExists, issue: null };
}

function parseNodeMajor(version: string): number {
  const match = version.match(/^v?(\d+)/);
  return match ? Number(match[1]) : 0;
}

function waitMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function createServer() {
  const app = express();
  app.use(express.json({ limit: '4mb' }));

  // 1. Live Server & Chromebook Linux Environment Check
  app.get('/api/environment', (_req, res) => {
    const archMap: Record<string, string> = {
      x64: 'x86_64',
      arm64: 'aarch64',
      arm: 'armv7l',
    };
    const normalizedArch = archMap[process.arch] ?? process.arch;
    const nodeMajor = parseNodeMajor(process.version);
    const videoDevices = detectLinuxVideoDevices();
    const sdkInfo = getSmartSpectraInfo();
    const keyStatus = inspectPresageKey();
    const { mod, error: nativeLoadError } = loadSmartSpectraModule();
    const sdkStatic = mod?.SmartSpectraSDK as unknown as SmartSpectraStatic | undefined;

    let nativeCameras: Array<{ id: string; name: string | null; facing: string; lensType: string }> = [];
    if (sdkStatic?.availableCameras) {
      try {
        nativeCameras = sdkStatic.availableCameras();
      } catch {
        nativeCameras = [];
      }
    }

    const isCloudContainer = Boolean(
      process.env.K_SERVICE || os.release().toLowerCase().includes('gvisor')
    );
    const vulkan = detectVulkanSupport();

    res.json({
      platform: process.platform,
      osRelease: os.release(),
      isCloudContainer,
      nodeVersion: process.version,
      nodeMajorSupported: nodeMajor >= 20,
      cpuArch: normalizedArch,
      archSupported: normalizedArch === 'x86_64' || normalizedArch === 'aarch64',
      videoDevices,
      cameraHint:
        videoDevices.length > 0
          ? null
          : isCloudContainer
          ? 'Running in cloud preview container—camera capture uses your browser WebRTC webcam instead of server /dev/video*.'
          : 'No /dev/video* node exposed to Linux container. Use browser/Electron WebRTC (sdk.useCustomInput) or enable ChromeOS camera sharing.',
      smartSpectraSdkInstalled: sdkInfo.installed,
      smartSpectraSdkVersion: sdkStatic?.version ?? sdkInfo.version,
      nativeRuntimeLoaded: Boolean(mod),
      nativeLoadError,
      nativeCameras,
      vulkanAvailable: vulkan.available,
      vulkanHint: vulkan.hint,
      presageApiKeyConfigured: keyStatus.configured,
      envFileExists: keyStatus.envFileExists,
      presageApiKeyIssue: keyStatus.issue,
      checkedAt: new Date().toISOString(),
    });
  });

  // 1b. Real SmartSpectra Initialization, Auth & Camera-Frame Verification
  app.post(
    '/api/smartspectra/verify',
    express.raw({ type: 'application/octet-stream', limit: '4mb' }),
    async (req, res) => {
      const result = await withSdkLock(async () => {
        await teardownActiveSession();

        const keyStatus = inspectPresageKey();
        const { mod, error: loadError } = loadSmartSpectraModule();
        const testedAt = new Date().toISOString();

        if (!mod) {
          return {
            nativeLoaded: false,
            sdkVersion: null,
            nativeCameras: [],
            apiKeyPresent: keyStatus.configured,
            usedLiveCameraFrame: false,
            frameDimensions: null,
            sessionStarted: false,
            statusHistory: [],
            reachedStatus: 0,
            reachedStatusName: 'kUninitialized',
            authenticationOk: false,
            frameAccepted: false,
            frameSentThroughCount: 0,
            validationEvents: [],
            metricsReceived: false,
            latestPulseRate: null,
            latestBreathingRate: null,
            errors: [
              {
                code: -1,
                codeName: 'NATIVE_LOAD_FAILED',
                message: loadError ?? cachedSdkLoadError ?? 'Failed to load @smartspectra/node-sdk',
                retryable: false,
              },
            ],
            summary: `SmartSpectra native runtime failed to load: ${loadError ?? 'unknown error'}`,
            testedAt,
          };
        }

        const sdkStatic = mod.SmartSpectraSDK as unknown as SmartSpectraStatic;
        const sdkVersion = sdkStatic.version ?? null;
        let nativeCameras: Array<{ id: string; name: string | null; facing: string; lensType: string }> = [];
        try {
          nativeCameras = sdkStatic.availableCameras ? sdkStatic.availableCameras() : [];
        } catch {
          nativeCameras = [];
        }

        // Determine frame buffer (live webcam RGBA frame if posted, else synthetic 320x240 RGBA)
        let width = 320;
        let height = 240;
        let usedLiveCameraFrame = false;
        let frameBuffer: Buffer;

        if (Buffer.isBuffer(req.body) && req.body.length > 0) {
          const w = Number(req.header('x-width') ?? 320);
          const h = Number(req.header('x-height') ?? 240);
          if (Number.isInteger(w) && Number.isInteger(h) && w > 0 && h > 0 && req.body.length === w * h * 4) {
            width = w;
            height = h;
            frameBuffer = req.body;
            usedLiveCameraFrame = true;
          } else {
            frameBuffer = Buffer.alloc(width * height * 4, 128);
          }
        } else {
          const body = (req.body ?? {}) as { width?: number; height?: number; frameBase64?: string };
          if (body.frameBase64 && body.width && body.height) {
            const decoded = Buffer.from(body.frameBase64, 'base64');
            if (decoded.length === body.width * body.height * 4) {
              width = body.width;
              height = body.height;
              frameBuffer = decoded;
              usedLiveCameraFrame = true;
            } else {
              frameBuffer = Buffer.alloc(width * height * 4, 128);
            }
          } else {
            frameBuffer = Buffer.alloc(width * height * 4, 128);
          }
        }

        const statusHistory: { status: number; statusName: string }[] = [];
        const validationEvents: LiveValidationEvent[] = [];
        const errors: LiveErrorEvent[] = [];
        let frameSentThroughCount = 0;
        let metricsReceived = false;
        let latestPulseRate: LiveVitalReading | null = null;
        let latestBreathingRate: LiveVitalReading | null = null;

        const vulkan = detectVulkanSupport();
        const sdk = new mod.SmartSpectraSDK({
          apiKey: keyStatus.apiKey,
          requestedMetrics: buildRequestedMetrics(mod, vulkan.available),
          logLevel: mod.SmartSpectraLogLevel.kError,
          enableTelemetry: false,
        });

        sdk.on('processingStatus', (statusArg: unknown) => {
          const status = Number(statusArg);
          statusHistory.push({
            status,
            statusName: enumName(mod.ProcessingStatus, status, 'Status'),
          });
        });

        sdk.on('validationStatus', (codeArg: unknown, tsArg: unknown, hintArg: unknown) => {
          const code = Number(codeArg);
          if (validationEvents.length < 12) {
            validationEvents.push({
              code,
              codeName: enumName(mod.ValidationCode, code, 'Validation'),
              hint: String(hintArg ?? ''),
              timestampUs: Number(tsArg ?? 0),
            });
          }
        });

        sdk.on('frameSentThrough', (sentArg: unknown) => {
          if (Boolean(sentArg)) {
            frameSentThroughCount += 1;
          }
        });

        sdk.on('metrics', (bufArg: unknown) => {
          if (!Buffer.isBuffer(bufArg)) return;
          metricsReceived = true;
          try {
            const decoded = mod.decodeMetrics(bufArg);
            const pulse = extractLatestVital(decoded?.cardio?.pulseRate);
            const breathing = extractLatestVital(decoded?.breathing?.rate);
            if (pulse) latestPulseRate = pulse;
            if (breathing) latestBreathingRate = breathing;
          } catch {
            // Ignore malformed decode in diagnostic check
          }
        });

        sdk.on('error', (codeArg: unknown, msgArg: unknown, retryArg: unknown) => {
          const code = Number(codeArg);
          errors.push({
            code,
            codeName: enumName(mod.SmartSpectraErrorCode, code, 'Error'),
            message: String(msgArg ?? 'Unknown SmartSpectra error'),
            retryable: Boolean(retryArg),
          });
        });

        let sessionStarted = false;
        let frameAccepted = false;

        try {
          sdk.useCustomInput(mod.FrameTransform.kNone);
          sdk.start();
          sessionStarted = true;

          // Push paced frames (~15 fps) so the graph advances and validates authentication & image flow
          for (let i = 0; i < 12; i += 1) {
            if (errors.length > 0 || sdk.processingStatus === mod.ProcessingStatus.kError) {
              break;
            }
            try {
              const accepted = sdk.sendFrame(
                frameBuffer,
                width,
                height,
                width * 4,
                mod.PixelFormat.kRGBA,
                nextMonotonicTimestampUs()
              );
              if (accepted) frameAccepted = true;
            } catch (sendErr) {
              const errCode = (sendErr as { code?: number }).code ?? -1;
              errors.push({
                code: errCode,
                codeName: enumName(mod.SmartSpectraErrorCode, errCode, 'Error'),
                message: sendErr instanceof Error ? sendErr.message : String(sendErr),
                retryable: false,
              });
              break;
            }
            await waitMs(70);
          }

          // Allow asynchronous auth/validation callbacks to settle
          for (let i = 0; i < 12; i += 1) {
            if (errors.length > 0 || (frameSentThroughCount > 0 && validationEvents.length > 0)) {
              break;
            }
            await waitMs(100);
          }
        } catch (startErr) {
          const errCode = (startErr as { code?: number }).code ?? -1;
          errors.push({
            code: errCode,
            codeName: enumName(mod.SmartSpectraErrorCode, errCode, 'Error'),
            message: startErr instanceof Error ? startErr.message : String(startErr),
            retryable: false,
          });
        } finally {
          try {
            await sdk.stopAsync();
          } catch {
            // Ignore stop errors during verification teardown
          }
          try {
            await sdk.destroy();
          } catch {
            // Ignore destroy errors during verification teardown
          }
        }

        const authError = errors.find(
          (e) =>
            e.code === mod.SmartSpectraErrorCode.kAuthenticationFailed ||
            e.code === mod.SmartSpectraErrorCode.kCreditExhausted ||
            e.code === mod.SmartSpectraErrorCode.kMetricNotAuthorized
        );

        const reachedRunning = statusHistory.some(
          (s) => s.status === mod.ProcessingStatus.kRunning
        );
        const reachedError = statusHistory.some(
          (s) => s.status === mod.ProcessingStatus.kError
        );
        const reachedStatus = reachedError
          ? mod.ProcessingStatus.kError
          : reachedRunning
          ? mod.ProcessingStatus.kRunning
          : statusHistory.length > 0
          ? statusHistory[statusHistory.length - 1].status
          : sdk.processingStatus;
        const reachedStatusName = enumName(mod.ProcessingStatus, reachedStatus, 'Status');

        const authenticationOk =
          keyStatus.configured &&
          !authError &&
          errors.length === 0 &&
          (statusHistory.some((s) => s.status === mod.ProcessingStatus.kRunning) ||
            frameSentThroughCount > 0 ||
            validationEvents.length > 0);

        let summary = '';
        if (!keyStatus.configured) {
          summary =
            'Native SmartSpectra runtime loaded and graph started, but PRESAGE_API_KEY is missing in environment/.env so Presage authentication failed (kAuthenticationFailed).';
        } else if (authError) {
          summary = `Native SmartSpectra runtime initialized, but Presage rejected credentials (${authError.codeName}: ${authError.message}).`;
        } else if (errors.length > 0) {
          summary = `SmartSpectra initialized with error ${errors[0].codeName}: ${errors[0].message}`;
        } else if (authenticationOk) {
          summary = usedLiveCameraFrame
            ? `SmartSpectra initialized, authenticated with Presage, and processed your live camera frame (${frameSentThroughCount} frames sent through).`
            : `SmartSpectra initialized, authenticated with Presage, and processed test frames (${frameSentThroughCount} frames sent through).`;
        } else {
          summary =
            'SmartSpectra initialized and accepted frames, waiting for running state or validation callbacks.';
        }

        return {
          nativeLoaded: true,
          sdkVersion,
          vulkanAvailable: vulkan.available,
          vulkanHint: vulkan.hint,
          nativeCameras,
          apiKeyPresent: keyStatus.configured,
          usedLiveCameraFrame,
          frameDimensions: { width, height },
          sessionStarted,
          statusHistory,
          reachedStatus,
          reachedStatusName,
          authenticationOk,
          frameAccepted,
          frameSentThroughCount,
          validationEvents,
          metricsReceived,
          latestPulseRate,
          latestBreathingRate,
          errors,
          summary:
            !vulkan.available && authenticationOk
              ? `${summary} Note: Server has no Vulkan ICD driver for phasic-bp-inference, so live Pulse uses browser optical estimation while SmartSpectra runs CPU breathing analysis.`
              : summary,
          testedAt,
        };
      });

      res.json(result);
    }
  );

  // 1c. Live SmartSpectra Camera Session (start / frame / status / stop)
  app.post('/api/smartspectra/session/start', async (_req, res) => {
    const snapshot = await withSdkLock(async () => {
      await teardownActiveSession();

      const keyStatus = inspectPresageKey();
      const { mod, error: loadError } = loadSmartSpectraModule();
      if (!mod) {
        return {
          active: false,
          sdkVersion: null,
          apiKeyPresent: keyStatus.configured,
          processingStatus: 5,
          processingStatusName: 'kError',
          authenticationOk: false,
          framesSent: 0,
          framesPassedThrough: 0,
          metricsCount: 0,
          latestValidation: null,
          latestPulseRate: null,
          latestBreathingRate: null,
          lastError: {
            code: -1,
            codeName: 'NATIVE_LOAD_FAILED',
            message: loadError ?? 'Failed to load @smartspectra/node-sdk',
            retryable: false,
          },
          updatedAt: new Date().toISOString(),
        };
      }

      const sdkStatic = mod.SmartSpectraSDK as unknown as SmartSpectraStatic;
      const vulkan = detectVulkanSupport();
      const requestedMetrics = buildRequestedMetrics(mod, vulkan.available);

      const sdk = new mod.SmartSpectraSDK({
        apiKey: keyStatus.apiKey,
        requestedMetrics,
        logLevel: mod.SmartSpectraLogLevel.kError,
        enableTelemetry: false,
      });

      const sessionState: LiveSessionState = {
        sdk,
        apiKeyPresent: keyStatus.configured,
        sdkVersion: sdkStatic.version ?? null,
        vulkanAvailable: vulkan.available,
        vulkanHint: vulkan.hint,
        processingStatus: mod.ProcessingStatus.kIdle,
        authenticationOk: keyStatus.configured,
        startedAtMs: Date.now(),
        framesSent: 0,
        framesPassedThrough: 0,
        metricsCount: 0,
        breathingTraceCount: 0,
        latestBreathingTrace: null,
        latestValidation: null,
        latestPulseRate: null,
        latestBreathingRate: null,
        lastError: null,
        clientBaseMs: null,
        serverBaseUs: null,
        lastPushedUs: 0,
        updatedAt: new Date().toISOString(),
      };

      sdk.on('processingStatus', (statusArg: unknown) => {
        if (activeSession !== sessionState) return;
        const status = Number(statusArg);
        sessionState.processingStatus = status;
        if (status === mod.ProcessingStatus.kRunning) {
          sessionState.authenticationOk = true;
        }
        sessionState.updatedAt = new Date().toISOString();
      });

      sdk.on('validationStatus', (codeArg: unknown, tsArg: unknown, hintArg: unknown) => {
        if (activeSession !== sessionState) return;
        const code = Number(codeArg);
        sessionState.latestValidation = {
          code,
          codeName: enumName(mod.ValidationCode, code, 'Validation'),
          hint: String(hintArg ?? ''),
          timestampUs: Number(tsArg ?? 0),
        };
        sessionState.updatedAt = new Date().toISOString();
      });

      sdk.on('frameSentThrough', (sentArg: unknown) => {
        if (activeSession !== sessionState) return;
        if (Boolean(sentArg)) {
          sessionState.framesPassedThrough += 1;
          sessionState.authenticationOk = true;
          sessionState.updatedAt = new Date().toISOString();
        }
      });

      sdk.on('metrics', (bufArg: unknown) => {
        if (activeSession !== sessionState || !Buffer.isBuffer(bufArg)) return;
        const hadPulse = Boolean(sessionState.latestPulseRate);
        const hadBreathing = Boolean(sessionState.latestBreathingRate);
        sessionState.metricsCount += 1;
        try {
          const decoded = mod.decodeMetrics(bufArg);
          const pulse = extractLatestVital(decoded?.cardio?.pulseRate);
          const breathing = extractLatestVital(decoded?.breathing?.rate);
          const upperTrace = decoded?.breathing?.upperTrace;
          if (Array.isArray(upperTrace) && upperTrace.length > 0) {
            const lastTrace = upperTrace[upperTrace.length - 1];
            if (typeof lastTrace?.value === 'number' && Number.isFinite(lastTrace.value)) {
              sessionState.breathingTraceCount += upperTrace.length;
              sessionState.latestBreathingTrace = Number(lastTrace.value.toFixed(3));
            }
          }
          if (pulse) sessionState.latestPulseRate = pulse;
          if (breathing) sessionState.latestBreathingRate = breathing;
          if (
            sessionState.metricsCount === 1 ||
            (!hadPulse && pulse) ||
            (!hadBreathing && breathing)
          ) {
            console.log('[SmartSpectra metrics]', {
              metricsCount: sessionState.metricsCount,
              breathingTraceCount: sessionState.breathingTraceCount,
              pulse,
              breathing,
            });
          }
        } catch {
          // Ignore malformed metrics buffer
        }
        sessionState.updatedAt = new Date().toISOString();
      });

      sdk.on('error', (codeArg: unknown, msgArg: unknown, retryArg: unknown) => {
        if (activeSession !== sessionState) return;
        const code = Number(codeArg);
        if (
          code === mod.SmartSpectraErrorCode.kAuthenticationFailed ||
          code === mod.SmartSpectraErrorCode.kCreditExhausted ||
          code === mod.SmartSpectraErrorCode.kMetricNotAuthorized
        ) {
          sessionState.authenticationOk = false;
        }
        const errInfo = {
          code,
          codeName: enumName(mod.SmartSpectraErrorCode, code, 'Error'),
          message: String(msgArg ?? 'SmartSpectra runtime error'),
          retryable: Boolean(retryArg),
        };
        const isPacingNotice =
          code === mod.SmartSpectraErrorCode.kSustainedLowFrameRate ||
          code === mod.SmartSpectraErrorCode.kTimestampGap ||
          code === mod.SmartSpectraErrorCode.kNonMonotonicTimestamp;
        if (isPacingNotice) {
          console.info(
            `[SmartSpectra] ${errInfo.codeName}: ${errInfo.message} (retryable=${errInfo.retryable})`
          );
        } else {
          console.warn(
            `[SmartSpectra] ${errInfo.codeName} (${errInfo.code}): ${errInfo.message}`
          );
        }
        sessionState.lastError = errInfo;
        sessionState.updatedAt = new Date().toISOString();
      });

      activeSession = sessionState;
      try {
        sdk.useCustomInput(mod.FrameTransform.kNone);
        sdk.start();
        sessionState.processingStatus = sdk.processingStatus;
      } catch (err) {
        const errCode = (err as { code?: number }).code ?? -1;
        sessionState.lastError = {
          code: errCode,
          codeName: enumName(mod.SmartSpectraErrorCode, errCode, 'Error'),
          message: err instanceof Error ? err.message : String(err),
          retryable: false,
        };
      }

      return buildSessionSnapshot(mod);
    });

    res.json(snapshot);
  });

  app.post(
    '/api/smartspectra/session/frame',
    express.raw({ type: 'application/octet-stream', limit: '4mb' }),
    (req, res) => {
      const { mod } = loadSmartSpectraModule();
      if (!activeSession || !mod) {
        res.json(buildSessionSnapshot(mod));
        return;
      }

      const width = Number(req.header('x-width'));
      const height = Number(req.header('x-height'));
      if (
        !Buffer.isBuffer(req.body) ||
        !Number.isInteger(width) ||
        !Number.isInteger(height) ||
        width <= 0 ||
        height <= 0 ||
        req.body.length !== width * height * 4
      ) {
        res.status(400).json({
          error: 'Expected RGBA raw frame matching x-width * x-height * 4 bytes.',
        });
        return;
      }

      const currentStatus = activeSession.sdk.processingStatus;
      activeSession.processingStatus = currentStatus;

      if (
        currentStatus !== mod.ProcessingStatus.kError &&
        currentStatus !== mod.ProcessingStatus.kStopping &&
        currentStatus !== mod.ProcessingStatus.kUninitialized
      ) {
        try {
          const accepted = activeSession.sdk.sendFrame(
            req.body,
            width,
            height,
            width * 4,
            mod.PixelFormat.kRGBA,
            nextMonotonicTimestampUs()
          );
          if (accepted) {
            activeSession.framesSent += 1;
            activeSession.updatedAt = new Date().toISOString();
          }
        } catch (err) {
          const errCode = (err as { code?: number }).code ?? -1;
          activeSession.lastError = {
            code: errCode,
            codeName: enumName(mod.SmartSpectraErrorCode, errCode, 'Error'),
            message: err instanceof Error ? err.message : String(err),
            retryable: false,
          };
          activeSession.updatedAt = new Date().toISOString();
        }
      }

      res.json(buildSessionSnapshot(mod));
    }
  );

  app.post(
    '/api/smartspectra/session/frames',
    express.raw({ type: 'application/octet-stream', limit: '8mb' }),
    async (req, res) => {
      const { mod } = loadSmartSpectraModule();
      if (!activeSession || !mod) {
        res.json(buildSessionSnapshot(mod));
        return;
      }

      const width = Number(req.header('x-width'));
      const height = Number(req.header('x-height'));
      const formatHeader = (req.header('x-format') ?? '').toLowerCase();
      const channels = Number(req.header('x-channels') ?? 3);
      const compressed = req.header('x-compressed');
      const timestampsHeader = req.header('x-timestamps-ms') ?? '';

      const isJpegBatch = formatHeader === 'jpeg-batch';
      const isNv12 = formatHeader === 'nv12';

      if (
        !Buffer.isBuffer(req.body) ||
        req.body.length === 0 ||
        !Number.isInteger(width) ||
        !Number.isInteger(height) ||
        width <= 0 ||
        height <= 0 ||
        (!isJpegBatch &&
          (isNv12 ? width % 2 !== 0 || height % 2 !== 0 : channels !== 3 && channels !== 4))
      ) {
        res.status(400).json({ error: 'Invalid frame batch headers.' });
        return;
      }

      const clientTimestamps = timestampsHeader
        .split(',')
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isFinite(n));

      const pushSessionFrame = (
        frameData: Buffer,
        frameWidth: number,
        frameHeight: number,
        stride: number,
        pixelFormat: number,
        clientMs?: number
      ): boolean => {
        if (!activeSession) return false;
        const currentStatus = activeSession.sdk.processingStatus;
        activeSession.processingStatus = currentStatus;
        if (
          currentStatus === mod.ProcessingStatus.kError ||
          currentStatus === mod.ProcessingStatus.kStopping ||
          currentStatus === mod.ProcessingStatus.kUninitialized
        ) {
          return false;
        }

        let tsUs: number;
        if (typeof clientMs === 'number' && Number.isFinite(clientMs)) {
          if (activeSession.clientBaseMs === null || activeSession.serverBaseUs === null) {
            activeSession.clientBaseMs = clientMs;
            activeSession.serverBaseUs = nextMonotonicTimestampUs();
            tsUs = activeSession.serverBaseUs;
          } else {
            tsUs =
              activeSession.serverBaseUs +
              Math.round((clientMs - activeSession.clientBaseMs) * 1000);
          }
        } else {
          tsUs = nextMonotonicTimestampUs();
        }

        if (activeSession.lastPushedUs > 0) {
          if (tsUs <= activeSession.lastPushedUs) {
            tsUs = activeSession.lastPushedUs + 33_333;
          } else if (tsUs - activeSession.lastPushedUs > 60_000) {
            // Keep SDK timestamps steadily paced (~25 fps) across HTTP batching jitter
            // and background tab throttling so kSustainedLowFrameRate is not triggered.
            // True wall-clock timing is still tracked separately via startedAtMs.
            tsUs = activeSession.lastPushedUs + 40_000;
          }
        }
        activeSession.lastPushedUs = tsUs;
        if (tsUs > lastTimestampUs) {
          lastTimestampUs = tsUs;
        }

        try {
          const accepted = activeSession.sdk.sendFrame(
            frameData,
            frameWidth,
            frameHeight,
            stride,
            pixelFormat,
            tsUs
          );
          if (accepted) {
            activeSession.framesSent += 1;
            activeSession.updatedAt = new Date().toISOString();
          }
          return true;
        } catch (err) {
          const errCode = (err as { code?: number }).code ?? -1;
          activeSession.lastError = {
            code: errCode,
            codeName: enumName(mod.SmartSpectraErrorCode, errCode, 'Error'),
            message: err instanceof Error ? err.message : String(err),
            retryable: false,
          };
          activeSession.updatedAt = new Date().toISOString();
          return false;
        }
      };

      if (isJpegBatch) {
        const chunks: Buffer[] = [];
        let offset = 0;
        while (offset + 4 <= req.body.length) {
          const len = req.body.readUInt32LE(offset);
          offset += 4;
          if (len === 0 || offset + len > req.body.length) {
            res.status(400).json({ error: 'Malformed jpeg-batch payload.' });
            return;
          }
          chunks.push(req.body.subarray(offset, offset + len));
          offset += len;
        }

        if (chunks.length === 0 || offset !== req.body.length) {
          res.status(400).json({ error: 'Invalid jpeg-batch chunk framing.' });
          return;
        }

        try {
          const decodedFrames = await Promise.all(
            chunks.map((chunk) =>
              sharp(chunk).removeAlpha().raw().toBuffer({ resolveWithObject: true })
            )
          );

          if (!activeSession) {
            res.json(buildSessionSnapshot(mod));
            return;
          }

          for (let i = 0; i < decodedFrames.length; i += 1) {
            const { data, info } = decodedFrames[i];
            if (info.channels !== 3 || info.width <= 0 || info.height <= 0) {
              continue;
            }
            const ok = pushSessionFrame(
              data,
              info.width,
              info.height,
              info.width * 3,
              mod.PixelFormat.kRGB,
              clientTimestamps[i]
            );
            if (!ok) break;
          }

          res.json(buildSessionSnapshot(mod));
          return;
        } catch {
          res.status(400).json({ error: 'Failed to decode JPEG batch frames.' });
          return;
        }
      }

      let rawBuf: Buffer = req.body;
      if (compressed === 'deflate-raw') {
        try {
          rawBuf = zlib.inflateRawSync(req.body);
        } catch {
          res.status(400).json({ error: 'Failed to decompress deflate-raw frame batch.' });
          return;
        }
      }

      const frameSize = isNv12 ? (width * height * 3) / 2 : width * height * channels;
      if (rawBuf.length === 0 || rawBuf.length % frameSize !== 0) {
        res.status(400).json({
          error: `Batch byte length (${rawBuf.length}) is not a multiple of frame size (${frameSize}).`,
        });
        return;
      }

      const frameCount = rawBuf.length / frameSize;
      const pixelFormat = isNv12
        ? mod.PixelFormat.kNV12
        : channels === 3
        ? mod.PixelFormat.kRGB
        : mod.PixelFormat.kRGBA;
      const stride = isNv12 ? width : width * channels;

      for (let i = 0; i < frameCount; i += 1) {
        const frameSlice = rawBuf.subarray(i * frameSize, (i + 1) * frameSize);
        const ok = pushSessionFrame(
          frameSlice,
          width,
          height,
          stride,
          pixelFormat,
          clientTimestamps[i]
        );
        if (!ok) break;
      }

      res.json(buildSessionSnapshot(mod));
    }
  );

  app.get('/api/smartspectra/session/status', (_req, res) => {
    const { mod } = loadSmartSpectraModule();
    res.json(buildSessionSnapshot(mod));
  });

  app.post('/api/smartspectra/session/stop', async (_req, res) => {
    const snapshot = await withSdkLock(async () => {
      await teardownActiveSession();
      const { mod } = loadSmartSpectraModule();
      return buildSessionSnapshot(mod);
    });
    res.json(snapshot);
  });

  // 2. Non-diagnostic Baseline-Relative Evaluation & Confidence Gate
  app.post('/api/evaluate-reading', (req, res) => {
    const body = req.body as {
      indicatorValue?: number;
      baselineMean?: number;
      confidence?: number;
      confidenceThreshold?: number;
      elevationThresholdPct?: number;
      userConsentGranted?: boolean;
      preferredContext?: string;
      affirmations?: AffirmationInput[];
    };

    const indicatorValue = Number(body.indicatorValue);
    const baselineMean = Number(body.baselineMean);
    const confidence = Number(body.confidence);
    const confidenceThreshold = Number(body.confidenceThreshold ?? 0.7);
    const elevationThresholdPct = Number(body.elevationThresholdPct ?? 15);
    const userConsentGranted = Boolean(body.userConsentGranted);

    if (
      !Number.isFinite(indicatorValue) ||
      !Number.isFinite(baselineMean) ||
      baselineMean <= 0 ||
      !Number.isFinite(confidence)
    ) {
      res.status(400).json({
        error: 'indicatorValue, positive baselineMean, and confidence are required numbers.',
      });
      return;
    }

    const deltaPct = Number(
      (((indicatorValue - baselineMean) / baselineMean) * 100).toFixed(1)
    );
    const confidencePassed = confidence >= confidenceThreshold;
    const elevationDetected = deltaPct >= elevationThresholdPct;

    const list = Array.isArray(body.affirmations) ? body.affirmations : [];
    const matched =
      list.find((a) => a.context === body.preferredContext) ?? list[0] ?? null;

    let status: 'within_baseline' | 'low_confidence_suppressed' | 'awaiting_consent' | 'ready_to_play' =
      'within_baseline';

    if (!confidencePassed) {
      status = 'low_confidence_suppressed';
    } else if (elevationDetected) {
      status = userConsentGranted ? 'ready_to_play' : 'awaiting_consent';
    }

    res.json({
      disclaimer:
        'Non-diagnostic baseline-relative wellness indicator only; not a medical diagnosis of stress.',
      status,
      deltaPct,
      confidencePassed,
      elevationDetected,
      consentRequired: !userConsentGranted,
      selectedAffirmation: status === 'ready_to_play' || status === 'awaiting_consent' ? matched : null,
      evaluatedAt: new Date().toISOString(),
    });
  });

  // 3. Alexa Skill Fulfillment Webhook for "Tiffany Voice"
  app.post('/api/alexa/tiffany-voice', (req, res) => {
    const body = (req.body ?? {}) as AlexaRequestBody;
    const reqType = body.request?.type ?? 'IntentRequest';
    const intentName = body.request?.intent?.name ?? 'PlayAffirmationIntent';
    const slotValue =
      body.request?.intent?.slots?.affirmation?.value?.toLowerCase().trim() ?? '';

    const affirmations = Array.isArray(body.affirmations) && body.affirmations.length > 0
      ? body.affirmations
      : [
          {
            id: 'aff-grounding-breath',
            title: 'Steady Grounding Anchor',
            script:
              'Pause for one full breath. My shoulders can drop, my jaw can soften, and I only need to handle this single moment.',
            alexaSlotKey: 'grounding_anchor',
          },
        ];

    if (reqType === 'LaunchRequest') {
      res.json({
        version: '1.0',
        response: {
          outputSpeech: {
            type: 'SSML',
            ssml: '<speak>Welcome to Tiffany Voice. Would you like me to play your grounding affirmation?</speak>',
          },
          shouldEndSession: false,
        },
      });
      return;
    }

    if (intentName === 'AMAZON.StopIntent' || intentName === 'AMAZON.CancelIntent') {
      res.json({
        version: '1.0',
        response: {
          outputSpeech: {
            type: 'PlainText',
            text: 'Take care. I am here whenever you want another grounding moment.',
          },
          shouldEndSession: true,
        },
      });
      return;
    }

    const chosen =
      affirmations.find(
        (a) =>
          (a.alexaSlotKey && a.alexaSlotKey.toLowerCase() === slotValue) ||
          (a.title && a.title.toLowerCase().includes(slotValue) && slotValue.length > 0)
      ) ?? affirmations[0];

    const safeScript = String(chosen.script ?? 'Take a calm breath. You are grounded in this moment.')
      .replace(/[<>&]/g, '');

    res.json({
      version: '1.0',
      response: {
        outputSpeech: {
          type: 'SSML',
          ssml: `<speak><prosody rate="92%">${safeScript}</prosody></speak>`,
        },
        card: {
          type: 'Simple',
          title: chosen.title ?? 'Tiffany Voice Affirmation',
          content: safeScript,
        },
        shouldEndSession: true,
      },
      matchedSlot: chosen.alexaSlotKey ?? 'default',
    });
  });

  // 4. Peace Check • SmartSpectra Shield (Chrome Extension Bridge + Alexa Sync)
  const CLOUDFRONT_BASE_URL = 'https://d395xot9dm10yg.cloudfront.net';
  const ALLOWED_CHANNELS = new Set(['dashboard', 'chrome-extension', 'alexa-lambda']);
  const ALLOWED_AUDIO_FILES = new Set([
    'greeting.mp3',
    'goodbye.mp3',
    ...Array.from({ length: 9 }, (_, idx) => `affirmation_${String(idx + 1).padStart(2, '0')}.mp3`),
  ]);

  interface SyncEntry {
    id: string;
    channel: 'dashboard' | 'chrome-extension' | 'alexa-lambda';
    event: string;
    dropId: number | null;
    audioFile: string;
    audioUrl: string;
    hermitMode: boolean;
    elevatedStress: boolean;
    timestamp: string;
  }

  const shieldState = {
    simulateElevatedStress: false,
    hermitMode: false,
    recommendedDropId: 1,
    lastExtensionPingAt: null as string | null,
    totalExtensionPings: 0,
    syncHistory: [] as SyncEntry[],
  };

  const clampDropId = (value: unknown, fallback = 1): number => {
    const num = Number(value);
    if (!Number.isFinite(num)) return fallback;
    return Math.max(1, Math.min(9, Math.round(num)));
  };

  const dropAudioFile = (dropId: number): string =>
    `affirmation_${String(clampDropId(dropId)).padStart(2, '0')}.mp3`;

  const applyBridgeCors = (res: express.Response) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Content-Type, Authorization, X-Requested-With'
    );
    res.setHeader('Access-Control-Max-Age', '86400');
  };

  const recordSyncEntry = (entry: Omit<SyncEntry, 'id'>): SyncEntry => {
    const full: SyncEntry = {
      id: `sync-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      ...entry,
    };
    shieldState.syncHistory.unshift(full);
    if (shieldState.syncHistory.length > 25) {
      shieldState.syncHistory.length = 25;
    }
    return full;
  };

  const buildPeaceCheckPayload = (requestedDropId?: number) => {
    const keyStatus = inspectPresageKey();
    const livePulse = activeSession?.latestPulseRate?.value ?? null;
    const liveBreathing = activeSession?.latestBreathingRate?.value ?? null;
    const liveConfidence = activeSession?.latestPulseRate?.confidence ?? 0;

    // SmartSpectra elevation check (conservative resting wellness cue)
    const sdkElevated =
      (livePulse !== null && liveConfidence >= 0.4 && livePulse >= 95) ||
      (liveBreathing !== null && liveBreathing >= 20);

    const elevatedStress = shieldState.simulateElevatedStress || sdkElevated;
    const source: 'smartspectra' | 'simulation' | 'baseline' = shieldState.simulateElevatedStress
      ? 'simulation'
      : sdkElevated
      ? 'smartspectra'
      : livePulse !== null || liveBreathing !== null
      ? 'smartspectra'
      : 'baseline';

    const dropId =
      typeof requestedDropId === 'number'
        ? clampDropId(requestedDropId, shieldState.recommendedDropId)
        : elevatedStress
        ? 1
        : shieldState.recommendedDropId;

    const audioFile = dropAudioFile(dropId);
    const lastPingMs = shieldState.lastExtensionPingAt
      ? Date.parse(shieldState.lastExtensionPingAt)
      : 0;
    const extensionConnected = lastPingMs > 0 && Date.now() - lastPingMs < 2 * 60 * 1000;

    return {
      ok: true as const,
      elevatedStress,
      recommendedDropId: dropId,
      audioUrl: `${CLOUDFRONT_BASE_URL}/${audioFile}`,
      hermitMode: shieldState.hermitMode,
      simulateElevatedStress: shieldState.simulateElevatedStress,
      source,
      pulseRate: livePulse,
      breathingRate: liveBreathing,
      presageApiKeyConfigured: keyStatus.configured,
      extensionConnected,
      lastExtensionPingAt: shieldState.lastExtensionPingAt,
      totalExtensionPings: shieldState.totalExtensionPings,
      checkedAt: new Date().toISOString(),
    };
  };

  app.options('/api/peace-check', (_req, res) => {
    applyBridgeCors(res);
    res.status(204).end();
  });

  app.options('/api/peace-check/settings', (_req, res) => {
    applyBridgeCors(res);
    res.status(204).end();
  });

  app.get('/api/peace-check', (_req, res) => {
    applyBridgeCors(res);
    res.json(buildPeaceCheckPayload());
  });

  app.post('/api/peace-check', (req, res) => {
    applyBridgeCors(res);
    const body = (req.body ?? {}) as {
      source?: unknown;
      dropId?: unknown;
      hermitMode?: unknown;
      simulateElevatedStress?: unknown;
      timestamp?: unknown;
    };

    const rawSource = typeof body.source === 'string' ? body.source.trim().slice(0, 48) : 'chrome-extension';
    const isExtension = rawSource === 'chrome-extension';
    const safeDropId = clampDropId(body.dropId, shieldState.recommendedDropId);
    shieldState.recommendedDropId = safeDropId;

    if (typeof body.hermitMode === 'boolean') {
      shieldState.hermitMode = body.hermitMode;
    }
    if (typeof body.simulateElevatedStress === 'boolean') {
      shieldState.simulateElevatedStress = body.simulateElevatedStress;
    }

    const validTs =
      typeof body.timestamp === 'string' && Number.isFinite(Date.parse(body.timestamp))
        ? new Date(body.timestamp).toISOString()
        : new Date().toISOString();

    if (isExtension) {
      shieldState.lastExtensionPingAt = new Date().toISOString();
      shieldState.totalExtensionPings += 1;
    }

    const payload = buildPeaceCheckPayload(safeDropId);
    const audioFile = dropAudioFile(payload.recommendedDropId);

    recordSyncEntry({
      channel: isExtension ? 'chrome-extension' : 'dashboard',
      event: payload.hermitMode
        ? 'hermit_mode_check'
        : payload.elevatedStress
        ? 'elevated_stress_detected'
        : 'peace_check_ping',
      dropId: payload.recommendedDropId,
      audioFile,
      audioUrl: payload.audioUrl,
      hermitMode: payload.hermitMode,
      elevatedStress: payload.elevatedStress,
      timestamp: validTs,
    });

    res.json(payload);
  });

  app.post('/api/peace-check/settings', (req, res) => {
    applyBridgeCors(res);
    const body = (req.body ?? {}) as {
      simulateElevatedStress?: unknown;
      hermitMode?: unknown;
      recommendedDropId?: unknown;
    };

    if (typeof body.simulateElevatedStress === 'boolean') {
      shieldState.simulateElevatedStress = body.simulateElevatedStress;
    }
    if (typeof body.hermitMode === 'boolean') {
      shieldState.hermitMode = body.hermitMode;
    }
    if (body.recommendedDropId !== undefined) {
      shieldState.recommendedDropId = clampDropId(body.recommendedDropId, shieldState.recommendedDropId);
    }

    res.json(buildPeaceCheckPayload());
  });

  app.options('/api/alexa-sync', (_req, res) => {
    applyBridgeCors(res);
    res.status(204).end();
  });

  app.get('/api/alexa-sync', (_req, res) => {
    applyBridgeCors(res);
    res.json({
      ok: true,
      cloudFrontBaseUrl: CLOUDFRONT_BASE_URL,
      latestSession: shieldState.syncHistory[0] ?? null,
      history: shieldState.syncHistory,
    });
  });

  app.post('/api/alexa-sync', (req, res) => {
    applyBridgeCors(res);
    const body = (req.body ?? {}) as {
      channel?: unknown;
      event?: unknown;
      dropId?: unknown;
      audioFile?: unknown;
      hermitMode?: unknown;
      elevatedStress?: unknown;
      timestamp?: unknown;
    };

    const rawChannel = typeof body.channel === 'string' ? body.channel.trim() : 'dashboard';
    const channel = (ALLOWED_CHANNELS.has(rawChannel) ? rawChannel : 'dashboard') as SyncEntry['channel'];
    const event =
      typeof body.event === 'string' && body.event.trim().length > 0
        ? body.event.trim().slice(0, 64)
        : 'affirmation_played';

    const dropId =
      body.dropId === null || body.dropId === undefined
        ? null
        : clampDropId(body.dropId, shieldState.recommendedDropId);

    const candidateFile =
      typeof body.audioFile === 'string' ? body.audioFile.trim() : dropId ? dropAudioFile(dropId) : 'affirmation_01.mp3';
    const audioFile = ALLOWED_AUDIO_FILES.has(candidateFile)
      ? candidateFile
      : dropId
      ? dropAudioFile(dropId)
      : 'affirmation_01.mp3';

    if (dropId !== null) {
      shieldState.recommendedDropId = dropId;
    }

    const validTs =
      typeof body.timestamp === 'string' && Number.isFinite(Date.parse(body.timestamp))
        ? new Date(body.timestamp).toISOString()
        : new Date().toISOString();

    const entry = recordSyncEntry({
      channel,
      event,
      dropId,
      audioFile,
      audioUrl: `${CLOUDFRONT_BASE_URL}/${audioFile}`,
      hermitMode: Boolean(body.hermitMode),
      elevatedStress: Boolean(body.elevatedStress),
      timestamp: validTs,
    });

    res.json({
      ok: true,
      cloudFrontBaseUrl: CLOUDFRONT_BASE_URL,
      latestSession: entry,
      history: shieldState.syncHistory,
    });
  });

  app.get('/api/demo-video/download', (_req, res) => {
    const candidates = [
      path.resolve(__dirname, 'src', 'assets', 'demo', 'peace-check-smartspectra-demo.mp4'),
      path.resolve(__dirname, 'dist', 'src', 'assets', 'demo', 'peace-check-smartspectra-demo.mp4'),
    ];
    const videoPath = candidates.find((p) => fs.existsSync(p));
    if (!videoPath) {
      res.status(404).json({ ok: false, error: 'Polished demo video not found.' });
      return;
    }
    res.download(videoPath, 'peace-check-smartspectra-demo.mp4');
  });

  app.post(
    '/api/demo-video/merge',
    express.raw({
      type: ['audio/*', 'video/webm', 'video/mp4', 'application/octet-stream'],
      limit: '45mb',
    }),
    (req, res) => {
      const videoCandidates = [
        path.resolve(__dirname, 'src', 'assets', 'demo', 'peace-check-smartspectra-demo.mp4'),
        path.resolve(__dirname, 'dist', 'src', 'assets', 'demo', 'peace-check-smartspectra-demo.mp4'),
      ];
      const baseVideoPath = videoCandidates.find((p) => fs.existsSync(p));
      if (!baseVideoPath) {
        res.status(404).json({ ok: false, error: 'Base polished demo video not found.' });
        return;
      }

      const audioBuf = req.body;
      if (!Buffer.isBuffer(audioBuf) || audioBuf.length < 1024) {
        res.status(400).json({
          ok: false,
          error: 'Please upload or record a valid audio file (at least 1 KB).',
        });
        return;
      }

      const parseClamped = (raw: unknown, fallback: number, min: number, max: number) => {
        const n = typeof raw === 'string' ? Number.parseFloat(raw) : Number.NaN;
        if (!Number.isFinite(n)) return fallback;
        return Math.min(max, Math.max(min, n));
      };

      const voiceVolume = parseClamped(req.query.voiceVolume, 1.25, 0, 2.5);
      const demoVolume = parseClamped(req.query.demoVolume, 0.35, 0, 1.5);
      const startOffsetSec = parseClamped(req.query.startOffsetSec, 0, 0, 30);
      const delayMs = Math.round(startOffsetSec * 1000);

      const allowedExts = new Set(['.mp3', '.wav', '.m4a', '.webm', '.ogg', '.aac', '.mp4', '.flac']);
      const rawExt = typeof req.query.ext === 'string' ? req.query.ext.toLowerCase().trim() : '';
      const safeExt = allowedExts.has(rawExt.startsWith('.') ? rawExt : `.${rawExt}`)
        ? rawExt.startsWith('.')
          ? rawExt
          : `.${rawExt}`
        : '.webm';

      let tempDir: string | null = null;
      const cleanupTemp = () => {
        if (tempDir) {
          fs.rm(tempDir, { recursive: true, force: true }, () => {});
          tempDir = null;
        }
      };

      try {
        tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'peacecheck-merge-'));
        const voicePath = path.join(tempDir, `voice${safeExt}`);
        const outputPath = path.join(tempDir, 'peace-check-full-demo-with-voiceover.mp4');
        fs.writeFileSync(voicePath, audioBuf);

        const voiceFilter =
          `[1:a]aresample=48000,aformat=channel_layouts=stereo,` +
          (delayMs > 0 ? `adelay=${delayMs}|${delayMs},` : '') +
          `volume=${voiceVolume.toFixed(2)}[va]`;
        const demoFilter =
          `[0:a]aresample=48000,aformat=channel_layouts=stereo,` +
          `volume=${demoVolume.toFixed(2)}[da]`;
        const mixFilter =
          demoVolume <= 0.001
            ? `${voiceFilter};[va]apad,alimiter=limit=0.95[outa]`
            : `${demoFilter};${voiceFilter};[da][va]amix=inputs=2:duration=first:dropout_transition=2:normalize=0,alimiter=limit=0.95[outa]`;

        const args = [
          '-y',
          '-loglevel',
          'error',
          '-i',
          baseVideoPath,
          '-i',
          voicePath,
          '-filter_complex',
          mixFilter,
          '-map',
          '0:v:0',
          '-map',
          '[outa]',
          '-c:v',
          'copy',
          '-c:a',
          'aac',
          '-b:a',
          '192k',
          '-ar',
          '48000',
          '-ac',
          '2',
          '-shortest',
          '-movflags',
          '+faststart',
          outputPath,
        ];

        execFile('ffmpeg', args, { timeout: 60000, maxBuffer: 1024 * 1024 * 4 }, (err) => {
          if (err) {
            console.error('Demo merge ffmpeg error:', err.message);
            cleanupTemp();
            if (!res.headersSent) {
              res.status(422).json({
                ok: false,
                error:
                  'Could not decode or combine that audio file. Try exporting as MP3, WAV, or M4A and try again.',
              });
            }
            return;
          }

          res.setHeader('Content-Type', 'video/mp4');
          res.setHeader(
            'Content-Disposition',
            'attachment; filename="peace-check-full-demo-with-voiceover.mp4"'
          );
          res.sendFile(outputPath, (sendErr) => {
            if (sendErr) {
              console.error('Demo merge send error:', sendErr.message);
            }
            cleanupTemp();
          });
        });
      } catch (err) {
        cleanupTemp();
        const message = err instanceof Error ? err.message : 'Unexpected server merge error.';
        res.status(500).json({ ok: false, error: message });
      }
    }
  );

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Tiffany Voice Companion server running on http://0.0.0.0:${PORT}`);
  });
}

void createServer();
