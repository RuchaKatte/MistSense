import { useCallback, useEffect, useMemo, useState } from "react";
import { CloudFog, ShieldAlert } from "lucide-react";
import routeData from "../../shared/mumbai_pune_route.json";
import DriveSimulator from "./components/DriveSimulator";
import MapView from "./components/MapView";
import VoiceCoPilot from "./components/VoiceCoPilot";
import { checkRoute, listHazards, reportHazard } from "./services/api";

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

export default function App() {
  const waypoints = routeData.waypoints;
  const [currentIndex, setCurrentIndex] = useState(0);
  const [isRunning, setIsRunning] = useState(false);
  const [speedMultiplier, setSpeedMultiplier] = useState(1);
  const [followCar, setFollowCar] = useState(true);

  const [hazards, setHazards] = useState([]);
  const [latestAlert, setLatestAlert] = useState(null);
  const [isCheckingRoute, setIsCheckingRoute] = useState(false);
  const [isReporting, setIsReporting] = useState(false);
  const [apiError, setApiError] = useState("");

  const vehiclePosition = waypoints[currentIndex] || waypoints[0];
  const heading = useMemo(() => {
    const next = waypoints[Math.min(currentIndex + 1, waypoints.length - 1)];
    const prev = waypoints[Math.max(currentIndex - 1, 0)];
    return currentIndex < waypoints.length - 1
      ? computeBearingDeg(vehiclePosition, next)
      : computeBearingDeg(prev, vehiclePosition);
  }, [currentIndex, vehiclePosition, waypoints]);

  const refreshHazards = useCallback(async () => {
    try {
      const data = await listHazards();
      setHazards(data.hazards || []);
    } catch (err) {
      setApiError(err.message);
    }
  }, []);

  const runRouteCheck = useCallback(
    async (pos, hdg) => {
      setIsCheckingRoute(true);
      setApiError("");
      try {
        const result = await checkRoute({
          lat: pos.lat,
          lng: pos.lng,
          heading: hdg,
          speedKmh: 65,
        });
        setLatestAlert(result);
      } catch (err) {
        setApiError(err.message);
      } finally {
        setIsCheckingRoute(false);
      }
    },
    []
  );

  // Initial hazard load
  useEffect(() => {
    refreshHazards();
  }, [refreshHazards]);

  // Advance simulated drive along waypoints
  useEffect(() => {
    if (!isRunning) return undefined;

    const intervalMs = Math.max(1200, Math.round(5000 / speedMultiplier));
    const timer = setInterval(() => {
      setCurrentIndex((prev) => {
        if (prev >= waypoints.length - 1) {
          setIsRunning(false);
          return prev;
        }
        return prev + 1;
      });
    }, intervalMs);

    return () => clearInterval(timer);
  }, [isRunning, speedMultiplier, waypoints.length]);

  // Check route risk whenever vehicle moves to a new waypoint while driving
  useEffect(() => {
    if (isRunning) {
      runRouteCheck(vehiclePosition, heading);
    }
  }, [currentIndex, heading, isRunning, runRouteCheck, vehiclePosition]);

  const handleSubmitHazardReport = async (transcript) => {
    setIsReporting(true);
    setApiError("");
    try {
      const result = await reportHazard({
        lat: vehiclePosition.lat,
        lng: vehiclePosition.lng,
        transcript,
      });
      if (result.pin) {
        setHazards((prev) => [result.pin, ...prev]);
      }
      if (result.ack_text) {
        setLatestAlert({
          risk_level: result.pin?.severity === "CRITICAL" ? "CRITICAL" : "HIGH",
          alert_text: result.ack_text,
          audio_base64: result.audio_base64,
        });
      }
      await refreshHazards();
    } catch (err) {
      setApiError(err.message);
    } finally {
      setIsReporting(false);
    }
  };

  return (
    <div className="flex h-screen flex-col bg-slate-950 text-slate-100">
      {/* Top Cockpit Header */}
      <header className="flex items-center justify-between border-b border-slate-800 bg-slate-900/80 px-5 py-3 backdrop-blur">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-amber-500/20 text-amber-400">
            <CloudFog className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-base font-bold tracking-tight text-white">
              MistSense
            </h1>
            <p className="text-xs text-slate-400">
              Voice-First Highway Fog & Black-Spot Co-Pilot
            </p>
          </div>
        </div>

        <div className="flex items-center gap-4 text-xs">
          <div className="hidden items-center gap-2 rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5 font-mono text-slate-300 sm:flex">
            <span>
              {vehiclePosition.lat.toFixed(4)}, {vehiclePosition.lng.toFixed(4)}
            </span>
            <span className="text-slate-600">|</span>
            <span>HDG {Math.round(heading)}&deg;</span>
          </div>

          <div className="flex items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5">
            <ShieldAlert className="h-4 w-4 text-amber-400" />
            <span className="font-semibold text-slate-200">
              {hazards.length} Active Pins
            </span>
          </div>
        </div>
      </header>

      {/* Optional API Status Banner */}
      {apiError && (
        <div className="border-b border-rose-800/60 bg-rose-950/70 px-5 py-2 text-xs text-rose-200">
          Backend notice: {apiError} (Check `VITE_API_BASE_URL` or run `sam local start-api`)
        </div>
      )}

      {/* Main Split Cockpit Layout */}
      <main className="grid flex-1 grid-cols-1 gap-4 overflow-hidden p-4 lg:grid-cols-12">
        <section className="h-[420px] lg:col-span-8 lg:h-full">
          <MapView
            waypoints={waypoints}
            vehiclePosition={vehiclePosition}
            heading={heading}
            hazards={hazards}
            followCar={followCar}
            onToggleFollow={() => setFollowCar((prev) => !prev)}
          />
        </section>

        <aside className="flex flex-col gap-4 overflow-y-auto lg:col-span-4">
          <VoiceCoPilot
            latestAlert={latestAlert}
            isCheckingRoute={isCheckingRoute}
            isReporting={isReporting}
            onCheckNow={() => runRouteCheck(vehiclePosition, heading)}
            onSubmitHazardReport={handleSubmitHazardReport}
          />

          <DriveSimulator
            waypoints={waypoints}
            currentIndex={currentIndex}
            isRunning={isRunning}
            speedMultiplier={speedMultiplier}
            onToggleRun={() => setIsRunning((prev) => !prev)}
            onReset={() => {
              setIsRunning(false);
              setCurrentIndex(0);
              setLatestAlert(null);
            }}
            onChangeSpeed={setSpeedMultiplier}
            onJumpToWaypoint={(idx) => setCurrentIndex(idx)}
          />
        </aside>
      </main>
    </div>
  );
}
