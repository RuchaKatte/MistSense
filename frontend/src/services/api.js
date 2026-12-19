const API_BASE_URL = (
  import.meta.env.VITE_API_BASE_URL || "http://127.0.0.1:3000"
).replace(/\/+$/, "");

const OFFLINE_DEMO = import.meta.env.VITE_OFFLINE_DEMO === "true";
// Offline pins must survive listHazards() refreshes, or reported pins
// vanish ~60s after reporting in demo mode.
const offlinePins = [];
const REQUEST_TIMEOUT_MS = 30000;

async function requestJson(path, options = {}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  let response;
  try {
    response = await fetch(`${API_BASE_URL}${path}`, {
      headers: { "Content-Type": "application/json", ...(options.headers || {}) },
      ...options,
      signal: controller.signal,
    });
  } catch (err) {
    if (err.name === "AbortError") {
      throw new Error(`Backend timed out after ${REQUEST_TIMEOUT_MS / 1000}s (${API_BASE_URL}${path})`);
    }
    throw new Error(
      `Cannot reach backend at ${API_BASE_URL}. Check VITE_API_BASE_URL in frontend/.env and that the API is deployed/running.`
    );
  } finally {
    clearTimeout(timeout);
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.error || `API request failed with status ${response.status}`);
  }
  return data;
}

/** payload: { lat, lng, heading, speedKmh } */
export async function checkRoute(payload) {
  const { lat, lng, heading, speedKmh } = payload;
  if (OFFLINE_DEMO) return buildMockRouteCheck({ lat, lng, heading });
  return requestJson("/check-route", {
    method: "POST",
    body: JSON.stringify({ lat, lng, heading, speed_kmh: speedKmh }),
  });
}

/** payload: { lat, lng, transcript, audioBase64?, mediaFormat?, severity? } */
export async function reportHazard(payload) {
  const { lat, lng, transcript, audioBase64 = null, mediaFormat = "webm", severity = "" } = payload;
  if (OFFLINE_DEMO) {
    const lower = (transcript || "").toLowerCase();
    const mockSeverity =
      severity ||
      (lower.includes("zero visibility") || lower.includes("accident")
        ? "CRITICAL"
        : lower.includes("dense") || lower.includes("truck")
          ? "DENSE"
          : "MODERATE");
    const pin = {
        pk: "offline",
        sk: `${new Date().toISOString()}#demo-${Math.random().toString(36).slice(2, 8)}`,
        lat,
        lng,
        severity: mockSeverity,
        description: transcript,
        expires_at: Math.floor(Date.now() / 1000) + 7200,
      };
    offlinePins.unshift(pin);
    return {
      saved: true,
      transcript,
      ack_text: `Report saved. ${mockSeverity.toLowerCase()} fog hazard pinned here. Drivers behind you will be alerted.`,
      pin,
      audio_base64: null,
      fallback_tts: true,
      agent_mode: "offline-demo",
    };
  }
  return requestJson("/report-hazard", {
    method: "POST",
    body: JSON.stringify({
      lat,
      lng,
      transcript,
      audio_base64: audioBase64,
      media_format: mediaFormat,
      severity,
    }),
  });
}

/** params: { lat, lng } for nearby geohash cells, or {} for corridor pins. */
export async function listHazards(params = {}) {
  if (OFFLINE_DEMO) return { count: offlinePins.length, hazards: [...offlinePins] };
  const query =
    params && typeof params.lat === "number" && typeof params.lng === "number"
      ? `?lat=${params.lat.toFixed(5)}&lng=${params.lng.toFixed(5)}`
      : "";
  return requestJson(`/hazards${query}`, { method: "GET" });
}

export async function synthesizeTts(text) {
  if (OFFLINE_DEMO) return { text, audio_base64: null, fallback_tts: true };
  return requestJson("/tts", {
    method: "POST",
    body: JSON.stringify({ text, tts_only: true }),
  });
}

function buildMockRouteCheck({ lat, lng }) {
  // Lonavala -> Khalapur ghat stretch by longitude (lat alone also matches
  // clear stretches). Waypoints 6-12 sit at lng 73.27-73.42.
  const inGhat = lng >= 73.30 && lng <= 73.45 && lat >= 18.7; // ends before Khalapur (73.268) so the alert clears after the ghat
  return {
    risk_level: inGhat ? "HIGH" : "LOW",
    alert_text: inGhat
      ? "Dense fog zone near Khandala Ghat. Slow to 40 kilometers per hour and switch on fog lamps."
      : "Expressway clear ahead. Maintain safe lane discipline.",
    recommended_speed_kmh: inGhat ? 40 : 80,
    visibility_m: inGhat ? 180 : 4500,
    temperature_c: inGhat ? 17.2 : 24.5,
    dew_point_c: inGhat ? 16.4 : 18.1,
    relative_humidity_pct: inGhat ? 96 : 68,
    fog_risk: inGhat ? "DENSE_FOG" : "CLEAR",
    reasoning: "Offline demo heuristic along Mumbai-Pune Expressway.",
    audio_base64: null,
    fallback_tts: true,
    agent_mode: "offline-demo",
    geohash_5: "offline",
    tools_used: ["get_visibility", "get_hazards_ahead", "calculate_risk"],
    hazards_ahead: [],
  };
}
