"""Strands @tool functions for DynamoDB geohashed hazards and live weather visibility."""

from __future__ import annotations

import logging
import os
import time
import uuid
from datetime import UTC, datetime
from decimal import Decimal
from typing import Any

import boto3
import requests
from boto3.dynamodb.conditions import Key
from botocore.exceptions import BotoCoreError, ClientError

# pyrefly: ignore[missing-import]
from strands import tool

from src.utils.geo import (
    encode_geohash,
    get_neighbor_geohashes,
    haversine_distance_m,
    is_ahead_of_vehicle,
)

logger = logging.getLogger(__name__)

HAZARD_TABLE_NAME = os.environ.get("HAZARD_TABLE_NAME", "mistsense-hazard-pins-dev")
DEFAULT_TTL_MINUTES = int(os.environ.get("DEFAULT_TTL_MINUTES", "120"))
OPEN_METEO_URL = "https://api.open-meteo.com/v1/forecast"

_dynamodb_table = None


def _get_table():
    global _dynamodb_table
    if _dynamodb_table is None:
        dynamodb = boto3.resource("dynamodb")
        _dynamodb_table = dynamodb.Table(HAZARD_TABLE_NAME)
    return _dynamodb_table


def _normalize_item(item: dict[str, Any]) -> dict[str, Any]:
    """Convert DynamoDB Decimal fields to JSON-serializable Python types."""
    return {
        "pk": item["PK"],
        "sk": item["SK"],
        "lat": float(item["lat"]),
        "lng": float(item["lng"]),
        "severity": item.get("severity", "MEDIUM"),
        "description": item.get("description", ""),
        "expires_at": int(item.get("expires_at", 0)),
    }


@tool
def query_hazards_ahead(
    lat: float,
    lng: float,
    heading: float = 0.0,
    radius_km: float = 5.0,
) -> dict[str, Any]:
    """
    Query active crowdsourced fog and black-spot hazard pins ahead of the vehicle.

    Encodes the current coordinates to a 5-character geohash, inspects all 9
    neighboring cells in DynamoDB, filters out expired TTL items, and retains
    pins within `radius_km` that lie ahead of the vehicle's `heading`.
    """
    center_gh = encode_geohash(lat, lng, precision=5)
    neighbor_cells = get_neighbor_geohashes(center_gh)
    now_epoch = int(time.time())
    max_distance_m = radius_km * 1000.0
    ahead_hazards: list[dict[str, Any]] = []

    # TODO: Add a local/seeded demo fallback list when running `sam local start-api`
    # without DynamoDB Local so offline hackathon demos return sample Ghat hazards.
    try:
        table = _get_table()
        for cell in neighbor_cells:
            response = table.query(KeyConditionExpression=Key("PK").eq(cell))
            for raw_item in response.get("Items", []):
                if int(raw_item.get("expires_at", 0)) <= now_epoch:
                    continue

                pin = _normalize_item(raw_item)
                dist_m = haversine_distance_m(lat, lng, pin["lat"], pin["lng"])
                if dist_m <= max_distance_m and is_ahead_of_vehicle(
                    lat, lng, heading, pin["lat"], pin["lng"]
                ):
                    pin["distance_m"] = round(dist_m)
                    ahead_hazards.append(pin)

        ahead_hazards.sort(key=lambda h: h["distance_m"])
        return {
            "geohash_5": center_gh,
            "checked_cells": neighbor_cells,
            "count": len(ahead_hazards),
            "hazards": ahead_hazards[:10],
        }
    except (BotoCoreError, ClientError) as exc:
        logger.warning("DynamoDB query failed (%s); returning empty hazard list.", exc)
        return {
            "geohash_5": center_gh,
            "checked_cells": neighbor_cells,
            "count": 0,
            "hazards": [],
            "warning": f"DynamoDB unavailable: {exc}",
        }


@tool
def get_visibility_forecast(lat: float, lng: float) -> dict[str, Any]:
    """
    Fetch real-time visibility, humidity, temperature, and dew point for a location.

    Uses Open-Meteo's no-key forecast endpoint to derive fog risk levels
    (CLEAR, MIST, DENSE_FOG, ZERO_VISIBILITY) ahead of the vehicle.
    """
    params = {
        "latitude": lat,
        "longitude": lng,
        "current": "temperature_2m,relative_humidity_2m,dew_point_2m,visibility,weather_code",
        "timezone": "Asia/Kolkata",
    }

    # TODO: Fuse Open-Meteo data with IMD (India Meteorological Department)
    # advisories or highway IoT visibility sensors along Lonavala/Khandala Ghat.
    try:
        resp = requests.get(OPEN_METEO_URL, params=params, timeout=4.0)
        resp.raise_for_status()
        current = resp.json().get("current", {})

        visibility_m = float(current.get("visibility", 10000.0))
        humidity = current.get("relative_humidity_2m")
        temp_c = current.get("temperature_2m")
        dew_point_c = current.get("dew_point_2m")

        if visibility_m < 100:
            fog_risk = "ZERO_VISIBILITY"
        elif visibility_m < 350:
            fog_risk = "DENSE_FOG"
        elif visibility_m < 1000:
            fog_risk = "MIST"
        else:
            fog_risk = "CLEAR"

        return {
            "visibility_m": round(visibility_m),
            "fog_risk": fog_risk,
            "relative_humidity_pct": humidity,
            "temperature_c": temp_c,
            "dew_point_c": dew_point_c,
            "weather_code": current.get("weather_code"),
            "source": "open-meteo",
        }
    except requests.RequestException as exc:
        logger.warning("Weather API call failed (%s); returning conservative fallback.", exc)
        return {
            "visibility_m": 600,
            "fog_risk": "MIST",
            "source": "fallback",
            "warning": f"Weather API unavailable: {exc}",
        }


@tool
def save_hazard_pin(
    lat: float,
    lng: float,
    severity: str,
    description: str,
    ttl_minutes: int = DEFAULT_TTL_MINUTES,
) -> dict[str, Any]:
    """
    Persist a crowdsourced fog or black-spot hazard pin into DynamoDB with TTL.

    Schema:
      PK = geohash_5 (String)
      SK = timestamp#pin_id (String)
      Attributes: lat, lng, severity, description, expires_at (epoch seconds)
    """
    geohash_5 = encode_geohash(lat, lng, precision=5)
    now_dt = datetime.now(UTC)
    iso_ts = now_dt.strftime("%Y-%m-%dT%H:%M:%SZ")
    pin_id = uuid.uuid4().hex[:8]
    sk = f"{iso_ts}#{pin_id}"
    expires_at = int(now_dt.timestamp()) + max(5, int(ttl_minutes)) * 60
    clean_severity = severity.strip().upper() if severity else "MEDIUM"
    if clean_severity not in {"LOW", "MEDIUM", "HIGH", "CRITICAL"}:
        clean_severity = "MEDIUM"

    item = {
        "PK": geohash_5,
        "SK": sk,
        "lat": Decimal(f"{lat:.6f}"),
        "lng": Decimal(f"{lng:.6f}"),
        "severity": clean_severity,
        "description": description.strip()[:280],
        "expires_at": expires_at,
    }

    try:
        table = _get_table()
        table.put_item(Item=item)
        return {
            "saved": True,
            "pin": _normalize_item(item),
        }
    except (BotoCoreError, ClientError) as exc:
        logger.error("Failed to persist hazard pin to DynamoDB: %s", exc)
        return {
            "saved": False,
            "pin": _normalize_item(item),
            "error": str(exc),
        }
