import { useEffect, useMemo } from "react";
import L from "leaflet";
import {
  CircleMarker,
  MapContainer,
  Marker,
  Polyline,
  Popup,
  TileLayer,
  useMap,
} from "react-leaflet";

const SEVERITY_COLORS = {
  CRITICAL: "#ef4444",
  HIGH: "#f97316",
  MEDIUM: "#f59e0b",
  LOW: "#38bdf8",
};

function createCarIcon(headingDeg) {
  return L.divIcon({
    className: "mistsense-car-marker",
    html: `
      <div style="
        transform: rotate(${headingDeg}deg);
        width: 34px;
        height: 34px;
        display: flex;
        align-items: center;
        justify-content: center;
      ">
        <svg viewBox="0 0 24 24" width="30" height="30" fill="#22d3ee" stroke="#0f172a" stroke-width="1.8">
          <path d="M12 2L19 20L12 16L5 20L12 2Z" />
        </svg>
      </div>
    `,
    iconSize: [34, 34],
    iconAnchor: [17, 17],
  });
}

function RecenterMap({ position, followCar }) {
  const map = useMap();

  useEffect(() => {
    if (followCar && position) {
      map.panTo([position.lat, position.lng], { animate: true, duration: 0.6 });
    }
  }, [followCar, map, position]);

  return null;
}

export default function MapView({
  waypoints,
  vehiclePosition,
  heading,
  hazards,
  followCar,
  onToggleFollow,
}) {
  const routePolyline = useMemo(
    () => waypoints.map((wp) => [wp.lat, wp.lng]),
    [waypoints]
  );

  const carIcon = useMemo(() => createCarIcon(heading), [heading]);

  return (
    <div className="relative h-full w-full overflow-hidden rounded-2xl border border-slate-800 bg-slate-900 shadow-2xl">
      <MapContainer
        center={[vehiclePosition.lat, vehiclePosition.lng]}
        zoom={12}
        scrollWheelZoom
        className="h-full w-full"
      >
        <TileLayer
          attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
          url="https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png"
        />

        <RecenterMap position={vehiclePosition} followCar={followCar} />

        {/* Mumbai-Pune Expressway Corridor */}
        <Polyline
          positions={routePolyline}
          pathOptions={{ color: "#06b6d4", weight: 4, opacity: 0.75 }}
        />

        {/* Fog-Prone & Black-Spot Corridor Waypoints */}
        {waypoints
          .filter((wp) => wp.fog_prone || wp.zone_type === "black_spot")
          .map((wp) => (
            <CircleMarker
              key={`wp-${wp.id}`}
              center={[wp.lat, wp.lng]}
              radius={wp.zone_type === "black_spot" ? 9 : 6}
              pathOptions={{
                color: wp.zone_type === "black_spot" ? "#f43f5e" : "#94a3b8",
                fillColor: wp.zone_type === "black_spot" ? "#f43f5e" : "#64748b",
                fillOpacity: 0.28,
                weight: 1.5,
                dashArray: "3 3",
              }}
            >
              <Popup>
                <div className="text-xs text-slate-900">
                  <p className="font-bold">{wp.name}</p>
                  <p>
                    Km {wp.km_marker} · Elev {wp.elevation_m}m
                  </p>
                  <p className="mt-1 text-slate-700">{wp.notes}</p>
                </div>
              </Popup>
            </CircleMarker>
          ))}

        {/* Active Crowdsourced DynamoDB Hazard Pins */}
        {hazards.map((pin) => {
          const color = SEVERITY_COLORS[pin.severity] || SEVERITY_COLORS.MEDIUM;
          return (
            <CircleMarker
              key={pin.sk}
              center={[pin.lat, pin.lng]}
              radius={10}
              pathOptions={{
                color,
                fillColor: color,
                fillOpacity: 0.7,
                weight: 2,
              }}
            >
              <Popup>
                <div className="max-w-xs text-xs text-slate-900">
                  <span
                    className="inline-block rounded px-1.5 py-0.5 text-[10px] font-bold text-white"
                    style={{ backgroundColor: color }}
                  >
                    {pin.severity}
                  </span>
                  <p className="mt-1 font-semibold">{pin.description}</p>
                  <p className="mt-1 text-[11px] text-slate-600">
                    Geohash: {pin.pk}
                  </p>
                </div>
              </Popup>
            </CircleMarker>
          );
        })}

        {/* Vehicle Marker */}
        <Marker
          position={[vehiclePosition.lat, vehiclePosition.lng]}
          icon={carIcon}
        />
      </MapContainer>

      {/* Map Overlay Legend & Follow Toggle */}
      <div className="pointer-events-auto absolute right-3 top-3 z-[400] flex flex-col gap-2">
        <button
          type="button"
          onClick={onToggleFollow}
          className={`rounded-lg border px-3 py-1.5 text-xs font-semibold backdrop-blur transition ${
            followCar
              ? "border-cyan-500/60 bg-cyan-950/80 text-cyan-200"
              : "border-slate-700 bg-slate-900/85 text-slate-300 hover:border-slate-500"
          }`}
        >
          {followCar ? "Auto-Follow: ON" : "Auto-Follow: OFF"}
        </button>

        <div className="rounded-lg border border-slate-800 bg-slate-950/85 px-3 py-2 text-[11px] text-slate-300 backdrop-blur">
          <div className="flex items-center gap-2">
            <span className="inline-block h-2.5 w-2.5 rounded-full bg-red-500" />
            <span>Critical / Black-Spot</span>
          </div>
          <div className="mt-1 flex items-center gap-2">
            <span className="inline-block h-2.5 w-2.5 rounded-full bg-amber-500" />
            <span>Crowdsourced Fog Pin</span>
          </div>
          <div className="mt-1 flex items-center gap-2">
            <span className="inline-block h-2.5 w-2.5 rounded-full bg-cyan-400" />
            <span>Vehicle Position</span>
          </div>
        </div>
      </div>
    </div>
  );
}
