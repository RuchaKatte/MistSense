"""Lambda handler for GET /hazards (active geohashed hazard pins for the map)."""

from __future__ import annotations

import json
import logging
import os
import time
from typing import Any, Dict, List

import boto3
from boto3.dynamodb.conditions import Key
from botocore.exceptions import BotoCoreError, ClientError

from src.utils.geo import encode_geohash, get_neighbor_geohashes

logger = logging.getLogger(__name__)
logger.setLevel(logging.INFO)

HAZARD_TABLE_NAME = os.environ.get("HAZARD_TABLE_NAME", "mistsense-hazard-pins-dev")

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


def _format_pin(item: Dict[str, Any]) -> Dict[str, Any]:
    return {
        "pk": item["PK"],
        "sk": item["SK"],
        "lat": float(item["lat"]),
        "lng": float(item["lng"]),
        "severity": item.get("severity", "MEDIUM"),
        "description": item.get("description", ""),
        "expires_at": int(item.get("expires_at", 0)),
    }


def lambda_handler(event: Dict[str, Any], context: Any) -> Dict[str, Any]:
    """
    List active (non-expired) hazard pins for map visualization.

    Optional query params:
      `lat` & `lng`: If provided, queries only the 9 neighboring geohash_5 cells.
      Otherwise scans up to 100 active corridor pins.
    """
    params = event.get("queryStringParameters") or {}
    now_epoch = int(time.time())
    hazards: List[Dict[str, Any]] = []

    try:
        table = boto3.resource("dynamodb").Table(HAZARD_TABLE_NAME)

        if "lat" in params and "lng" in params:
            lat = float(params["lat"])
            lng = float(params["lng"])
            cells = get_neighbor_geohashes(encode_geohash(lat, lng, precision=5))
            for cell in cells:
                resp = table.query(KeyConditionExpression=Key("PK").eq(cell))
                for item in resp.get("Items", []):
                    if int(item.get("expires_at", 0)) > now_epoch:
                        hazards.append(_format_pin(item))
        else:
            # TODO: Replace table scan with corridor-wide geohash batch queries for scale.
            resp = table.scan(Limit=100)
            for item in resp.get("Items", []):
                if int(item.get("expires_at", 0)) > now_epoch:
                    hazards.append(_format_pin(item))

        hazards.sort(key=lambda h: h["sk"], reverse=True)
        return _response(200, {"count": len(hazards), "hazards": hazards})
    except (BotoCoreError, ClientError, ValueError) as exc:
        logger.warning("Failed to list hazards (%s); returning empty list.", exc)
        return _response(200, {"count": 0, "hazards": [], "warning": str(exc)})
