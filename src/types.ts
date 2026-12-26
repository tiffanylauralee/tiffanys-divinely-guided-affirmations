export type NavSection = 'monitor' | 'shield' | 'studio' | 'environment' | 'milestone';

export type AffirmationContext =
  | 'Grounding'
  | 'Reset'
  | 'Focus'
  | 'Evening Unwind';

export interface AffirmationItem {
  id: string;
  title: string;
  script: string;
  context: AffirmationContext;
  alexaSlotKey: string;
  durationSec: number;
  hasCustomAudio: boolean;
  audioSourceType: 'recorded' | 'uploaded' | 'tts-fallback';
  createdAt: string;
  playCount: number;
}

export interface SignalSample {
  timestamp: number;
  indicatorValue: number; // Normalized resting-relative unit (e.g., 100 = personal baseline)
  confidence: number; // 0.0 to 1.0
  lightingScore: number; // 0.0 to 1.0
  motionStability: number; // 0.0 to 1.0
}

export interface BaselineProfile {
  calibratedAt: string | null;
  restingMean: number;
  restingStdDev: number;
  sampleCount: number;
  confidenceThreshold: number; // Default 0.70
  elevationThresholdPct: number; // Default 15% above personal baseline
}

export type ArchSupportStatus = 'supported' | 'unsupported' | 'unknown';

export interface EnvironmentCheckState {
  cpuArch: 'x86_64' | 'aarch64' | 'armv7l' | 'unknown';
  osDistro: string;
  nodeVersion: string;
  electronVersion: string;
  cameraDeviceFound: boolean | null;
  crostiniEnabled: boolean;
  presageAccountReady: boolean;
  presageApiKeyConfigured: boolean;
  rawTerminalOutput: string;
  lastCheckedAt: string | null;
}

export interface MilestoneItem {
  id: string;
  phase: 'Environment' | 'Signal & Consent' | 'Tiffany Voice';
  title: string;
  acceptanceCriteria: string;
  completed: boolean;
  notes: string;
}

export interface SmartSpectraValidationEvent {
  code: number;
  codeName: string;
  hint: string;
  timestampUs: number;
}

export interface SmartSpectraSdkErrorEvent {
  code: number;
  codeName: string;
  message: string;
  retryable: boolean;
}

export interface SmartSpectraVerificationResult {
  nativeLoaded: boolean;
  sdkVersion: string | null;
  vulkanAvailable?: boolean;
  vulkanHint?: string | null;
  nativeCameras: {
    id: string;
    name: string | null;
    facing: string;
    lensType: string;
  }[];
  apiKeyPresent: boolean;
  usedLiveCameraFrame: boolean;
  frameDimensions: { width: number; height: number } | null;
  sessionStarted: boolean;
  statusHistory: { status: number; statusName: string }[];
  reachedStatus: number;
  reachedStatusName: string;
  authenticationOk: boolean;
  frameAccepted: boolean;
  frameSentThroughCount: number;
  validationEvents: SmartSpectraValidationEvent[];
  metricsReceived: boolean;
  latestPulseRate: { value: number; confidence: number; stable: boolean } | null;
  latestBreathingRate: { value: number; confidence: number; stable: boolean } | null;
  errors: SmartSpectraSdkErrorEvent[];
  summary: string;
  testedAt: string;
}

export interface SmartSpectraSessionSnapshot {
  active: boolean;
  sdkVersion: string | null;
  vulkanAvailable?: boolean;
  vulkanHint?: string | null;
  apiKeyPresent: boolean;
  processingStatus: number;
  processingStatusName: string;
  authenticationOk: boolean;
  framesSent: number;
  framesPassedThrough: number;
  effectiveFps?: number;
  sessionElapsedSec?: number;
  metricsCount: number;
  breathingTraceCount?: number;
  latestBreathingTrace?: number | null;
  latestValidation: SmartSpectraValidationEvent | null;
  latestPulseRate: { value: number; confidence: number; stable: boolean } | null;
  latestBreathingRate: { value: number; confidence: number; stable: boolean } | null;
  lastError: SmartSpectraSdkErrorEvent | null;
  updatedAt: string;
}

export interface CloudFrontAudioTrack {
  id: string;
  dropId: number | null;
  label: string;
  fileName: string;
  url: string;
  category: 'greeting' | 'affirmation' | 'goodbye';
  affirmationText?: string;
  scripture?: string;
}

export interface PeaceCheckResponse {
  ok: true;
  elevatedStress: boolean;
  recommendedDropId: number;
  audioUrl: string;
  hermitMode: boolean;
  simulateElevatedStress: boolean;
  source: 'smartspectra' | 'simulation' | 'baseline';
  pulseRate: number | null;
  breathingRate: number | null;
  presageApiKeyConfigured: boolean;
  extensionConnected: boolean;
  lastExtensionPingAt: string | null;
  totalExtensionPings: number;
  checkedAt: string;
}

export interface AlexaSyncEntry {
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

export interface AlexaSyncSnapshot {
  ok: true;
  cloudFrontBaseUrl: string;
  latestSession: AlexaSyncEntry | null;
  history: AlexaSyncEntry[];
}

