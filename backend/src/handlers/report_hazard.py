"""Lambda handler for POST /report-hazard (voice transcript or audio -> DynamoDB pin)."""

from __future__ import annotations

import base64
import json
import logging
import os
import time
import uuid
from typing import Any, Dict, Tuple

import boto3
import requests
from botocore.exceptions import BotoCoreError, ClientError

from src.agent.tools import save_hazard_pin
from src.utils.polly import synthesize_speech

logger = logging.getLogger(__name__)
logger.setLevel(logging.INFO)

AUDIO_BUCKET_NAME = os.environ.get("AUDIO_BUCKET_NAME", "")
DEFAULT_TTL_MINUTES = int(os.environ.get("DEFAULT_TTL_MINUTES", "120"))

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


def _transcribe_audio_clip(audio_base64: str, media_format: str = "webm") -> str:
    """
    Upload a short voice clip to S3 and transcribe it via Amazon Transcribe.

    TODO: For sub-second hands-free latency in production, switch to Amazon Transcribe
    Streaming over WebSocket / HTTP2 directly from the client instead of batch polling.
    """
    if not AUDIO_BUCKET_NAME:
        raise RuntimeError("AUDIO_BUCKET_NAME is not configured for audio transcription.")

    audio_bytes = base64.b64decode(audio_base64)
    job_id = f"mistsense-{uuid.uuid4().hex[:12]}"
    object_key = f"voice-reports/{job_id}.{media_format}"

    s3 = boto3.client("s3")
    transcribe = boto3.client("transcribe")

    s3.put_object(Bucket=AUDIO_BUCKET_NAME, Key=object_key, Body=audio_bytes)
    media_uri = f"s3://{AUDIO_BUCKET_NAME}/{object_key}"

    transcribe.start_transcription_job(
        TranscriptionJobName=job_id,
        LanguageCode="en-IN",
        MediaFormat=media_format,
        Media={"MediaFileUri": media_uri},
    )

    # Poll briefly (up to ~18s) for short 3-5 second voice reports
    for _ in range(9):
        time.sleep(2)
        status_resp = transcribe.get_transcription_job(TranscriptionJobName=job_id)
        job = status_resp["TranscriptionJob"]
        status = job["TranscriptionJobStatus"]
        if status == "COMPLETED":
            transcript_uri = job["Transcript"]["TranscriptFileUri"]
            transcript_json = requests.get(transcript_uri, timeout=5).json()
            return transcript_json["results"]["transcripts"][0]["transcript"]
        if status == "FAILED":
            raise RuntimeError(job.get("FailureReason", "Transcription job failed"))

    raise TimeoutError("Amazon Transcribe job did not complete within Lambda window.")


def _extract_hazard_details(transcript: str, explicit_severity: str = "") -> Tuple[str, str]:
    """
    Extract normalized severity and concise hazard description from driver speech.

    TODO: Replace keyword heuristic with an Amazon Bedrock structured JSON call
    (or Strands Agent mini-prompt) to classify Hindi/Hinglish/Marathi/English reports
    such as "Khandala ghat ke paas zero visibility hai, truck khada hai".
    """
    text = transcript.strip()
    lower = text.lower()

    if explicit_severity:
        severity = explicit_severity.upper()
    elif any(k in lower for k in ["accident", "crash", "zero visibility", "pileup", "blocked", "landslide"]):
        severity = "CRITICAL"
    elif any(k in lower for k in ["dense fog", "heavy fog", "stalled", "breakdown", "truck", "no visibility"]):
        severity = "HIGH"
    elif any(k in lower for k in ["fog", "mist", "slow", "rain", "slippery"]):
        severity = "MEDIUM"
    else:
        severity = "LOW"

    return severity, text[:240]


def lambda_handler(event: Dict[str, Any], context: Any) -> Dict[str, Any]:
    """
    Ingest a driver's voice hazard report, extract severity, and store a geohashed DynamoDB pin.

    Request body:
      {
        "lat": 18.766,
        "lng": 73.356,
        "transcript": "Dense fog and stalled truck near Amrutanjan Point",
        "severity": "HIGH"   // optional
      }
      OR supply `audio_base64` + `media_format` instead of `transcript`.
    """
    try:
        body = _parse_body(event)
    except (json.JSONDecodeError, ValueError) as exc:
        return _response(400, {"error": f"Invalid JSON request body: {exc}"})

    try:
        lat = float(body["lat"])
        lng = float(body["lng"])
    except (KeyError, TypeError, ValueError):
        return _response(400, {"error": "Fields 'lat' and 'lng' are required numeric coordinates."})

    transcript = str(body.get("transcript", "")).strip()
    audio_base64 = body.get("audio_base64")
    media_format = str(body.get("media_format", "webm")).lower()

    if not transcript and audio_base64:
        try:
            transcript = _transcribe_audio_clip(audio_base64, media_format=media_format)
        except (BotoCoreError, ClientError, RuntimeError, TimeoutError) as exc:
            logger.error("Transcription failed: %s", exc)
            return _response(502, {"error": f"Voice transcription failed: {exc}"})

    if not transcript:
        return _response(
            400,
            {"error": "Provide either 'transcript' text or 'audio_base64' voice clip."},
        )

    severity, description = _extract_hazard_details(
        transcript=transcript,
        explicit_severity=str(body.get("severity", "")),
    )
    ttl_minutes = int(body.get("ttl_minutes", DEFAULT_TTL_MINUTES))

    result = save_hazard_pin(
        lat=lat,
        lng=lng,
        severity=severity,
        description=description,
        ttl_minutes=ttl_minutes,
    )

    ack_text = f"Reported {severity.lower()} hazard: {description[:80]}. Drivers behind you will be alerted."
    tts = synthesize_speech(ack_text)

    status_code = 201 if result.get("saved") else 200
    return _response(
        status_code,
        {
            "transcript": transcript,
            "ack_text": ack_text,
            **result,
            **tts,
        },
    )
