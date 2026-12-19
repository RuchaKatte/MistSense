import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CloudFog, ShieldAlert } from "lucide-react";
import routeData from "../../shared/mumbai_pune_route.json";
import DriveSimulator from "./components/DriveSimulator";
import MapView from "./components/MapView";
import VoiceCoPilot from "./components/VoiceCoPilot";
import { checkRoute, listHazards, reportHazard } from "./services/api";

const CHECK_INTERVAL_MS = 1500; // POST /check-route every ~1.5s while playing: at 5x a waypoint passes in 2.4s, so 3.5s checks left the HUD describing the previous stretch
// 18 waypoints over 94.5 km: at 12s/waypoint the full route takes ~3.4 min
// at 1x, so a spoken alert (~5s) finishes while the car is still in the
// stretch it describes. At the old 5s the car outran the voice.
const MS_PER_WAYPOINT_AT_1X = 12000;

function computeBearingDeg(from, to) {
  if (!from || !to) return 310;
  const toRad = (deg) => (deg * Math.PI) / 180;
  const toDeg = (rad) => (rad * 180) / Math.PI;
  const lat1 = toRad(from.lat);
  const lat2 = toRad(to.lat);
  const dLng = toRad(to.lng - from.lng);
  const y = Math.sin(dLng) * Math.cos(lat2);
  const x =
    Math.cos(lat1) * Math.sin(lat2) -
    Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng);
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

function interpolate(waypoints, fractionalIndex) {
  const clamped = Math.min(waypoints.length - 1, Math.max(0, fractionalIndex));
  const from = waypoints[Math.floor(clamped)];
  const to = waypoints[Math.min(waypoints.length - 1, Math.ceil(clamped))];
  const t = clamped - Math.floor(clamped);
  return {
    lat: from.lat + (to.lat - from.lat) * t,
    lng: from.lng + (to.lng - from.lng) * t,
    from,
    to,
  };
}

