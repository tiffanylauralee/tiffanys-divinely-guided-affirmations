import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Download,
  Loader2,
  Mic,
  Square,
  Upload,
  Volume2,
  X,
} from 'lucide-react';

interface DemoVoiceoverModalProps {
  open: boolean;
  onClose: () => void;
}

interface ScriptCue {
  id: string;
  startSec: number;
  endSec: number;
  range: string;
  label: string;
  line: string;
  note?: string;
}

const DEMO_VIDEO_URL = '/src/assets/demo/peace-check-smartspectra-demo.mp4';

const SCRIPT_CUES: ScriptCue[] = [
  {
    id: 'intro',
    startSec: 0,
    endSec: 4.5,
    range: '0:00 – 0:04',
    label: 'Intro Card',
    line: 'Hi, welcome to Peace Check • SmartSpectra Shield.',
    note: 'Or leave a quiet breath before speaking on Clip 01.',
  },
  {
    id: 'c1',
    startSec: 4.5,
    endSec: 23.5,
    range: '0:04 – 0:23',
    label: '01 · Environment & SDK',
    line: "I'm Tiffany, creator of Peace Check • SmartSpectra Shield—an opt-in, non-medical digital wellbeing companion powered by the Presage SmartSpectra SDK. Right here you can see the Node SDK bridge running on Chrome OS with our server-side API key safely protected.",
  },
  {
    id: 'c2a',
    startSec: 23.5,
    endSec: 33.5,
    range: '0:23 – 0:33',
    label: '02 · Live Pulse & Breathing',
    line: 'In the Baseline Monitor, users explicitly opt in to camera access to view live pulse and breathing estimates alongside SmartSpectra validation cues.',
  },
  {
    id: 'c2b',
    startSec: 33.5,
    endSec: 43.5,
    range: '0:33 – 0:43',
    label: '02 · Guided Breathing Pacer',
    line: 'The animated 4-4-6 guided breathing pacer helps slow your breathing and reset calm whenever you need a break.',
  },
  {
    id: 'c3',
    startSec: 43.5,
    endSec: 56.5,
    range: '0:43 – 0:56',
    label: '03 · Hermit Mode & Tiffany’s Voice',
    line: 'In Peace Check Shield, Hermit Mode softens the screen and plays a divinely guided affirmation in my own voice from CloudFront.',
    note: 'Real affirmation_02.mp3 plays during this clip—keep Demo Volume at 30–50% or pause to let it shine.',
  },
  {
    id: 'c4',
    startSec: 56.5,
    endSec: 66.5,
    range: '0:56 – 1:06',
    label: '04 · One-Click Demo Simulation',
    line: 'Judges can test everything instantly with the one-click Trigger Demo Simulation button—no physical camera threshold wait required.',
  },
  {
    id: 'c5',
    startSec: 66.5,
    endSec: 91.5,
    range: '1:06 – 1:31',
    label: '05 · Consent & Live Auto-Play',
    line: 'Clicking Start Peace Check unlocks browser audio immediately so live SmartSpectra signals auto-play the next affirmation hands-free, with a manual Play / Next backup button always available.',
    note: 'Real affirmation_09.mp3 plays from ~1:18 to 1:30.',
  },
  {
    id: 'c6',
    startSec: 91.5,
    endSec: 113.5,
    range: '1:31 – 1:53',
    label: '06 · Extension & Alexa Sync',
    line: "Finally, our CORS bridge syncs live with the Manifest V3 Chrome extension via Send Test Handshake and logs events for the companion Alexa Skill, Tiffany's Voice.",
  },
  {
    id: 'outro',
    startSec: 113.5,
    endSec: 121,
    range: '1:53 – 2:00',
    label: 'Outro Card',
    line: 'Thanks for watching!',
  },
];

function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function getFileExtension(name: string, mime: string): string {
  const match = name.toLowerCase().match(/\.(mp3|wav|m4a|webm|ogg|aac|mp4|flac)$/);
  if (match) return `.${match[1]}`;
  if (mime.includes('mpeg') || mime.includes('mp3')) return '.mp3';
  if (mime.includes('wav')) return '.wav';
  if (mime.includes('mp4') || mime.includes('m4a') || mime.includes('aac')) return '.m4a';
  if (mime.includes('ogg')) return '.ogg';
  if (mime.includes('flac')) return '.flac';
  return '.webm';
}

