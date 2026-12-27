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
  { title: string; affirmationText: string; scripture: string }
> = {
  1: {
    title: 'Morning Protection',
    affirmationText:
      'I wake up covered, calm, and confident because God already went ahead of me to clear the path.',
    scripture:
      '“The Lord himself goes before you and will be with you; he will never leave you nor forsake you.” — Deuteronomy 31:8',
  },
  2: {
    title: 'Full Armor of God',
    affirmationText:
      'I put on the full armor of God today, and no weapon formed against my peace, my mind, or my focus shall prosper.',
    scripture:
      '“Put on the full armor of God, so that you can take your stand.” — Ephesians 6:11',
  },
  3: {
    title: 'Listening to God',
    affirmationText:
      'I speak directly to the Most High first, and I let His voice be the loudest voice I hear today.',
    scripture: '“Be still, and know that I am God.” — Psalm 46:10',
  },
  4: {
    title: 'Courage',
    affirmationText:
      'I have the courage, I have the bravery, and I will take the next step even if my voice shakes.',
    scripture:
      '“Be strong and courageous. Do not be afraid; do not be discouraged.” — Joshua 1:9',
  },
  5: {
    title: 'Protected Peace',
    affirmationText:
      'My circle is small. My peace is protected. And I do not give second chances to energy that does not align with my purpose.',
    scripture:
      '“Above all else, guard your heart, for everything you do flows from it.” — Proverbs 4:23',
  },
  6: {
    title: 'Emotional Independence',
    affirmationText:
      "I refuse to let anyone else's bad intentions or poor management dictate my emotional state or my future.",
    scripture:
      '“Peace I leave with you; my peace I give you.” — John 14:27',
  },
  7: {
    title: 'Abundant Life',
    affirmationText:
      'I am determined to have an abundant, beautiful life at any age. It is never too late to step into my true identity.',
    scripture:
      '“I have come that they may have life, and have it to the full.” — John 10:10',
  },
  8: {
    title: 'Divine Timing',
    affirmationText:
      'What is meant for me cannot be stolen, blocked, or delayed by anyone else. My gifts belong to me and God.',
    scripture:
      '“For I know the plans I have for you,” declares the Lord, “plans to prosper you and not to harm you.” — Jeremiah 29:11',
  },
  9: {
    title: 'Main Character',
    affirmationText:
      'I am the main character of the story God is writing, and I am walking completely out of the wilderness and straight into my vindication.',
    scripture:
      '“See, I am doing a new thing! Now it springs up; do you not perceive it?” — Isaiah 43:19',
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
      label: copy ? `${padded} · ${copy.title}` : `Affirmation ${padded}`,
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
