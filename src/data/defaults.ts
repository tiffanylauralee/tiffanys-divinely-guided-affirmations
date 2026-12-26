import {
  AffirmationItem,
  BaselineProfile,
  CloudFrontAudioTrack,
  EnvironmentCheckState,
  MilestoneItem,
} from '../types';

export const INITIAL_AFFIRMATIONS: AffirmationItem[] = [
  {
    id: 'aff-grounding-breath',
    title: 'Steady Grounding Anchor',
    script:
      'Pause for one full breath. My shoulders can drop, my jaw can soften, and I only need to handle this single moment.',
    context: 'Grounding',
    alexaSlotKey: 'grounding_anchor',
    durationSec: 11,
    hasCustomAudio: false,
    audioSourceType: 'tts-fallback',
    createdAt: '2026-12-01T09:00:00Z',
    playCount: 0,
  },
  {
    id: 'aff-midday-reset',
    title: 'Mid-Day Pace Reset',
    script:
      'Urgency is not the same as importance. I am allowed to move deliberately and protect my focus.',
    context: 'Reset',
    alexaSlotKey: 'midday_reset',
    durationSec: 9,
    hasCustomAudio: false,
    audioSourceType: 'tts-fallback',
    createdAt: '2026-12-02T14:15:00Z',
    playCount: 0,
  },
  {
    id: 'aff-clear-focus',
    title: 'Clear Signal Focus',
    script:
      'I trust my preparation. One step at a time is enough to bring clarity to complex work.',
    context: 'Focus',
    alexaSlotKey: 'clear_focus',
    durationSec: 8,
    hasCustomAudio: false,
    audioSourceType: 'tts-fallback',
    createdAt: '2026-12-04T11:30:00Z',
    playCount: 0,
  },
  {
    id: 'aff-evening-unwind',
    title: 'End-of-Day Release',
    script:
      'Today is complete. Whatever remains unfinished can wait safely until tomorrow while I rest.',
    context: 'Evening Unwind',
    alexaSlotKey: 'evening_release',
    durationSec: 10,
    hasCustomAudio: false,
    audioSourceType: 'tts-fallback',
    createdAt: '2026-12-05T19:45:00Z',
    playCount: 0,
  },
];

export const DEFAULT_BASELINE_PROFILE: BaselineProfile = {
  calibratedAt: null,
  restingMean: 100.0,
  restingStdDev: 4.5,
  sampleCount: 0,
  confidenceThreshold: 0.70,
  elevationThresholdPct: 15,
};

export const INITIAL_ENV_STATE: EnvironmentCheckState = {
  cpuArch: 'unknown',
  osDistro: '',
  nodeVersion: '',
  electronVersion: '',
  cameraDeviceFound: null,
  crostiniEnabled: true,
  presageAccountReady: false,
  presageApiKeyConfigured: false,
  rawTerminalOutput: '',
  lastCheckedAt: null,
};

export const INITIAL_MILESTONES: MilestoneItem[] = [
  {
    id: 'm1-arch',
    phase: 'Environment',
    title: 'Verify Lenovo Chromebook Linux architecture (x86_64 or aarch64)',
    acceptanceCriteria:
      'Confirm uname -m is x86_64 or aarch64 (not armv7l) before installing SmartSpectra native bindings.',
    completed: false,
    notes: '',
  },
  {
    id: 'm1-node-electron',
    phase: 'Environment',
    title: 'Confirm Node.js >= 20 and Electron >= 28 in Crostini',
    acceptanceCriteria:
      'node -v prints v20.x+ and npx electron -v prints v28.x+ inside the Linux container.',
    completed: false,
    notes: '',
  },
  {
    id: 'm1-camera-passthrough',
    phase: 'Environment',
    title: 'Validate webcam access inside Linux container (/dev/video0)',
    acceptanceCriteria:
      'Chromebook integrated webcam enumerates cleanly in Electron / Chromium with adequate frame rate.',
    completed: false,
    notes: '',
  },
  {
    id: 'm1-presage-key',
    phase: 'Environment',
    title: 'Register Presage developer account and configure PRESAGE_API_KEY',
    acceptanceCriteria:
      'Generate API key at smartspectra.presagetech.com, store PRESAGE_API_KEY in root .env, and keep it out of client bundles.',
    completed: false,
    notes: '',
  },
  {
    id: 'm1-baseline-calibration',
    phase: 'Signal & Consent',
    title: 'Capture 30-second resting baseline indicator',
    acceptanceCriteria:
      'Compute personal resting mean and variance instead of using fixed medical thresholds.',
    completed: false,
    notes: '',
  },
  {
    id: 'm1-confidence-gate',
    phase: 'Signal & Consent',
    title: 'Enforce confidence check (>= 0.70) and non-diagnostic disclosure',
    acceptanceCriteria:
      'Suppress affirmation triggers during low light or motion artifacts and show clear wellness-only wording.',
    completed: false,
    notes: '',
  },
  {
    id: 'm1-consent-trigger',
    phase: 'Signal & Consent',
    title: 'Implement explicit user consent before affirmation playback',
    acceptanceCriteria:
      'User reviews or pre-authorizes affirmation trigger before audio starts.',
    completed: false,
    notes: '',
  },
  {
    id: 'm1-tiffany-voice-playback',
    phase: 'Tiffany Voice',
    title: 'Connect recorded Tiffany Voice affirmation selection and playback',
    acceptanceCriteria:
      'Select matching affirmation slot for current context and play recorded voice clip reliably.',
    completed: false,
    notes: '',
  },
];

