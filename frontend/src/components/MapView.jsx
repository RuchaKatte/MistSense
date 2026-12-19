import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import L from "leaflet";
import {
  Circle,
  CircleMarker,
  MapContainer,
  Marker,
  Polyline,
  Popup,
  TileLayer,
  useMap,
} from "react-leaflet";

// Spec colours, with backend vocabulary mapped onto them:
// MODERATE/MEDIUM/LOW = amber, DENSE/HIGH = orange, CRITICAL = red.
const SEVERITY_COLORS = {
  CRITICAL: "#ef4444",
  DENSE: "#f97316",
  HIGH: "#f97316",
  MODERATE: "#f59e0b",
  MEDIUM: "#f59e0b",
  LOW: "#f59e0b",
};

function createCarIcon(headingDeg) {
  return L.divIcon({
    className: "mistsense-car-marker",
    html: `
      <div style="position:relative;width:34px;height:34px;">
        <div class="mistsense-car-arrow" style="transform: rotate(${headingDeg}deg);">
        <svg viewBox="0 0 24 24" width="30" height="30" fill="#eceef1" stroke="#0a0b0d" stroke-width="1.8">
          <path d="M12 2L19 20L12 16L5 20L12 2Z" />
        </svg>
        </div>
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
      map.panTo([position.lat, position.lng], { animate: true, duration: 0.4 });
    }
  }, [followCar, map, position]);
  return null;
}

function nearestLandmark(pin, waypoints) {
  if (pin.landmark) return pin.landmark;
  let best = null;
  let bestDist = Infinity;
  for (const wp of waypoints) {
    const d = (wp.lat - pin.lat) ** 2 + (wp.lng - pin.lng) ** 2;
    if (d < bestDist) {
      bestDist = d;
      best = wp;
    }
  }
  return best ? `${best.name} (Km ${best.km_marker})` : "Mumbai–Pune Expressway";
}

function minutesLeft(pin) {
  if (!pin.expires_at) return null;
  return Math.max(0, Math.round((pin.expires_at * 1000 - Date.now()) / 60000));
}

export default function MapView({
  waypoints,
  vehiclePosition,
  heading,
  hazards,
  currentIndex = 0,
  followCar,
  onToggleFollow,
}) {
  // If the Esri tile CDN is blocked/unreachable, fall back to OSM tiles
  // (darkened via CSS) instead of leaving a blank map.
  const [tileFallback, setTileFallback] = useState(false);
  const tileErrorsRef = useRef(0);
  const onTileError = () => {
    tileErrorsRef.current += 1;
    if (tileErrorsRef.current >= 4) setTileFallback(true);
  };
  const routePolyline = useMemo(
    () => waypoints.map((wp) => [wp.lat, wp.lng]),
    [waypoints]
  );
  const travelledPolyline = useMemo(() => {
    const whole = Math.floor(currentIndex);
    const pts = routePolyline.slice(0, whole + 1);
    pts.push([vehiclePosition.lat, vehiclePosition.lng]);
    return pts;
  }, [currentIndex, routePolyline, vehiclePosition]);
  // Round heading so the icon is not rebuilt on every animation frame.
  const carIcon = useMemo(() => createCarIcon(Math.round(heading)), [heading]);

  return (
    <div className="relative h-full w-full overflow-hidden border border-[#22262f] bg-[#0d0f12]">
      <MapContainer
        center={[vehiclePosition.lat, vehiclePosition.lng]}
        zoom={12}
        scrollWheelZoom
        className="h-full w-full"
      >
        {/* Esri dark-gray basemap: keyless. CARTO basemaps now serve
            "API KEY REQUIRED" watermark tiles without a key. */}
        {tileFallback ? (
          <TileLayer
            attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
            url="https://tile.openstreetmap.org/{z}/{x}/{y}.png"
            className="dark-osm-tiles"
          />
        ) : (
          <>
            <TileLayer
              attribution='Tiles &copy; Esri &mdash; Esri, DeLorme, NAVTEQ'
              url="https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}"
              eventHandlers={{ tileerror: onTileError }}
            />
            <TileLayer
              attribution='Tiles &copy; Esri &mdash; Esri, DeLorme, NAVTEQ'
              url="https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}"
              eventHandlers={{ tileerror: onTileError }}
            />
          </>
        )}
        <RecenterMap position={vehiclePosition} followCar={followCar} />

        {/* Route casing + remaining (dim) + travelled (bright) */}
        <Polyline positions={routePolyline} pathOptions={{ color: "#050607", weight: 8, opacity: 0.9 }} />
        <Polyline positions={routePolyline} pathOptions={{ color: "#454d5c", weight: 3.5, opacity: 0.9, dashArray: "1 7", lineCap: "round" }} />
        <Polyline positions={travelledPolyline} pathOptions={{ color: "#eceef1", weight: 4, opacity: 0.95 }} />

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
                <div className="text-xs text-[#eceef1]">
                  <p className="font-bold">{wp.name}</p>
                  <p>
                    Km {wp.km_marker} · Elev {wp.elevation_m}m
                  </p>
                  <p className="mt-1 text-[#8b93a1]">{wp.notes}</p>
                </div>
              </Popup>
            </CircleMarker>
          ))}

        {hazards.map((pin) => {
          const severity = (pin.severity || "MODERATE").toUpperCase();
          const color = SEVERITY_COLORS[severity] || SEVERITY_COLORS.MODERATE;
          const mins = minutesLeft(pin);
          return (
            <Fragment key={pin.sk || `${pin.lat}-${pin.lng}-${pin.description}`}>
            <Circle
              key={`halo-${pin.sk || pin.description}`}
              center={[pin.lat, pin.lng]}
              radius={severity === "CRITICAL" ? 1400 : severity === "MODERATE" || severity === "MEDIUM" || severity === "LOW" ? 700 : 1000}
              pathOptions={{ color, fillColor: color, fillOpacity: 0.09, weight: 1, opacity: 0.35, className: "fog-halo" }}
            />
            <CircleMarker
              key={pin.sk || `${pin.lat}-${pin.lng}-${pin.description}`}
              center={[pin.lat, pin.lng]}
              radius={11}
              pathOptions={{ color, fillColor: color, fillOpacity: 0.75, weight: 2 }}
            >
              <Popup>
                <div className="max-w-xs text-xs text-[#eceef1]">
                  <span
                    className="inline-block rounded px-1.5 py-0.5 text-[10px] font-bold text-white"
                    style={{ backgroundColor: color }}
                  >
                    {severity}
                  </span>
                  <p className="mt-1 font-semibold">{pin.description}</p>
                  <p className="mt-1 text-[11px] text-[#4a515e]">
                    Near: {nearestLandmark(pin, waypoints)}
                  </p>
                  <p className="text-[11px] text-[#4a515e]">
                    {mins !== null ? `Expires in ${mins} min` : "Expiry unknown"}
                    {pin.pk ? ` · Geohash ${pin.pk}` : ""}
                  </p>
                </div>
              </Popup>
            </CircleMarker>
            </Fragment>
          );
        })}

        <Marker position={[vehiclePosition.lat, vehiclePosition.lng]} icon={carIcon} />
      </MapContainer>

      <div className="pointer-events-auto absolute right-3 top-3 z-[400] flex flex-col gap-2">
        <button
          type="button"
          onClick={onToggleFollow}
          className={`rounded-lg border px-3 py-1.5 text-xs font-semibold  transition ${
            followCar
              ? "border-[#454d5c] bg-[#171a20] text-[#eceef1]"
              : "border-[#2b303b] bg-[#101216]/85 text-[#c6ccd6] hover:border-[#454d5c]"
          }`}
        >
          {followCar ? "Auto-Follow: ON" : "Auto-Follow: OFF"}
        </button>
        <div className="rounded-lg border border-[#22262f] bg-[#0d0f12]/90 px-3 py-2 text-[11px] text-[#c6ccd6] ">
          <div className="flex items-center gap-2">
            <span className="inline-block h-2.5 w-2.5 rounded-[2px] bg-red-500" />
            <span>Critical</span>
          </div>
          <div className="mt-1 flex items-center gap-2">
            <span className="inline-block h-2.5 w-2.5 rounded-[2px] bg-orange-500" />
            <span>Dense / high</span>
          </div>
          <div className="mt-1 flex items-center gap-2">
            <span className="inline-block h-2.5 w-2.5 rounded-full bg-[#f2a81d]" />
            <span>Moderate</span>
          </div>
          <div className="mt-1 flex items-center gap-2">
            <span className="inline-block h-2.5 w-2.5 rounded-full bg-[#eceef1]" />
            <span>Vehicle</span>
          </div>
        </div>
      </div>
    </div>
  );
}
