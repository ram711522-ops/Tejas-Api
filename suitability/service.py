"""Solar Site Suitability & Location Recommendations service.

Implements on-demand district screening using real geospatial, climate,
solar yield, terrain, and optional OpenStreetMap infrastructure datasets:
- Boundary preference: NWIC / GSI district dataset (local GeoJSON or configured REST
  endpoint), with policy-compliant OpenStreetMap Nominatim fallback.
- Historical solar & climate: Consistent 20-year ECMWF ERA5 reanalysis
  (2005-01-01 to 2024-12-31, 0.25 deg resolution) via Open-Meteo Archive.
- Secondary validation: NASA POWER multi-decade climatology.
- Modelled PV output: EU JRC PVGIS v5.3 PVcalc with explicit fixed assumptions.
- Terrain & slope: Open-Meteo Elevation API (Copernicus 90m DEM).
- Infrastructure & land cover: Optional resilient OSM Overpass lookup.

Does not read/write database tables and does not fabricate missing values.
"""

from concurrent.futures import ThreadPoolExecutor
import json
import logging
import math
import os
from pathlib import Path
import threading
import time
from typing import Any, Optional

import requests

from suitability.schemas import (
    CandidateLocation,
    CriterionEvaluation,
    DataSourceRecord,
    InfrastructureMetrics,
    PVAssumptions,
    ScoringCriterionSpec,
    ScoringMethodology,
    SolarPotentialMetrics,
    SuitabilityAnalyzeResponse,
    TerrainMetrics,
)

logger = logging.getLogger("tejas.suitability")

# ---------------------------------------------------------------------------
# Upstream Endpoints & Configuration
# ---------------------------------------------------------------------------

NWIC_GSI_LOCAL_PATH = Path(
    os.getenv(
        "TEJAS_NWIC_GSI_GEOJSON_PATH",
        str(Path(__file__).resolve().parent / "data" / "nwic_gsi_districts.geojson"),
    )
)
NWIC_GSI_DISTRICT_URL = os.getenv("NWIC_GSI_DISTRICT_URL", "").strip()

NOMINATIM_SEARCH_URL = os.getenv(
    "NOMINATIM_SEARCH_URL", "https://nominatim.openstreetmap.org/search"
)
NOMINATIM_USER_AGENT = os.getenv(
    "NOMINATIM_USER_AGENT",
    "TEJAS-Solar-Observatory/1.2 (academic-research; contact=tejas@observatory.local)",
)
OPEN_METEO_ARCHIVE_URL = os.getenv(
    "OPEN_METEO_ARCHIVE_URL", "https://archive-api.open-meteo.com/v1/archive"
)
OPEN_METEO_ELEVATION_URL = os.getenv(
    "OPEN_METEO_ELEVATION_URL", "https://api.open-meteo.com/v1/elevation"
)
PVGIS_PVCALC_URL = os.getenv(
    "PVGIS_PVCALC_URL", "https://re.jrc.ec.europa.eu/api/v5_3/PVcalc"
)
NASA_POWER_CLIMATOLOGY_URL = os.getenv(
    "NASA_POWER_CLIMATOLOGY_URL",
    "https://power.larc.nasa.gov/api/temporal/climatology/point",
)
OVERPASS_URL = os.getenv(
    "OVERPASS_URL", "https://overpass-api.de/api/interpreter"
)

ERA5_DATASET_NAME = "ECMWF ERA5 Reanalysis (via Open-Meteo Historical Archive)"
ERA5_PERIOD_START = "2005-01-01"
ERA5_PERIOD_END = "2024-12-31"
ERA5_PERIOD_LABEL = "2005-01-01 to 2024-12-31 (20 years)"
ERA5_SPATIAL_RESOLUTION = "0.25 deg x 0.25 deg (~28 km)"

PV_REFERENCE_CAPACITY_KWP = 1.0
PV_PANEL_TECHNOLOGY = "crystSi"
PV_MOUNTING_TYPE = "free-standing"
PV_ORIENTATION_MODE = "optimalangles=1 (site-optimal fixed tilt & azimuth)"
PV_SYSTEM_LOSSES_PCT = 14.0

DEFAULT_CACHE_TTL_SECONDS = 6 * 3600
BOUNDARY_CACHE_TTL_SECONDS = 24 * 3600
NOMINATIM_MIN_INTERVAL_SECONDS = 1.1
HTTP_TIMEOUT_SECONDS = 15
ARCHIVE_TIMEOUT_SECONDS = 35
OVERPASS_TIMEOUT_SECONDS = 10
ERA5_COORD_TOLERANCE_DEG = 0.45
ERA5_MAX_RETRIES = 2

SOLAR_WEIGHT = 0.50
THERMAL_WEIGHT = 0.15
SLOPE_WEIGHT = 0.20
INFRA_WEIGHT = 0.15
MIN_RELIABLE_COMPLETENESS_PCT = 65.0

PRELIMINARY_SCREENING_DISCLAIMER = (
    "PRELIMINARY DISTRICT-LEVEL SCREENING ONLY: Sample points represent broad geographical zones "
    "within the selected district rather than surveyed land parcels or populated centres. These "
    "estimates do NOT confirm land availability, land ownership, land-use conversion eligibility, "
    "environmental clearance, grid substation bay capacity, or construction readiness. Physical "
    "surveys, DISCOM/TRANSCO evacuation studies, and legal due diligence are required before site selection."
)

# ---------------------------------------------------------------------------
# Curated India States & Districts Reference Directory
# ---------------------------------------------------------------------------

INDIA_STATES_AND_DISTRICTS: dict[str, list[str]] = {
    "Andhra Pradesh": [
        "Anantapur",
        "Chittoor",
        "East Godavari",
        "Guntur",
        "Kadapa",
        "Krishna",
        "Kurnool",
        "Nandyal",
        "Prakasam",
        "Sri Sathya Sai",
        "Srikakulam",
        "Tirupati",
        "Visakhapatnam",
        "Vizianagaram",
        "West Godavari",
    ],
    "Bihar": [
        "Aurangabad",
        "Bhagalpur",
        "Gaya",
        "Muzaffarpur",
        "Nalanda",
        "Patna",
        "Purnia",
        "Rohtas",
    ],
    "Chhattisgarh": [
        "Bilaspur",
        "Durg",
        "Korba",
        "Raigarh",
        "Raipur",
        "Rajnandgaon",
    ],
    "Gujarat": [
        "Ahmedabad",
        "Amreli",
        "Banaskantha",
        "Bhavnagar",
        "Jamnagar",
        "Kutch",
        "Mehsana",
        "Patan",
        "Rajkot",
        "Surat",
        "Surendranagar",
        "Vadodara",
    ],
    "Haryana": [
        "Bhiwani",
        "Faridabad",
        "Gurugram",
        "Hisar",
        "Karnal",
        "Mahendragarh",
        "Rewari",
        "Rohtak",
        "Sirsa",
    ],
    "Karnataka": [
        "Bagalkot",
        "Ballari",
        "Belagavi",
        "Bengaluru Rural",
        "Bidar",
        "Chitradurga",
        "Kalaburagi",
        "Koppal",
        "Mysuru",
        "Raichur",
        "Tumakuru",
        "Vijayapura",
    ],
    "Kerala": [
        "Ernakulam",
        "Idukki",
        "Kannur",
        "Kollam",
        "Kottayam",
        "Kozhikode",
        "Palakkad",
        "Thiruvananthapuram",
        "Thrissur",
    ],
    "Madhya Pradesh": [
        "Agar Malwa",
        "Bhopal",
        "Chhatarpur",
        "Dewas",
        "Gwalior",
        "Indore",
        "Jabalpur",
        "Mandsaur",
        "Neemuch",
        "Rewa",
        "Sagar",
        "Ujjain",
    ],
    "Maharashtra": [
        "Ahmednagar",
        "Akola",
        "Amravati",
        "Aurangabad",
        "Beed",
        "Dhule",
        "Jalgaon",
        "Kolhapur",
        "Latur",
        "Nagpur",
        "Nashik",
        "Osmanabad",
        "Pune",
        "Satara",
        "Solapur",
    ],
    "Odisha": [
        "Balasore",
        "Bolangir",
        "Cuttack",
        "Ganjam",
        "Kalahandi",
        "Khordha",
        "Koraput",
        "Sambalpur",
        "Sundargarh",
    ],
    "Punjab": [
        "Amritsar",
        "Bathinda",
        "Fazilka",
        "Ferozepur",
        "Jalandhar",
        "Ludhiana",
        "Mansa",
        "Patiala",
        "Sangrur",
    ],
    "Rajasthan": [
        "Ajmer",
        "Alwar",
        "Barmer",
        "Bikaner",
        "Churu",
        "Jaipur",
        "Jaisalmer",
        "Jalore",
        "Jodhpur",
        "Nagaur",
        "Pali",
        "Phalodi",
        "Sikar",
        "Udaipur",
    ],
    "Tamil Nadu": [
        "Coimbatore",
        "Dharmapuri",
        "Dindigul",
        "Erode",
        "Madurai",
        "Ramanathapuram",
        "Salem",
        "Thoothukudi",
        "Tiruchirappalli",
        "Tirunelveli",
        "Virudhunagar",
    ],
    "Telangana": [
        "Adilabad",
        "Bhadradri Kothagudem",
        "Hanumakonda",
        "Hyderabad",
        "Jagtial",
        "Jangaon",
        "Jayashankar Bhupalpally",
        "Jogulamba Gadwal",
        "Kamareddy",
        "Karimnagar",
        "Khammam",
        "Kumuram Bheem Asifabad",
        "Mahabubabad",
        "Mahabubnagar",
        "Mancherial",
        "Medak",
        "Medchal Malkajgiri",
        "Mulugu",
        "Nagarkurnool",
        "Nalgonda",
        "Narayanpet",
        "Nirmal",
        "Nizamabad",
        "Peddapalli",
        "Rajanna Sircilla",
        "Rangareddy",
        "Sangareddy",
        "Siddipet",
        "Suryapet",
        "Vikarabad",
        "Wanaparthy",
        "Warangal",
        "Yadadri Bhuvanagiri",
    ],
    "Uttar Pradesh": [
        "Agra",
        "Ayodhya",
        "Banda",
        "Bareilly",
        "Gorakhpur",
        "Jhansi",
        "Kanpur Nagar",
        "Lalitpur",
        "Lucknow",
        "Mahoba",
        "Mirzapur",
        "Prayagraj",
        "Varanasi",
    ],
    "West Bengal": [
        "Bankura",
        "Birbhum",
        "Darjeeling",
        "Kolkata",
        "Malda",
        "Murshidabad",
        "Paschim Bardhaman",
        "Purulia",
    ],
}

# ---------------------------------------------------------------------------
# Thread-Safe Caching & Rate-Limiting Helpers
# ---------------------------------------------------------------------------

_CACHE_LOCK = threading.Lock()
_CACHE: dict[str, tuple[float, Any]] = {}

_NOMINATIM_LOCK = threading.Lock()
_LAST_NOMINATIM_TS = 0.0


class SuitabilityProviderError(Exception):
    """Raised when district boundary resolution cannot proceed."""

    def __init__(self, message: str, status_code: int = 502):
        super().__init__(message)
        self.message = message
        self.status_code = status_code


def clear_suitability_cache() -> None:
    """Clear cached external API responses (useful in unit tests)."""
    with _CACHE_LOCK:
        _CACHE.clear()


def _cache_get(key: str) -> Any:
    now = time.monotonic()
    with _CACHE_LOCK:
        entry = _CACHE.get(key)
        if not entry:
            return None
        expires_at, value = entry
        if expires_at < now:
            _CACHE.pop(key, None)
            return None
        return value


