"""Geohash encoding, neighbor lookup, and ahead-of-vehicle geometry helpers."""

from __future__ import annotations

import math

# pyrefly: ignore[missing-import]
import pygeohash as pgh

EARTH_RADIUS_M = 6_371_000.0


def encode_geohash(lat: float, lng: float, precision: int = 5) -> str:
    """Encode latitude and longitude into a geohash string (default precision 5 ≈ 4.9km x 4.9km)."""
    return pgh.encode(latitude=lat, longitude=lng, precision=precision)


def get_neighbor_geohashes(geohash_str: str) -> list[str]:
    """
    Return the center geohash plus its 8 immediate neighbors (N, NE, E, SE, S, SW, W, NW).

    Querying all 9 cells prevents blind spots when the vehicle is near a geohash cell boundary.
    """
    north = pgh.get_adjacent(geohash_str, "top")
    south = pgh.get_adjacent(geohash_str, "bottom")
    east = pgh.get_adjacent(geohash_str, "right")
    west = pgh.get_adjacent(geohash_str, "left")

    north_east = pgh.get_adjacent(north, "right")
    north_west = pgh.get_adjacent(north, "left")
    south_east = pgh.get_adjacent(south, "right")
    south_west = pgh.get_adjacent(south, "left")

    # Preserve order while deduplicating in case of polar/antimeridian edge cases.
    return list(
        dict.fromkeys(
            [
                geohash_str,
                north,
                north_east,
                east,
                south_east,
                south,
                south_west,
                west,
                north_west,
            ]
        )
    )


def haversine_distance_m(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    """Calculate great-circle distance in meters between two WGS84 coordinates."""
    phi1 = math.radians(lat1)
    phi2 = math.radians(lat2)
    d_phi = math.radians(lat2 - lat1)
    d_lambda = math.radians(lng2 - lng1)

    a = (
        math.sin(d_phi / 2.0) ** 2
        + math.cos(phi1) * math.cos(phi2) * math.sin(d_lambda / 2.0) ** 2
    )
    c = 2.0 * math.atan2(math.sqrt(a), math.sqrt(1.0 - a))
    return EARTH_RADIUS_M * c


def bearing_degrees(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    """Compute initial compass bearing in degrees [0, 360) from point 1 to point 2."""
    phi1 = math.radians(lat1)
    phi2 = math.radians(lat2)
    d_lambda = math.radians(lng2 - lng1)

    y = math.sin(d_lambda) * math.cos(phi2)
    x = math.cos(phi1) * math.sin(phi2) - math.sin(phi1) * math.cos(phi2) * math.cos(d_lambda)
    return (math.degrees(math.atan2(y, x)) + 360.0) % 360.0


def angular_difference_deg(angle_a: float, angle_b: float) -> float:
    """Return smallest absolute difference in degrees between two compass bearings."""
    diff = abs(angle_a - angle_b) % 360.0
    return min(diff, 360.0 - diff)


def is_ahead_of_vehicle(
    vehicle_lat: float,
    vehicle_lng: float,
    heading_deg: float,
    target_lat: float,
    target_lng: float,
    max_cone_half_angle_deg: float = 65.0,
) -> bool:
    """
    Determine whether a target hazard lies within the forward cone of the vehicle's heading.

    TODO: Enhance this cone filter with expressway polyline snapping using
    `shared/mumbai_pune_route.json` so switchbacks in Khandala/Bor Ghat are
    evaluated along road distance rather than straight-line bearing.
    """
    distance_m = haversine_distance_m(vehicle_lat, vehicle_lng, target_lat, target_lng)
    if distance_m < 150.0:
        return True

    target_bearing = bearing_degrees(vehicle_lat, vehicle_lng, target_lat, target_lng)
    return angular_difference_deg(heading_deg, target_bearing) <= max_cone_half_angle_deg
