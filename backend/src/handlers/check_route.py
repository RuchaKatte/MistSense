"""Lambda handler for POST /check-route and POST /tts."""

from __future__ import annotations

import base64
import json
import logging
from typing import Any, Dict

from src.agent.copilot_agent import analyze_route_risk
from src.utils.geo import encode_geohash
from src.utils.polly import synthesize_speech

logger = logging.getLogger(__name__)
logger.setLevel(logging.INFO)

CORS_HEADERS = {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type,Authorization",
    "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
}


def _response(status_code: int, payload: Dict[str, Any]) -> Dict[str, Any]:
    return {
        "statusCode": status_code,
        "headers": CORS_HEADERS,
        "body": json.dumps(payload),
    }


def _parse_body(event: Dict[str, Any]) -> Dict[str, Any]:
    raw_body = event.get("body") or "{}"
    if event.get("isBase64Encoded"):
        raw_body = base64.b64decode(raw_body).decode("utf-8")
    return json.loads(raw_body) if isinstance(raw_body, str) else raw_body


def lambda_handler(event: Dict[str, Any], context: Any) -> Dict[str, Any]:
    """
    Evaluate ahead-of-vehicle fog/black-spot risk and return spoken Polly audio.

    Request body (POST /check-route):
      { "lat": 18.758, "lng": 73.374, "heading": 305.0, "speed_kmh": 65 }

    Request body (POST /tts):
      { "text": "Dense fog ahead near Amrutanjan Point." }
    """
    try:
        body = _parse_body(event)
    except (json.JSONDecodeError, ValueError) as exc:
        return _response(400, {"error": f"Invalid JSON request body: {exc}"})

    raw_path = event.get("rawPath") or event.get("path") or ""
    if raw_path.endswith("/tts") or body.get("tts_only"):
        text = str(body.get("text", "")).strip()
        if not text:
            return _response(400, {"error": "Field 'text' is required for TTS synthesis."})
        tts = synthesize_speech(text)
        return _response(200, {"text": text, **tts})

    try:
        lat = float(body["lat"])
        lng = float(body["lng"])
        heading = float(body.get("heading", 0.0))
        speed_kmh = float(body["speed_kmh"]) if body.get("speed_kmh") is not None else None
    except (KeyError, TypeError, ValueError):
        return _response(
            400,
            {"error": "Fields 'lat' and 'lng' are required numeric coordinates."},
        )

    geohash_5 = encode_geohash(lat, lng, precision=5)
    assessment = analyze_route_risk(lat=lat, lng=lng, heading=heading, speed_kmh=speed_kmh)

    # TODO: Skip Polly call when `assessment["risk_level"] == "LOW"` and `body.get("silent_if_clear")`
    # is true to minimize latency and Polly costs during normal highway cruising.
    tts = synthesize_speech(assessment["alert_text"])

    return _response(
        200,
        {
            "geohash_5": geohash_5,
            "lat": lat,
            "lng": lng,
            "heading": heading,
            **assessment,
            **tts,
        },
    )