def _cache_set(key: str, value: Any, ttl_seconds: int = DEFAULT_CACHE_TTL_SECONDS) -> None:
    with _CACHE_LOCK:
        if len(_CACHE) > 512:
            _CACHE.clear()
        _CACHE[key] = (time.monotonic() + ttl_seconds, value)


def _clean_number(value: Any) -> Optional[float]:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    num = float(value)
    return num if math.isfinite(num) else None


def haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Great-circle distance between two WGS84 points in kilometers."""
    r = 6371.0
    p1 = math.radians(lat1)
    p2 = math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.atan2(math.sqrt(a), math.sqrt(max(0.0, 1.0 - a)))


def resolve_region_names(state: str, district: str) -> tuple[str, str]:
    """Normalize state and district names against the India directory when present."""
    clean_state = " ".join(str(state or "").strip().split())
    clean_district = " ".join(str(district or "").strip().split())

    for st_name, districts in INDIA_STATES_AND_DISTRICTS.items():
        if st_name.lower() == clean_state.lower():
            for dist_name in districts:
                if dist_name.lower() == clean_district.lower():
                    return st_name, dist_name
            return st_name, clean_district

    return clean_state, clean_district


# ---------------------------------------------------------------------------
# District Boundary Resolution (NWIC/GSI Preferred -> Nominatim Fallback)
# ---------------------------------------------------------------------------


def _extract_coords_recursive(coords: Any, out: list[tuple[float, float]]) -> None:
    if not isinstance(coords, list) or not coords:
        return
    if isinstance(coords[0], (int, float)) and len(coords) >= 2:
        lon, lat = _clean_number(coords[0]), _clean_number(coords[1])
        if lat is not None and lon is not None:
            out.append((lat, lon))
        return
    for item in coords:
        _extract_coords_recursive(item, out)


def _compute_geometry_bbox(geojson: dict[str, Any]) -> Optional[list[float]]:
    pts: list[tuple[float, float]] = []
    _extract_coords_recursive(geojson.get("coordinates"), pts)
    if not pts:
        return None
    lats = [p[0] for p in pts]
    lons = [p[1] for p in pts]
    return [min(lats), max(lats), min(lons), max(lons)]


def _normalize_geo_text(value: Any) -> str:
    """Normalize Unicode dashes/hyphens, punctuation, and whitespace for geo name comparisons."""
    cleaned = str(value or "").strip().lower()
    for ch in (
        "\u2010",
        "\u2011",
        "\u2012",
        "\u2013",
        "\u2014",
        "\u2212",
        "-",
        "_",
        ".",
        ",",
        "/",
        "(",
        ")",
    ):
        cleaned = cleaned.replace(ch, " ")
    return " ".join(cleaned.split())


def _match_geojson_feature(features: list[Any], state: str, district: str) -> Optional[dict[str, Any]]:
    target_dist = _normalize_geo_text(district)
    target_state = _normalize_geo_text(state)
    for feat in features:
        if not isinstance(feat, dict):
            continue
        props = feat.get("properties") or {}
        dist_val = _normalize_geo_text(
            props.get("dtname")
            or props.get("DTNAME")
            or props.get("district")
            or props.get("District")
            or props.get("NAME_2")
            or props.get("shapeName")
            or ""
        )
        state_val = _normalize_geo_text(
            props.get("stname")
            or props.get("STNAME")
            or props.get("state")
            or props.get("State")
            or props.get("NAME_1")
            or ""
        )

        if not dist_val or not target_dist:
            continue
        dist_match = dist_val == target_dist or f" {target_dist} " in f" {dist_val} "
        state_match = (not state_val) or (
            state_val == target_state
            or f" {target_state} " in f" {state_val} "
            or f" {state_val} " in f" {target_state} "
        )
        if dist_match and state_match:
            geom = feat.get("geometry")
            if isinstance(geom, dict) and geom.get("type") in ("Polygon", "MultiPolygon"):
                bbox = _compute_geometry_bbox(geom)
                if bbox:
                    south, north, west, east = bbox
                    return {
                        "center": {
                            "latitude": round((south + north) / 2.0, 5),
                            "longitude": round((west + east) / 2.0, 5),
                        },
                        "bbox": bbox,
                        "geojson": geom,
                    }
    return None


def _classify_request_exception(exc: requests.exceptions.RequestException) -> tuple[str, str]:
    """Map a requests exception into a safe failure category and user-facing detail."""
    if isinstance(exc, requests.exceptions.SSLError):
        return "ssl_error", "SSL/TLS verification failed while contacting geospatial boundary service."
    if isinstance(exc, requests.exceptions.ProxyError):
        return "proxy_error", "Proxy connection failed while reaching geospatial boundary service."
    if isinstance(exc, requests.exceptions.ConnectionError):
        msg = str(exc).lower()
        if any(
            token in msg
            for token in (
                "nameresolutionerror",
                "getaddrinfo failed",
                "failed to resolve",
                "temporary failure in name resolution",
                "name or service not known",
            )
        ):
            return "dns_error", "Could not resolve hostname for geospatial boundary service."
        return "network_error", "Network connection to geospatial boundary service failed or was reset."
    return "request_error", "Could not reach geospatial boundary service."


def _nominatim_matches_district(item: dict[str, Any], state: str, district: str) -> bool:
    """Verify Nominatim candidates match both state and normalized district name."""
    addr = item.get("address") if isinstance(item.get("address"), dict) else {}
    display_name = str(item.get("display_name") or "").strip()
    item_name = str(item.get("name") or "").strip()
    if not addr and not display_name and not item_name:
        return True

    target_state = _normalize_geo_text(state)
    target_dist = _normalize_geo_text(district)
    if not target_dist:
        return False

    state_text = _normalize_geo_text(addr.get("state") or "")
    norm_display = _normalize_geo_text(display_name)
    if state_text and target_state not in state_text and state_text not in target_state:
        return False
    if not state_text and norm_display and f" {target_state} " not in f" {norm_display} ":
        return False

    candidate_fields = [
        _normalize_geo_text(addr.get(k))
        for k in ("state_district", "county", "city", "district", "town", "village")
        if addr.get(k)
    ]
    if norm_display:
        candidate_fields.append(norm_display)
    if item_name:
        candidate_fields.append(_normalize_geo_text(item_name))

    candidate_fields = [field for field in candidate_fields if field]
    if not candidate_fields:
        return True

    return any(f" {target_dist} " in f" {field} " for field in candidate_fields)


def _has_valid_polygon(item: dict[str, Any]) -> bool:
    geom = item.get("geojson")
    return (
        isinstance(geom, dict)
        and geom.get("type") in ("Polygon", "MultiPolygon")
        and _compute_geometry_bbox(geom) is not None
    )


def _select_nominatim_candidate(
    items: list[Any], state: str, district: str
) -> Optional[dict[str, Any]]:
    """Select the highest-priority Nominatim item matching district/state, preferring district polygons."""
    matching = [
        item
        for item in items
        if isinstance(item, dict) and _nominatim_matches_district(item, state, district)
    ]
    if not matching:
        return None

    # Prefer administrative boundary polygons before general city/point matches.
    for item in matching:
        if _has_valid_polygon(item) and (
            item.get("class") == "boundary"
            or item.get("addresstype") in ("county", "state_district", "district")
        ):
            return item

    for item in matching:
        if _has_valid_polygon(item):
            return item

    return matching[0]


def _try_nwic_gsi_boundary(state: str, district: str) -> Optional[dict[str, Any]]:
    """Query maintained NWIC/GSI district boundary GeoJSON or configured REST service."""
    if NWIC_GSI_LOCAL_PATH.is_file():
        try:
            raw = json.loads(NWIC_GSI_LOCAL_PATH.read_text(encoding="utf-8"))
            matched = _match_geojson_feature(raw.get("features") or [], state, district)
            if matched:
                return {
                    **matched,
                    "source": "NWIC / GSI District Boundary Dataset (Local GeoJSON)",
                    "attribution": "NWIC / Geological Survey of India (India-WRIS)",
                    "is_fallback": False,
                }
            logger.info(
                "Local NWIC/GSI GeoJSON present but contained no matching feature for %s, %s; trying next source.",
                district,
                state,
            )
        except Exception as exc:
            logger.warning(
                "Failed reading local NWIC/GSI GeoJSON (%s); falling back.",
                type(exc).__name__,
            )
    elif os.getenv("TEJAS_NWIC_GSI_GEOJSON_PATH", "").strip():
        logger.warning(
            "TEJAS_NWIC_GSI_GEOJSON_PATH is set but file does not exist locally; falling back to Nominatim."
        )

    if NWIC_GSI_DISTRICT_URL:
        try:
            tokens = _normalize_geo_text(district).split()
            if tokens:
                where_clause = " AND ".join(
                    f"UPPER(dtname) LIKE UPPER('%{tok.replace(chr(39), chr(39) * 2)}%')"
                    for tok in tokens
                )
            else:
                safe_dist = district.replace("'", "''")
                where_clause = f"UPPER(dtname) LIKE UPPER('%{safe_dist}%')"
            resp = requests.get(
                NWIC_GSI_DISTRICT_URL,
                params={
                    "where": where_clause,
                    "outFields": "*",
                    "f": "geojson",
                },
                timeout=HTTP_TIMEOUT_SECONDS,
            )
            if resp.status_code == 200:
                body = resp.json()
                matched = _match_geojson_feature(body.get("features") or [], state, district)
                if matched:
                    return {
                        **matched,
                        "source": "NWIC / GSI District Boundary Service (India-WRIS)",
                        "attribution": "NWIC / Geological Survey of India (India-WRIS)",
                        "is_fallback": False,
                    }
                logger.info(
                    "NWIC/GSI endpoint returned 200 but no matching polygon for %s, %s; falling back to Nominatim.",
                    district,
                    state,
                )
            else:
                logger.warning(
                    "NWIC/GSI boundary endpoint returned HTTP %s; falling back to Nominatim.",
                    resp.status_code,
                )
        except requests.exceptions.Timeout:
            logger.warning("NWIC/GSI boundary endpoint timed out; falling back to Nominatim.")
        except requests.exceptions.RequestException as exc:
            category, _ = _classify_request_exception(exc)
            logger.warning(
                "NWIC/GSI boundary endpoint unreachable (%s: %s); falling back to Nominatim.",
                category,
                type(exc).__name__,
            )
        except (ValueError, TypeError) as exc:
            logger.warning(
                "NWIC/GSI boundary endpoint returned invalid JSON (%s); falling back to Nominatim.",
                type(exc).__name__,
            )

    return None


def _wait_for_nominatim_slot() -> None:
    global _LAST_NOMINATIM_TS
    with _NOMINATIM_LOCK:
        elapsed = time.monotonic() - _LAST_NOMINATIM_TS
        remaining = NOMINATIM_MIN_INTERVAL_SECONDS - elapsed
        if remaining > 0:
            time.sleep(remaining)
        _LAST_NOMINATIM_TS = time.monotonic()


def fetch_district_boundary(state: str, district: str) -> dict[str, Any]:
    """Resolve district boundaries preferring NWIC/GSI with Nominatim fallback."""
    cache_key = f"boundary:{state.lower()}::{district.lower()}"
    cached = _cache_get(cache_key)
    if cached is not None:
        return cached

    nwic_hit = _try_nwic_gsi_boundary(state, district)
    if nwic_hit is not None:
        _cache_set(cache_key, nwic_hit, BOUNDARY_CACHE_TTL_SECONDS)
        return nwic_hit

    hyphen_district = "-".join(district.split())
    queries = [
        {
            "county": district,
            "state": state,
            "countrycodes": "in",
            "polygon_geojson": "1",
            "polygon_threshold": "0.01",
            "addressdetails": "1",
            "format": "jsonv2",
            "limit": "3",
        },
        {
            "q": f"{district} district, {state}, India",
            "countrycodes": "in",
            "polygon_geojson": "1",
            "polygon_threshold": "0.01",
            "addressdetails": "1",
            "format": "jsonv2",
            "limit": "3",
        },
    ]
    if hyphen_district != district:
        queries.append(
            {
                "q": f"{hyphen_district} district, {state}, India",
                "countrycodes": "in",
                "polygon_geojson": "1",
                "polygon_threshold": "0.01",
                "addressdetails": "1",
                "format": "jsonv2",
                "limit": "3",
            }
        )
    queries.append(
        {
            "q": f"{district}, {state}, India",
            "countrycodes": "in",
            "polygon_geojson": "1",
            "polygon_threshold": "0.01",
            "addressdetails": "1",
            "format": "jsonv2",
            "limit": "3",
        }
    )

    headers = {
        "User-Agent": NOMINATIM_USER_AGENT,
        "Accept": "application/json",
        "Accept-Language": "en",
    }
    selected = None
    best_non_polygon = None

    for params in queries:
        _wait_for_nominatim_slot()
        try:
            resp = requests.get(
                NOMINATIM_SEARCH_URL,
                params=params,
                headers=headers,
                timeout=HTTP_TIMEOUT_SECONDS,
            )
        except requests.exceptions.Timeout:
            logger.warning("Nominatim boundary lookup timed out for %s, %s", district, state)
            raise SuitabilityProviderError(
                "Geospatial boundary lookup timed out. Please retry shortly.",
                504,
            ) from None
        except requests.exceptions.RequestException as exc:
            category, detail = _classify_request_exception(exc)
            logger.warning(
                "Nominatim boundary lookup failed (%s: %s) for %s, %s: %s",
                category,
                type(exc).__name__,
                district,
                state,
                exc,
            )
            raise SuitabilityProviderError(detail, 502) from None

        if resp.status_code == 429:
            logger.warning("Nominatim boundary lookup rate-limited (HTTP 429) for %s, %s", district, state)
            raise SuitabilityProviderError(
                "Geospatial boundary lookup rate limit reached. Please retry in a few seconds.",
                503,
            )
        if resp.status_code == 403:
            logger.warning(
                "Nominatim boundary lookup forbidden (HTTP 403) for %s, %s — check User-Agent / policy compliance",
                district,
                state,
            )
            raise SuitabilityProviderError(
                "Geospatial boundary service rejected the request (HTTP 403).",
                502,
            )
        if resp.status_code >= 500:
            logger.warning(
                "Nominatim upstream server error (HTTP %s) for %s, %s",
                resp.status_code,
                district,
                state,
            )
            raise SuitabilityProviderError(
                f"Geospatial boundary service is temporarily unavailable (HTTP {resp.status_code}).",
                502,
            )
        if resp.status_code != 200:
            logger.warning(
                "Nominatim boundary service returned unexpected HTTP %s for %s, %s",
                resp.status_code,
                district,
                state,
            )
            raise SuitabilityProviderError(
                f"Geospatial boundary service returned an error (HTTP {resp.status_code}).",
                502,
            )

        try:
            items = resp.json()
        except (ValueError, TypeError) as exc:
            logger.warning(
                "Nominatim returned invalid JSON for %s, %s (%s)",
                district,
                state,
                type(exc).__name__,
            )
            raise SuitabilityProviderError(
                "Geospatial boundary service returned invalid data.",
                502,
            ) from None

        if not isinstance(items, list):
            logger.warning(
                "Nominatim returned unexpected payload type %s for %s, %s",
                type(items).__name__,
                district,
                state,
            )
            raise SuitabilityProviderError(
                "Geospatial boundary service returned invalid data.",
                502,
            )

        if not items:
            continue

        candidate = _select_nominatim_candidate(items, state, district)
        if candidate:
            if _has_valid_polygon(candidate):
                selected = candidate
                break
            if best_non_polygon is None:
                best_non_polygon = candidate

    selected = selected or best_non_polygon

    if not selected or not isinstance(selected, dict):
        logger.warning("No matching district boundary found for %s, %s", district, state)
        raise SuitabilityProviderError(
            f"Could not find geographic boundaries for {district}, {state}.",
            404,
        )

    try:
        lat = _clean_number(float(selected["lat"]))
        lon = _clean_number(float(selected["lon"]))
    except (KeyError, ValueError, TypeError):
        lat = lon = None

    if lat is None or lon is None:
        raise SuitabilityProviderError(
            f"Resolved location for {district}, {state} has invalid coordinates.",
            502,
        )

    raw_bbox = selected.get("boundingbox")
    bbox: Optional[list[float]] = None
    if isinstance(raw_bbox, list) and len(raw_bbox) == 4:
        try:
            s, n, w, e = (float(raw_bbox[0]), float(raw_bbox[1]), float(raw_bbox[2]), float(raw_bbox[3]))
            if all(math.isfinite(x) for x in (s, n, w, e)) and s < n and w < e:
                bbox = [s, n, w, e]
        except (ValueError, TypeError):
            bbox = None

    geojson = selected.get("geojson") if isinstance(selected.get("geojson"), dict) else None
    if geojson and (
        geojson.get("type") not in ("Polygon", "MultiPolygon")
        or _compute_geometry_bbox(geojson) is None
    ):
        geojson = None

    if bbox is None and geojson:
        bbox = _compute_geometry_bbox(geojson)

    if bbox is None:
        bbox = [lat - 0.15, lat + 0.15, lon - 0.15, lon + 0.15]

    result = {
        "center": {"latitude": round(lat, 5), "longitude": round(lon, 5)},
        "bbox": bbox,
        "geojson": geojson,
        "source": "OpenStreetMap Nominatim (Fallback — NWIC/GSI district dataset unavailable)",
        "attribution": "© OpenStreetMap contributors (ODbL)",
        "is_fallback": True,
    }
    _cache_set(cache_key, result, BOUNDARY_CACHE_TTL_SECONDS)
    return result


# ---------------------------------------------------------------------------
# External Solar, Climate, Elevation & Optional OSM Providers
# ---------------------------------------------------------------------------


def _build_era5_unavailable() -> dict[str, Any]:
    """Return a non-fabricated unavailable payload for ERA5 historical reanalysis."""
    return {
        "status": "unavailable",
        "dataset": ERA5_DATASET_NAME,
        "period": ERA5_PERIOD_LABEL,
        "period_start": ERA5_PERIOD_START,
        "period_end": ERA5_PERIOD_END,
        "spatial_resolution": ERA5_SPATIAL_RESOLUTION,
        "ghi_kwh_m2_day": None,
        "sunshine_hours_day": None,
        "avg_temp_c": None,
        "cloud_cover_pct": None,
        "annual_rainfall_mm": None,
        "monsoon_rainfall_share_pct": None,
        "seasonal_summary": "20-year ERA5 historical dataset unavailable.",
    }


def _parse_era5_location_body(body: Any, req_lat: float, req_lon: float) -> dict[str, Any]:
    """Validate coordinate alignment and aggregate one Open-Meteo ERA5 location response."""
    if not isinstance(body, dict):
        return _build_era5_unavailable()

    resp_lat = _clean_number(body.get("latitude"))
    resp_lon = _clean_number(body.get("longitude"))
    if resp_lat is not None and resp_lon is not None:
        if (
            abs(resp_lat - req_lat) > ERA5_COORD_TOLERANCE_DEG
            or abs(resp_lon - req_lon) > ERA5_COORD_TOLERANCE_DEG
        ):
            logger.warning(
                "Open-Meteo ERA5 coordinate mismatch: requested (%.4f, %.4f), received (%.4f, %.4f)",
                req_lat,
                req_lon,
                resp_lat,
                resp_lon,
            )
            return _build_era5_unavailable()

    daily = body.get("daily")
    units = body.get("daily_units") if isinstance(body.get("daily_units"), dict) else {}
    if not isinstance(daily, dict):
        return _build_era5_unavailable()

    times = daily.get("time") or []
    rad_vals = daily.get("shortwave_radiation_sum") or []
    sun_vals = daily.get("sunshine_duration") or []
    temp_vals = daily.get("temperature_2m_mean") or []
    cloud_vals = daily.get("cloud_cover_mean") or []
    rain_vals = daily.get("precipitation_sum") or []

    rad_unit = str(units.get("shortwave_radiation_sum") or "MJ/m²").lower()
    rad_divisor = 3.6 if "mj" in rad_unit else 1000.0 if rad_unit.startswith("wh") else 1.0

    clean_rad = [_clean_number(v) for v in rad_vals]
    valid_rad = [v / rad_divisor for v in clean_rad if v is not None]
    valid_sun = [v / 3600.0 for v in (_clean_number(s) for s in sun_vals) if v is not None]
    valid_temp = [x for x in (_clean_number(v) for v in temp_vals) if x is not None]
    valid_cloud = [x for x in (_clean_number(v) for v in cloud_vals) if x is not None]
    valid_rain = [x for x in (_clean_number(v) for v in rain_vals) if x is not None]

    ghi = round(sum(valid_rad) / len(valid_rad), 2) if valid_rad else None
    sunshine_h = round(sum(valid_sun) / len(valid_sun), 2) if valid_sun else None
    avg_temp = round(sum(valid_temp) / len(valid_temp), 1) if valid_temp else None
    cloud_pct = round(sum(valid_cloud) / len(valid_cloud), 1) if valid_cloud else None

    annual_rain_mm: Optional[float] = None
    if valid_rain:
        annual_rain_mm = round((sum(valid_rain) / len(valid_rain)) * 365.25, 1)

    summer_rad, monsoon_rad, winter_rad = [], [], []
    monsoon_rain, total_rain_paired = 0.0, 0.0
    for idx, t in enumerate(times):
        if not isinstance(t, str) or len(t) < 7:
            continue
        month = t[5:7]
        r_val = clean_rad[idx] / rad_divisor if idx < len(clean_rad) and clean_rad[idx] is not None else None
        p_val = _clean_number(rain_vals[idx]) if idx < len(rain_vals) else None

        if r_val is not None:
            if month in ("03", "04", "05"):
                summer_rad.append(r_val)
            elif month in ("06", "07", "08", "09"):
                monsoon_rad.append(r_val)
            elif month in ("11", "12", "01", "02"):
                winter_rad.append(r_val)
        if p_val is not None:
            total_rain_paired += p_val
            if month in ("06", "07", "08", "09"):
                monsoon_rain += p_val

    monsoon_share_pct = round((monsoon_rain / total_rain_paired) * 100.0, 1) if total_rain_paired > 0 else None
    seasonal_parts = []
    if summer_rad:
        seasonal_parts.append(f"Pre-monsoon (Mar–May) GHI avg {sum(summer_rad) / len(summer_rad):.2f} kWh/m²/day")
    if monsoon_rad:
        seasonal_parts.append(f"Monsoon (Jun–Sep) GHI avg {sum(monsoon_rad) / len(monsoon_rad):.2f} kWh/m²/day")
    if winter_rad:
        seasonal_parts.append(f"Winter (Nov–Feb) GHI avg {sum(winter_rad) / len(winter_rad):.2f} kWh/m²/day")
    if monsoon_share_pct is not None and annual_rain_mm is not None:
        seasonal_parts.append(f"{monsoon_share_pct:.0f}% of annual rainfall (~{annual_rain_mm:.0f} mm/yr) occurs in Jun–Sep")

    return {
        "status": "verified" if (ghi is not None or avg_temp is not None) else "unavailable",
        "dataset": ERA5_DATASET_NAME,
        "period": ERA5_PERIOD_LABEL,
        "period_start": ERA5_PERIOD_START,
        "period_end": ERA5_PERIOD_END,
        "spatial_resolution": ERA5_SPATIAL_RESOLUTION,
        "ghi_kwh_m2_day": ghi,
        "sunshine_hours_day": sunshine_h,
        "avg_temp_c": avg_temp,
        "cloud_cover_pct": cloud_pct,
        "annual_rainfall_mm": annual_rain_mm,
        "monsoon_rainfall_share_pct": monsoon_share_pct,
        "seasonal_summary": "; ".join(seasonal_parts) if seasonal_parts else "Seasonal pattern unavailable.",
    }


def _request_era5_archive_with_retry(params: dict[str, Any]) -> Optional[Any]:
    """Execute an Open-Meteo ERA5 request with bounded 429/503 backoff and HTTP 400 fallback."""
    active_params = dict(params)
    without_cloud_tried = False

    for attempt in range(ERA5_MAX_RETRIES + 1):
        try:
            resp = requests.get(
                OPEN_METEO_ARCHIVE_URL,
                params=active_params,
                timeout=ARCHIVE_TIMEOUT_SECONDS,
            )
            if resp.status_code == 400 and not without_cloud_tried:
                without_cloud_tried = True
                active_params = {
                    **active_params,
                    "daily": "shortwave_radiation_sum,sunshine_duration,temperature_2m_mean,precipitation_sum",
                }
                continue
            if resp.status_code in (429, 503):
                logger.warning(
                    "Open-Meteo ERA5 HTTP %s on attempt %d/%d",
                    resp.status_code,
                    attempt + 1,
                    ERA5_MAX_RETRIES + 1,
                )
                if attempt < ERA5_MAX_RETRIES:
                    headers_obj = getattr(resp, "headers", None)
                    retry_after_raw = (
                        headers_obj.get("Retry-After")
                        if hasattr(headers_obj, "get")
                        else None
                    )
                    wait_s = 1.5 * (attempt + 1)
                    if retry_after_raw is not None:
                        parsed_wait = _clean_number(retry_after_raw)
                        if parsed_wait is not None and parsed_wait > 0:
                            wait_s = min(parsed_wait, 5.0)
                    time.sleep(wait_s)
                    continue
                return None
            if resp.status_code != 200:
                logger.warning("Open-Meteo ERA5 HTTP %s", resp.status_code)
                return None
            return resp.json()
        except (requests.exceptions.RequestException, ValueError, TypeError):
            logger.warning("Open-Meteo ERA5 archive request failed on attempt %d", attempt + 1)
            if attempt < ERA5_MAX_RETRIES:
                time.sleep(1.0 * (attempt + 1))
                continue
            return None

    return None


def fetch_batch_open_meteo_era5_historical(
    points: list[tuple[float, float]],
) -> list[dict[str, Any]]:
    """Fetch 20-year ERA5 reanalysis in a single multi-location request per uncached batch."""
    if not points:
        return []

    results: list[Optional[dict[str, Any]]] = [None] * len(points)
    uncached_indices: list[int] = []
    uncached_points: list[tuple[float, float]] = []

    for idx, (lat, lon) in enumerate(points):
        cache_key = f"om-era5:{lat:.3f},{lon:.3f}:{ERA5_PERIOD_START}:{ERA5_PERIOD_END}"
        cached = _cache_get(cache_key)
        if cached is not None:
            results[idx] = cached
        else:
            uncached_indices.append(idx)
            uncached_points.append((lat, lon))

    if not uncached_points:
        return [r if r is not None else _build_era5_unavailable() for r in results]

    if len(uncached_points) == 1:
        lat_param: Any = round(uncached_points[0][0], 4)
        lon_param: Any = round(uncached_points[0][1], 4)
    else:
        lat_param = ",".join(f"{lat:.4f}" for lat, _ in uncached_points)
        lon_param = ",".join(f"{lon:.4f}" for _, lon in uncached_points)

    params = {
        "latitude": lat_param,
        "longitude": lon_param,
        "start_date": ERA5_PERIOD_START,
        "end_date": ERA5_PERIOD_END,
        "models": "era5",
        "daily": (
            "shortwave_radiation_sum,"
            "sunshine_duration,"
            "temperature_2m_mean,"
            "cloud_cover_mean,"
            "precipitation_sum"
        ),
        "timezone": "auto",
    }

    body = _request_era5_archive_with_retry(params)

    location_bodies: Optional[list[Any]] = None
    if len(uncached_points) == 1:
        if isinstance(body, dict):
            location_bodies = [body]
        elif isinstance(body, list) and len(body) >= 1:
            location_bodies = [body[0]]
    else:
        if isinstance(body, list) and len(body) == len(uncached_points):
            location_bodies = body
        elif body is not None:
            logger.warning(
                "Open-Meteo ERA5 multi-location response count mismatch: expected %d, got %s",
                len(uncached_points),
                type(body).__name__ if not isinstance(body, list) else len(body),
            )

    if location_bodies is None:
        return [r if r is not None else _build_era5_unavailable() for r in results]

    for batch_idx, orig_idx in enumerate(uncached_indices):
        req_lat, req_lon = uncached_points[batch_idx]
        loc_item = location_bodies[batch_idx]

        # Validate location_id ordering if returned by Open-Meteo multi-location responses.
        if (
            isinstance(loc_item, dict)
            and loc_item.get("location_id") is not None
            and loc_item.get("location_id") != batch_idx
        ):
            logger.warning(
                "Open-Meteo ERA5 location_id order mismatch at index %d: received %s",
                batch_idx,
                loc_item.get("location_id"),
            )
            results[orig_idx] = _build_era5_unavailable()
            continue

        parsed = _parse_era5_location_body(loc_item, req_lat, req_lon)
        results[orig_idx] = parsed
        if parsed["status"] == "verified":
            cache_key = f"om-era5:{req_lat:.3f},{req_lon:.3f}:{ERA5_PERIOD_START}:{ERA5_PERIOD_END}"
            _cache_set(cache_key, parsed, DEFAULT_CACHE_TTL_SECONDS)

    return [r if r is not None else _build_era5_unavailable() for r in results]


def fetch_open_meteo_era5_historical(latitude: float, longitude: float) -> dict[str, Any]:
    """Fetch consistent 20-year ECMWF ERA5 solar & climate reanalysis for a single point."""
    return fetch_batch_open_meteo_era5_historical([(latitude, longitude)])[0]


def fetch_nasa_power_climatology(latitude: float, longitude: float) -> dict[str, Any]:
    """Fetch NASA POWER multi-decade climatology for secondary GHI & direct/diffuse validation."""
    cache_key = f"nasa-power:{latitude:.3f},{longitude:.3f}"
    cached = _cache_get(cache_key)
    if cached is not None:
        return cached

    unavailable = {
        "status": "unavailable",
        "dataset": "NASA POWER Renewable Energy Climatology",
        "period": "Long-term satellite/reanalysis climatology (20+ years)",
        "spatial_resolution": "0.5 deg x 0.625 deg (~55 km MERRA-2 / CERES grid)",
        "ghi_kwh_m2_day": None,
        "diffuse_kwh_m2_day": None,
        "dni_kwh_m2_day": None,
        "avg_temp_c": None,
        "cloud_cover_pct": None,
        "annual_rainfall_mm": None,
    }

    params = {
        "parameters": "ALLSKY_SFC_SW_DWN,ALLSKY_SFC_SW_DIFF,ALLSKY_SFC_SW_DNI,T2M,CLOUD_AMT,PRECTOTCORR",
        "community": "RE",
        "longitude": round(longitude, 4),
        "latitude": round(latitude, 4),
        "format": "JSON",
    }

    try:
        resp = requests.get(
            NASA_POWER_CLIMATOLOGY_URL, params=params, timeout=HTTP_TIMEOUT_SECONDS
        )
        if resp.status_code != 200:
            return unavailable
        body = resp.json()
    except (requests.exceptions.RequestException, ValueError, TypeError):
        return unavailable

    param_map = ((body.get("properties") or {}).get("parameter") or {}) if isinstance(body, dict) else {}
    param_meta = (body.get("parameters") or {}) if isinstance(body, dict) else {}
    fill_val = _clean_number((body.get("header") or {}).get("fill_value"))
    sentinel = fill_val if fill_val is not None else -999.0

    def _ann(key: str) -> Optional[float]:
        block = param_map.get(key)
        if not isinstance(block, dict):
            return None
        val = _clean_number(block.get("ANN"))
        if val is None or val <= sentinel + 1.0 or val <= -900.0:
            return None
        return val

    def _convert_solar(key: str) -> Optional[float]:
        val = _ann(key)
        if val is None:
            return None
        unit = str((param_meta.get(key) or {}).get("units") or "").lower()
        if "mj" in unit:
            val = val / 3.6
        return round(val, 2)

    ghi = _convert_solar("ALLSKY_SFC_SW_DWN")
    diffuse = _convert_solar("ALLSKY_SFC_SW_DIFF")
    dni = _convert_solar("ALLSKY_SFC_SW_DNI")
    temp = _ann("T2M")
    cloud = _ann("CLOUD_AMT")
    precip_day = _ann("PRECTOTCORR")
    annual_rain = round(precip_day * 365.25, 1) if precip_day is not None else None

    result = {
        "status": "verified" if ghi is not None else "unavailable",
        "dataset": "NASA POWER Renewable Energy Climatology",
        "period": "Long-term satellite/reanalysis climatology (20+ years)",
        "spatial_resolution": "0.5 deg x 0.625 deg (~55 km MERRA-2 / CERES grid)",
        "ghi_kwh_m2_day": ghi,
        "diffuse_kwh_m2_day": diffuse,
        "dni_kwh_m2_day": dni,
        "avg_temp_c": round(temp, 1) if temp is not None else None,
        "cloud_cover_pct": round(cloud, 1) if cloud is not None else None,
        "annual_rainfall_mm": annual_rain,
    }
    _cache_set(cache_key, result, DEFAULT_CACHE_TTL_SECONDS)
    return result


def fetch_pvgis_pvout(latitude: float, longitude: float) -> dict[str, Any]:
    """Fetch modelled PV output (PVOUT, kWh/kWp/yr) and reproducible inputs from PVGIS v5.3 PVcalc."""
    cache_key = f"pvgis-v53:{latitude:.3f},{longitude:.3f}"
    cached = _cache_get(cache_key)
    if cached is not None:
        return cached

    unavailable = {
        "status": "unavailable",
        "pvout_kwh_kwp_year": None,
        "optimal_tilt_deg": None,
        "optimal_azimuth_deg": None,
        "radiation_db": None,
        "meteo_db": None,
        "climatology_years": None,
        "period": "PVGIS v5.3 Multi-Year Satellite/ERA5 Climatology",
        "spatial_resolution": "~0.05 deg (SARAH-3) / ~0.25 deg (ERA5 fallback)",
    }

    params = {
        "lat": round(latitude, 4),
        "lon": round(longitude, 4),
        "peakpower": PV_REFERENCE_CAPACITY_KWP,
        "loss": PV_SYSTEM_LOSSES_PCT,
        "pvtechchoice": PV_PANEL_TECHNOLOGY,
        "mountingplace": "free",
        "optimalangles": 1,
        "outputformat": "json",
    }

    try:
        resp = requests.get(PVGIS_PVCALC_URL, params=params, timeout=HTTP_TIMEOUT_SECONDS)
        if resp.status_code != 200:
            logger.warning("PVGIS HTTP %s for %.3f,%.3f", resp.status_code, latitude, longitude)
            return unavailable
        body = resp.json()
    except (requests.exceptions.RequestException, ValueError, TypeError):
        logger.warning("PVGIS lookup failed for %.3f,%.3f", latitude, longitude)
        return unavailable

    if not isinstance(body, dict):
        return unavailable

    totals = ((body.get("outputs") or {}).get("totals") or {})
    totals_block = totals.get("fixed")
    if not isinstance(totals_block, dict):
        for candidate_block in totals.values():
            if isinstance(candidate_block, dict) and "E_y" in candidate_block:
                totals_block = candidate_block
                break

    e_y = _clean_number(totals_block.get("E_y")) if isinstance(totals_block, dict) else None
    if e_y is None:
        return unavailable

    inputs = body.get("inputs") or {}
    mounting = ((inputs.get("mounting_system") or {}).get("fixed") or {})
    tilt = _clean_number((mounting.get("slope") or {}).get("value"))
    azimuth = _clean_number((mounting.get("azimuth") or {}).get("value"))
    meteo = inputs.get("meteo_data") or {}
    rad_db = meteo.get("radiation_db")
    meteo_db = meteo.get("meteo_db")
    ymin = meteo.get("year_min")
    ymax = meteo.get("year_max")
    years_str = f"{ymin}-{ymax}" if ymin and ymax else None
    period_str = (
        f"{ymin}–{ymax} ({rad_db or 'PVGIS'})"
        if ymin and ymax
        else "PVGIS v5.3 Multi-Year Satellite/ERA5 Climatology"
    )

    result = {
        "status": "verified",
        "pvout_kwh_kwp_year": round(e_y, 1),
        "optimal_tilt_deg": round(tilt, 1) if tilt is not None else None,
        "optimal_azimuth_deg": round(azimuth, 1) if azimuth is not None else None,
        "radiation_db": str(rad_db) if rad_db else None,
        "meteo_db": str(meteo_db) if meteo_db else None,
        "climatology_years": years_str,
        "period": period_str,
        "spatial_resolution": "~0.05 deg (SARAH-3) / ~0.25 deg (ERA5 fallback)",
    }
    _cache_set(cache_key, result, DEFAULT_CACHE_TTL_SECONDS)
    return result


def fetch_batch_elevation_and_slope(points: list[tuple[float, float]]) -> list[dict[str, Optional[float]]]:
    """Query Open-Meteo Copernicus 90m DEM in one batch and estimate terrain slope (%)."""
    if not points:
        return []

    sample_offset_m = 250.0
    all_lats: list[str] = []
    all_lons: list[str] = []

    for lat, lon in points:
        d_lat = sample_offset_m / 111320.0
        cos_lat = max(0.2, math.cos(math.radians(lat)))
        d_lon = sample_offset_m / (111320.0 * cos_lat)

        for p_lat, p_lon in (
            (lat, lon),
            (lat + d_lat, lon),
            (lat - d_lat, lon),
            (lat, lon + d_lon),
            (lat, lon - d_lon),
        ):
            all_lats.append(f"{p_lat:.5f}")
            all_lons.append(f"{p_lon:.5f}")

    cache_key = f"elev:{','.join(all_lats)}|{','.join(all_lons)}"
    cached = _cache_get(cache_key)
    if cached is not None:
        return cached

    fallback = [{"elevation_m": None, "slope_percent": None} for _ in points]
    try:
        resp = requests.get(
            OPEN_METEO_ELEVATION_URL,
            params={"latitude": ",".join(all_lats), "longitude": ",".join(all_lons)},
            timeout=HTTP_TIMEOUT_SECONDS,
        )
        if resp.status_code != 200:
            return fallback
        body = resp.json()
    except (requests.exceptions.RequestException, ValueError, TypeError):
        return fallback

    elevations = body.get("elevation") if isinstance(body, dict) else None
    if not isinstance(elevations, list) or len(elevations) < len(points) * 5:
        return fallback

    results: list[dict[str, Optional[float]]] = []
    for idx in range(len(points)):
        base = idx * 5
        z_c = _clean_number(elevations[base])
        z_n = _clean_number(elevations[base + 1])
        z_s = _clean_number(elevations[base + 2])
        z_e = _clean_number(elevations[base + 3])
        z_w = _clean_number(elevations[base + 4])

        slope_pct: Optional[float] = None
        if None not in (z_n, z_s, z_e, z_w):
            dz_dx = (z_e - z_w) / (2.0 * sample_offset_m)
            dz_dy = (z_n - z_s) / (2.0 * sample_offset_m)
            slope_pct = round(math.hypot(dz_dx, dz_dy) * 100.0, 2)

        results.append(
            {
                "elevation_m": round(z_c, 1) if z_c is not None else None,
                "slope_percent": slope_pct,
            }
        )

    _cache_set(cache_key, results, DEFAULT_CACHE_TTL_SECONDS)
    return results


def fetch_overpass_context(latitude: float, longitude: float) -> dict[str, Any]:
    """Optional, resilient OSM Overpass query for mapped grid, road & land-cover features."""
    cache_key = f"overpass:{latitude:.3f},{longitude:.3f}"
    cached = _cache_get(cache_key)
    if cached is not None:
        return cached

    unavailable = {
        "infrastructure_status": "unavailable",
        "land_cover_status": "unavailable",
        "nearest_substation_km": None,
        "nearest_power_line_km": None,
        "nearest_road_km": None,
        "land_cover_summary": "Unknown (OpenStreetMap land-use/land-cover data unavailable)",
        "rate_limited_or_down": False,
        "source_note": "OSM Overpass unavailable or timed out; treated as unknown without assumption.",
    }

    query = f"""
    [out:json][timeout:8];
    (
      node["power"="substation"](around:15000,{latitude:.5f},{longitude:.5f});
      way["power"="substation"](around:15000,{latitude:.5f},{longitude:.5f});
      way["power"="line"](around:12000,{latitude:.5f},{longitude:.5f});
      way["highway"~"^(motorway|trunk|primary|secondary|tertiary)$"](around:5000,{latitude:.5f},{longitude:.5f});
      way["landuse"](around:1500,{latitude:.5f},{longitude:.5f});
      way["natural"](around:1500,{latitude:.5f},{longitude:.5f});
    );
    out center qt 80;
    """.strip()

    try:
        resp = requests.post(
            OVERPASS_URL,
            data={"data": query},
            headers={"User-Agent": NOMINATIM_USER_AGENT},
            timeout=OVERPASS_TIMEOUT_SECONDS,
        )
        if resp.status_code in (429, 502, 503, 504):
            unavailable["rate_limited_or_down"] = True
            return unavailable
        if resp.status_code != 200:
            return unavailable
        body = resp.json()
    except requests.exceptions.Timeout:
        unavailable["rate_limited_or_down"] = True
        return unavailable
    except (requests.exceptions.RequestException, ValueError, TypeError):
        return unavailable

    elements = body.get("elements") if isinstance(body, dict) else None
    if not isinstance(elements, list):
        return unavailable

    sub_dists: list[float] = []
    line_dists: list[float] = []
    road_dists: list[float] = []
    land_tags: list[str] = []

    for el in elements:
        if not isinstance(el, dict):
            continue
        tags = el.get("tags") or {}
        center = el.get("center") if isinstance(el.get("center"), dict) else {}
        e_lat = _clean_number(el.get("lat") if el.get("lat") is not None else center.get("lat"))
        e_lon = _clean_number(el.get("lon") if el.get("lon") is not None else center.get("lon"))
        dist = haversine_km(latitude, longitude, e_lat, e_lon) if e_lat is not None and e_lon is not None else None

        if tags.get("power") == "substation" and dist is not None:
            sub_dists.append(dist)
        elif tags.get("power") == "line" and dist is not None:
            line_dists.append(dist)
        elif tags.get("highway") and dist is not None:
            road_dists.append(dist)

        if tags.get("landuse"):
            land_tags.append(f"landuse={tags['landuse']}")
        if tags.get("natural"):
            land_tags.append(f"natural={tags['natural']}")

    nearest_sub = round(min(sub_dists), 2) if sub_dists else None
    nearest_line = round(min(line_dists), 2) if line_dists else None
    nearest_road = round(min(road_dists), 2) if road_dists else None

    infra_verified = any(v is not None for v in (nearest_sub, nearest_line, nearest_road))
    unique_land = list(dict.fromkeys(land_tags))[:3]

    if unique_land:
        lc_status = "verified"
        lc_summary = f"OSM nearby tags: {', '.join(unique_land)} (indicative only; verify land parcel records)"
    else:
        lc_status = "unavailable"
        lc_summary = "Unknown (no mapped OSM land-use/land-cover tags nearby; field verification required)"

    result = {
        "infrastructure_status": "verified" if infra_verified else "unavailable",
        "land_cover_status": lc_status,
        "nearest_substation_km": nearest_sub,
        "nearest_power_line_km": nearest_line,
        "nearest_road_km": nearest_road,
        "land_cover_summary": lc_summary,
        "rate_limited_or_down": False,
        "source_note": (
            "OpenStreetMap Overpass mapped features within search radius (absence in OSM does not confirm lack of physical infrastructure)."
            if infra_verified
            else "No mapped substations, power lines, or major roads returned by OSM Overpass in radius; treated as unknown."
        ),
    }
    _cache_set(cache_key, result, DEFAULT_CACHE_TTL_SECONDS)
    return result


# ---------------------------------------------------------------------------
# Polygon Point Sampling & Transparent Scoring Logic
# ---------------------------------------------------------------------------


def _point_in_ring(lat: float, lon: float, ring: list[list[float]]) -> bool:
    if len(ring) < 3:
        return False
    inside = False
    j = len(ring) - 1
    for i in range(len(ring)):
        xi, yi = ring[i][0], ring[i][1]
        xj, yj = ring[j][0], ring[j][1]
        intersect = ((yi > lat) != (yj > lat)) and (
            lon < (xj - xi) * (lat - yi) / ((yj - yi) if (yj - yi) != 0 else 1e-12) + xi
        )
        if intersect:
            inside = not inside
        j = i
    return inside


def _point_in_polygon_coords(lat: float, lon: float, rings: list[Any]) -> bool:
    if not rings or not _point_in_ring(lat, lon, rings[0]):
        return False
    for hole in rings[1:]:
        if _point_in_ring(lat, lon, hole):
            return False
    return True


def point_in_geojson(lat: float, lon: float, geojson: Optional[dict[str, Any]]) -> bool:
    """Return True if (lat, lon) lies inside Polygon/MultiPolygon (or if no polygon given)."""
    if not geojson or not isinstance(geojson, dict):
        return True
    gtype = geojson.get("type")
    coords = geojson.get("coordinates")
    if not isinstance(coords, list):
        return True
    if gtype == "Polygon":
        return _point_in_polygon_coords(lat, lon, coords)
    if gtype == "MultiPolygon":
        return any(_point_in_polygon_coords(lat, lon, poly) for poly in coords)
    return True


def generate_candidate_zones(
    *,
    district: str,
    center: dict[str, float],
    bbox: list[float],
    geojson: Optional[dict[str, Any]],
) -> list[dict[str, Any]]:
    """Sample up to 5 distributed geographic zones strictly inside verified district boundaries."""
    south, north, west, east = bbox
    lat_span = max(0.02, north - south)
    lon_span = max(0.02, east - west)

    fractions = (0.2, 0.35, 0.5, 0.65, 0.8)
    interior_points: list[tuple[float, float]] = []
    for fy in fractions:
        for fx in fractions:
            p_lat = south + fy * lat_span
            p_lon = west + fx * lon_span
            if point_in_geojson(p_lat, p_lon, geojson):
                interior_points.append((round(p_lat, 5), round(p_lon, 5)))

    if not interior_points:
        interior_points = [(round(center["latitude"], 5), round(center["longitude"], 5))]

    c_lat = sum(p[0] for p in interior_points) / len(interior_points)
    c_lon = sum(p[1] for p in interior_points) / len(interior_points)

    targets = [
        ("Central Zone", min(interior_points, key=lambda p: haversine_km(p[0], p[1], c_lat, c_lon))),
        ("Northern Sector", max(interior_points, key=lambda p: p[0])),
        ("Eastern Sector", max(interior_points, key=lambda p: p[1])),
        ("Southern Sector", min(interior_points, key=lambda p: p[0])),
        ("Western Sector", min(interior_points, key=lambda p: p[1])),
    ]

    min_sep_km = 2.5 if max(lat_span, lon_span) < 0.18 else 6.0
    selected: list[dict[str, Any]] = []
    for sector_label, (p_lat, p_lon) in targets:
        if any(
            haversine_km(p_lat, p_lon, s["latitude"], s["longitude"]) < min_sep_km
            for s in selected
        ):
            continue
        selected.append(
            {
                "candidate_id": f"ZONE-{len(selected) + 1:02d}",
                "sector_label": sector_label,
                "name": f"Indicative Zone — {sector_label} ({district})",
                "latitude": p_lat,
                "longitude": p_lon,
            }
        )

    if not selected:
        selected.append(
            {
                "candidate_id": "ZONE-01",
                "sector_label": "Central Zone",
                "name": f"Indicative Zone — Central Zone ({district})",
                "latitude": round(center["latitude"], 5),
                "longitude": round(center["longitude"], 5),
            }
        )

    return selected


def _interp_piecewise(value: float, anchors: list[tuple[float, float]]) -> float:
    if value <= anchors[0][0]:
        return float(anchors[0][1])
    if value >= anchors[-1][0]:
        return float(anchors[-1][1])
    for i in range(len(anchors) - 1):
        x0, y0 = anchors[i]
        x1, y1 = anchors[i + 1]
        if x0 <= value <= x1:
            ratio = (value - x0) / (x1 - x0) if x1 != x0 else 0.0
            return y0 + ratio * (y1 - y0)
    return float(anchors[-1][1])


def score_solar_yield(
    pvout_kwh_kwp_year: Optional[float],
    ghi_kwh_m2_day: Optional[float],
    pv_source_name: str,
    historical_source_name: str,
) -> CriterionEvaluation:
    """Score solar potential once without double-counting correlated radiation indicators."""
    if pvout_kwh_kwp_year is not None:
        score = round(
            _interp_piecewise(
                pvout_kwh_kwp_year,
                [(1150.0, 25.0), (1400.0, 52.0), (1600.0, 76.0), (1750.0, 90.0), (1950.0, 100.0)],
            ),
            1,
        )
        return CriterionEvaluation(
            key="solar_yield",
            label="Long-Term Solar Yield Potential (PVOUT)",
            category="Solar Resource",
            raw_value=pvout_kwh_kwp_year,
            unit="kWh/kWp/yr",
            display_value=f"{pvout_kwh_kwp_year:,.1f} kWh/kWp/yr",
            weight=SOLAR_WEIGHT,
            score=score,
            status="verified",
            source=pv_source_name,
            explanation=(
                "Evaluated using modelled specific PV output (PVOUT), which already incorporates "
                "irradiance, optimal tilt geometry, and ambient temperature effects; GHI and "
                "sunshine duration are reported separately without double-counting."
            ),
        )

    if ghi_kwh_m2_day is not None:
        score = round(
            _interp_piecewise(
                ghi_kwh_m2_day,
                [(3.5, 30.0), (4.5, 55.0), (5.2, 75.0), (5.8, 90.0), (6.4, 100.0)],
            ),
            1,
        )
        return CriterionEvaluation(
            key="solar_yield",
            label="Long-Term Solar Resource (ERA5 GHI Fallback)",
            category="Solar Resource",
            raw_value=ghi_kwh_m2_day,
            unit="kWh/m²/day",
            display_value=f"{ghi_kwh_m2_day:.2f} kWh/m²/day",
            weight=SOLAR_WEIGHT,
            score=score,
            status="verified",
            source=historical_source_name,
            explanation=(
                "PVGIS PVOUT was unavailable; scored using 20-year ERA5 Global Horizontal Irradiance "
                "(GHI) only, avoiding double-counting with sunshine duration."
            ),
        )

    return CriterionEvaluation(
        key="solar_yield",
        label="Long-Term Solar Yield Potential",
        category="Solar Resource",
        raw_value=None,
        unit="kWh/kWp/yr",
        display_value="Data unavailable",
        weight=SOLAR_WEIGHT,
        score=None,
        status="unavailable",
        source="PVGIS / Open-Meteo ERA5 Archive",
        explanation="Long-term solar yield and GHI were unavailable; excluded from score denominator.",
    )


def score_thermal_climate(avg_temp_c: Optional[float], source_name: str) -> CriterionEvaluation:
    """Score ambient temperature band for PV cell operating efficiency."""
    if avg_temp_c is None:
        return CriterionEvaluation(
            key="thermal_climate",
            label="Thermal Operating Climate",
            category="Climate",
            raw_value=None,
            unit="°C",
            display_value="Data unavailable",
            weight=THERMAL_WEIGHT,
            score=None,
            status="unavailable",
            source=source_name,
            explanation="20-year mean temperature was unavailable; excluded from score denominator.",
        )

    if avg_temp_c < 18.0:
        score = _interp_piecewise(avg_temp_c, [(0.0, 65.0), (18.0, 95.0)])
    else:
        score = _interp_piecewise(
            avg_temp_c,
            [(18.0, 95.0), (26.0, 92.0), (29.0, 78.0), (32.0, 60.0), (37.0, 40.0)],
        )

    return CriterionEvaluation(
        key="thermal_climate",
        label="Thermal Operating Climate",
        category="Climate",
        raw_value=avg_temp_c,
        unit="°C",
        display_value=f"{avg_temp_c:.1f} °C (20-yr mean)",
        weight=THERMAL_WEIGHT,
        score=round(score, 1),
        status="verified",
        source=source_name,
        explanation=(
            "Moderate ambient temperatures (18–26 °C) limit PV cell thermal derating; higher mean "
            "temperatures progressively increase thermal losses."
        ),
    )


def score_terrain_slope(slope_percent: Optional[float]) -> CriterionEvaluation:
    """Score terrain slope from 90m DEM for civil grading & mounting complexity."""
    if slope_percent is None:
        return CriterionEvaluation(
            key="terrain_slope",
            label="Terrain Slope & Grading Complexity",
            category="Terrain",
            raw_value=None,
            unit="%",
            display_value="Data unavailable",
            weight=SLOPE_WEIGHT,
            score=None,
            status="unavailable",
            source="Open-Meteo Elevation (Copernicus 90m DEM)",
            explanation="DEM slope could not be verified; excluded from score denominator.",
        )

    score = round(
        _interp_piecewise(
            slope_percent,
            [(0.0, 100.0), (2.0, 90.0), (5.0, 70.0), (10.0, 40.0), (18.0, 15.0), (30.0, 5.0)],
        ),
        1,
    )
    return CriterionEvaluation(
        key="terrain_slope",
        label="Terrain Slope & Grading Complexity",
        category="Terrain",
        raw_value=slope_percent,
        unit="%",
        display_value=f"{slope_percent:.2f}% estimated slope",
        weight=SLOPE_WEIGHT,
        score=score,
        status="verified",
        source="Open-Meteo Elevation (Copernicus 90m DEM)",
        explanation=(
            "Estimated 90m DEM gradient across ±250 m offsets. Flatter terrain (<=2–5%) reduces "
            "civil earthwork and racking complexity."
        ),
    )


def score_infrastructure_proximity(
    nearest_substation_km: Optional[float],
    nearest_power_line_km: Optional[float],
    nearest_road_km: Optional[float],
) -> CriterionEvaluation:
    """Score mapped OSM grid/road distance when available; return unavailable if absent."""
    grid_dist = (
        min(d for d in (nearest_substation_km, nearest_power_line_km) if d is not None)
        if any(d is not None for d in (nearest_substation_km, nearest_power_line_km))
        else None
    )

    if grid_dist is None and nearest_road_km is None:
        return CriterionEvaluation(
            key="infrastructure_proximity",
            label="Mapped Grid & Road Accessibility",
            category="Infrastructure",
            raw_value=None,
            unit="km",
            display_value="Data unavailable",
            weight=INFRA_WEIGHT,
            score=None,
            status="unavailable",
            source="OpenStreetMap Overpass API",
            explanation=(
                "Mapped grid and road features were unavailable in OSM Overpass; excluded from "
                "score denominator (absence in OSM does not confirm infrastructure status)."
            ),
        )

    grid_score = (
        _interp_piecewise(
            grid_dist,
            [(1.0, 95.0), (3.0, 82.0), (6.0, 68.0), (10.0, 48.0), (15.0, 30.0)],
        )
        if grid_dist is not None
        else None
    )
    road_score = (
        _interp_piecewise(
            nearest_road_km,
            [(0.5, 95.0), (2.0, 82.0), (4.0, 62.0), (8.0, 40.0)],
        )
        if nearest_road_km is not None
        else None
    )

    if grid_score is not None and road_score is not None:
        combined = round(0.7 * grid_score + 0.3 * road_score, 1)
        display = f"Grid ~{grid_dist:.1f} km, Road ~{nearest_road_km:.1f} km"
    elif grid_score is not None:
        combined = round(grid_score, 1)
        display = f"Grid ~{grid_dist:.1f} km (Road data unavailable)"
    else:
        combined = round(road_score, 1)
        display = f"Road ~{nearest_road_km:.1f} km (Grid data unavailable)"

    return CriterionEvaluation(
        key="infrastructure_proximity",
        label="Mapped Grid & Road Accessibility",
        category="Infrastructure",
        raw_value=grid_dist if grid_dist is not None else nearest_road_km,
        unit="km",
        display_value=display,
        weight=INFRA_WEIGHT,
        score=combined,
        status="verified",
        source="OpenStreetMap Overpass API",
        explanation=(
            "Based on distance to OSM-mapped substations/power lines and major roads within search "
            "radius; requires utility substation bay-capacity verification."
        ),
    )


def compute_composite_score(
    criteria: list[CriterionEvaluation],
) -> tuple[Optional[float], float, str]:
    """Compute weighted composite score ONLY when evidence meets reliability requirements.

    Keeps the composite score strictly None (null) when solar yield is missing
    or data completeness falls below MIN_RELIABLE_COMPLETENESS_PCT. Labels
    incomplete-but-scorable criterion sets as 'limited_confidence'.
    """
    total_provisional = sum(c.weight for c in criteria) or 1.0
    verified = [c for c in criteria if c.status == "verified" and c.score is not None]
    verified_weight = sum(c.weight for c in verified)
    completeness_pct = round((verified_weight / total_provisional) * 100.0, 1)

    solar_ok = any(c.key == "solar_yield" and c.status == "verified" for c in criteria)
    scorable = solar_ok and verified_weight > 0 and completeness_pct >= MIN_RELIABLE_COMPLETENESS_PCT

    if not scorable:
        return None, completeness_pct, "insufficient_evidence"

    score = round(sum(c.score * c.weight for c in verified) / verified_weight, 1)
    confidence = "reliable" if completeness_pct >= 100.0 else "limited_confidence"
    return score, completeness_pct, confidence


def build_candidate_narrative(
    *,
    pvout: Optional[float],
    ghi: Optional[float],
    avg_temp_c: Optional[float],
    slope_pct: Optional[float],
    annual_rain_mm: Optional[float],
    monsoon_share_pct: Optional[float],
    nearest_sub_km: Optional[float],
    nearest_line_km: Optional[float],
    nearest_road_km: Optional[float],
    land_cover_status: str,
    confidence: str,
) -> tuple[list[str], list[str], list[str], list[str]]:
    """Build transparent strengths, weaknesses, construction challenges & next steps."""
    strengths: list[str] = []
    weaknesses: list[str] = []
    challenges: list[str] = []

    if pvout is not None:
        if pvout >= 1700:
            strengths.append(f"Strong modelled PV yield ({pvout:,.0f} kWh/kWp/yr via PVGIS)")
        elif pvout >= 1500:
            strengths.append(f"Moderate-to-good modelled PV yield ({pvout:,.0f} kWh/kWp/yr via PVGIS)")
        else:
            weaknesses.append(f"Relatively lower modelled PV yield ({pvout:,.0f} kWh/kWp/yr)")
    elif ghi is not None:
        if ghi >= 5.3:
            strengths.append(f"High 20-year average solar irradiance ({ghi:.2f} kWh/m²/day)")
        elif ghi < 4.5:
            weaknesses.append(f"Lower 20-year average solar irradiance ({ghi:.2f} kWh/m²/day)")

    if slope_pct is not None:
        if slope_pct <= 2.5:
            strengths.append(f"Relatively flat terrain (~{slope_pct:.2f}% slope across 90m DEM offsets)")
        elif slope_pct <= 5.0:
            strengths.append(f"Gentle terrain gradient (~{slope_pct:.2f}% slope)")
        else:
            weaknesses.append(f"Elevated terrain slope (~{slope_pct:.2f}%) increases site grading effort")
            challenges.append("Steeper slope may require stepped racking, grading, or pile foundation adjustments")

    if avg_temp_c is not None:
        if avg_temp_c <= 26.5:
            strengths.append(f"Favorable 20-year mean ambient temperature ({avg_temp_c:.1f} °C)")
        elif avg_temp_c >= 29.5:
            weaknesses.append(f"Warm 20-year mean temperature ({avg_temp_c:.1f} °C) increases thermal cell losses")
            challenges.append("High seasonal ambient temperatures increase module thermal derating and inverter cooling load")

    if annual_rain_mm is not None and monsoon_share_pct is not None:
        if monsoon_share_pct >= 65.0 or annual_rain_mm >= 1000.0:
            challenges.append(
                f"Concentrated seasonal rainfall (~{annual_rain_mm:.0f} mm/yr, {monsoon_share_pct:.0f}% in Jun–Sep) requires stormwater drainage and soil-erosion planning"
            )
        elif annual_rain_mm < 500.0:
            challenges.append(
                f"Low annual rainfall (~{annual_rain_mm:.0f} mm/yr) may increase dust soiling and require planned module cleaning logistics"
            )

    grid_dist = (
        min(d for d in (nearest_sub_km, nearest_line_km) if d is not None)
        if any(d is not None for d in (nearest_sub_km, nearest_line_km))
        else None
    )
    if grid_dist is not None:
        if grid_dist <= 5.0:
            strengths.append(f"Mapped electrical infrastructure within ~{grid_dist:.1f} km (bay availability requires utility confirmation)")
        elif grid_dist > 10.0:
            weaknesses.append(f"Nearest mapped grid feature is ~{grid_dist:.1f} km away, increasing evacuation line cost")
    else:
        weaknesses.append("Mapped substation and transmission line distances unavailable in OSM")

    if nearest_road_km is not None:
        if nearest_road_km <= 2.5:
            strengths.append(f"Mapped major road within ~{nearest_road_km:.1f} km")
        else:
            challenges.append(f"Nearest mapped road is ~{nearest_road_km:.1f} km away; equipment haulage access needs verification")

    if land_cover_status != "verified":
        challenges.append("Parcel-level land use, agricultural/forest status, and flood risk are unknown in open datasets")

    if confidence == "insufficient_evidence":
        weaknesses.append("Available evidence is insufficient to compute a reliable suitability score")
    elif confidence == "limited_confidence":
        weaknesses.append(
            "Provisional score only (limited confidence): critical infrastructure, land-cover, climate, or official boundary evidence is missing; not a confirmed site"
        )

    if not strengths:
        strengths.append("Long-term climate/resource screening metrics inspected for preliminary comparison")
    if not challenges:
        challenges.append("Standard site-specific geotechnical, hydrological, and interconnection uncertainties apply")

    next_steps = [
        "Verify parcel ownership, revenue land records (ROR/Pahani), and non-agricultural/forest clearance status.",
        "Consult state TRANSCO/DISCOM on substation bay capacity, feeder congestion, and grid evacuation feasibility.",
        "Conduct an on-site topographical LiDAR/total-station survey and geotechnical soil investigation.",
        "Complete environmental, local drainage/flood-line, and shading horizon assessments before land selection.",
    ]
    return strengths, weaknesses, challenges, next_steps


def get_scoring_methodology() -> ScoringMethodology:
    """Return transparent provisional methodology specification."""
    return ScoringMethodology(
        provisional=True,
        provisional_notice=(
            "Scoring weights are provisional screening heuristics pending calibration against "
            "commissioned solar plant benchmarks."
        ),
        minimum_data_completeness_for_reliable_ranking_pct=MIN_RELIABLE_COMPLETENESS_PCT,
        missing_data_policy=(
            "Unavailable factors are marked 'Data unavailable' and excluded from the composite "
            "score denominator rather than imputed. If solar yield is missing or verified weight "
            "is below 65%, overall_score and rank remain null ('insufficient_evidence'). When "
            "critical infrastructure, land-cover, 20-year ERA5, or official boundary evidence is "
            "unavailable, scores remain transparent for preliminary comparison but ranking confidence "
            "is downgraded to 'limited_confidence'."
        ),
        correlated_solar_handling=(
            "To prevent double-counting highly correlated solar indicators (GHI, PVOUT, sunshine "
            "duration), Solar Yield Potential uses PVGIS PVOUT as the single scored solar metric "
            "(falling back to 20-year ERA5 GHI only when PVOUT is unavailable). Sunshine duration, "
            "rainfall, and direct/diffuse irradiance are reported descriptively without additive weights."
        ),
        criteria=[
            ScoringCriterionSpec(
                key="solar_yield",
                label="Long-Term Solar Yield Potential (PVOUT, or ERA5 GHI fallback)",
                provisional_weight=SOLAR_WEIGHT,
                scoring_thresholds="PVOUT: <=1150 (25) -> 1400 (52) -> 1600 (76) -> 1750 (90) -> >=1950 kWh/kWp/yr (100)",
                note="Primary energy potential indicator; sunshine duration is informational only.",
            ),
            ScoringCriterionSpec(
                key="terrain_slope",
                label="Terrain Slope & Grading Complexity",
                provisional_weight=SLOPE_WEIGHT,
                scoring_thresholds="Slope: <=2% (90–100), 2–5% (70–90), 5–10% (40–70), >10% (5–40)",
                note="Derived from Open-Meteo Copernicus 90m DEM ±250 m gradient.",
            ),
            ScoringCriterionSpec(
                key="thermal_climate",
                label="Thermal Operating Climate",
                provisional_weight=THERMAL_WEIGHT,
                scoring_thresholds="20-yr Mean Temp: 18–26 °C (92–95), 29 °C (78), 32 °C (60), >=37 °C (40)",
                note="Reflects PV cell temperature derating from 20-year ERA5 reanalysis.",
            ),
            ScoringCriterionSpec(
                key="infrastructure_proximity",
                label="Mapped Grid & Road Accessibility (Optional)",
                provisional_weight=INFRA_WEIGHT,
                scoring_thresholds="Grid (70%): <=1 km (95) to 15 km (30); Road (30%): <=0.5 km (95) to 8 km (40)",
                note="Included only when OSM Overpass returns mapped features; otherwise excluded from denominator.",
            ),
        ],
    )


def analyze_district_suitability(
    *,
    state: str,
    district: str,
    desired_capacity_mw: Optional[float] = None,
) -> SuitabilityAnalyzeResponse:
    """Execute on-demand multi-source solar site screening for a district."""
    norm_state, norm_district = resolve_region_names(state, district)

    boundary = fetch_district_boundary(norm_state, norm_district)
    center = boundary["center"]
    bbox = boundary["bbox"]
    geojson = boundary.get("geojson")

    zones = generate_candidate_zones(
        district=norm_district,
        center=center,
        bbox=bbox,
        geojson=geojson,
    )
    coords = [(z["latitude"], z["longitude"]) for z in zones]

    terrain_rows = fetch_batch_elevation_and_slope(coords)
    hist_rows = fetch_batch_open_meteo_era5_historical(coords)

    with ThreadPoolExecutor(max_workers=6) as pool:
        pvgis_futures = [pool.submit(fetch_pvgis_pvout, lat, lon) for lat, lon in coords]
        nasa_futures = [pool.submit(fetch_nasa_power_climatology, lat, lon) for lat, lon in coords]

        first_overpass = fetch_overpass_context(coords[0][0], coords[0][1])
        if first_overpass.get("rate_limited_or_down"):
            overpass_rows = [first_overpass] + [
                {
                    "infrastructure_status": "unavailable",
                    "land_cover_status": "unavailable",
                    "nearest_substation_km": None,
                    "nearest_power_line_km": None,
                    "nearest_road_km": None,
                    "land_cover_summary": "Unknown (OpenStreetMap Overpass unavailable; field verification required)",
                    "source_note": "Skipped remaining Overpass queries after upstream rate limit or timeout.",
                }
                for _ in coords[1:]
            ]
        else:
            overpass_futures = [pool.submit(fetch_overpass_context, lat, lon) for lat, lon in coords[1:]]
            overpass_rows = [first_overpass] + [f.result() for f in overpass_futures]

        pvgis_rows = [f.result() for f in pvgis_futures]
        nasa_rows = [f.result() for f in nasa_futures]

    candidates: list[CandidateLocation] = []
    any_om_ok = False
    any_nasa_ok = False
    any_pvgis_ok = False
    any_terrain_ok = False
    any_overpass_ok = False
    pvgis_period = "PVGIS v5.3 Multi-Year Satellite/ERA5 Climatology"

    for idx, zone in enumerate(zones):
        hist = hist_rows[idx]
        pv = pvgis_rows[idx]
        nasa = nasa_rows[idx]
        terr = terrain_rows[idx] if idx < len(terrain_rows) else {"elevation_m": None, "slope_percent": None}
        osm = overpass_rows[idx]

        if hist["status"] == "verified":
            any_om_ok = True
        if nasa["status"] == "verified":
            any_nasa_ok = True
        if pv["status"] == "verified":
            any_pvgis_ok = True
            pvgis_period = pv["period"]
        if terr.get("elevation_m") is not None or terr.get("slope_percent") is not None:
            any_terrain_ok = True
        if osm["infrastructure_status"] == "verified" or osm["land_cover_status"] == "verified":
            any_overpass_ok = True

        ghi_om = hist.get("ghi_kwh_m2_day")
        ghi_nasa = nasa.get("ghi_kwh_m2_day")
        val_diff_pct: Optional[float] = None
        if ghi_om is not None and ghi_nasa is not None and ghi_om > 0:
            val_diff_pct = round(((ghi_nasa - ghi_om) / ghi_om) * 100.0, 1)

        pvout = pv.get("pvout_kwh_kwp_year")
        est_annual_mwh: Optional[float] = None
        if pvout is not None:
            cap_mw = desired_capacity_mw if desired_capacity_mw is not None else 1.0
            est_annual_mwh = round(pvout * cap_mw, 1)

        avg_temp = hist.get("avg_temp_c") if hist.get("avg_temp_c") is not None else nasa.get("avg_temp_c")
        temp_source = hist["dataset"] if hist.get("avg_temp_c") is not None else nasa["dataset"]
        cloud_pct = hist.get("cloud_cover_pct") if hist.get("cloud_cover_pct") is not None else nasa.get("cloud_cover_pct")
        annual_rain = hist.get("annual_rainfall_mm") if hist.get("annual_rainfall_mm") is not None else nasa.get("annual_rainfall_mm")

        criteria = [
            score_solar_yield(pvout, ghi_om, "EU JRC PVGIS v5.3 PVcalc", hist["dataset"]),
            score_thermal_climate(avg_temp, temp_source),
            score_terrain_slope(terr.get("slope_percent")),
            score_infrastructure_proximity(
                osm.get("nearest_substation_km"),
                osm.get("nearest_power_line_km"),
                osm.get("nearest_road_km"),
            ),
        ]
        overall_score, completeness_pct, confidence = compute_composite_score(criteria)
        if confidence == "reliable":
            has_evidence_limitations = any(
                (
                    bool(boundary.get("is_fallback")),
                    hist.get("status") != "verified",
                    pv.get("status") != "verified",
                    osm.get("infrastructure_status") != "verified",
                    osm.get("land_cover_status") != "verified",
                )
            )
            if has_evidence_limitations:
                confidence = "limited_confidence"

        strengths, weaknesses, challenges, next_steps = build_candidate_narrative(
            pvout=pvout,
            ghi=ghi_om,
            avg_temp_c=avg_temp,
            slope_pct=terr.get("slope_percent"),
            annual_rain_mm=annual_rain,
            monsoon_share_pct=hist.get("monsoon_rainfall_share_pct"),
            nearest_sub_km=osm.get("nearest_substation_km"),
            nearest_line_km=osm.get("nearest_power_line_km"),
            nearest_road_km=osm.get("nearest_road_km"),
            land_cover_status=osm["land_cover_status"],
            confidence=confidence,
        )

        metric_availability = {
            "ghi_kwh_m2_day": "verified" if ghi_om is not None else "unavailable",
            "ghi_nasa_power_kwh_m2_day": "verified" if ghi_nasa is not None else "unavailable",
            "direct_radiation_kwh_m2_day": "verified" if nasa.get("dni_kwh_m2_day") is not None else "unavailable",
            "diffuse_radiation_kwh_m2_day": "verified" if nasa.get("diffuse_kwh_m2_day") is not None else "unavailable",
            "pvout_kwh_kwp_year": "verified" if pvout is not None else "unavailable",
            "sunshine_duration_hours_day": "verified" if hist.get("sunshine_hours_day") is not None else "unavailable",
            "average_temperature_c": "verified" if avg_temp is not None else "unavailable",
            "cloud_cover_percent": "verified" if cloud_pct is not None else "unavailable",
            "annual_rainfall_mm": "verified" if annual_rain is not None else "unavailable",
        }

        candidates.append(
            CandidateLocation(
                rank=None,
                candidate_id=zone["candidate_id"],
                name=zone["name"],
                sector_label=zone["sector_label"],
                is_indicative_screening_zone=True,
                latitude=zone["latitude"],
                longitude=zone["longitude"],
                overall_score=overall_score,
                data_completeness_percent=completeness_pct,
                ranking_confidence=confidence,
                solar_potential=SolarPotentialMetrics(
                    ghi_kwh_m2_day=ghi_om,
                    ghi_nasa_power_kwh_m2_day=ghi_nasa,
                    ghi_validation_diff_pct=val_diff_pct,
                    direct_radiation_kwh_m2_day=nasa.get("dni_kwh_m2_day"),
                    diffuse_radiation_kwh_m2_day=nasa.get("diffuse_kwh_m2_day"),
                    pvout_kwh_kwp_year=pvout,
                    estimated_annual_generation_mwh=est_annual_mwh,
                    sunshine_duration_hours_day=hist.get("sunshine_hours_day"),
                    average_temperature_c=avg_temp,
                    cloud_cover_percent=cloud_pct,
                    annual_rainfall_mm=annual_rain,
                    monsoon_rainfall_share_percent=hist.get("monsoon_rainfall_share_pct"),
                    seasonal_pattern_summary=hist.get("seasonal_summary") or "Seasonal pattern unavailable.",
                    historical_dataset=hist["dataset"],
                    historical_period=hist["period"],
                    historical_period_start=hist["period_start"],
                    historical_period_end=hist["period_end"],
                    historical_spatial_resolution=hist["spatial_resolution"],
                    metric_availability=metric_availability,
                ),
                pv_assumptions=PVAssumptions(
                    reference_capacity_kwp=PV_REFERENCE_CAPACITY_KWP,
                    target_capacity_mw=desired_capacity_mw if desired_capacity_mw is not None else 1.0,
                    panel_technology=PV_PANEL_TECHNOLOGY,
                    mounting_type=PV_MOUNTING_TYPE,
                    orientation_mode=PV_ORIENTATION_MODE,
                    optimal_tilt_deg=pv.get("optimal_tilt_deg"),
                    optimal_azimuth_deg=pv.get("optimal_azimuth_deg"),
                    system_losses_percent=PV_SYSTEM_LOSSES_PCT,
                    radiation_database=pv.get("radiation_db"),
                    meteo_database=pv.get("meteo_db"),
                    climatology_years=pv.get("climatology_years"),
                    pv_source="EU JRC PVGIS v5.3 (PVcalc)",
                    is_modelled_estimate=True,
                    estimate_note=(
                        "Modelled estimate based on PVGIS multi-year solar radiation and fixed-system "
                        "assumptions (crystSi, free-standing, 14% losses, optimal fixed tilt); not a guaranteed output."
                    ),
                ),
                terrain=TerrainMetrics(
                    elevation_m=terr.get("elevation_m"),
                    slope_percent=terr.get("slope_percent"),
                    terrain_source="Open-Meteo Elevation API (Copernicus 90m DEM)"
                    if any_terrain_ok
                    else None,
                ),
                infrastructure=InfrastructureMetrics(
                    nearest_substation_km=osm.get("nearest_substation_km"),
                    nearest_power_line_km=osm.get("nearest_power_line_km"),
                    nearest_road_km=osm.get("nearest_road_km"),
                    land_cover_summary=osm["land_cover_summary"],
                    land_cover_status=osm["land_cover_status"],
                    infrastructure_status=osm["infrastructure_status"],
                    source_note=osm["source_note"],
                ),
                criteria_breakdown=criteria,
                strengths=strengths,
                weaknesses=weaknesses,
                construction_challenges=challenges,
                recommended_next_steps=next_steps,
            )
        )

    candidates.sort(
        key=lambda c: (
            c.overall_score is not None,
            c.overall_score if c.overall_score is not None else -1.0,
            c.data_completeness_percent,
        ),
        reverse=True,
    )
    rank_counter = 1
    for cand in candidates:
        if cand.overall_score is not None:
            cand.rank = rank_counter
            rank_counter += 1
        else:
            cand.rank = None

    mean_completeness = (
        round(sum(c.data_completeness_percent for c in candidates) / len(candidates), 1)
        if candidates
        else 0.0
    )
    if not candidates or any(c.ranking_confidence == "insufficient_evidence" for c in candidates):
        overall_reliability = "insufficient_evidence"
    elif (
        bool(boundary.get("is_fallback"))
        or not any_om_ok
        or not any_pvgis_ok
        or not any_overpass_ok
        or any(c.ranking_confidence == "limited_confidence" for c in candidates)
    ):
        overall_reliability = "limited_confidence"
    else:
        overall_reliability = "reliable"

    warnings: list[str] = []
    if boundary.get("is_fallback"):
        warnings.append(
            "NWIC/GSI district boundary dataset was unavailable locally or unconfigured; used OpenStreetMap Nominatim boundary fallback."
        )
    if not geojson:
        warnings.append(
            "Detailed polygon geometry was unavailable; candidate zones were sampled within the resolved district bounding box."
        )
    if not any_pvgis_ok:
        warnings.append("PVGIS PVcalc output was unavailable; modelled PV yield (PVOUT) could not be computed.")
    if not any_om_ok:
        warnings.append("20-year ERA5 historical climate archive was unavailable; long-term GHI/rainfall metrics are missing.")
    if not any_nasa_ok:
        warnings.append("NASA POWER secondary solar validation was unavailable.")
    if not any_overpass_ok:
        warnings.append("OSM Overpass infrastructure/land-cover data unavailable or unmapped; excluded from scoring.")
    if overall_reliability == "limited_confidence":
        warnings.append(
            "District suitability ranking is provisional (limited_confidence) because critical infrastructure, land-cover, official boundary, or primary climate evidence is missing; indicative zone scores do not confirm construction suitability."
        )
    if overall_reliability == "insufficient_evidence":
        warnings.append(
            "Available evidence is insufficient to produce reliable suitability scores; overall_score and rank are null."
        )

    data_sources = [
        DataSourceRecord(
            name=boundary["source"],
            role="Primary district boundary & interior polygon screening extent",
            status="verified",
            period_or_version="Administrative boundaries",
            spatial_resolution="District polygon / bounding box",
            attribution=boundary.get("attribution"),
        ),
        DataSourceRecord(
            name=ERA5_DATASET_NAME,
            role="Primary 20-year historical climate & GHI reanalysis",
            status="verified" if any_om_ok else "unavailable",
            period_or_version=ERA5_PERIOD_LABEL,
            spatial_resolution=ERA5_SPATIAL_RESOLUTION,
            attribution="ECMWF ERA5 via Open-Meteo (CC BY 4.0)",
        ),
        DataSourceRecord(
            name="EU JRC PVGIS v5.3 (PVcalc)",
            role="Primary modelled photovoltaic electricity output (PVOUT)",
            status="verified" if any_pvgis_ok else "unavailable",
            period_or_version=pvgis_period,
            spatial_resolution="~0.05 deg (SARAH-3) / ~0.25 deg (ERA5 fallback)",
            attribution="European Commission Joint Research Centre (PVGIS)",
        ),
        DataSourceRecord(
            name="NASA POWER Climatology API",
            role="Secondary solar GHI validation & DNI/diffuse breakdown",
            status="verified" if any_nasa_ok else "unavailable",
            period_or_version="Multi-decade climatology (20+ years)",
            spatial_resolution="0.5 deg x 0.625 deg (~55 km grid)",
            attribution="NASA Langley Research Center POWER Project",
        ),
        DataSourceRecord(
            name="Open-Meteo Elevation API (Copernicus 90m DEM)",
            role="Candidate elevation & local terrain slope estimation",
            status="verified" if any_terrain_ok else "unavailable",
            period_or_version="Copernicus DEM GLO-90",
            spatial_resolution="90 m",
            attribution="Copernicus DEM via Open-Meteo",
        ),
        DataSourceRecord(
            name="OpenStreetMap Overpass API",
            role="Optional mapped substation, power-line, road & land-cover check",
            status="verified" if any_overpass_ok else "unavailable",
            period_or_version="Live OSM vector query",
            spatial_resolution="Vector features within candidate radius",
            attribution="© OpenStreetMap contributors (ODbL)",
        ),
    ]

    return SuitabilityAnalyzeResponse(
        state=norm_state,
        district=norm_district,
        desired_capacity_mw=desired_capacity_mw,
        district_center=center,
        district_bbox=bbox,
        boundary_geojson=geojson,
        boundary_source=boundary["source"],
        boundary_is_fallback=bool(boundary.get("is_fallback")),
        ranking_reliability=overall_reliability,
        overall_data_completeness_percent=mean_completeness,
        preliminary_screening_disclaimer=PRELIMINARY_SCREENING_DISCLAIMER,
        candidates=candidates,
        scoring_methodology=get_scoring_methodology(),
        data_sources_used=data_sources,
        warnings=warnings,
    )
