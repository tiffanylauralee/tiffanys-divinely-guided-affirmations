import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Copy,
  Mic,
  Play,
  Plus,
  Square,
  Trash2,
  Upload,
} from 'lucide-react';
import { AffirmationContext, AffirmationItem } from '../types';
import { saveAudioClip } from '../utils/audioStorage';

interface VoiceStudioProps {
  affirmations: AffirmationItem[];
  onAddAffirmation: (item: AffirmationItem) => void;
  onUpdateAffirmation: (item: AffirmationItem) => void;
  onDeleteAffirmation: (id: string) => void;
  onPlayAffirmation: (item: AffirmationItem) => void;
  onStopPlayback: () => void;
  playingAffirmationId: string | null;
}

const CONTEXT_OPTIONS: AffirmationContext[] = [
  'Grounding',
  'Reset',
  'Focus',
  'Evening Unwind',
];

export const VoiceStudio: React.FC<VoiceStudioProps> = ({
  affirmations,
  onAddAffirmation,
  onUpdateAffirmation,
  onDeleteAffirmation,
  onPlayAffirmation,
  onStopPlayback,
  playingAffirmationId,
}) => {
  const [filterContext, setFilterContext] = useState<'All' | AffirmationContext>('All');
  const [title, setTitle] = useState('');
  const [script, setScript] = useState('');
  const [context, setContext] = useState<AffirmationContext>('Grounding');
  const [alexaSlotKey, setAlexaSlotKey] = useState('');

  // Recording state
  const [isRecording, setIsRecording] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [recordedBlob, setRecordedBlob] = useState<Blob | null>(null);
  const [recorderError, setRecorderError] = useState<string | null>(null);
  const [micLevel, setMicLevel] = useState(0);

  // Alexa JSON copy & webhook test state
  const [copiedAlexaJson, setCopiedAlexaJson] = useState(false);
  const [alexaWebhookResponse, setAlexaWebhookResponse] = useState<string | null>(null);
  const [testingWebhook, setTestingWebhook] = useState(false);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const streamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const levelRafRef = useRef<number | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const uploadTargetIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (!isRecording) return;
    const timer = window.setInterval(() => {
      setRecordingSeconds((s) => s + 1);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [isRecording]);

  useEffect(() => {
    return () => {
      if (levelRafRef.current) cancelAnimationFrame(levelRafRef.current);
      streamRef.current?.getTracks().forEach((t) => t.stop());
      audioCtxRef.current?.close().catch(() => {});
    };
  }, []);

  const stopRecorderCleanup = () => {
    if (levelRafRef.current) {
      cancelAnimationFrame(levelRafRef.current);
      levelRafRef.current = null;
    }
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    audioCtxRef.current?.close().catch(() => {});
    audioCtxRef.current = null;
    setMicLevel(0);
  };

  const handleStartRecording = async () => {
    setRecorderError(null);
    setRecordedBlob(null);

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setRecorderError(
        'Microphone recording is unavailable in this browser context. You can upload an audio file instead.'
      );
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;

      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (AudioCtx) {
        const audioCtx = new AudioCtx();
        audioCtxRef.current = audioCtx;
        const source = audioCtx.createMediaStreamSource(stream);
        const analyser = audioCtx.createAnalyser();
        analyser.fftSize = 128;
        source.connect(analyser);
        const data = new Uint8Array(analyser.frequencyBinCount);
        const updateMeter = () => {
          analyser.getByteTimeDomainData(data);
          let maxDev = 0;
          for (let i = 0; i < data.length; i++) {
            const dev = Math.abs(data[i] - 128) / 128;
            if (dev > maxDev) maxDev = dev;
          }
          setMicLevel(Math.min(100, Math.round(maxDev * 220)));
          levelRafRef.current = requestAnimationFrame(updateMeter);
        };
        updateMeter();
      }

      const recorder = new MediaRecorder(stream);
      chunksRef.current = [];
      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) chunksRef.current.push(e.data);
      };
      recorder.onstop = () => {
        const blob = new Blob(chunksRef.current, { type: recorder.mimeType || 'audio/webm' });
        setRecordedBlob(blob);
        stopRecorderCleanup();
      };

      mediaRecorderRef.current = recorder;
      recorder.start();
      setRecordingSeconds(0);
      setIsRecording(true);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Microphone permission denied.';
      setRecorderError(`Unable to start microphone (${message}).`);
      stopRecorderCleanup();
    }
  };

  const handleStopRecording = () => {
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop();
    }
    setIsRecording(false);
  };

  const handleSaveNewAffirmation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !script.trim()) return;

    const id = `aff-${Date.now()}`;
    const cleanSlot =
      alexaSlotKey.trim() ||
      title
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_|_$/g, '');

    if (recordedBlob) {
      await saveAudioClip(id, recordedBlob);
    }

    const newItem: AffirmationItem = {
      id,
      title: title.trim(),
      script: script.trim(),
      context,
      alexaSlotKey: cleanSlot,
      durationSec: recordedBlob ? Math.max(2, recordingSeconds) : Math.max(6, Math.round(script.trim().split(/\s+/).length / 2.2)),
      hasCustomAudio: Boolean(recordedBlob),
      audioSourceType: recordedBlob ? 'recorded' : 'tts-fallback',
      createdAt: new Date().toISOString(),
      playCount: 0,
    };

    onAddAffirmation(newItem);
    setTitle('');
    setScript('');
    setAlexaSlotKey('');
    setRecordedBlob(null);
    setRecordingSeconds(0);
  };

  const handleUploadTrigger = (targetId: string) => {
    uploadTargetIdRef.current = targetId;
    fileInputRef.current?.click();
  };

  const handleFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    const targetId = uploadTargetIdRef.current;
    e.target.value = '';
    if (!file || !targetId) return;

    const existing = affirmations.find((a) => a.id === targetId);
    if (!existing) return;

    await saveAudioClip(targetId, file);
    onUpdateAffirmation({
      ...existing,
      hasCustomAudio: true,
      audioSourceType: 'uploaded',
    });
  };

  const filteredAffirmations = useMemo(() => {
    if (filterContext === 'All') return affirmations;
    return affirmations.filter((a) => a.context === filterContext);
  }, [affirmations, filterContext]);

  const alexaInteractionPayload = useMemo(() => {
    return JSON.stringify(
      {
        skillName: 'Tiffany Voice',
        intent: 'PlayAffirmationIntent',
        slots: affirmations.map((a) => ({
          slotValue: a.alexaSlotKey,
          context: a.context,
          title: a.title,
          audioMode: a.hasCustomAudio ? 'recorded_clip' : 'alexa_polly_ssml',
        })),
      },
      null,
      2
    );
  }, [affirmations]);

  const handleCopyAlexaJson = async () => {
    await navigator.clipboard.writeText(alexaInteractionPayload);
    setCopiedAlexaJson(true);
    setTimeout(() => setCopiedAlexaJson(false), 1800);
  };

  const handleTestAlexaWebhook = async () => {
    setTestingWebhook(true);
    try {
      const target = filteredAffirmations[0] ?? affirmations[0];
      const res = await fetch('/api/alexa/tiffany-voice', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          request: {
            type: 'IntentRequest',
            intent: {
              name: 'PlayAffirmationIntent',
              slots: {
                affirmation: { value: target?.alexaSlotKey ?? 'grounding_anchor' },
              },
            },
          },
          affirmations,
        }),
      });
      const json = await res.json();
      setAlexaWebhookResponse(JSON.stringify(json, null, 2));
    } catch {
      setAlexaWebhookResponse('Unable to reach /api/alexa/tiffany-voice.');
    } finally {
      setTestingWebhook(false);
    }
  };

  return (
    <div className="space-y-6">
      <input
        ref={fileInputRef}
        type="file"
        accept="audio/*"
        onChange={handleFileSelected}
        className="hidden"
      />

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Recorded Affirmations Library */}
        <div className="lg:col-span-7 space-y-4">
          <div className="rounded-xl border border-slate-200 bg-white p-5">
            <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-100">
              <div>
                <h2 className="text-base font-semibold text-slate-900">
                  Tiffany Voice Affirmation Library
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Record your own voice clip or attach an existing audio file to any affirmation slot.
                </p>
              </div>
              <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg overflow-x-auto">
                {(['All', ...CONTEXT_OPTIONS] as const).map((ctx) => (
                  <button
                    key={ctx}
                    type="button"
                    onClick={() => setFilterContext(ctx)}
                    className={`px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      filterContext === ctx
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {ctx}
                  </button>
                ))}
              </div>
            </div>

            {filteredAffirmations.length === 0 ? (
              <div className="py-10 text-center">
                <p className="text-sm font-medium text-slate-700">
                  No affirmations in this category yet.
                </p>
                <p className="text-xs text-slate-500 mt-1">
                  Use the studio recorder on the right to create your first recording.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {filteredAffirmations.map((item) => {
                  const isPlaying = playingAffirmationId === item.id;
                  return (
                    <div key={item.id} className="py-4 first:pt-4 last:pb-1 space-y-2.5">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <h3 className="text-sm font-semibold text-slate-900">
                            {item.title}
                          </h3>
                          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-500">
                            <span>{item.context}</span>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono">{item.alexaSlotKey}</span>
                            <span aria-hidden="true">·</span>
                            <span className="tabular-nums">{item.durationSec}s</span>
                            <span aria-hidden="true">·</span>
                            <span>
                              {item.hasCustomAudio
                                ? item.audioSourceType === 'recorded'
                                  ? 'Recorded Voice'
                                  : 'Uploaded Audio'
                                : 'Voice Preview Fallback'}
                            </span>
                          </div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          {isPlaying ? (
                            <button
                              type="button"
                              onClick={onStopPlayback}
                              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                            >
                              <Square className="h-3.5 w-3.5" />
                              Stop
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => onPlayAffirmation(item)}
                              className="inline-flex items-center gap-1.5 rounded-lg bg-teal-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-teal-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                            >
                              <Play className="h-3.5 w-3.5" />
                              Play
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => handleUploadTrigger(item.id)}
                            title="Attach audio file"
                            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                          >
                            <Upload className="h-3.5 w-3.5" />
                            Attach Audio
                          </button>
                          <button
                            type="button"
                            onClick={() => onDeleteAffirmation(item.id)}
                            aria-label={`Delete ${item.title}`}
                            className="inline-flex items-center justify-center rounded-lg border border-slate-200 bg-white p-1.5 text-slate-500 hover:text-rose-600 hover:border-rose-200 transition-colors cursor-pointer"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>

                      <p className="text-sm text-slate-600 leading-relaxed">
                        &ldquo;{item.script}&rdquo;
                      </p>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Right: Voice Recorder + Alexa Skill Mapping */}
        <div className="lg:col-span-5 space-y-6">
          <form
            onSubmit={handleSaveNewAffirmation}
            className="rounded-xl border border-slate-200 bg-white p-5 space-y-4"
          >
            <div>
              <h3 className="text-base font-semibold text-slate-900">
                Record New Tiffany Voice Clip
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Saved clips persist locally in your browser so you can test playback right away.
              </p>
            </div>

            {/* Mic Recorder Box */}
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 space-y-3">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <p className="text-xs font-medium text-slate-800">
                    {isRecording
                      ? 'Recording Microphone'
                      : recordedBlob
                      ? 'Audio Clip Ready'
                      : 'Microphone Standby'}
                  </p>
                  <p className="text-xs font-mono tabular-nums text-slate-500">
                    {String(Math.floor(recordingSeconds / 60)).padStart(2, '0')}:
                    {String(recordingSeconds % 60).padStart(2, '0')}
                  </p>
                </div>

                {isRecording ? (
                  <button
                    type="button"
                    onClick={handleStopRecording}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-rose-700 transition-colors cursor-pointer"
                  >
                    <Square className="h-3.5 w-3.5" />
                    Stop Recording
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={handleStartRecording}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-800 hover:bg-slate-100 transition-colors cursor-pointer"
                  >
                    <Mic className="h-3.5 w-3.5 text-teal-700" />
                    {recordedBlob ? 'Re-record' : 'Start Recording'}
                  </button>
                )}
              </div>

              {/* Input Level Bar */}
              <div className="h-1.5 w-full rounded-full bg-slate-200 overflow-hidden">
                <div
                  className="h-full bg-teal-600 transition-all duration-75"
                  style={{ width: `${micLevel}%` }}
                />
              </div>

              {recorderError && (
                <p className="text-xs text-amber-800">{recorderError}</p>
              )}
            </div>

            <div className="space-y-3">
              <div>
                <label
                  htmlFor="aff-title"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Affirmation Title
                </label>
                <input
                  id="aff-title"
                  type="text"
                  required
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="e.g., Afternoon Calm Check-In"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-600"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="aff-context"
                    className="block text-xs font-medium text-slate-700 mb-1"
                  >
                    Trigger Context
                  </label>
                  <select
                    id="aff-context"
                    value={context}
                    onChange={(e) => setContext(e.target.value as AffirmationContext)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-600"
                  >
                    {CONTEXT_OPTIONS.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="aff-slot"
                    className="block text-xs font-medium text-slate-700 mb-1"
                  >
                    Alexa Slot Key
                  </label>
                  <input
                    id="aff-slot"
                    type="text"
                    value={alexaSlotKey}
                    onChange={(e) => setAlexaSlotKey(e.target.value)}
                    placeholder="auto_generated"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-600"
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="aff-script"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Spoken Script
                </label>
                <textarea
                  id="aff-script"
                  required
                  rows={3}
                  value={script}
                  onChange={(e) => setScript(e.target.value)}
                  placeholder="Write the exact phrase recorded for Tiffany Voice..."
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-600"
                />
              </div>
            </div>

            <button
              type="submit"
              className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-teal-700 px-4 py-2.5 text-sm font-medium text-white hover:bg-teal-800 transition-colors cursor-pointer"
            >
              <Plus className="h-4 w-4" />
              Save to Affirmation Library
            </button>
          </form>

          {/* Alexa Skill Slot Mapping Inspector */}
          <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  Tiffany Voice Alexa Skill Mapping
                </h3>
                <p className="text-xs text-slate-500">
                  Intent and slot payload synced with your active library
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={handleTestAlexaWebhook}
                  disabled={testingWebhook}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-teal-700 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-teal-800 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {testingWebhook ? 'Testing...' : 'Test Webhook'}
                </button>
                <button
                  type="button"
                  onClick={handleCopyAlexaJson}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {copiedAlexaJson ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-teal-700" />
                      Copied
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5" />
                      Copy JSON
                    </>
                  )}
                </button>
              </div>
            </div>
            <pre className="max-h-52 overflow-auto rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs font-mono text-slate-800 leading-relaxed">
              {alexaInteractionPayload}
            </pre>
            {alexaWebhookResponse && (
              <div className="space-y-1.5 pt-2 border-t border-slate-100">
                <p className="text-xs font-medium text-slate-700">
                  Live Response from POST /api/alexa/tiffany-voice
                </p>
                <pre className="max-h-44 overflow-auto rounded-lg border border-teal-200 bg-teal-50/50 p-3 text-xs font-mono text-slate-800 leading-relaxed">
                  {alexaWebhookResponse}
                </pre>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
