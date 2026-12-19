"""Strands Agent configuration for MistSense Highway Fog & Black-Spot Co-Pilot."""

from __future__ import annotations

import json
import logging
import os
import re
from typing import Any

# pyrefly: ignore[missing-import]
from strands import Agent, tool

# pyrefly: ignore[missing-import]
from strands.models import BedrockModel

from src.agent.tools import (
    get_visibility_forecast,
    query_hazards_ahead,
    save_hazard_pin,
)

logger = logging.getLogger(__name__)

DEFAULT_BEDROCK_MODEL_ID = os.environ.get(
    "BEDROCK_MODEL_ID",
    "anthropic.claude-3-5-sonnet-20241022-v2:0",
)

CO_PILOT_SYSTEM_PROMPT = """
You are MistSense, a calm, voice-first highway safety co-pilot for Indian expressways
(such as the Mumbai-Pune Expressway through Lonavala and Khandala Ghat).

Your output is spoken aloud to a driver in low-visibility fog via Amazon Polly.
Follow these strict rules:
1. Always call `query_hazards_ahead` and `get_visibility_forecast` before issuing advice.
2. Keep `alert_text` concise, actionable, and natural to hear (max 30 words, no markdown or emojis).
3. Prioritize immediate ahead-of-vehicle hazards (stalled trucks, zero-visibility fog banks, sharp ghat bends).
4. Give concrete Indian highway driving guidance when risk is elevated (e.g., drop speed to 40 km/h,
   switch on fog lamps and hazard indicators if creeping, stay in middle lane).
5. Return ONLY valid JSON matching this schema:
   {
     "risk_level": "LOW" | "MODERATE" | "HIGH" | "CRITICAL",
     "alert_text": "<concise spoken warning for the driver>",
     "recommended_speed_kmh": <integer>,
     "reasoning": "<short 1-sentence justification>"
   }
""".strip()


@tool
def get_expressway_blackspot_context(lat: float, lng: float) -> dict[str, Any]:
    """
    Identify whether the vehicle is near known Mumbai-Pune Expressway ghat black-spots.

    TODO: Load `shared/mumbai_pune_route.json` or an S3/DynamoDB black-spot catalog
    for nationwide Indian National Highway (NH) black-spot coverage.
    """
    in_lonavala_ghat = 18.73 <= lat <= 18.82 and 73.26 <= lng <= 73.44
    near_amrutanjan = 18.755 <= lat <= 18.778 and 73.335 <= lng <= 73.375
    return {
        "corridor": "Mumbai-Pune Expressway (NH-48)",
        "in_ghat_section": in_lonavala_ghat,
        "near_amrutanjan_blackspot": near_amrutanjan,
        "advisory": (
            "Steep Bor Ghat gradient with sharp curves and frequent winter fog."
            if in_lonavala_ghat
            else "Standard expressway corridor."
        ),
    }


def build_model() -> Any:
    """
    Build the LLM model provider for the Strands Agent.

    Uses Amazon Bedrock by default (`BEDROCK_MODEL_ID`), with env var overrides so
    hackathon developers can swap to Amazon Nova, Claude Haiku, or another model ID.
    """
    model_id = os.environ.get("BEDROCK_MODEL_ID", DEFAULT_BEDROCK_MODEL_ID)
    region_name = os.environ.get("AWS_REGION", os.environ.get("AWS_DEFAULT_REGION", "ap-south-1"))
    temperature = float(os.environ.get("MODEL_TEMPERATURE", "0.2"))

    # TODO: Add optional LiteLLM / Anthropic / Ollama branch controlled by MODEL_PROVIDER env var
    # if you want to run the agent locally against a non-Bedrock endpoint.
    return BedrockModel(
        model_id=model_id,
        region_name=region_name,
        temperature=temperature,
    )


def create_copilot_agent() -> Agent:
    """Instantiate the MistSense Strands Agent with its safety tools."""
    return Agent(
        model=build_model(),
        system_prompt=CO_PILOT_SYSTEM_PROMPT,
        tools=[
            query_hazards_ahead,
            get_visibility_forecast,
            get_expressway_blackspot_context,
            save_hazard_pin,
        ],
    )


