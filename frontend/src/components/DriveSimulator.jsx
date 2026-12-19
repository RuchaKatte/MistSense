import { FastForward, MapPin, Pause, Play, RotateCcw } from "lucide-react";

const SPEED_OPTIONS = [1, 2, 5];

export default function DriveSimulator({
  waypoints,
  currentIndex,
  isRunning,
  speedMultiplier,
  playDisabled,
  onToggleRun,
  onReset,
  onChangeSpeed,
  onJumpToWaypoint,
}) {
  // currentIndex is fractional while driving (smooth car movement).
  const displayIndex = Math.min(
    waypoints.length - 1,
    Math.max(0, Math.round(currentIndex))
  );
  const currentWaypoint = waypoints[displayIndex] || waypoints[0];
  const progressPct =
    waypoints.length > 1
      ? Math.round((currentIndex / (waypoints.length - 1)) * 100)
      : 0;

  const ghatIndex = Math.min(7, Math.max(0, waypoints.length - 1));
  const khalapurIndex = Math.min(12, Math.max(0, waypoints.length - 1));

  return (
    <div className="flex flex-col gap-3 border-t border-[#22262f] px-1 pt-4">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-sm font-bold   text-[#eceef1]">
            Drive Simulator
          </h2>
          <p className="text-xs text-[#8b93a1]">
            Mumbai–Pune Expressway · Pune → Mumbai
          </p>
        </div>
        <span className="rounded-md border border-[#2b303b] bg-[#0a0b0d] px-2 py-1 font-mono text-xs text-[#c6ccd6]">
          Km {currentWaypoint?.km_marker?.toFixed(1)} / {waypoints[waypoints.length - 1]?.km_marker?.toFixed(0)}
        </span>
      </div>

      <div className="">
        <div className="flex items-start justify-between gap-2">
          <div>
            <p className="text-sm font-semibold text-white">{currentWaypoint?.name}</p>
            <p className="mt-0.5 text-xs text-[#8b93a1]">{currentWaypoint?.notes}</p>
          </div>
          {currentWaypoint?.fog_prone && (
            <span className="shrink-0 text-[11px] font-medium text-[#f2a81d]">
              Fog zone
            </span>
          )}
        </div>

        <div className="mt-3">
          <div className="mb-1 flex justify-between text-[11px] text-[#8b93a1]">
            <span>
              {currentWaypoint?.name} · Waypoint {displayIndex + 1} / {waypoints.length}
            </span>
            <span>{progressPct}%</span>
          </div>
          <div className="mb-2 h-1.5 overflow-hidden rounded-full bg-[#171a20]">
            <div className="h-full rounded-full bg-[#f2a81d] transition-all duration-200" style={{ width: `${progressPct}%` }} />
          </div>
          <input
            type="range"
            min={0}
            max={Math.max(0, waypoints.length - 1)}
            step={0.01}
            value={currentIndex}
            onChange={(e) => onJumpToWaypoint(Number(e.target.value))}
            aria-label="Scrub route"
            className="h-1.5 w-full cursor-pointer accent-[#f2a81d]"
          />
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onToggleRun}
            disabled={playDisabled && !isRunning}
            title={playDisabled ? "Tap Start Co-Pilot first to unlock voice alerts" : ""}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-bold transition disabled:opacity-40 ${
              isRunning
                ? "bg-[#eceef1] text-[#141414] hover:bg-white"
                : "bg-[#eceef1] text-[#141414] hover:bg-white"
            }`}
          >
            {isRunning ? (
              <>
                <Pause className="h-4 w-4" /> Pause
              </>
            ) : (
              <>
                <Play className="h-4 w-4" /> Play
              </>
            )}
          </button>

          <button
            type="button"
            onClick={onReset}
            className="inline-flex items-center gap-1 rounded-lg border border-[#2b303b] bg-[#171a20] px-2.5 py-2 text-xs font-semibold text-[#eceef1] hover:border-[#454d5c]"
          >
            <RotateCcw className="h-3.5 w-3.5" /> Reset
          </button>

          <button
            type="button"
            onClick={() => onJumpToWaypoint(ghatIndex)}
            title="Jump to Khandala Ghat fog black-spot"
            className="inline-flex items-center gap-1 rounded-lg border border-[#2b303b] text-[#c6ccd6] hover:border-[#454d5c] hover:text-white"
          >
            <MapPin className="h-3.5 w-3.5" /> Ghat
          </button>

          <button
            type="button"
            onClick={() => onJumpToWaypoint(khalapurIndex)}
            title="Jump to Khopoli / Khalapur Toll"
            className="inline-flex items-center gap-1 rounded-lg border border-[#2b303b] bg-transparent px-2.5 py-2 text-xs font-medium text-[#c6ccd6] transition-colors hover:border-[#454d5c] hover:text-white"
          >
            <MapPin className="h-3.5 w-3.5" /> Khalapur
          </button>
        </div>

        <div className="flex items-center gap-1 rounded-lg border border-[#22262f] bg-[#0a0b0d] p-1">
          <FastForward className="mx-1 h-3.5 w-3.5 text-[#8b93a1]" />
          {SPEED_OPTIONS.map((spd) => (
            <button
              key={spd}
              type="button"
              onClick={() => onChangeSpeed(spd)}
              className={`rounded px-2 py-1 text-xs font-bold transition ${
                speedMultiplier === spd
                  ? "bg-[#eceef1] text-[#141414]"
                  : "text-[#8b93a1] hover:text-[#eceef1]"
              }`}
            >
              {spd}x
            </button>
          ))}
        </div>
      </div>
      {playDisabled && !isRunning && (
        <p className="text-[11px] text-[#f2a81d]">
          Tap “Start Co-Pilot” above first — browsers block voice alerts until you do.
        </p>
      )}
    </div>
  );
}
