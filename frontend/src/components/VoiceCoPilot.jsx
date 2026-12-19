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
  CRITICAL: "border-l-red-500 bg-red-500/[0.07]",
  HIGH: "border-l-orange-500 bg-orange-500/[0.07]",
  DENSE: "border-l-orange-500 bg-orange-500/[0.07]",
  MODERATE: "border-l-[#f2a81d] bg-[#f2a81d]/[0.06]",
  MEDIUM: "border-l-[#f2a81d] bg-[#f2a81d]/[0.06]",
  LOW: "border-l-emerald-500 bg-emerald-500/[0.05]",
  STANDBY: "border-l-[#454d5c] bg-white/[0.02]",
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
  const speakingAlertRef = useRef(null);
  const playTokenRef = useRef(0);
  const lastSpokenRef = useRef({ text: "", at: 0 });
  const mutedRef = useRef(false);
  mutedRef.current = isMuted;

  const playNext = useCallback(() => {
    if (playingRef.current || mutedRef.current) return;
    const next = queueRef.current.shift();
    if (!next) return;
    playingRef.current = true;
    speakingAlertRef.current = next;
    setIsSpeaking(true);
    const token = ++playTokenRef.current;
    const done = () => {
      // A cancelled (interrupted) utterance fires onerror late; ignore it
      // if a newer alert has already taken over.
      if (playTokenRef.current !== token) return;
      playingRef.current = false;
      speakingAlertRef.current = null;
      setIsSpeaking(false);
      currentAudioRef.current = null;
      playNext();
    };

    if (next.audio_base64) {
      try {
        const audio = new Audio(`data:audio/mp3;base64,${next.audio_base64}`);
        audio.playbackRate = 1.25;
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
      utterance.rate = 1.25;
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
      // Latest-only queue: a newer alert replaces any pending one instead
      // of queueing behind stale stretches the car has already passed.
      queueRef.current = [alert];
      // Interrupt: if the risk level changed (entered fog, or cleared it),
      // the alert currently being spoken is already wrong. Cut it off and
      // speak the new one now instead of waiting ~7s for it to finish.
      if (
        playingRef.current &&
        speakingAlertRef.current &&
        alert.risk_level !== speakingAlertRef.current.risk_level
      ) {
        playTokenRef.current += 1;
        currentAudioRef.current?.pause();
        currentAudioRef.current = null;
        if ("speechSynthesis" in window) window.speechSynthesis.cancel();
        playingRef.current = false;
        speakingAlertRef.current = null;
        setIsSpeaking(false);
      }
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
    <div className="flex flex-col gap-5 px-1 py-1">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Radio className="h-5 w-5 text-[#eceef1]" />
          <h2 className="text-sm font-bold   text-[#eceef1]">
            Voice Co-Pilot
          </h2>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onCheckNow}
            disabled={isCheckingRoute || !audioUnlocked}
            className="rounded-lg border border-[#2b303b] bg-[#171a20] px-2.5 py-1 text-xs font-semibold text-[#eceef1] transition hover:bg-[#1e222b] disabled:opacity-50"
          >
            {isCheckingRoute ? "Scanning…" : "Scan Ahead"}
          </button>
          <button
            type="button"
            onClick={toggleMute}
            title={isMuted ? "Unmute voice alerts" : "Mute voice alerts"}
            className="rounded-lg border border-[#2b303b] bg-[#171a20] p-1.5 text-[#eceef1] hover:border-[#454d5c]"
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
          className="flex h-[52px] w-full items-center justify-center gap-2 rounded-lg bg-[#eceef1] px-4 text-[15px] font-semibold text-[#141414] transition-colors hover:bg-white"
        >
          <Play className="h-6 w-6" />
          Start Co-Pilot
        </button>
      )}

      {/* Hands-free HUD */}
      <div className="grid grid-cols-3 divide-x divide-[#22262f] border-y border-[#22262f]">
        <div className="px-3 py-3">
          <p className="flex items-center justify-center gap-1 text-[10px] font-bold   text-[#8b93a1]">
            <Eye className="h-3.5 w-3.5" /> Visibility
          </p>
          <p className="mt-1 text-3xl font-semibold leading-none text-white">
            {formatVisibility(visibility).value}
            {typeof visibility === "number" && (
              <span className="ml-1 text-sm font-bold text-[#8b93a1]">{formatVisibility(visibility).unit}</span>
            )}
          </p>
          <div className="mx-auto mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[#171a20]" title="Visibility scale (log)">
            <div
              className={`h-full rounded-full transition-all duration-700 ${typeof visibility === "number" && visibility < 350 ? "bg-red-500" : typeof visibility === "number" && visibility < 1000 ? "bg-[#f2a81d]" : "bg-emerald-400"}`}
              style={{ width: `${typeof visibility === "number" ? Math.min(100, Math.max(4, (Math.log10(Math.max(10, visibility)) / Math.log10(20000)) * 100)) : 0}%` }}
            />
          </div>
        </div>
        <div className="px-3 py-3">
          <p className="text-[10px] font-bold   text-[#8b93a1]">
            Fog Risk
          </p>
          <p
            className={`mt-2 inline-block text-[13px] font-semibold ${
              fogRisk && fogRisk.includes("DENSE") || fogRisk?.includes("ZERO")
                ? "text-red-400"
                : fogRisk === "MIST"
                  ? "bg-[#f2a81d]/20 text-[#f2a81d]"
                  : "text-emerald-400"
            }`}
          >
            {fogRisk || "—"}
          </p>
          <p className="mt-1 text-[11px] text-[#8b93a1]">
            Dew spread {dewSpread !== null ? `${dewSpread}°C` : "—"}
          </p>
        </div>
        <div className="px-3 py-3">
          <p className="flex items-center justify-center gap-1 text-[10px] font-bold   text-[#8b93a1]">
            <Gauge className="h-3.5 w-3.5" /> Safe Speed
          </p>
          <p className="mt-1 text-3xl font-semibold leading-none text-white">
            {lastCheck?.recommended_speed_kmh ?? "—"}
            {lastCheck?.recommended_speed_kmh != null && (
              <span className="ml-1 text-sm font-bold text-[#8b93a1]">km/h</span>
            )}
          </p>
        </div>
      </div>

      {/* Alert banner */}
      <div className={`border-l-[3px] px-4 py-3 transition-colors ${riskClass}`}>
        <span className="flex items-center gap-1.5 text-xs font-bold  ">
          <AlertTriangle className="h-4 w-4" />
          Risk: {riskLevel}
          {isSpeaking && (
            <span className="speaking-bars ml-1" aria-label="Speaking alert">
              <span /><span /><span /><span />
            </span>
          )}
          {isCheckingRoute && <span className="normal-case text-[#c6ccd6]">· scanning…</span>}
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
            className="mt-2 inline-flex items-center gap-1.5 text-xs font-semibold text-[#c6ccd6] hover:text-[#eceef1]"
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
          className={`flex h-[52px] w-full items-center justify-center gap-2.5 rounded-lg px-4 text-[15px] font-semibold transition-colors focus:outline-none disabled:opacity-40 ${
            isListening ? "bg-red-600 text-white" : "bg-[#f2a81d] text-[#141414] hover:bg-[#ffb62e]"
          }`}
        >
          {isListening ? <MicOff className="h-5 w-5" /> : <Mic className="h-5 w-5" />}
          {isListening ? "Listening… tap to stop" : isReporting ? "Saving pin…" : "Report fog"}
        </button>
        <p className="text-center text-xs text-[#8b93a1]">{voiceStatus}</p>
      </div>

      {/* Text fallback */}
      <form onSubmit={handleManualSubmit} className="flex gap-2">
        <input
          type="text"
          value={transcriptInput}
          onChange={(e) => setTranscriptInput(e.target.value)}
          placeholder="No mic? Type hazard report (e.g. Dense fog near Khalapur)…"
          className="flex-1 rounded-lg border border-[#2b303b] bg-[#0a0b0d] px-3 py-2 text-xs text-[#eceef1] placeholder-[#646c7a] focus:border-[#8b93a1] focus:outline-none"
        />
        <button
          type="submit"
          disabled={!transcriptInput.trim() || isReporting}
          className="inline-flex items-center gap-1 rounded-lg bg-[#eceef1] px-3 py-2 text-xs font-bold text-[#141414] transition hover:bg-white disabled:opacity-40"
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
            className="rounded-full border border-[#2b303b] bg-[#171a20] px-2.5 py-1 text-[11px] text-[#c6ccd6] transition hover:border-[#8a6214] hover:text-[#f7c46a] disabled:opacity-40"
          >
            + {preset}
          </button>
        ))}
      </div>

      {/* Agent Trace */}
      <div className="border-t border-[#22262f] pt-4 font-mono text-[11px] leading-relaxed text-[#c6ccd6]">
        <p className="mb-2 flex items-center gap-1.5 font-sans text-[11px] font-bold   text-[#c6ccd6]">
          <Activity className="h-3.5 w-3.5" /> Agent Trace
        </p>
        <div className="grid grid-cols-2 gap-x-3 gap-y-1">
          <span className="text-[#646c7a]">source</span>
          <span className="text-right font-bold text-white">{sourceLabel(lastCheck)}</span>
          <span className="text-[#646c7a]">geohash cell</span>
          <span className="text-right">{lastCheck?.geohash_5 || lastCheck?.geohash || "—"}</span>
          <span className="text-[#646c7a]">pins ahead / active</span>
          <span className="text-right">
            {pinsAhead ?? "—"} / {hazardCount}
          </span>
          <span className="text-[#646c7a]">visibility</span>
          <span className="text-right">
            {typeof visibility === "number" ? `${formatVisibility(visibility).value} ${formatVisibility(visibility).unit}` : "—"}
          </span>
          <span className="text-[#646c7a]">temp / dew point</span>
          <span className="text-right">
            {typeof temp === "number" ? `${temp}°C` : "—"} /{" "}
            {typeof dew === "number" ? `${dew}°C` : "—"}
          </span>
          <span className="text-[#646c7a]">humidity</span>
          <span className="text-right">
            {typeof weather.relative_humidity_pct === "number"
              ? `${weather.relative_humidity_pct}%`
              : "—"}
          </span>
        </div>
        <p className="mt-2 text-[#646c7a]">tools_used</p>
        {toolsUsed && toolsUsed.length > 0 ? (
          <div className="mt-1 flex flex-wrap gap-1">
            {toolsUsed.map((tool) => (
              <span
                key={typeof tool === "string" ? tool : JSON.stringify(tool)}
                className="rounded bg-[#171a20] px-1.5 py-0.5 text-[#eceef1]"
              >
                {typeof tool === "string" ? tool : tool.name || JSON.stringify(tool)}
              </span>
            ))}
          </div>
        ) : (
          <p className="text-[#8b93a1]">
            {lastCheck
              ? "not returned by backend yet"
              : "waiting for first /check-route…"}
          </p>
        )}
        {lastCheck?.reasoning && (
          <p className="mt-2 font-sans text-[11px] text-[#8b93a1]">{lastCheck.reasoning}</p>
        )}
      </div>
    </div>
  );
}