export default function App() {
  const waypoints = routeData.waypoints;
  // Fractional index = smooth movement between waypoints.
  const [currentIndex, setCurrentIndex] = useState(0);
  const [isRunning, setIsRunning] = useState(false);
  const [speedMultiplier, setSpeedMultiplier] = useState(1);
  const [followCar, setFollowCar] = useState(true);
  const [audioUnlocked, setAudioUnlocked] = useState(false);

  const [hazards, setHazards] = useState([]);
  const [latestAlert, setLatestAlert] = useState(null);
  const [lastCheck, setLastCheck] = useState(null);
  const [isCheckingRoute, setIsCheckingRoute] = useState(false);
  const [isReporting, setIsReporting] = useState(false);
  const [apiError, setApiError] = useState("");

  const checkInFlightRef = useRef(false);
  const lastCheckAtRef = useRef(0);
  const positionRef = useRef(null);

  const vehiclePosition = useMemo(
    () => interpolate(waypoints, currentIndex),
    [currentIndex, waypoints]
  );
  const heading = useMemo(
    () =>
      vehiclePosition.from === vehiclePosition.to
        ? computeBearingDeg(
            // At route start face along the first segment; at the end,
            // keep the last segment's heading. (Was: second-last waypoint
            // to current, which pointed backwards at the start.)
            currentIndex <= 0 ? waypoints[0] : waypoints[waypoints.length - 2],
            currentIndex <= 0 ? waypoints[1] : vehiclePosition
          )
        : computeBearingDeg(vehiclePosition.from, vehiclePosition.to),
    [vehiclePosition, waypoints, currentIndex]
  );
  positionRef.current = { pos: vehiclePosition, heading };

  const refreshHazards = useCallback(async ({ keepExistingOnWarning = false } = {}) => {
    try {
      const data = await listHazards();
      const fresh = data.hazards || [];
      setHazards((prev) => {
        if (keepExistingOnWarning && data.warning && fresh.length === 0) return prev;
        // Keep a just-reported pin visible even if the list call lags behind.
        const freshKeys = new Set(fresh.map((h) => h.sk));
        const justReported = prev.filter(
          (h) => !freshKeys.has(h.sk) && Date.now() - (h._reportedAt || 0) < 60000
        );
        return [...justReported, ...fresh];
      });
    } catch (err) {
      setApiError(err.message);
    }
  }, []);

  const runRouteCheck = useCallback(async ({ force = false, atIndex = null } = {}) => {
    // In-flight guard + throttle: overlapping checks never pile up.
    if (checkInFlightRef.current) return;
    const now = Date.now();
    if (!force && now - lastCheckAtRef.current < CHECK_INTERVAL_MS) return;
    if (force && now - lastCheckAtRef.current < 700) return;
    const { pos, heading: hdg } =
      atIndex !== null
        ? { pos: interpolate(waypoints, atIndex), heading: positionRef.current.heading }
        : positionRef.current;
    checkInFlightRef.current = true;
    lastCheckAtRef.current = now;
    setIsCheckingRoute(true);
    try {
      const result = await checkRoute({
        lat: pos.lat,
        lng: pos.lng,
        heading: hdg,
        speedKmh: 65,
      });
      setApiError("");
      const stamped = { ...result, _id: `check-${now}-${Math.random()}` };
      setLastCheck(stamped);
      setLatestAlert(stamped);
    } catch (err) {
      setApiError(err.message);
    } finally {
      checkInFlightRef.current = false;
      setIsCheckingRoute(false);
    }
  }, [waypoints]);

  useEffect(() => {
    refreshHazards();
  }, [refreshHazards]);

  // Smooth drive: advance the fractional index in small steps.
  useEffect(() => {
    if (!isRunning) return undefined;
    let last = performance.now();
    const timer = setInterval(() => {
      const now = performance.now();
      const dt = now - last;
      last = now;
      setCurrentIndex((prev) => {
        const next = prev + (dt / MS_PER_WAYPOINT_AT_1X) * speedMultiplier;
        if (next >= waypoints.length - 1) {
          setIsRunning(false);
          return waypoints.length - 1;
        }
        return next;
      });
    }, 100);
    return () => clearInterval(timer);
  }, [isRunning, speedMultiplier, waypoints.length]);

  // Proactive checks while playing (throttled + in-flight guarded above).
  useEffect(() => {
    if (!isRunning) return undefined;
    runRouteCheck({ force: true });
    const timer = setInterval(() => runRouteCheck(), 1000);
    return () => clearInterval(timer);
  }, [isRunning, runRouteCheck]);

  // Space = play/pause (demo-friendly), ignored while typing a report.
  useEffect(() => {
    const onKey = (e) => {
      if (e.code !== "Space" || !audioUnlocked) return;
      const tag = e.target?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || e.target?.isContentEditable) return;
      e.preventDefault();
      setIsRunning((prev) => !prev);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [audioUnlocked]);

  const unlockAudio = useCallback(async () => {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) {
        const ctx = new AudioCtx();
        await ctx.resume();
        // Silent blip so the browser marks audio as user-unlocked.
        const buffer = ctx.createBuffer(1, 1, 22050);
        const source = ctx.createBufferSource();
        source.buffer = buffer;
        source.connect(ctx.destination);
        source.start(0);
      }
      if ("speechSynthesis" in window) window.speechSynthesis.getVoices();
    } catch {
      // Still unlock the UI; playback errors are handled in the queue.
    }
    setAudioUnlocked(true);
  }, []);

  const handleSubmitHazardReport = async (transcript) => {
    const duplicate = hazards.some(
      (h) =>
        h.description?.trim().toLowerCase() === transcript.trim().toLowerCase() &&
        Math.abs(h.lat - vehiclePosition.lat) < 0.005 &&
        Math.abs(h.lng - vehiclePosition.lng) < 0.005
    );
    if (duplicate) {
      setApiError("That hazard is already pinned here — no duplicate added.");
      return;
    }
    setIsReporting(true);
    try {
      const result = await reportHazard({
        lat: vehiclePosition.lat,
        lng: vehiclePosition.lng,
        transcript,
      });
      setApiError("");
      if (result.pin) {
        const pin = { ...result.pin, _reportedAt: Date.now() };
        setHazards((prev) => [pin, ...prev.filter((h) => h.sk !== pin.sk)]);
      }
      if (result.ack_text) {
        // Confirmation is queued ahead of the next proactive alert.
        setLatestAlert({
          _id: `report-${Date.now()}-${Math.random()}`,
          risk_level:
            result.pin?.severity === "CRITICAL"
              ? "CRITICAL"
              : result.pin?.severity === "MODERATE" || result.pin?.severity === "MEDIUM"
                ? "MODERATE"
                : "HIGH",
          alert_text: result.ack_text,
          audio_base64: result.audio_base64,
        });
      }
      await refreshHazards({ keepExistingOnWarning: true });
    } catch (err) {
      setApiError(err.message);
    } finally {
      setIsReporting(false);
    }
  };

  return (
    <div className="flex min-h-screen flex-col bg-[#0a0b0d] text-[#eceef1] lg:h-screen">
      <header className="flex h-[52px] items-center justify-between border-b border-[#22262f] px-5">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-[#f2a81d]/20 text-[#f2a81d]">
            <CloudFog className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-base font-bold tracking-tight text-white">MistSense</h1>
            <p className="text-xs text-[#8b93a1]">
              Voice-First Highway Fog &amp; Black-Spot Co-Pilot
            </p>
          </div>
        </div>
        <div className="flex items-center gap-4 text-xs">
          <div className="hidden items-center gap-2 rounded-lg border border-[#22262f] bg-[#0a0b0d] px-3 py-1.5 font-mono text-[#c6ccd6] sm:flex">
            <span>
              {vehiclePosition.lat.toFixed(4)}, {vehiclePosition.lng.toFixed(4)}
            </span>
            <span className="text-[#4a515e]">|</span>
            <span>HDG {Math.round(heading)}&deg;</span>
          </div>
          <div className="flex items-center gap-1.5 rounded-lg border border-[#22262f] bg-[#0a0b0d] px-3 py-1.5">
            <ShieldAlert className="h-4 w-4 text-[#f2a81d]" />
            <span className="font-semibold text-[#eceef1]">
              {hazards.length} Active Pins
            </span>
            <span className={`ml-1 inline-block h-2 w-2 rounded-full ${audioUnlocked ? "animate-pulse bg-emerald-400" : "bg-[#454d5c]"}`} title={audioUnlocked ? "Co-pilot live" : "Co-pilot not started"} />
          </div>
        </div>
      </header>

      {apiError && (
        <div className="border-b border-rose-800/60 bg-rose-950/70 px-5 py-2 text-xs text-rose-200">
          Backend notice: {apiError}
        </div>
      )}

      {/* UI v2: map + simulator stacked left (controls always visible,
          no scroll-hunting), voice HUD right. Mobile: HUD first. */}
      <main className="flex flex-1 flex-col gap-5 p-5 lg:grid lg:min-h-0 lg:grid-cols-[13fr_7fr] lg:overflow-hidden">
        <section className="order-2 flex min-h-0 flex-col gap-4 lg:order-1">
          <div className="h-[340px] shrink-0 lg:h-auto lg:min-h-[320px] lg:flex-1">
            <MapView
              waypoints={waypoints}
              vehiclePosition={vehiclePosition}
              heading={heading}
              hazards={hazards}
              currentIndex={currentIndex}
              followCar={followCar}
              onToggleFollow={() => setFollowCar((prev) => !prev)}
            />
          </div>
          <DriveSimulator
            waypoints={waypoints}
            currentIndex={currentIndex}
            isRunning={isRunning}
            speedMultiplier={speedMultiplier}
            playDisabled={!audioUnlocked}
            onToggleRun={() => setIsRunning((prev) => !prev)}
            onReset={() => {
              setIsRunning(false);
              setCurrentIndex(0);
              setLatestAlert(null);
              setLastCheck(null);
              lastCheckAtRef.current = 0;
            }}
            onChangeSpeed={setSpeedMultiplier}
            onJumpToWaypoint={(idx) => {
              setCurrentIndex(idx);
              // Re-check immediately at the new position instead of
              // waiting for the next interval tick with stale HUD/voice.
              if (audioUnlocked) runRouteCheck({ force: true, atIndex: idx });
            }}
          />
        </section>

        <aside className="order-1 lg:order-2 lg:min-h-0 lg:overflow-y-auto lg:pr-1">
          <VoiceCoPilot
            audioUnlocked={audioUnlocked}
            onUnlockAudio={unlockAudio}
            latestAlert={latestAlert}
            lastCheck={lastCheck}
            hazardCount={hazards.length}
            isCheckingRoute={isCheckingRoute}
            isReporting={isReporting}
            onCheckNow={() => runRouteCheck({ force: true })}
            onSubmitHazardReport={handleSubmitHazardReport}
          />
        </aside>
      </main>
    </div>
  );
}
