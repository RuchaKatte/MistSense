const API_BASE_URL = (
  import.meta.env.VITE_API_BASE_URL || "http://127.0.0.1:3000"
).replace(/\/+$/, "");

const OFFLINE_DEMO = import.meta.env.VITE_OFFLINE_DEMO === "true";

async function requestJson(path, options = {}) {
  const response = await fetch(`${API_BASE_URL}${path}`, {
    headers: {
      "Content-Type": "application/json",
      ...(options.headers || {}),
    },
    ...options,
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.error || `API request failed with status ${response.status}`);
  }
  return data;
}

/**
 * Evaluate fog & black-spot risk ahead of the vehicle.
 * Invokes Strands Agent + Bedrock + Open-Meteo + DynamoDB + Amazon Polly.
 */
export async function checkRoute({ lat, lng, heading, speedKmh }) {
  if (OFFLINE_DEMO) {
    return buildMockRouteCheck({ lat, lng, heading });
  }

  return requestJson("/check-route", {
    method: "POST",
    body: JSON.stringify({
      lat,
      lng,
      heading,
      speed_kmh: speedKmh,
    }),
  });
}

/**
 * Submit a driver voice hazard report (transcript or base64 audio clip)
 * to be geohashed and saved in DynamoDB with TTL.
 */
export async function reportHazard({
  lat,
  lng,
  transcript,
  audioBase64 = null,
  mediaFormat = "webm",
  severity = "",
}) {
  if (OFFLINE_DEMO) {
    return {
      saved: true,
      transcript,
      ack_text: `Offline demo pin saved: ${transcript}`,
      pin: {
        pk: "te7u8",
        sk: `${new Date().toISOString()}#demo`,
        lat,
        lng,
        severity: severity || "HIGH",
        description: transcript,
        expires_at: Math.floor(Date.now() / 1000) + 7200,
      },
      audio_base64: null,
      fallback_tts: true,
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

/**
 * Fetch active non-expired hazard pins from DynamoDB for the Leaflet map.
 */
export async function listHazards(coords = null) {
  if (OFFLINE_DEMO) {
    return { count: 0, hazards: [] };
  }

  const query =
    coords && typeof coords.lat === "number" && typeof coords.lng === "number"
      ? `?lat=${coords.lat.toFixed(5)}&lng=${coords.lng.toFixed(5)}`
      : "";

  return requestJson(`/hazards${query}`, { method: "GET" });
}

/**
 * Request standalone Amazon Polly Neural TTS audio for arbitrary alert text.
 */
export async function synthesizeTts(text) {
  if (OFFLINE_DEMO) {
    return { text, audio_base64: null, fallback_tts: true };
  }

  return requestJson("/tts", {
    method: "POST",
    body: JSON.stringify({ text, tts_only: true }),
  });
}

// TODO: Remove or expand this offline helper once backend deployment is always live.
function buildMockRouteCheck({ lat }) {
  const inGhat = lat >= 18.745 && lat <= 18.81;
  return {
    risk_level: inGhat ? "HIGH" : "LOW",
    alert_text: inGhat
      ? "Dense fog zone near Khandala Ghat. Slow to 40 kilometers per hour and switch on fog lamps."
      : "Expressway clear ahead. Maintain safe lane discipline.",
    recommended_speed_kmh: inGhat ? 40 : 80,
    visibility_m: inGhat ? 180 : 4500,
    reasoning: "Offline demo heuristic along Mumbai-Pune Expressway.",
    audio_base64: null,
    fallback_tts: true,
    agent_mode: "offline-demo",
  };
}
