const PEACE_CHECK_URL = "http://localhost:3000/api/peace-check";
const CLOUDFRONT_BASE = "https://d395xot9dm10yg.cloudfront.net";

const drops = [
  {
    dropId: 1,
    text: "I don't have to be at the finish line to be worthy of my peace. God is turning every ounce of this pain into power in real time.",
    verse: "“We are hard pressed on every side, but not crushed; perplexed, but not in despair.” — 2 Corinthians 4:8"
  },
  {
    dropId: 2,
    text: "Hermit mode isn't hiding—it's construction. I protect my energy without guilt while God rebuilds me behind closed doors.",
    verse: "“Be still, and know that I am God.” — Psalm 46:10"
  },
  {
    dropId: 3,
    text: "Secret eyes cannot stop an open door. I refuse to shrink just to make insecure people comfortable.",
    verse: "“No weapon forged against you will prevail, and you will refute every tongue that accuses you.” — Isaiah 54:17"
  },
  {
    dropId: 4,
    text: "I release the need to explain myself to people committed to misunderstanding me. My fruit speaks for itself.",
    verse: "“Above all else, guard your heart, for everything you do flows from it.” — Proverbs 4:23"
  },
  {
    dropId: 5,
    text: "What was meant to bury me only planted me for my next level. My hands are clean and my next chapter is blessed.",
    verse: "“You intended to harm me, but God intended it for good.” — Genesis 50:20"
  }
];

const affirmationEl = document.getElementById("affirmation");
const scriptureEl = document.getElementById("scripture");
const newBtn = document.getElementById("newBtn");
const hermitBtn = document.getElementById("hermitBtn");
const statusEl = document.getElementById("status");
const playBtn = document.getElementById("playBtn");

const audioPlayer = new Audio();
let currentDrop = drops[0];
let currentAudioUrl = `${CLOUDFRONT_BASE}/affirmation_01.mp3`;

function getAudioUrlForDrop(dropId) {
  const padded = String(Math.max(1, Math.min(9, dropId))).padStart(2, "0");
  return `${CLOUDFRONT_BASE}/affirmation_${padded}.mp3`;
}

function setStatus(message, isElevated = false) {
  if (!statusEl) return;
  statusEl.textContent = message;
  statusEl.dataset.state = isElevated ? "elevated" : "normal";
}

function showRandomDrop() {
  const pool =
    drops.length > 1
      ? drops.filter((d) => d.dropId !== currentDrop.dropId)
      : drops;
  currentDrop = pool[Math.floor(Math.random() * pool.length)];
  currentAudioUrl = getAudioUrlForDrop(currentDrop.dropId);
  affirmationEl.textContent = currentDrop.text;
  scriptureEl.textContent = currentDrop.verse;
  return currentDrop;
}

async function setActiveTabBlur(shouldBlur) {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id || /^(chrome|edge|about):/i.test(tab.url || "")) return;
  try {
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      args: [Boolean(shouldBlur)],
      func: (blur) => {
        document.body.style.filter = blur ? "blur(8px)" : "none";
      }
    });
  } catch {
    // Ignore restricted browser pages (e.g., Chrome Web Store, chrome://)
  }
}

async function toggleActiveTabBlur() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id || /^(chrome|edge|about):/i.test(tab.url || "")) return null;
  try {
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => {
        const nextBlur = document.body.style.filter !== "blur(8px)";
        document.body.style.filter = nextBlur ? "blur(8px)" : "none";
        return nextBlur;
      }
    });
    return Boolean(result);
  } catch {
    return null;
  }
}

async function playCurrentAudio() {
  try {
    audioPlayer.pause();
    audioPlayer.src = currentAudioUrl;
    audioPlayer.currentTime = 0;
    await audioPlayer.play();
    setStatus("Playing affirmation audio");
  } catch {
    setStatus("Tap Play Affirmation to stream audio.");
  }
}

async function runPeaceCheck(dropId, hermitMode) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 2500);

  const payload = {
    source: "chrome-extension",
    dropId,
    timestamp: new Date().toISOString()
  };

  // Only send hermitMode when explicitly toggled so opening the popup
  // does not accidentally clear Hermit Mode enabled from the dashboard.
  if (typeof hermitMode === "boolean") {
    payload.hermitMode = hermitMode;
  }

  try {
    const res = await fetch(PEACE_CHECK_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: controller.signal
    });
    if (!res.ok) throw new Error("Bridge offline");
    const data = await res.json();

    if (data.audioUrl) {
      currentAudioUrl = data.audioUrl;
    }

    if (data.elevatedStress || data.hermitMode) {
      await setActiveTabBlur(true);
      setStatus(
        data.elevatedStress
          ? "Elevated stress detected — Hermit Mode on"
          : "SmartSpectra synced — Hermit Mode on",
        true
      );
    } else {
      setStatus("SmartSpectra connected");
    }

    return data;
  } catch {
    setStatus("Standalone mode (local server offline)");
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

newBtn.addEventListener("click", () => {
  const next = showRandomDrop();
  void runPeaceCheck(next.dropId);
});

hermitBtn.addEventListener("click", async () => {
  const isBlurred = await toggleActiveTabBlur();
  await runPeaceCheck(currentDrop.dropId, isBlurred ?? undefined);
  if (isBlurred) {
    await playCurrentAudio();
  } else {
    audioPlayer.pause();
  }
});

if (playBtn) {
  playBtn.addEventListener("click", () => {
    void playCurrentAudio();
  });
}

const initialDrop = showRandomDrop();
void runPeaceCheck(initialDrop.dropId);