export const DemoVoiceoverModal: React.FC<DemoVoiceoverModalProps> = ({ open, onClose }) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [currentTime, setCurrentTime] = useState(0);
  const [isRecording, setIsRecording] = useState(false);
  const [audioBlob, setAudioBlob] = useState<Blob | null>(null);
  const [audioName, setAudioName] = useState('');
  const [audioPreviewUrl, setAudioPreviewUrl] = useState<string | null>(null);

  const [voiceVolume, setVoiceVolume] = useState(1.25);
  const [demoVolume, setDemoVolume] = useState(0.35);
  const [startOffsetSec, setStartOffsetSec] = useState(0);

  const [merging, setMerging] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mergedVideoUrl, setMergedVideoUrl] = useState<string | null>(null);
  const [mergedSize, setMergedSize] = useState<number | null>(null);

  useEffect(() => {
    return () => {
      if (audioPreviewUrl) URL.revokeObjectURL(audioPreviewUrl);
    };
  }, [audioPreviewUrl]);

  useEffect(() => {
    return () => {
      if (mergedVideoUrl) URL.revokeObjectURL(mergedVideoUrl);
    };
  }, [mergedVideoUrl]);

  useEffect(() => {
    if (!open) {
      recorderRef.current?.stop();
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
      setIsRecording(false);
      videoRef.current?.pause();
    }
  }, [open]);

  const activeCueId = useMemo(() => {
    const found = SCRIPT_CUES.find((c) => currentTime >= c.startSec && currentTime < c.endSec);
    return found?.id ?? SCRIPT_CUES[0].id;
  }, [currentTime]);

  if (!open) return null;

  const setSelectedAudio = (blob: Blob, name: string) => {
    if (audioPreviewUrl) URL.revokeObjectURL(audioPreviewUrl);
    if (mergedVideoUrl) {
      URL.revokeObjectURL(mergedVideoUrl);
      setMergedVideoUrl(null);
      setMergedSize(null);
    }
    setAudioBlob(blob);
    setAudioName(name);
    setAudioPreviewUrl(URL.createObjectURL(blob));
    setError(null);
  };

  const handleFilePick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 45 * 1024 * 1024) {
      setError('Audio file is over 45 MB. Please trim or export it as MP3/M4A.');
      return;
    }
    setSelectedAudio(file, file.name);
  };

  const handleStartRecording = async () => {
    setError(null);
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setError('In-browser recording is unavailable here. Upload an MP3/M4A/WAV file instead.');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      chunksRef.current = [];

      const mime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : MediaRecorder.isTypeSupported('audio/webm')
        ? 'audio/webm'
        : '';

      const recorder = mime
        ? new MediaRecorder(stream, { mimeType: mime })
        : new MediaRecorder(stream);

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunksRef.current.push(ev.data);
      };

      recorder.onstop = () => {
        const blob = new Blob(chunksRef.current, { type: recorder.mimeType || 'audio/webm' });
        stream.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
        setIsRecording(false);
        if (blob.size >= 1024) {
          setSelectedAudio(blob, 'recorded-voiceover.webm');
        } else {
          setError('Recording was too short. Please try again.');
        }
      };

      recorderRef.current = recorder;
      recorder.start(250);
      setIsRecording(true);
      setStartOffsetSec(0);

      // Start synced demo video muted so the mic doesn't echo speaker audio
      const vid = videoRef.current;
      if (vid) {
        vid.currentTime = 0;
        vid.muted = true;
        void vid.play().catch(() => {});
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Microphone access denied.';
      setError(`Could not access microphone (${msg}). You can upload a recorded audio file instead.`);
    }
  };

  const handleStopRecording = () => {
    recorderRef.current?.stop();
    videoRef.current?.pause();
    if (videoRef.current) videoRef.current.muted = false;
  };

  const handleMerge = async () => {
    if (!audioBlob) {
      setError('Upload or record your voiceover audio first.');
      return;
    }

    setMerging(true);
    setError(null);
    if (mergedVideoUrl) {
      URL.revokeObjectURL(mergedVideoUrl);
      setMergedVideoUrl(null);
      setMergedSize(null);
    }

    try {
      const ext = getFileExtension(audioName, audioBlob.type);
      const params = new URLSearchParams({
        voiceVolume: String(voiceVolume),
        demoVolume: String(demoVolume),
        startOffsetSec: String(startOffsetSec),
        ext,
      });

      const res = await fetch(`/api/demo-video/merge?${params.toString()}`, {
        method: 'POST',
        headers: {
          'Content-Type': audioBlob.type || 'application/octet-stream',
        },
        body: audioBlob,
      });

      if (!res.ok) {
        let errText = 'Could not combine audio and video.';
        try {
          const json = (await res.json()) as { error?: string };
          if (json.error) errText = json.error;
        } catch {
          // keep fallback text
        }
        throw new Error(errText);
      }

      const outBlob = await res.blob();
      const outUrl = URL.createObjectURL(outBlob);
      setMergedVideoUrl(outUrl);
      setMergedSize(outBlob.size);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Merge failed.');
    } finally {
      setMerging(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-3 sm:p-6 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="voiceover-studio-title"
    >
      <div className="relative w-full max-w-5xl rounded-2xl border border-slate-200 bg-white shadow-2xl overflow-hidden max-h-[92vh] flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between gap-4 border-b border-slate-200 bg-teal-900 px-5 py-4 text-white">
          <div className="min-w-0">
            <h2 id="voiceover-studio-title" className="text-base font-semibold truncate">
              Combine Your Voiceover with the 2-Minute Demo Video
            </h2>
            <p className="text-xs text-teal-100 mt-0.5">
              Upload your recorded audio file or record live with the synced teleprompter, then download one ready-to-upload MP4 for judges.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close voiceover studio"
            className="rounded-lg p-1.5 text-teal-100 hover:bg-white/10 hover:text-white cursor-pointer shrink-0"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Body */}
        <div className="overflow-y-auto p-5 space-y-5">
          {error && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
              {error}
            </div>
          )}

          {/* Top Grid: Video Preview + Live Teleprompter */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            <div className="lg:col-span-7 space-y-3">
              <div className="rounded-xl overflow-hidden border border-slate-200 bg-slate-950 aspect-video">
                <video
                  ref={videoRef}
                  src={mergedVideoUrl ?? DEMO_VIDEO_URL}
                  controls
                  onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
                  className="w-full h-full object-contain"
                />
              </div>

              {mergedVideoUrl && (
                <div className="rounded-xl border border-teal-200 bg-teal-50 p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                  <div className="flex items-start gap-2.5 min-w-0">
                    <Check className="h-5 w-5 text-teal-700 shrink-0 mt-0.5" />
                    <div>
                      <p className="text-sm font-semibold text-teal-950">
                        Full Demo Ready! ({mergedSize ? formatBytes(mergedSize) : 'MP4'})
                      </p>
                      <p className="text-xs text-teal-800">
                        Preview it above, then download and upload straight to YouTube, Vimeo, or DEV.to.
                      </p>
                    </div>
                  </div>
                  <a
                    href={mergedVideoUrl}
                    download="peace-check-full-demo-with-voiceover.mp4"
                    className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-teal-700 px-4 py-2.5 text-xs font-semibold text-white hover:bg-teal-800 transition-colors whitespace-nowrap shrink-0"
                  >
                    <Download className="h-4 w-4" />
                    Download Full Demo (.mp4)
                  </a>
                </div>
              )}

              {/* Step 1: Upload or Record */}
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs font-semibold uppercase tracking-wide text-slate-600">
                    1. Add Your Voiceover Audio
                  </p>
                  {audioName && (
                    <span className="text-xs font-medium text-teal-700 truncate max-w-[260px]">
                      Selected: {audioName}
                      {audioBlob ? ` (${formatBytes(audioBlob.size)})` : ''}
                    </span>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2.5">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="audio/*,.mp3,.wav,.m4a,.webm,.ogg,.aac,.flac"
                    onChange={handleFilePick}
                    className="hidden"
                  />
                  <button
                    type="button"
                    disabled={isRecording || merging}
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-100 cursor-pointer disabled:opacity-60"
                  >
                    <Upload className="h-3.5 w-3.5" />
                    Upload Audio File (.mp3 / .m4a / .wav)
                  </button>

                  {!isRecording ? (
                    <button
                      type="button"
                      disabled={merging}
                      onClick={() => void handleStartRecording()}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-rose-700 cursor-pointer disabled:opacity-60"
                    >
                      <Mic className="h-3.5 w-3.5" />
                      Record Live with Video
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={handleStopRecording}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800 cursor-pointer"
                    >
                      <Square className="h-3.5 w-3.5 fill-current" />
                      Stop Recording
                    </button>
                  )}
                </div>

                {isRecording && (
                  <p className="text-xs text-rose-700 font-medium">
                    Recording microphone now while the demo video plays muted—read the highlighted lines on the right, then click Stop Recording.
                  </p>
                )}

                {audioPreviewUrl && (
                  <audio controls src={audioPreviewUrl} className="w-full h-9 pt-1" />
                )}
              </div>

              {/* Step 2: Volume Mix & Combine */}
              <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
                <p className="text-xs font-semibold uppercase tracking-wide text-slate-600 flex items-center gap-1.5">
                  <Volume2 className="h-3.5 w-3.5 text-teal-700" />
                  2. Audio Mix &amp; Combine
                </p>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs">
                  <label className="space-y-1 block">
                    <span className="flex justify-between font-medium text-slate-700">
                      <span>Voiceover</span>
                      <span>{Math.round(voiceVolume * 100)}%</span>
                    </span>
                    <input
                      type="range"
                      min={0}
                      max={2}
                      step={0.05}
                      value={voiceVolume}
                      onChange={(e) => setVoiceVolume(Number(e.target.value))}
                      className="w-full accent-teal-700"
                    />
                  </label>

                  <label className="space-y-1 block">
                    <span className="flex justify-between font-medium text-slate-700">
                      <span>Demo Affirmations</span>
                      <span>{Math.round(demoVolume * 100)}%</span>
                    </span>
                    <input
                      type="range"
                      min={0}
                      max={1.2}
                      step={0.05}
                      value={demoVolume}
                      onChange={(e) => setDemoVolume(Number(e.target.value))}
                      className="w-full accent-teal-700"
                    />
                  </label>

                  <label className="space-y-1 block">
                    <span className="flex justify-between font-medium text-slate-700">
                      <span>Start Delay</span>
                      <span>{startOffsetSec.toFixed(1)}s</span>
                    </span>
                    <input
                      type="range"
                      min={0}
                      max={10}
                      step={0.5}
                      value={startOffsetSec}
                      onChange={(e) => setStartOffsetSec(Number(e.target.value))}
                      className="w-full accent-teal-700"
                    />
                  </label>
                </div>

                <div className="pt-1 flex flex-wrap items-center justify-between gap-3">
                  <p className="text-[11px] text-slate-500">
                    Tip: Set <strong>Demo Affirmations</strong> to 0% if you only want your voiceover, or 30–40% to keep your CloudFront affirmations gently audible underneath.
                  </p>
                  <button
                    type="button"
                    disabled={!audioBlob || merging || isRecording}
                    onClick={() => void handleMerge()}
                    className="inline-flex items-center gap-2 rounded-lg bg-teal-700 px-4 py-2.5 text-xs font-semibold text-white hover:bg-teal-800 transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0"
                  >
                    {merging ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" />
                        Combining MP4…
                      </>
                    ) : (
                      <>
                        <Download className="h-4 w-4" />
                        Combine &amp; Create Full Demo (.mp4)
                      </>
                    )}
                  </button>
                </div>
              </div>
            </div>

            {/* Right Column: Live Synced Teleprompter Script */}
            <div className="lg:col-span-5 rounded-xl border border-slate-200 bg-slate-50 p-4 flex flex-col max-h-[540px]">
              <div className="pb-2.5 mb-2.5 border-b border-slate-200">
                <p className="text-xs font-semibold uppercase tracking-wide text-slate-700">
                  Synced Voiceover Script
                </p>
                <p className="text-[11px] text-slate-500">
                  Highlights automatically as the video plays. Click any cue to jump there.
                </p>
              </div>
              <div className="overflow-y-auto space-y-2 pr-1">
                {SCRIPT_CUES.map((cue) => {
                  const active = cue.id === activeCueId;
                  return (
                    <button
                      key={cue.id}
                      type="button"
                      onClick={() => {
                        if (videoRef.current) {
                          videoRef.current.currentTime = cue.startSec;
                          setCurrentTime(cue.startSec);
                        }
                      }}
                      className={`w-full text-left rounded-lg border px-3 py-2.5 transition-colors cursor-pointer ${
                        active
                          ? 'border-teal-500 bg-teal-50 shadow-xs'
                          : 'border-slate-200 bg-white hover:border-slate-300'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 text-[11px] font-semibold">
                        <span className={active ? 'text-teal-800' : 'text-slate-700'}>
                          {cue.label}
                        </span>
                        <span className="font-mono text-slate-500">{cue.range}</span>
                      </div>
                      <p className="text-xs text-slate-700 leading-relaxed mt-1">{cue.line}</p>
                      {cue.note && (
                        <p className="text-[11px] text-teal-700 mt-1">{cue.note}</p>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
