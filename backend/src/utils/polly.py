"""Amazon Polly Neural TTS helper configured for Indian English ('Kajal')."""

from __future__ import annotations

import base64
import logging
import os
from typing import Any, Dict, Optional

import boto3
from botocore.exceptions import BotoCoreError, ClientError

logger = logging.getLogger(__name__)

DEFAULT_VOICE_ID = os.environ.get("POLLY_VOICE_ID", "Kajal")
DEFAULT_LANGUAGE_CODE = os.environ.get("POLLY_LANGUAGE_CODE", "en-IN")

_polly_client = None


def _get_polly_client():
    global _polly_client
    if _polly_client is None:
        _polly_client = boto3.client("polly")
    return _polly_client


def synthesize_speech(
    text: str,
    voice_id: str = DEFAULT_VOICE_ID,
    language_code: str = DEFAULT_LANGUAGE_CODE,
    engine: str = "neural",
    use_ssml: bool = False,
) -> Dict[str, Any]:
    """
    Synthesize spoken highway alerts using Amazon Polly.

    Uses the Indian English neural voice 'Kajal' (`en-IN`) by default for clear,
    low-latency driver alerts. Falls back gracefully if Polly credentials are
    unavailable during local offline testing.

    TODO: Wrap critical alerts in SSML `<prosody rate="medium">` or `<break>`
    tags when `use_ssml=True` to emphasize urgent fog warnings.
    """
    clean_text = (text or "").strip()
    if not clean_text:
        return {
            "audio_base64": None,
            "content_type": "audio/mpeg",
            "voice_id": voice_id,
            "fallback_tts": True,
        }

    text_type = "ssml" if use_ssml else "text"

    try:
        client = _get_polly_client()
        response = client.synthesize_speech(
            Text=clean_text,
            TextType=text_type,
            OutputFormat="mp3",
            VoiceId=voice_id,
            Engine=engine,
            LanguageCode=language_code,
        )
        audio_stream = response.get("AudioStream")
        audio_bytes: Optional[bytes] = audio_stream.read() if audio_stream else None
        if not audio_bytes:
            raise RuntimeError("Amazon Polly returned an empty AudioStream")

        return {
            "audio_base64": base64.b64encode(audio_bytes).decode("utf-8"),
            "content_type": "audio/mpeg",
            "voice_id": voice_id,
            "fallback_tts": False,
        }
    except (BotoCoreError, ClientError, RuntimeError) as exc:
        logger.warning("Polly synthesis failed (%s); signaling client TTS fallback.", exc)
        return {
            "audio_base64": None,
            "content_type": "audio/mpeg",
            "voice_id": voice_id,
            "fallback_tts": True,
            "error": str(exc),
        }
