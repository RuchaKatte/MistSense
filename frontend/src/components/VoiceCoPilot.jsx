import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Eye,
  Gauge,
  Mic,
  MicOff,
  Radio,
  Send,
  Volume2,
  VolumeX,
} from "lucide-react";

const RISK_STYLES = {
  CRITICAL: "border-red-500/70 bg-red-950/60 text-red-200",
  HIGH: "border-orange-500/70 bg-orange-950/50 text-orange-200",
  MODERATE: "border-amber-500/60 bg-amber-950/40 text-amber-200",
  LOW: "border-emerald-500/50 bg-emerald-950/30 text-emerald-200",
};

const QUICK_HAZARD_PRESETS = [
  "Dense zero-visibility fog bank ahead",
  "Stalled truck in left lane without hazard lights",
  "Slow traffic bottleneck near ghat bend",
];

export default function VoiceCoPilot({
  latestAlert,
  isCheckingRoute,
  isReporting,
  onCheckNow,
  onSubmitHazardReport,
}) {
  const [isListening, setIsListening] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [transcriptInput, setTranscriptInput] = useState("");
  const [voiceStatus, setVoiceStatus] = useState("Tap mic to report fog or stalled vehicles hands-free");
  const audioRef = useRef(null);
  const recognitionRef = useRef(null);

  const playSpokenAlert = useCallback(
    (alertPayload) => {
      if (isMuted || !alertPayload?.alert_text) return;

      if (alertPayload.audio_base64) {
        try {
          if (audioRef.current) {
            audioRef.current.pause();
          }
          const audio = new Audio(`data:audio/mpeg;base64,${alertPayload.audio_base64}`);
          audioRef.current = audio;
          audio.play().catch(() => {
            // Browser autoplay restriction fallback
          });
          return;
        } catch {
          // Fall through to Web Speech API
        }
      }

      // Browser SpeechSynthesis fallback when running offline without Amazon Polly
      if ("speechSynthesis" in window) {
        window.speechSynthesis.cancel();
        const utterance = new SpeechSynthesisUtterance(alertPayload.alert_text);
        utterance.lang = "en-IN";
        utterance.rate = 1.0;
        window.speechSynthesis.speak(utterance);
      }
    },
    [isMuted]
  );

  useEffect(() => {
    if (latestAlert?.alert_text) {
      playSpokenAlert(latestAlert);
    }
  }, [latestAlert, playSpokenAlert]);

  const handleStartListening = () => {
    const SpeechRecognition =
      window.SpeechRecognition || window.webkitSpeechRecognition;

    if (!SpeechRecognition) {
      setVoiceStatus(
        "Browser SpeechRecognition unavailable — type or tap a quick hazard below."
      );
      return;
    }

    if (isListening && recognitionRef.current) {
      recognitionRef.current.stop();
      setIsListening(false);
      return;
    }

    const recognition = new SpeechRecognition();
    recognition.lang = "en-IN";
    recognition.interimResults = true;
    recognition.continuous = false;

    recognition.onstart = () => {
      setIsListening(true);
      setVoiceStatus("Listening... speak your highway hazard report");
    };

    recognition.onresult = (event) => {
      const spoken = Array.from(event.results)
        .map((r) => r[0].transcript)
        .join(" ");
      setTranscriptInput(spoken);

      const isFinal = event.results[event.results.length - 1]?.isFinal;
      if (isFinal && spoken.trim()) {
        setVoiceStatus("Captured voice report — submitting pin...");
        onSubmitHazardReport(spoken.trim());
      }
    };

    recognition.onerror = (event) => {
      setIsListening(false);
      setVoiceStatus(`Mic error (${event.error}). Use text or quick presets below.`);
    };

    recognition.onend = () => {
      setIsListening(false);
    };

    // TODO: Optionally stream raw MediaRecorder WebM audio to POST /report-hazard
    // (`audio_base64`) so Amazon Transcribe processes Hindi/Marathi/Hinglish speech.
    recognitionRef.current = recognition;
    recognition.start();
  };

  const handleManualSubmit = (e) => {
    e.preventDefault();
    if (!transcriptInput.trim() || isReporting) return;
    onSubmitHazardReport(transcriptInput.trim());
    setTranscriptInput("");
  };

  const riskLevel = latestAlert?.risk_level || "LOW";
  const riskClass = RISK_STYLES[riskLevel] || RISK_STYLES.LOW;

  return (
    <div className="flex flex-col gap-4 rounded-2xl border border-slate-800 bg-slate-900/90 p-4 shadow-xl">
      {/* Header & Audio Controls */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Radio className="h-5 w-5 text-cyan-400" />
          <h2 className="text-sm font-bold uppercase tracking-wider text-slate-200">
            Voice Co-Pilot
          </h2>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onCheckNow}
            disabled={isCheckingRoute}
            className="rounded-lg border border-cyan-700/60 bg-cyan-950/60 px-2.5 py-1 text-xs font-semibold text-cyan-200 transition hover:bg-cyan-900/70 disabled:opacity-50"
          >
            {isCheckingRoute ? "Scanning..." : "Scan Ahead"}
          </button>

          <button
            type="button"
            onClick={() => setIsMuted((prev) => !prev)}
            title={isMuted ? "Unmute voice alerts" : "Mute voice alerts"}
            className="rounded-lg border border-slate-700 bg-slate-800 p-1.5 text-slate-200 hover:border-slate-500"
          >
            {isMuted ? (
              <VolumeX className="h-4 w-4 text-rose-400" />
            ) : (
              <Volume2 className="h-4 w-4 text-emerald-400" />
            )}
          </button>
        </div>
      </div>

      {/* Live Risk & Spoken Alert Banner */}
      <div className={`rounded-xl border p-3.5 transition ${riskClass}`}>
        <div className="flex items-center justify-between text-xs font-bold uppercase tracking-wide">
          <span className="flex items-center gap-1.5">
            <AlertTriangle className="h-4 w-4" />
            Risk: {riskLevel}
          </span>
          <div className="flex items-center gap-3 font-mono">
            {latestAlert?.visibility_m !== undefined && (
              <span className="flex items-center gap-1">
                <Eye className="h-3.5 w-3.5" />
                {latestAlert.visibility_m}m
              </span>
            )}
            {latestAlert?.recommended_speed_kmh && (
              <span className="flex items-center gap-1">
                <Gauge className="h-3.5 w-3.5" />
                {latestAlert.recommended_speed_kmh} km/h
              </span>
            )}
          </div>
        </div>

        <p className="mt-2 text-sm font-medium leading-relaxed text-white">
          {latestAlert?.alert_text ||
            "Start the drive simulator or click Scan Ahead to receive live Strands + Polly guidance."}
        </p>

        {latestAlert?.alert_text && (
          <button
            type="button"
            onClick={() => playSpokenAlert(latestAlert)}
            className="mt-2 inline-flex items-center gap-1.5 text-xs font-semibold text-cyan-300 hover:text-cyan-200"
          >
            <Volume2 className="h-3.5 w-3.5" />
            Replay Voice Alert
          </button>
        )}
      </div>

      {/* Large Hands-Free Mic Button */}
      <div className="flex flex-col items-center gap-2 py-2">
        <button
          type="button"
          onClick={handleStartListening}
          disabled={isReporting}
          className={`relative flex h-24 w-24 items-center justify-center rounded-full border-4 transition-all focus:outline-none ${
            isListening
              ? "animate-pulse border-rose-400 bg-rose-600 text-white shadow-[0_0_30px_rgba(244,63,94,0.65)]"
              : "border-amber-400/80 bg-amber-500 text-slate-950 shadow-[0_0_25px_rgba(245,158,11,0.35)] hover:scale-105 hover:bg-amber-400"
          }`}
        >
          {isListening ? (
            <MicOff className="h-10 w-10" />
          ) : (
            <Mic className="h-10 w-10" />
          )}
        </button>
        <p className="text-center text-xs text-slate-400">{voiceStatus}</p>
      </div>

      {/* Manual / Edited Transcript Input */}
      <form onSubmit={handleManualSubmit} className="flex gap-2">
        <input
          type="text"
          value={transcriptInput}
          onChange={(e) => setTranscriptInput(e.target.value)}
          placeholder="Or type hazard report (e.g. Dense fog at Km 46)..."
          className="flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 placeholder-slate-500 focus:border-cyan-500 focus:outline-none"
        />
        <button
          type="submit"
          disabled={!transcriptInput.trim() || isReporting}
          className="inline-flex items-center gap-1 rounded-lg bg-cyan-500 px-3 py-2 text-xs font-bold text-slate-950 transition hover:bg-cyan-400 disabled:opacity-40"
        >
          <Send className="h-3.5 w-3.5" />
          Pin
        </button>
      </form>

      {/* One-Tap Quick Report Presets for Hackathon Demos */}
      <div className="flex flex-wrap gap-1.5">
        {QUICK_HAZARD_PRESETS.map((preset) => (
          <button
            key={preset}
            type="button"
            disabled={isReporting}
            onClick={() => onSubmitHazardReport(preset)}
            className="rounded-full border border-slate-700 bg-slate-800/80 px-2.5 py-1 text-[11px] text-slate-300 transition hover:border-amber-500/60 hover:text-amber-200 disabled:opacity-40"
          >
            + {preset}
          </button>
        ))}
      </div>
    </div>
  );
}
