import { useCallback, useEffect, useRef, useState } from "react";
import {
  Activity,
  AlertTriangle,
  Eye,
  Gauge,
  Mic,
  MicOff,
  Play,
  Radio,
  Send,
  Volume2,
  VolumeX,
} from "lucide-react";

const RISK_STYLES = {
  CRITICAL: "border-red-500/70 bg-red-950/60 text-red-200",
  HIGH: "border-orange-500/70 bg-orange-950/50 text-orange-200",
  DENSE: "border-orange-500/70 bg-orange-950/50 text-orange-200",
  MODERATE: "border-amber-500/60 bg-amber-950/40 text-amber-200",
  MEDIUM: "border-amber-500/60 bg-amber-950/40 text-amber-200",
  LOW: "border-emerald-500/50 bg-emerald-950/30 text-emerald-200",
  STANDBY: "border-slate-700 bg-slate-900/70 text-slate-300",
};

const QUICK_HAZARD_PRESETS = [
  "Dense zero-visibility fog bank ahead",
  "Stalled truck in left lane without hazard lights",
  "Slow traffic bottleneck near ghat bend",
];

// Same spoken text inside this window is not replayed (banner still updates).
const ALERT_COOLDOWN_MS = 45000;

// 14680 m reads as noise on a HUD; 14.7 km is instant. Under 1 km stay in
// metres, where the difference between 80 m and 300 m actually matters.
function formatVisibility(m) {
  if (typeof m !== "number") return { value: "—", unit: "m" };
  if (m >= 1000) return { value: (m / 1000).toFixed(1), unit: "km" };
  return { value: String(Math.round(m)), unit: "m" };
}

// Same rule inside alert sentences: "Visibility 14680 meters" becomes
// "Visibility 14.7 km"; "300 meters" stays metres.
function humanizeDistances(text) {
  if (!text) return text;
  return text.replace(/(\d[\d,]*)\s*(meters|metres|m)\b/gi, (match, num) => {
    const m = Number(num.replaceAll(",", ""));
    return m >= 1000 ? `${(m / 1000).toFixed(1)} km` : match;
  });
}

function fogRiskFrom(check) {
  if (!check) return null;
  if (check.fog_risk) return check.fog_risk.replaceAll("_", " ");
  const v = check.visibility_m;
  if (typeof v !== "number") return null;
  if (v < 100) return "ZERO VISIBILITY";
  if (v < 350) return "DENSE FOG";
  if (v < 1000) return "MIST";
  return "CLEAR";
}

function sourceLabel(check) {
  if (!check) return "—";
  if (check.source) return check.source;
  if (check.agent_mode === "strands-bedrock") return "bedrock_agent";
  if (check.agent_mode === "deterministic-fallback") return "fallback";
  if (check.agent_mode === "offline-demo") return "offline_demo";
  return check.agent_mode || "—";
}

