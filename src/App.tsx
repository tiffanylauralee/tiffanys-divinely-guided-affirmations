import React, { useEffect, useRef, useState } from 'react';
import {
  Activity,
  CheckSquare,
  Laptop,
  Mic,
  Shield,
  Square,
  Volume2,
} from 'lucide-react';
import { BaselineMonitor } from './components/BaselineMonitor';
import { EnvironmentVerifier } from './components/EnvironmentVerifier';
import { MilestoneTracker } from './components/MilestoneTracker';
import { PeaceCheckShield } from './components/PeaceCheckShield';
import { VoiceStudio } from './components/VoiceStudio';
import {
  DEFAULT_BASELINE_PROFILE,
  INITIAL_AFFIRMATIONS,
  INITIAL_ENV_STATE,
  INITIAL_MILESTONES,
} from './data/defaults';
import {
  AffirmationItem,
  BaselineProfile,
  EnvironmentCheckState,
  MilestoneItem,
  NavSection,
} from './types';
import {
  deleteAudioClip,
  getAudioClip,
  playWarmChime,
  speakAffirmationFallback,
  stopAllSpeech,
} from './utils/audioStorage';

const STORAGE_KEYS = {
  affirmations: 'tvc_affirmations_v1',
  baseline: 'tvc_baseline_v1',
  env: 'tvc_env_v1',
  milestones: 'tvc_milestones_v1',
};