export const CHROMEBOOK_DIAGNOSTIC_COMMANDS = [
  {
    id: 'cmd-bundle',
    label: 'All-in-One Environment Check',
    description: 'Run this single command in your Chromebook Linux terminal and paste the output below.',
    command:
      'echo "ARCH=$(uname -m)"; grep -E "^(NAME|VERSION_ID)=" /etc/os-release; echo "NODE=$(node -v 2>/dev/null || echo missing)"; echo "ELECTRON=$(npx --no-install electron -v 2>/dev/null || echo missing)"; ls /dev/video* 2>/dev/null || echo "CAM=none"',
  },
  {
    id: 'cmd-node-nvm',
    label: 'Install Node.js 20 LTS (via nvm, if missing)',
    description: 'Use if node -v is below v20 or not installed in Crostini.',
    command:
      'curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.1/install.sh | bash && nvm install 20 && node -v',
  },
  {
    id: 'cmd-electron-check',
    label: 'Verify Electron >= 28 & SmartSpectra prerequisites',
    description: 'Checks installed Electron binary and C++/build essentials on Debian/Ubuntu.',
    command: 'sudo apt-get update && sudo apt-get install -y build-essential v4l-utils && v4l2-ctl --list-devices',
  },
];

export const AFFIRMATION_DROP_COPY: Record<
  number,
  { affirmationText: string; scripture: string }
> = {
  1: {
    affirmationText:
      "I don't have to be at the finish line to be worthy of my peace. God is turning every ounce of this pain into power in real time.",
    scripture:
      '“We are hard pressed on every side, but not crushed; perplexed, but not in despair.” — 2 Corinthians 4:8',
  },
  2: {
    affirmationText:
      "Hermit mode isn't hiding—it's construction. I protect my energy without guilt while God rebuilds me behind closed doors.",
    scripture: '“Be still, and know that I am God.” — Psalm 46:10',
  },
  3: {
    affirmationText:
      'Secret eyes cannot stop an open door. I refuse to shrink just to make insecure people comfortable.',
    scripture:
      '“No weapon forged against you will prevail, and you will refute every tongue that accuses you.” — Isaiah 54:17',
  },
  4: {
    affirmationText:
      'I release the need to explain myself to people committed to misunderstanding me. My fruit speaks for itself.',
    scripture:
      '“Above all else, guard your heart, for everything you do flows from it.” — Proverbs 4:23',
  },
  5: {
    affirmationText:
      'What was meant to bury me only planted me for my next level. My hands are clean and my next chapter is blessed.',
    scripture:
      '“You intended to harm me, but God intended it for good.” — Genesis 50:20',
  },
  6: {
    affirmationText:
      'I inhale steady grace and exhale every anxious thought. Peace is my anchor in the middle of the storm.',
    scripture:
      '“Peace I leave with you; my peace I give you.” — John 14:27',
  },
  7: {
    affirmationText:
      'I am allowed to pause, soften my shoulders, and trust the pace God set for my life.',
    scripture:
      '“Come to me, all you who are weary and burdened, and I will give you rest.” — Matthew 11:28',
  },
  8: {
    affirmationText:
      'Every delay is protection, not denial. I move forward with calm courage and a clear mind.',
    scripture:
      '“For I know the plans I have for you,” declares the Lord, “plans to prosper you and not to harm you.” — Jeremiah 29:11',
  },
  9: {
    affirmationText:
      'My spirit is grounded, my heart is guarded, and I step back into my day walking in wisdom and peace.',
    scripture:
      '“And the peace of God, which transcends all understanding, will guard your hearts and your minds.” — Philippians 4:7',
  },
};

export const CLOUDFRONT_AUDIO_BASE_URL = 'https://d395xot9dm10yg.cloudfront.net';

export const CLOUDFRONT_AUDIO_TRACKS: CloudFrontAudioTrack[] = [
  {
    id: 'cf-greeting',
    dropId: null,
    label: 'Welcome Greeting',
    fileName: 'greeting.mp3',
    url: `${CLOUDFRONT_AUDIO_BASE_URL}/greeting.mp3`,
    category: 'greeting',
    affirmationText:
      'Welcome to your daily moment of calm. Take one slow breath in and let your spirit settle.',
  },
  ...Array.from({ length: 9 }, (_, idx) => {
    const num = idx + 1;
    const padded = String(num).padStart(2, '0');
    const copy = AFFIRMATION_DROP_COPY[num];
    return {
      id: `cf-aff-${padded}`,
      dropId: num,
      label: `Affirmation ${padded}`,
      fileName: `affirmation_${padded}.mp3`,
      url: `${CLOUDFRONT_AUDIO_BASE_URL}/affirmation_${padded}.mp3`,
      category: 'affirmation' as const,
      affirmationText: copy?.affirmationText,
      scripture: copy?.scripture,
    };
  }),
  {
    id: 'cf-goodbye',
    dropId: null,
    label: 'Closing Goodbye',
    fileName: 'goodbye.mp3',
    url: `${CLOUDFRONT_AUDIO_BASE_URL}/goodbye.mp3`,
    category: 'goodbye',
    affirmationText:
      'Carry this peace back into your day. You are grounded, protected, and restored.',
  },
];