def _extract_json_payload(raw_text: str) -> dict[str, Any] | None:
    """Parse JSON returned by the agent, stripping markdown fences if present."""
    match = re.search(r"\{.*\}", raw_text, flags=re.DOTALL)
    if not match:
        return None
    try:
        return json.loads(match.group(0))
    except json.JSONDecodeError:
        return None


def analyze_route_risk(
    lat: float,
    lng: float,
    heading: float,
    speed_kmh: float | None = None,
) -> dict[str, Any]:
    """
    Run the Strands Agent to assess ahead-of-vehicle fog and black-spot risk.

    Falls back to deterministic tool-based risk assessment if Bedrock access is
    unavailable in local development.
    """
    prompt = (
        f"Vehicle telemetry: latitude={lat:.5f}, longitude={lng:.5f}, "
        f"heading={heading:.1f} deg, speed_kmh={speed_kmh if speed_kmh is not None else 'unknown'}. "
        "Assess fog visibility, ghat black-spot context, and hazards ahead within 5 km. "
        "Return the JSON safety response."
    )

    try:
        agent = create_copilot_agent()
        result = agent(prompt)
        parsed = _extract_json_payload(str(result))
        if parsed and "alert_text" in parsed:
            return {
                "risk_level": parsed.get("risk_level", "MODERATE"),
                "alert_text": parsed["alert_text"],
                "recommended_speed_kmh": parsed.get("recommended_speed_kmh", 60),
                "reasoning": parsed.get("reasoning", ""),
                "agent_mode": "strands-bedrock",
            }
    except Exception as exc:  # noqa: BLE001 - intentional fallback for any Strands/Bedrock failure
        logger.warning("Strands/Bedrock invocation failed (%s); using deterministic fallback.", exc)

    # Deterministic fallback keeps local `sam local start-api` demos working without Bedrock.
    hazards_result = query_hazards_ahead(lat=lat, lng=lng, heading=heading, radius_km=5.0)
    weather_result = get_visibility_forecast(lat=lat, lng=lng)
    ghat_result = get_expressway_blackspot_context(lat=lat, lng=lng)

    hazards = hazards_result.get("hazards", [])
    vis_m = weather_result.get("visibility_m", 1000)
    near_blackspot = ghat_result.get("near_amrutanjan_blackspot", False)

    if hazards and (vis_m < 350 or any(h.get("severity") == "CRITICAL" for h in hazards)):
        top = hazards[0]
        risk_level = "CRITICAL"
        speed_limit = 35
        alert_text = (
            f"Critical alert. {top.get('description', 'Hazard reported')} "
            f"{top.get('distance_m', 500)} meters ahead. Visibility {vis_m} meters. Slow to 35."
        )
    elif hazards:
        top = hazards[0]
        risk_level = "HIGH"
        speed_limit = 45
        alert_text = (
            f"Caution ahead. {top.get('description', 'Road hazard')} in "
            f"{top.get('distance_m', 800)} meters. Keep fog lamps on and slow to 45."
        )
    elif vis_m < 350 or near_blackspot:
        risk_level = "HIGH" if vis_m < 350 else "MODERATE"
        speed_limit = 40 if vis_m < 350 else 50
        location_note = "Amrutanjan Ghat curve ahead. " if near_blackspot else ""
        alert_text = (
            f"{location_note}Visibility is {vis_m} meters. "
            f"Switch on fog lamps and maintain {speed_limit} kilometers per hour."
        )
    else:
        risk_level = "LOW"
        speed_limit = 80
        alert_text = (
            f"Route clear ahead. Visibility {vis_m} meters. "
            "Maintain safe lane discipline."
        )

    return {
        "risk_level": risk_level,
        "alert_text": alert_text,
        "recommended_speed_kmh": speed_limit,
        "reasoning": f"Fallback assessment: vis={vis_m}m, hazards_ahead={len(hazards)}.",
        "visibility_m": vis_m,
        "hazards_ahead": hazards,
        "agent_mode": "deterministic-fallback",
    }