function loadFromStorage<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export default function App() {
  const [activeSection, setActiveSection] = useState<NavSection>('shield');

  const [affirmations, setAffirmations] = useState<AffirmationItem[]>(() =>
    loadFromStorage(STORAGE_KEYS.affirmations, INITIAL_AFFIRMATIONS)
  );
  const [baseline, setBaseline] = useState<BaselineProfile>(() =>
    loadFromStorage(STORAGE_KEYS.baseline, DEFAULT_BASELINE_PROFILE)
  );
  const [envState, setEnvState] = useState<EnvironmentCheckState>(() =>
    loadFromStorage(STORAGE_KEYS.env, INITIAL_ENV_STATE)
  );
  const [milestones, setMilestones] = useState<MilestoneItem[]>(() =>
    loadFromStorage(STORAGE_KEYS.milestones, INITIAL_MILESTONES)
  );

  const [playingAffirmationId, setPlayingAffirmationId] = useState<string | null>(null);
  const audioElRef = useRef<HTMLAudioElement | null>(null);
  const audioUrlRef = useRef<string | null>(null);

  useEffect(() => {
    localStorage.setItem(STORAGE_KEYS.affirmations, JSON.stringify(affirmations));
  }, [affirmations]);

  useEffect(() => {
    localStorage.setItem(STORAGE_KEYS.baseline, JSON.stringify(baseline));
  }, [baseline]);

  useEffect(() => {
    localStorage.setItem(STORAGE_KEYS.env, JSON.stringify(envState));
  }, [envState]);

  useEffect(() => {
    localStorage.setItem(STORAGE_KEYS.milestones, JSON.stringify(milestones));
  }, [milestones]);

  const stopPlayback = () => {
    if (audioElRef.current) {
      audioElRef.current.pause();
      audioElRef.current.currentTime = 0;
      audioElRef.current = null;
    }
    if (audioUrlRef.current) {
      URL.revokeObjectURL(audioUrlRef.current);
      audioUrlRef.current = null;
    }
    stopAllSpeech();
    setPlayingAffirmationId(null);
  };

  useEffect(() => {
    return () => {
      stopPlayback();
    };
  }, []);

  const handlePlayAffirmation = async (item: AffirmationItem) => {
    stopPlayback();
    setPlayingAffirmationId(item.id);

    setAffirmations((prev) =>
      prev.map((a) => (a.id === item.id ? { ...a, playCount: a.playCount + 1 } : a))
    );

    try {
      const clipBlob = await getAudioClip(item.id);
      if (clipBlob) {
        playWarmChime();
        const url = URL.createObjectURL(clipBlob);
        audioUrlRef.current = url;
        const audio = new Audio(url);
        audioElRef.current = audio;
        audio.onended = () => stopPlayback();
        audio.onerror = () => stopPlayback();
        await audio.play();
        return;
      }
    } catch {
      // Fall back to voice synthesis preview if IndexedDB clip fails
    }

    speakAffirmationFallback(
      item.script,
      () => setPlayingAffirmationId(item.id),
      () => setPlayingAffirmationId(null)
    );
  };

  const handleAddAffirmation = (item: AffirmationItem) => {
    setAffirmations((prev) => [item, ...prev]);
  };

  const handleUpdateAffirmation = (updated: AffirmationItem) => {
    setAffirmations((prev) => prev.map((a) => (a.id === updated.id ? updated : a)));
  };

  const handleDeleteAffirmation = async (id: string) => {
    if (playingAffirmationId === id) {
      stopPlayback();
    }
    await deleteAudioClip(id).catch(() => {});
    setAffirmations((prev) => prev.filter((a) => a.id !== id));
  };

  const handleToggleMilestone = (id: string) => {
    setMilestones((prev) =>
      prev.map((m) => (m.id === id ? { ...m, completed: !m.completed } : m))
    );
  };

  const handleUpdateMilestoneNotes = (id: string, notes: string) => {
    setMilestones((prev) => prev.map((m) => (m.id === id ? { ...m, notes } : m)));
  };

  const navItems: { id: NavSection; label: string; icon: React.ReactNode }[] = [
    {
      id: 'environment',
      label: 'Environment & SDK',
      icon: <Laptop className="h-4 w-4 shrink-0" />,
    },
    {
      id: 'monitor',
      label: 'Baseline Monitor',
      icon: <Activity className="h-4 w-4 shrink-0" />,
    },
    {
      id: 'shield',
      label: 'Peace Check Shield',
      icon: <Shield className="h-4 w-4 shrink-0" />,
    },
    {
      id: 'studio',
      label: 'Tiffany Voice Studio',
      icon: <Mic className="h-4 w-4 shrink-0" />,
    },
    {
      id: 'milestone',
      label: 'Milestone 1',
      icon: <CheckSquare className="h-4 w-4 shrink-0" />,
    },
  ];

  const sectionTitleMap: Record<NavSection, string> = {
    environment: 'Environment & SmartSpectra SDK Setup',
    monitor: 'Baseline-Relative Monitor & Consent',
    shield: 'Peace Check • SmartSpectra Shield',
    studio: 'Tiffany Voice Affirmation Studio',
    milestone: 'Milestone 1 Roadmap & Contract',
  };

  const activePlayingItem = affirmations.find((a) => a.id === playingAffirmationId);

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col lg:flex-row">
      {/* Sidebar Navigation */}
      <aside className="lg:w-64 shrink-0 border-b lg:border-b-0 lg:border-r border-slate-200 bg-white flex flex-col justify-between">
        <div>
          <div className="px-5 py-4 border-b border-slate-100">
            <span className="font-display text-base font-bold tracking-tight text-slate-900 whitespace-nowrap">
              Tiffany Voice Companion
            </span>
          </div>

          <nav
            aria-label="Workspace sections"
            className="p-3 flex lg:flex-col gap-1 overflow-x-auto"
          >
            {navItems.map((item) => {
              const active = activeSection === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveSection(item.id)}
                  className={`flex items-center gap-2.5 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    active
                      ? 'bg-teal-50 text-teal-800'
                      : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                  }`}
                >
                  {item.icon}
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>
        </div>

        {/* Active Playback Mini-Control in Sidebar Footer */}
        <div className="hidden lg:block p-4 border-t border-slate-100">
          {activePlayingItem ? (
            <div className="rounded-lg border border-teal-200 bg-teal-50/70 p-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-teal-800">Now Playing</span>
                <button
                  type="button"
                  onClick={stopPlayback}
                  className="inline-flex items-center gap-1 rounded bg-white border border-slate-200 px-2 py-0.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  <Square className="h-3 w-3" />
                  Stop
                </button>
              </div>
              <p className="text-xs font-semibold text-slate-900 truncate">
                {activePlayingItem.title}
              </p>
            </div>
          ) : (
            <div className="flex items-center gap-2 text-xs text-slate-500">
              <Volume2 className="h-4 w-4 text-slate-400 shrink-0" />
              <span className="truncate">
                {affirmations.length} affirmations ready
              </span>
            </div>
          )}
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="bg-white border-b border-slate-200 px-6 py-4 flex items-center justify-between gap-8">
          <h1 className="font-display text-lg font-semibold text-slate-900 truncate">
            {sectionTitleMap[activeSection]}
          </h1>
          <button
            type="button"
            onClick={() =>
              setActiveSection(activeSection === 'studio' ? 'monitor' : 'studio')
            }
            className="rounded-lg bg-teal-700 px-4 py-2 text-xs font-medium text-white hover:bg-teal-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {activeSection === 'studio' ? 'Open Baseline Monitor' : 'Record Affirmation'}
          </button>
        </header>

        <main className="flex-1 p-6 max-w-6xl w-full mx-auto">
          {activeSection === 'monitor' && (
            <BaselineMonitor
              affirmations={affirmations}
              baseline={baseline}
              onUpdateBaseline={setBaseline}
              onPlayAffirmation={handlePlayAffirmation}
              playingAffirmationId={playingAffirmationId}
              onStopPlayback={stopPlayback}
            />
          )}

          {activeSection === 'shield' && <PeaceCheckShield />}

          {activeSection === 'studio' && (
            <VoiceStudio
              affirmations={affirmations}
              onAddAffirmation={handleAddAffirmation}
              onUpdateAffirmation={handleUpdateAffirmation}
              onDeleteAffirmation={handleDeleteAffirmation}
              onPlayAffirmation={handlePlayAffirmation}
              onStopPlayback={stopPlayback}
              playingAffirmationId={playingAffirmationId}
            />
          )}

          {activeSection === 'environment' && (
            <EnvironmentVerifier
              envState={envState}
              onUpdateEnvState={setEnvState}
            />
          )}

          {activeSection === 'milestone' && (
            <MilestoneTracker
              milestones={milestones}
              onToggleMilestone={handleToggleMilestone}
              onUpdateNotes={handleUpdateMilestoneNotes}
              envState={envState}
              baseline={baseline}
              affirmations={affirmations}
            />
          )}
        </main>

        <footer className="border-t border-slate-200 bg-white px-6 py-4">
          <div className="max-w-6xl mx-auto flex flex-col lg:flex-row lg:items-center lg:justify-between gap-1.5 text-xs text-slate-500">
            <p>
              <strong className="font-semibold text-slate-700">Wellbeing Notice:</strong>{' '}
              Peace Check • SmartSpectra Shield is designed strictly for general mindfulness, stress awareness, and digital wellbeing—not medical diagnosis, treatment, or clinical decision-making.
            </p>
            <p className="shrink-0 whitespace-nowrap">
              Opt-in camera only · No video or biometric data stored.
            </p>
          </div>
        </footer>
      </div>
    </div>
  );
}
