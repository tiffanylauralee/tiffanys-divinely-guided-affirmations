# Peace Check • SmartSpectra Shield

Part of the **Tiffany Voice / Healing Out Loud** wellness ecosystem, **Peace Check • SmartSpectra Shield** connects contactless wellness sensing from `@smartspectra/node-sdk` with a Manifest V3 Chrome extension (*Peace Check & Reframe*) and the live *Tiffany's Voice* Amazon Alexa skill.

> **Wellbeing Notice:** This project is designed strictly for general mindfulness, stress awareness, and digital wellbeing. It is **not** intended for medical diagnosis, treatment, or clinical decision-making.

## What's Inside

- **Web App & SmartSpectra Bridge (React 19 + Vite + Express + `@smartspectra/node-sdk`)**
  - **Environment & SDK:** Verifies Node.js/camera readiness, server-side `PRESAGE_API_KEY` presence, and runs a live SmartSpectra SDK probe (including Vulkan GPU availability).
  - **Baseline Monitor:** Opt-in camera monitoring via `@smartspectra/node-sdk` (with a browser optical estimate fallback when GPU/Vulkan drivers are unavailable) and a customizable **Guided Breathing Pacer** ring.
  - **Peace Check Shield:** Dashboard displaying pulse/breathing status, **Simulate Elevated Stress** toggle, full-screen **Hermit Mode** reset overlay, a CloudFront player for all 11 audio tracks (`greeting.mp3`, `affirmation_01.mp3`–`affirmation_09.mp3`, `goodbye.mp3`), a Chrome extension handshake tester, and the live Alexa sync feed.
  - **Tiffany Voice Studio:** Record, upload, manage, and preview affirmation clips stored locally in your browser.
  - **Milestone 1:** Interactive setup, consent, and integration checklist.
- **Chrome Extension (`chrome-extension/` — Manifest V3)**
  - One-click **Hermit Mode** (`filter: blur(8px)` on the active tab), 5 grounding affirmations and scriptures, CloudFront MP3 playback, live sync with `/api/peace-check`, auto-blur on elevated stress, and graceful offline standalone mode.
- **Alexa Skill Sync (`/api/alexa-sync`)**
  - Lightweight session feed aligning the web dashboard, Chrome extension, and the live *"Tiffany's Voice"* AWS Lambda Alexa skill via the shared CloudFront audio library (`https://d395xot9dm10yg.cloudfront.net`).

## Requirements

- **Node.js 20+**
- A Presage developer API key from [smartspectra.presagetech.com](https://smartspectra.presagetech.com)
- Webcam (optional for UI/simulation testing; required for live SmartSpectra signals)
- Google Chrome (for loading the unpacked extension)

## Quick Setup

### 1. Run the Web App & SmartSpectra Bridge

```bash
git clone <YOUR_GITHUB_REPO_URL>
cd <YOUR_PROJECT_FOLDER>
npm install
cp .env.example .env
```

Edit `.env` and add your server-side API key (never prefix with `VITE_`):

```env
PRESAGE_API_KEY="your_presage_api_key_here"
```

Start the dev server on `http://localhost:3000`:

```bash
npm run dev
```

*(Other useful scripts: `npm run lint` runs `tsc --noEmit`, `npm run build` builds the frontend bundle.)*

### 2. Load the Chrome Extension (Unpacked)

1. Open Chrome and go to `chrome://extensions`.
2. Turn **Developer mode** ON (top right).
3. Click **Load unpacked** and select the `chrome-extension/` folder from this repository.
4. Click the **Peace Check & Reframe** icon in your toolbar to test:
   - **New Word & Verse** — rotates through the 5 affirmations & scriptures and pings `/api/peace-check`.
   - **Play Affirmation** — streams the matching MP3 from CloudFront.
   - **Toggle Hermit Mode** — blurs the active tab (`8px`), plays affirmation audio, and syncs state with the dashboard.

## Bridge API Routes

All bridge routes enable CORS for `chrome-extension://` requests:

| Endpoint | Methods | Purpose |
| --- | --- | --- |
| `/api/peace-check` | `OPTIONS`, `GET`, `POST` | Chrome extension handshake; returns `{ ok, elevatedStress, recommendedDropId, audioUrl, hermitMode, ... }` |
| `/api/peace-check/settings` | `OPTIONS`, `POST` | Updates `simulateElevatedStress`, `hermitMode`, and `recommendedDropId` |
| `/api/alexa-sync` | `OPTIONS`, `GET`, `POST` | Logs and lists up to 25 recent in-memory session events across dashboard, Chrome extension, and Alexa |

## Consent and Data Handling

- **Explicit Opt-In Camera Consent:** Camera sensing in the **Baseline Monitor** only starts when the user explicitly triggers a session. Users can also test the full workflow without a camera using the **Simulate Elevated Stress** toggle.
- **No Video or Biometric Storage:** Webcam frames are processed transiently in memory during an active session and are never recorded, saved to disk, or persisted to a database.
- **Minimal Session Metadata & Automatic Deletion:** Only non-identifying session events (selected drop ID, timestamp, channel, and Hermit Mode state) are kept temporarily in memory (capped at 25 entries) and cleared automatically when the server restarts. Affirmation clips recorded in **Tiffany Voice Studio** remain local in the browser (`IndexedDB`) and can be deleted anytime.
- **SDK Telemetry & API Key Isolation:** `PRESAGE_API_KEY` stays strictly in the server's `.env` file and is never exposed to the browser or Chrome extension. `@smartspectra/node-sdk` communicates with Presage only as required for API key authentication and SDK operation.
- **External Services:** Pre-recorded MP3 affirmations stream directly from Amazon CloudFront (`https://d395xot9dm10yg.cloudfront.net`). No personal or biometric data is sent to CloudFront, advertisers, or third-party AI services.
