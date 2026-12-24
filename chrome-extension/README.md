# Peace Check & Reframe (Chrome Extension — Manifest V3)

Companion browser extension for **Peace Check • SmartSpectra Shield** (Tiffany Voice / Healing Out Loud).

## Load Unpacked in Chrome

1. Open Chrome and navigate to `chrome://extensions`.
2. Turn **Developer mode** ON (top right).
3. Click **Load unpacked** and select this `chrome-extension/` folder.
4. Click the **Peace Check & Reframe** icon in your toolbar to test:
   - **New Word & Verse** — rotates through the 5 grounding affirmations and scriptures and syncs the selected `dropId` with the local bridge.
   - **Play Affirmation** — streams the matching pre-recorded MP3 from `https://d395xot9dm10yg.cloudfront.net`.
   - **Toggle Hermit Mode** — soft-blurs the active tab (`blur(8px)`), plays the affirmation audio, and syncs the state with `http://localhost:3000/api/peace-check`.

If the local web app isn't running, the extension automatically continues in **standalone mode** with all affirmations, scripture, CloudFront audio, and tab-blur controls.
