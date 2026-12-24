import React, { useMemo, useState } from 'react';
import { Check, Copy, Download } from 'lucide-react';
import {
  AffirmationItem,
  BaselineProfile,
  EnvironmentCheckState,
  MilestoneItem,
} from '../types';

interface MilestoneTrackerProps {
  milestones: MilestoneItem[];
  onToggleMilestone: (id: string) => void;
  onUpdateNotes: (id: string, notes: string) => void;
  envState: EnvironmentCheckState;
  baseline: BaselineProfile;
  affirmations: AffirmationItem[];
}

const PHASES: MilestoneItem['phase'][] = [
  'Environment',
  'Signal & Consent',
  'Tiffany Voice',
];

export const MilestoneTracker: React.FC<MilestoneTrackerProps> = ({
  milestones,
  onToggleMilestone,
  onUpdateNotes,
  envState,
  baseline,
  affirmations,
}) => {
  const [phaseFilter, setPhaseFilter] = useState<'All' | MilestoneItem['phase']>('All');
  const [copiedContract, setCopiedContract] = useState(false);

  const completedCount = milestones.filter((m) => m.completed).length;
  const totalCount = milestones.length;
  const progressPct = totalCount > 0 ? Math.round((completedCount / totalCount) * 100) : 0;

  const filteredMilestones = useMemo(() => {
    if (phaseFilter === 'All') return milestones;
    return milestones.filter((m) => m.phase === phaseFilter);
  }, [milestones, phaseFilter]);

  const contractPayload = useMemo(() => {
    const firstAffirmation = affirmations[0];
    return JSON.stringify(
      {
        disclaimer: 'non_diagnostic_baseline_indicator',
        reading: {
          baselineMean: baseline.restingMean,
          elevationThresholdPct: baseline.elevationThresholdPct,
          currentDeltaPct: 18.4,
          confidenceScore: 0.86,
          confidenceGatePassed: true,
        },
        consent: {
          cameraConsentGranted: true,
          playbackConsentPrompted: true,
          userApprovedPlayback: true,
        },
        tiffanyVoiceAction: {
          skillName: 'Tiffany Voice',
          affirmationId: firstAffirmation?.id ?? 'aff-grounding-breath',
          alexaSlotKey: firstAffirmation?.alexaSlotKey ?? 'grounding_anchor',
          playbackMode: firstAffirmation?.hasCustomAudio ? 'recorded_audio' : 'tts_fallback',
        },
      },
      null,
      2
    );
  }, [baseline, affirmations]);

  const handleCopyContract = async () => {
    await navigator.clipboard.writeText(contractPayload);
    setCopiedContract(true);
    setTimeout(() => setCopiedContract(false), 1800);
  };

  const handleDownloadReport = () => {
    const lines: string[] = [
      '# Tiffany Voice Companion — Milestone 1 Status Report',
      '',
      `Generated: ${new Date().toISOString()}`,
      '',
      '## 1. Lenovo Chromebook & SmartSpectra Environment',
      `- CPU Architecture: ${envState.cpuArch}`,
      `- Linux OS: ${envState.osDistro || 'Not recorded'}`,
      `- Node.js: ${envState.nodeVersion || 'Not recorded'}`,
      `- Electron: ${envState.electronVersion || 'Not recorded'}`,
      `- Camera Device (/dev/video*): ${
        envState.cameraDeviceFound === null
          ? 'Unverified'
          : envState.cameraDeviceFound
          ? 'Detected'
          : 'Missing'
      }`,
      `- Presage Account Ready: ${envState.presageAccountReady ? 'Yes' : 'No'}`,
      `- PRESAGE_API_KEY Configured: ${envState.presageApiKeyConfigured ? 'Yes' : 'No'}`,
      '',
      '## 2. Baseline & Consent Policy',
      '- Medical Distinction: Webcam optical readings are baseline-relative wellness indicators, not a medical diagnosis of stress.',
      `- Resting Baseline Mean: ${baseline.restingMean}`,
      `- Minimum Confidence Gate: ${baseline.confidenceThreshold.toFixed(2)}`,
      `- Elevation Trigger Threshold: +${baseline.elevationThresholdPct}%`,
      '',
      '## 3. Milestone 1 Checklist',
      `Progress: ${completedCount}/${totalCount} (${progressPct}%)`,
      '',
      ...milestones.map(
        (m) =>
          `- [${m.completed ? 'x' : ' '}] **${m.phase}**: ${m.title}${
            m.notes ? `\n  - Notes: ${m.notes}` : ''
          }`
      ),
      '',
      '## 4. Tiffany Voice Affirmations Configured',
      ...affirmations.map(
        (a) =>
          `- ${a.title} (\`${a.alexaSlotKey}\`, ${a.context}) — ${
            a.hasCustomAudio ? 'Custom audio attached' : 'Voice fallback'
          }`
      ),
    ];

    const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'tiffany-voice-milestone-1-report.md';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      {/* Top Progress Header */}
      <div className="rounded-xl border border-slate-200 bg-white p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-2 flex-1 max-w-2xl">
          <div className="flex items-center justify-between gap-4">
            <h2 className="text-base font-semibold text-slate-900">
              Milestone 1: End-to-End Prototype Readiness
            </h2>
            <span className="text-sm font-mono tabular-nums font-semibold text-slate-900">
              {completedCount} / {totalCount} ({progressPct}%)
            </span>
          </div>
          <div className="h-2 w-full rounded-full bg-slate-100 overflow-hidden">
            <div
              className="h-full bg-teal-700 transition-all duration-200"
              style={{ width: `${progressPct}%` }}
            />
          </div>
          <p className="text-xs text-slate-500">
            Verify Chromebook architecture first, then calibrate baseline + confidence gating, then connect Tiffany Voice recorded playback.
          </p>
        </div>

        <button
          type="button"
          onClick={handleDownloadReport}
          className="inline-flex items-center gap-2 rounded-lg bg-teal-700 px-4 py-2 text-sm font-medium text-white hover:bg-teal-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Download className="h-4 w-4" />
          Export Report (.md)
        </button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Milestone Checklist */}
        <div className="lg:col-span-7 rounded-xl border border-slate-200 bg-white p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-100">
            <h3 className="text-base font-semibold text-slate-900">
              Deliverables &amp; Acceptance Criteria
            </h3>
            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg overflow-x-auto">
              {(['All', ...PHASES] as const).map((phase) => (
                <button
                  key={phase}
                  type="button"
                  onClick={() => setPhaseFilter(phase)}
                  className={`px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    phaseFilter === phase
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {phase}
                </button>
              ))}
            </div>
          </div>

          <div className="divide-y divide-slate-100">
            {filteredMilestones.map((item) => (
              <div key={item.id} className="py-4 first:pt-2 last:pb-1 space-y-2.5">
                <label className="flex items-start gap-3 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={item.completed}
                    onChange={() => onToggleMilestone(item.id)}
                    className="mt-0.5 h-4 w-4 rounded border-slate-300 accent-teal-700 cursor-pointer"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                      <span>{item.phase}</span>
                      <span aria-hidden="true">·</span>
                      <span>{item.completed ? 'Completed' : 'Pending'}</span>
                    </div>
                    <p
                      className={`mt-0.5 text-sm font-medium ${
                        item.completed ? 'text-slate-500 line-through' : 'text-slate-900'
                      }`}
                    >
                      {item.title}
                    </p>
                    <p className="mt-1 text-xs text-slate-600">{item.acceptanceCriteria}</p>
                  </div>
                </label>

                <div className="pl-7">
                  <input
                    type="text"
                    value={item.notes}
                    onChange={(e) => onUpdateNotes(item.id, e.target.value)}
                    placeholder="Add Chromebook test notes or command results..."
                    className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs text-slate-800 placeholder:text-slate-400 focus:bg-white focus:outline-none focus:ring-2 focus:ring-teal-600"
                  />
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Right: SmartSpectra -> Tiffany Voice Data Contract */}
        <div className="lg:col-span-5 rounded-xl border border-slate-200 bg-white p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="text-base font-semibold text-slate-900">
                Signal-to-Affirmation Contract
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Event payload linking SmartSpectra baseline metrics, confidence gate, and Tiffany Voice playback.
              </p>
            </div>
            <button
              type="button"
              onClick={handleCopyContract}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 shrink-0 cursor-pointer"
            >
              {copiedContract ? (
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

          <pre className="overflow-auto rounded-lg border border-slate-200 bg-slate-50 p-3.5 text-xs font-mono text-slate-800 leading-relaxed">
            {contractPayload}
          </pre>

          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3.5 space-y-1.5 text-xs text-slate-600">
            <p className="font-semibold text-slate-900">Guardrails Enforced</p>
            <p>1. Personal resting baseline comparison only (no diagnostic labeling).</p>
            <p>2. Confidence gate suppresses triggers during poor lighting or motion.</p>
            <p>3. Explicit consent precedes recorded Tiffany Voice audio playback.</p>
          </div>
        </div>
      </div>
    </div>
  );
};