export default function VoiceCoPilot({
  audioUnlocked,
  onUnlockAudio,
  latestAlert,
  lastCheck,
  hazardCount,
  isCheckingRoute,
  isReporting,
  onCheckNow,
  onSubmitHazardReport,
}) {
  const [isListening, setIsListening] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [transcriptInput, setTranscriptInput] = useState("");
  const [voiceStatus, setVoiceStatus] = useState(
    "Tap to report fog or stalled vehicles hands-free"
  );
  const recognitionRef = useRef(null);
  const queueRef = useRef([]);
  const playingRef = useRef(false);
  const currentAudioRef = useRef(null);
  const lastSpokenRef = useRef({ text: "", at: 0 });
  const mutedRef = useRef(false);
  mutedRef.current = isMuted;

  const playNext = useCallback(() => {
    if (playingRef.current || mutedRef.current) return;
    const next = queueRef.current.shift();
    if (!next) return;
    playingRef.current = true;
    setIsSpeaking(true);
    const done = () => {
      playingRef.current = false;
      setIsSpeaking(false);
      currentAudioRef.current = null;
      playNext();
    };

    if (next.audio_base64) {
      try {
        const audio = new Audio(`data:audio/mp3;base64,${next.audio_base64}`);
        audio.playbackRate = 1.15;
        currentAudioRef.current = audio;
        audio.onended = done;
        audio.onerror = done;
        audio.play().catch(done);
        return;
      } catch {
        // fall through to speech synthesis
      }
    }

    if ("speechSynthesis" in window && next.alert_text) {
      const utterance = new SpeechSynthesisUtterance(humanizeDistances(next.alert_text));
      utterance.lang = "en-IN";
      utterance.rate = 1.15;
      const indianVoice = window.speechSynthesis
        .getVoices()
        .find((v) => v.lang && v.lang.toLowerCase().startsWith("en-in"));
      if (indianVoice) utterance.voice = indianVoice;
      utterance.onend = done;
      utterance.onerror = done;
      window.speechSynthesis.speak(utterance);
      return;
    }
    done();
  }, []);

  const enqueueAlert = useCallback(
    (alert, { force = false } = {}) => {
      if (!alert?.alert_text || mutedRef.current) return;
      const now = Date.now();
      if (
        !force &&
        lastSpokenRef.current.text === alert.alert_text &&
        now - lastSpokenRef.current.at < ALERT_COOLDOWN_MS
      ) {
        return;
      }
      // "Route clear" repeats every check with a slightly different
      // visibility number, so exact-text cooldown never catches it.
      // Speak LOW at most once a minute; higher risks always speak.
      if (
        !force &&
        alert.risk_level === "LOW" &&
        lastSpokenRef.current.risk === "LOW" &&
        now - lastSpokenRef.current.at < 60000
      ) {
        return;
      }
      lastSpokenRef.current = {
        text: alert.alert_text,
        risk: alert.risk_level,
        at: now,
      };
      // Latest-only queue: route checks fire every ~3.5s, faster than an
      // alert can be spoken. Keeping a backlog means the voice describes
      // stretches the car has already passed, so a newer alert replaces
      // any pending one instead of queueing behind it.
      queueRef.current = [alert];
      playNext();
    },
    [playNext]
  );

  // Queue every new alert (report confirmation, then proactive alert, ...)
  // so two messages never talk over each other.
  const seenAlertIdRef = useRef(null);
  useEffect(() => {
    if (!latestAlert?.alert_text) return;
    const id = latestAlert._id || latestAlert.alert_text;
    if (seenAlertIdRef.current === id) return;
    seenAlertIdRef.current = id;
    if (audioUnlocked) enqueueAlert(latestAlert);
  }, [latestAlert, audioUnlocked, enqueueAlert]);

  useEffect(
    () => () => {
      queueRef.current = [];
      currentAudioRef.current?.pause();
      if ("speechSynthesis" in window) window.speechSynthesis.cancel();
      recognitionRef.current?.stop();
    },
    []
  );

  const toggleMute = () => {
    setIsMuted((prev) => {
      const next = !prev;
      if (next) {
        queueRef.current = [];
        currentAudioRef.current?.pause();
        playingRef.current = false;
        if ("speechSynthesis" in window) window.speechSynthesis.cancel();
      }
      return next;
    });
  };

  const handleStartListening = () => {
    const SpeechRecognition =
      window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition) {
      setVoiceStatus(
        "SpeechRecognition not supported in this browser — type your report below."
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
    let submitted = false;

    recognition.onstart = () => {
      setIsListening(true);
      setVoiceStatus("Listening… speak your fog report");
    };
    recognition.onresult = (event) => {
      const spoken = Array.from(event.results)
        .map((r) => r[0].transcript)
        .join(" ");
      setTranscriptInput(spoken);
      const isFinal = event.results[event.results.length - 1]?.isFinal;
      if (isFinal && spoken.trim() && !submitted) {
        submitted = true;
        setVoiceStatus("Captured — submitting pin…");
        onSubmitHazardReport(spoken.trim());
      }
    };
    recognition.onerror = (event) => {
      setIsListening(false);
      setVoiceStatus(`Mic error (${event.error}). Type your report below instead.`);
    };
    recognition.onend = () => setIsListening(false);
    recognitionRef.current = recognition;
    recognition.start();
  };

  const handleManualSubmit = (e) => {
    e.preventDefault();
    if (!transcriptInput.trim() || isReporting) return;
    onSubmitHazardReport(transcriptInput.trim());
    setTranscriptInput("");
  };

  const riskLevel = latestAlert?.risk_level || lastCheck?.risk_level || "STANDBY";
  const riskClass = RISK_STYLES[riskLevel] || RISK_STYLES.STANDBY;
  const weather = lastCheck?.weather || lastCheck || {};
  const visibility = weather.visibility_m ?? lastCheck?.visibility_m;
  const temp = weather.temperature_c;
  const dew = weather.dew_point_c;
  const dewSpread =
    typeof temp === "number" && typeof dew === "number"
      ? (temp - dew).toFixed(1)
      : null;
  const fogRisk = fogRiskFrom({ ...weather, visibility_m: visibility });
  const toolsUsed = lastCheck?.tools_used || lastCheck?.toolsUsed || null;
  const pinsAhead = Array.isArray(lastCheck?.hazards_ahead)
    ? lastCheck.hazards_ahead.length
    : null;

  return (
    <div className="flex flex-col gap-4 rounded-2xl border border-slate-800 bg-slate-900/90 p-4 shadow-xl">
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
            disabled={isCheckingRoute || !audioUnlocked}
            className="rounded-lg border border-cyan-700/60 bg-cyan-950/60 px-2.5 py-1 text-xs font-semibold text-cyan-200 transition hover:bg-cyan-900/70 disabled:opacity-50"
          >
            {isCheckingRoute ? "Scanning…" : "Scan Ahead"}
          </button>
          <button
            type="button"
            onClick={toggleMute}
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

      {!audioUnlocked && (
        <button
          type="button"
          onClick={onUnlockAudio}
          className="flex w-full items-center justify-center gap-2 rounded-2xl bg-amber-500 px-4 py-4 text-base font-black uppercase tracking-wide text-slate-950 shadow-[0_0_30px_rgba(245,158,11,0.45)] transition hover:bg-amber-400"
        >
          <Play className="h-6 w-6" />
          Start Co-Pilot
        </button>
      )}

      {/* Hands-free HUD */}
      <div className="grid grid-cols-3 gap-2 text-center">
        <div className="rounded-xl border border-slate-800 bg-slate-950/80 px-2 py-3">
          <p className="flex items-center justify-center gap-1 text-[10px] font-bold uppercase tracking-wider text-slate-400">
            <Eye className="h-3.5 w-3.5" /> Visibility
          </p>
          <p className="mt-1 text-3xl font-black leading-none text-white">
            {formatVisibility(visibility).value}
            {typeof visibility === "number" && (
              <span className="ml-1 text-sm font-bold text-slate-400">{formatVisibility(visibility).unit}</span>
            )}
          </p>
          <div className="mx-auto mt-2 h-1.5 w-full overflow-hidden rounded-full bg-slate-800" title="Visibility scale (log)">
            <div
              className={`h-full rounded-full transition-all duration-700 ${typeof visibility === "number" && visibility < 350 ? "bg-red-500" : typeof visibility === "number" && visibility < 1000 ? "bg-amber-400" : "bg-emerald-400"}`}
              style={{ width: `${typeof visibility === "number" ? Math.min(100, Math.max(4, (Math.log10(Math.max(10, visibility)) / Math.log10(20000)) * 100)) : 0}%` }}
            />
          </div>
        </div>
        <div className="rounded-xl border border-slate-800 bg-slate-950/80 px-2 py-3">
          <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
            Fog Risk
          </p>
          <p
            className={`mt-2 inline-block rounded-full px-2 py-1 text-[11px] font-black uppercase ${
              fogRisk && fogRisk.includes("DENSE") || fogRisk?.includes("ZERO")
                ? "bg-red-500/20 text-red-300"
                : fogRisk === "MIST"
                  ? "bg-amber-500/20 text-amber-300"
                  : "bg-emerald-500/20 text-emerald-300"
            }`}
          >
            {fogRisk || "—"}
          </p>
          <p className="mt-1 text-[11px] text-slate-400">
            Dew spread {dewSpread !== null ? `${dewSpread}°C` : "—"}
          </p>
        </div>
        <div className="rounded-xl border border-slate-800 bg-slate-950/80 px-2 py-3">
          <p className="flex items-center justify-center gap-1 text-[10px] font-bold uppercase tracking-wider text-slate-400">
            <Gauge className="h-3.5 w-3.5" /> Safe Speed
          </p>
          <p className="mt-1 text-3xl font-black leading-none text-white">
            {lastCheck?.recommended_speed_kmh ?? "—"}
            {lastCheck?.recommended_speed_kmh != null && (
              <span className="ml-1 text-sm font-bold text-slate-400">km/h</span>
            )}
          </p>
        </div>
      </div>

      {/* Alert banner */}
      <div className={`rounded-xl border p-3.5 transition ${riskClass}`}>
        <span className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide">
          <AlertTriangle className="h-4 w-4" />
          Risk: {riskLevel}
          {isSpeaking && (
            <span className="speaking-bars ml-1" aria-label="Speaking alert">
              <span /><span /><span /><span />
            </span>
          )}
          {isCheckingRoute && <span className="normal-case text-slate-300">· scanning…</span>}
        </span>
        <p className="mt-2 text-base font-semibold leading-relaxed text-white">
          {humanizeDistances(latestAlert?.alert_text) ||
            (audioUnlocked
              ? "Press Play in the Drive Simulator, or Scan Ahead, for live guidance."
              : "Tap Start Co-Pilot to unlock voice alerts.")}
        </p>
        {latestAlert?.alert_text && (
          <button
            type="button"
            onClick={() => enqueueAlert(latestAlert, { force: true })}
            className="mt-2 inline-flex items-center gap-1.5 text-xs font-semibold text-cyan-300 hover:text-cyan-200"
          >
            <Volume2 className="h-3.5 w-3.5" /> Replay Voice Alert
          </button>
        )}
      </div>

      {/* Oversized mic */}
      <div className="flex flex-col items-center gap-2 py-1">
        <button
          type="button"
          onClick={handleStartListening}
          disabled={isReporting || !audioUnlocked}
          className={`flex w-full items-center justify-center gap-3 rounded-2xl border-4 px-4 py-5 text-lg font-black uppercase tracking-wide transition-all focus:outline-none disabled:opacity-40 ${
            isListening
              ? "animate-pulse border-rose-400 bg-rose-600 text-white shadow-[0_0_30px_rgba(244,63,94,0.65)]"
              : "border-amber-400/80 bg-amber-500 text-slate-950 shadow-[0_0_25px_rgba(245,158,11,0.35)] hover:bg-amber-400"
          }`}
        >
          {isListening ? <MicOff className="h-8 w-8" /> : <Mic className="h-8 w-8" />}
          {isListening ? "Listening… Tap to Stop" : isReporting ? "Saving Pin…" : "Tap to Report Fog"}
        </button>
        <p className="text-center text-xs text-slate-400">{voiceStatus}</p>
      </div>

      {/* Text fallback */}
      <form onSubmit={handleManualSubmit} className="flex gap-2">
        <input
          type="text"
          value={transcriptInput}
          onChange={(e) => setTranscriptInput(e.target.value)}
          placeholder="No mic? Type hazard report (e.g. Dense fog near Khalapur)…"
          className="flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 placeholder-slate-500 focus:border-cyan-500 focus:outline-none"
        />
        <button
          type="submit"
          disabled={!transcriptInput.trim() || isReporting}
          className="inline-flex items-center gap-1 rounded-lg bg-cyan-500 px-3 py-2 text-xs font-bold text-slate-950 transition hover:bg-cyan-400 disabled:opacity-40"
        >
          <Send className="h-3.5 w-3.5" /> Pin
        </button>
      </form>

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

      {/* Agent Trace */}
      <div className="rounded-xl border border-slate-800 bg-slate-950/80 p-3 font-mono text-[11px] leading-relaxed text-slate-300">
        <p className="mb-2 flex items-center gap-1.5 font-sans text-[11px] font-bold uppercase tracking-wider text-cyan-300">
          <Activity className="h-3.5 w-3.5" /> Agent Trace
        </p>
        <div className="grid grid-cols-2 gap-x-3 gap-y-1">
          <span className="text-slate-500">source</span>
          <span className="text-right font-bold text-white">{sourceLabel(lastCheck)}</span>
          <span className="text-slate-500">geohash cell</span>
          <span className="text-right">{lastCheck?.geohash_5 || lastCheck?.geohash || "—"}</span>
          <span className="text-slate-500">pins ahead / active</span>
          <span className="text-right">
            {pinsAhead ?? "—"} / {hazardCount}
          </span>
          <span className="text-slate-500">visibility</span>
          <span className="text-right">
            {typeof visibility === "number" ? `${formatVisibility(visibility).value} ${formatVisibility(visibility).unit}` : "—"}
          </span>
          <span className="text-slate-500">temp / dew point</span>
          <span className="text-right">
            {typeof temp === "number" ? `${temp}°C` : "—"} /{" "}
            {typeof dew === "number" ? `${dew}°C` : "—"}
          </span>
          <span className="text-slate-500">humidity</span>
          <span className="text-right">
            {typeof weather.relative_humidity_pct === "number"
              ? `${weather.relative_humidity_pct}%`
              : "—"}
          </span>
        </div>
        <p className="mt-2 text-slate-500">tools_used</p>
        {toolsUsed && toolsUsed.length > 0 ? (
          <div className="mt-1 flex flex-wrap gap-1">
            {toolsUsed.map((tool) => (
              <span
                key={typeof tool === "string" ? tool : JSON.stringify(tool)}
                className="rounded bg-cyan-950 px-1.5 py-0.5 text-cyan-200"
              >
                {typeof tool === "string" ? tool : tool.name || JSON.stringify(tool)}
              </span>
            ))}
          </div>
        ) : (
          <p className="text-slate-400">
            {lastCheck
              ? "not returned by backend yet"
              : "waiting for first /check-route…"}
          </p>
        )}
        {lastCheck?.reasoning && (
          <p className="mt-2 font-sans text-[11px] text-slate-400">{lastCheck.reasoning}</p>
        )}
      </div>
    </div>
  );
}
