"""Mocked unit and API tests for Solar Site Suitability & Location Recommendations.

Covers:
- Basic Auth protection (401 unauthenticated / bad credentials, 200 valid credentials)
- Supported India states & districts catalog (including Telangana)
- NWIC/GSI primary district boundary resolution (local GeoJSON & REST URL)
  and OpenStreetMap Nominatim fallback with boundary_is_fallback metadata
- Batched multi-location 20-year ERA5 archive query, order validation & 429 retry/backoff
- Reproducible PVGIS v5.3 PVcalc assumptions and NASA POWER validation
- Ranking confidence levels ('reliable', 'limited_confidence', 'insufficient_evidence'),
  nullable overall_score/rank, and preliminary district-level screening disclaimer
- Upstream provider failures (404, 429->503, timeout->504, 502) and graceful degradation
"""

import json
from unittest.mock import MagicMock, patch

import pytest
import requests as requests_lib
from fastapi.testclient import TestClient

from api import main as main_module
from suitability import service as suitability_service


MAHABUBNAGAR_POLYGON = {
    "type": "Polygon",
    "coordinates": [
        [
            [77.80, 16.55],
            [78.20, 16.55],
            [78.20, 16.95],
            [77.80, 16.95],
            [77.80, 16.55],
        ]
    ],
}


@pytest.fixture(autouse=True)
def _reset_suitability_state(monkeypatch, tmp_path):
    """Ensure clean cache and isolated boundary config for every test."""
    suitability_service.clear_suitability_cache()
    monkeypatch.setattr(
        suitability_service,
        "NWIC_GSI_LOCAL_PATH",
        tmp_path / "missing_nwic_gsi.geojson",
    )
    monkeypatch.setattr(suitability_service, "NWIC_GSI_DISTRICT_URL", "")
    monkeypatch.setattr(suitability_service, "NOMINATIM_MIN_INTERVAL_SECONDS", 0.0)
    yield
    suitability_service.clear_suitability_cache()


@pytest.fixture
def client():
    with TestClient(main_module.app) as test_client:
        yield test_client


def _mock_response(status_code: int, payload=None, headers=None) -> MagicMock:
    resp = MagicMock()
    resp.status_code = status_code
    resp.json.return_value = payload
    resp.headers = headers or {}
    return resp


def _sample_nominatim_payload():
    return [
        {
            "lat": "16.7488",
            "lon": "78.0035",
            "boundingbox": ["16.55", "16.95", "77.80", "78.20"],
            "geojson": MAHABUBNAGAR_POLYGON,
        }
    ]


def _sample_era5_payload(
    *,
    latitude: float | None = None,
    longitude: float | None = None,
    location_id: int | None = None,
    rad_values: list[float] | None = None,
):
    payload = {
        "daily_units": {"shortwave_radiation_sum": "MJ/m²"},
        "daily": {
            "time": [
                "2020-01-15",
                "2020-04-15",
                "2020-07-15",
                "2020-12-15",
            ],
            "shortwave_radiation_sum": rad_values or [18.0, 23.4, 15.12, 17.64],  # avg ~ 5.15 kWh/m2/day
            "sunshine_duration": [30600, 34200, 21600, 29520],  # 8.5, 9.5, 6.0, 8.2 hr
            "temperature_2m_mean": [24.0, 32.0, 26.0, 23.0],  # avg 26.25 C
            "cloud_cover_mean": [20.0, 18.0, 72.0, 25.0],
            "precipitation_sum": [0.1, 0.4, 6.5, 0.2],
        },
    }
    if latitude is not None:
        payload["latitude"] = latitude
    if longitude is not None:
        payload["longitude"] = longitude
    if location_id is not None:
        payload["location_id"] = location_id
    return payload


def _build_batch_era5_response(params: dict):
    """Build a multi-location Open-Meteo ERA5 response preserving requested coordinate order."""
    raw_lats = str(params.get("latitude", "")).split(",")
    raw_lons = str(params.get("longitude", "")).split(",")
    items = []
    for idx, (lat_s, lon_s) in enumerate(zip(raw_lats, raw_lons)):
        lat_v = float(lat_s)
        lon_v = float(lon_s)
        # Simulate minor 0.25-deg ERA5 grid snapping (+0.02 deg) while keeping order intact
        items.append(
            _sample_era5_payload(
                latitude=round(lat_v + 0.02, 4),
                longitude=round(lon_v - 0.02, 4),
                location_id=idx,
            )
        )
    return items[0] if len(items) == 1 else items


def _sample_nasa_power_payload():
    return {
        "header": {"fill_value": -999.0},
        "parameters": {
            "ALLSKY_SFC_SW_DWN": {"units": "kW-hr/m^2/day"},
            "ALLSKY_SFC_SW_DIFF": {"units": "kW-hr/m^2/day"},
            "ALLSKY_SFC_SW_DNI": {"units": "kW-hr/m^2/day"},
            "T2M": {"units": "C"},
            "CLOUD_AMT": {"units": "%"},
            "PRECTOTCORR": {"units": "mm/day"},
        },
        "properties": {
            "parameter": {
                "ALLSKY_SFC_SW_DWN": {"ANN": 5.38},
                "ALLSKY_SFC_SW_DIFF": {"ANN": 1.82},
                "ALLSKY_SFC_SW_DNI": {"ANN": 5.10},
                "T2M": {"ANN": 26.6},
                "CLOUD_AMT": {"ANN": 34.0},
                "PRECTOTCORR": {"ANN": 2.1},
            }
        },
    }


def _sample_pvgis_payload(e_y: float = 1715.4):
    return {
        "inputs": {
            "mounting_system": {
                "fixed": {
                    "slope": {"value": 16.0},
                    "azimuth": {"value": 0.0},
                }
            },
            "meteo_data": {
                "radiation_db": "PVGIS-SARAH3",
                "meteo_db": "ERA5",
                "year_min": 2005,
                "year_max": 2023,
            },
        },
        "outputs": {
            "totals": {
                "fixed": {
                    "E_y": e_y,
                }
            }
        },
    }


def _sample_elevation_payload(num_candidates: int = 5):
    elevations = []
    for idx in range(num_candidates):
        base = 480.0 + idx * 5.0
        slope_step = 3.0 + idx * 1.5
        elevations.extend([base, base + slope_step, base - slope_step, base + 2.0, base - 2.0])
    return {"elevation": elevations}


def _sample_overpass_payload():
    return {
        "elements": [
            {
                "type": "node",
                "lat": 16.76,
                "lon": 78.01,
                "tags": {"power": "substation"},
            },
            {
                "type": "way",
                "center": {"lat": 16.75, "lon": 78.02},
                "tags": {"power": "line"},
            },
            {
                "type": "way",
                "center": {"lat": 16.755, "lon": 78.005},
                "tags": {"highway": "secondary"},
            },
            {
                "type": "way",
                "center": {"lat": 16.748, "lon": 78.003},
                "tags": {"landuse": "farmland"},
            },
        ]
    }


def _assert_preliminary_disclaimer(disclaimer: str) -> None:
    lower = disclaimer.lower()
    assert "preliminary district-level screening only" in lower
    assert "rather than surveyed land parcels" in lower
    assert "do not confirm land availability, land ownership" in lower
    assert "environmental clearance" in lower
    assert "grid substation bay capacity" in lower
    assert "physical surveys" in lower
    assert "legal due diligence are required" in lower


# ---------------------------------------------------------------------------
# Auth, Regions & Input Validation
# ---------------------------------------------------------------------------


def test_suitability_endpoints_require_authentication(client):
    r_regions = client.get("/site-suitability/regions")
    assert r_regions.status_code == 401

    r_analyze = client.post(
        "/site-suitability/analyze",
        json={"state": "Telangana", "district": "Hyderabad"},
    )
    assert r_analyze.status_code == 401

    r_bad_auth = client.get("/site-suitability/regions", auth=("wrong", "creds"))
    assert r_bad_auth.status_code == 401


def test_regions_catalog_includes_telangana_districts(client, auth_credentials):
    resp = client.get("/site-suitability/regions", auth=auth_credentials)
    assert resp.status_code == 200
    body = resp.json()
    assert body["country"] == "India"
    assert "Telangana" in body["states"]
    assert "Hyderabad" in body["districts_by_state"]["Telangana"]
    assert "Mahabubnagar" in body["districts_by_state"]["Telangana"]


def test_analyze_rejects_invalid_payloads(client, auth_credentials):
    resp_short = client.post(
        "/site-suitability/analyze",
        json={"state": " ", "district": "A"},
        auth=auth_credentials,
    )
    assert resp_short.status_code == 422

    resp_bad_cap = client.post(
        "/site-suitability/analyze",
        json={"state": "Telangana", "district": "Hyderabad", "desired_capacity_mw": -5},
        auth=auth_credentials,
    )
    assert resp_bad_cap.status_code == 422


# ---------------------------------------------------------------------------
# Boundary Resolution: NWIC/GSI Preferred vs Nominatim Fallback
# ---------------------------------------------------------------------------


def test_boundary_prefers_local_nwic_gsi_dataset_over_nominatim(monkeypatch, tmp_path):
    nwic_file = tmp_path / "nwic_gsi.geojson"
    nwic_file.write_text(
        json.dumps(
            {
                "type": "FeatureCollection",
                "features": [
                    {
                        "type": "Feature",
                        "properties": {"stname": "Telangana", "dtname": "Mahabubnagar"},
                        "geometry": MAHABUBNAGAR_POLYGON,
                    }
                ],
            }
        ),
        encoding="utf-8",
    )
    monkeypatch.setattr(suitability_service, "NWIC_GSI_LOCAL_PATH", nwic_file)

    with patch("suitability.service.requests.get") as mock_get:
        boundary = suitability_service.fetch_district_boundary("Telangana", "Mahabubnagar")

    mock_get.assert_not_called()
    assert boundary["is_fallback"] is False
    assert "NWIC / GSI" in boundary["source"]
    assert boundary["bbox"] == [16.55, 16.95, 77.8, 78.2]


def test_boundary_supports_configured_nwic_gsi_rest_endpoint(monkeypatch):
    monkeypatch.setattr(
        suitability_service,
        "NWIC_GSI_DISTRICT_URL",
        "https://example.invalid/nwic/FeatureServer/0/query",
    )

    nwic_geojson_resp = _mock_response(
        200,
        {
            "type": "FeatureCollection",
            "features": [
                {
                    "type": "Feature",
                    "properties": {"STNAME": "Telangana", "DTNAME": "Hyderabad"},
                    "geometry": {
                        "type": "Polygon",
                        "coordinates": [
                            [
                                [78.38, 17.30],
                                [78.58, 17.30],
                                [78.58, 17.48],
                                [78.38, 17.48],
                                [78.38, 17.30],
                            ]
                        ],
                    },
                }
            ],
        },
    )

    with patch("suitability.service.requests.get", return_value=nwic_geojson_resp) as mock_get:
        boundary = suitability_service.fetch_district_boundary("Telangana", "Hyderabad")

    assert mock_get.call_count == 1
    assert suitability_service.NWIC_GSI_DISTRICT_URL in mock_get.call_args.args[0]
    assert boundary["is_fallback"] is False
    assert "India-WRIS" in boundary["source"]


# ---------------------------------------------------------------------------
# Full Mocked Screening Integration, Batch ERA5 & Confidence Labels
# ---------------------------------------------------------------------------


def test_analyze_district_full_mocked_pipeline_and_metadata(client, auth_credentials):
    era5_calls = []

    def fake_get(url, params=None, headers=None, timeout=None):
        if "nominatim" in url:
            return _mock_response(200, _sample_nominatim_payload())
        if "archive-api.open-meteo.com" in url:
            era5_calls.append(params)
            return _mock_response(200, _build_batch_era5_response(params or {}))
        if "power.larc.nasa.gov" in url:
            return _mock_response(200, _sample_nasa_power_payload())
        if "re.jrc.ec.europa.eu" in url:
            lat = float((params or {}).get("lat", 16.75))
            e_y = 1740.0 - (lat - 16.65) * 150.0
            return _mock_response(200, _sample_pvgis_payload(e_y=e_y))
        if "api.open-meteo.com/v1/elevation" in url:
            return _mock_response(200, _sample_elevation_payload(5))
        raise AssertionError(f"Unexpected GET URL: {url}")

    def fake_post(url, data=None, headers=None, timeout=None):
        if "overpass-api.de" in url:
            assert "out center qt 80;" in (data or {}).get("data", "")
            return _mock_response(200, _sample_overpass_payload())
        raise AssertionError(f"Unexpected POST URL: {url}")

    with (
        patch("suitability.service.requests.get", side_effect=fake_get),
        patch("suitability.service.requests.post", side_effect=fake_post),
    ):
        resp = client.post(
            "/site-suitability/analyze",
            json={
                "state": "Telangana",
                "district": "Mahabubnagar",
                "desired_capacity_mw": 25.0,
            },
            auth=auth_credentials,
        )

    assert resp.status_code == 200
    body = resp.json()

    assert body["state"] == "Telangana"
    assert body["district"] == "Mahabubnagar"
    assert body["desired_capacity_mw"] == 25.0
    assert body["boundary_is_fallback"] is True
    assert any("Nominatim boundary fallback" in w for w in body["warnings"])
    # Because Nominatim fallback is active, confidence is limited rather than full 'reliable'
    assert body["ranking_reliability"] == "limited_confidence"
    assert body["overall_data_completeness_percent"] == 100.0
    _assert_preliminary_disclaimer(body["preliminary_screening_disclaimer"])

    # FIX 3: Single batched multi-location ERA5 request for all candidates
    assert len(era5_calls) == 1
    batch_params = era5_calls[0]
    assert "," in str(batch_params["latitude"])
    assert "," in str(batch_params["longitude"])
    assert batch_params["models"] == "era5"
    assert batch_params["start_date"] == "2005-01-01"
    assert batch_params["end_date"] == "2024-12-31"

    meth = body["scoring_methodology"]
    assert meth["provisional"] is True
    assert round(sum(c["provisional_weight"] for c in meth["criteria"]), 6) == 1.0
    assert "double-counting" in meth["correlated_solar_handling"].lower()

    candidates = body["candidates"]
    assert len(candidates) >= 3
    assert [c["rank"] for c in candidates] == list(range(1, len(candidates) + 1))
    scores = [c["overall_score"] for c in candidates]
    assert all(s is not None for s in scores)
    assert scores == sorted(scores, reverse=True)

    top = candidates[0]
    assert top["ranking_confidence"] == "limited_confidence"
    assert top["data_completeness_percent"] == 100.0
    assert suitability_service.point_in_geojson(
        top["latitude"], top["longitude"], MAHABUBNAGAR_POLYGON
    )

    solar = top["solar_potential"]
    assert solar["historical_dataset"] == suitability_service.ERA5_DATASET_NAME
    assert solar["historical_period_start"] == "2005-01-01"
    assert solar["historical_period_end"] == "2024-12-31"
    assert "0.25 deg" in solar["historical_spatial_resolution"]
    assert solar["ghi_kwh_m2_day"] == 5.15
    assert solar["ghi_nasa_power_kwh_m2_day"] == 5.38
    assert solar["ghi_validation_diff_pct"] is not None
    assert solar["pvout_kwh_kwp_year"] is not None
    assert solar["estimated_annual_generation_mwh"] == pytest.approx(
        round(solar["pvout_kwh_kwp_year"] * 25.0, 1), abs=0.2
    )

    pva = top["pv_assumptions"]
    assert pva["reference_capacity_kwp"] == 1.0
    assert pva["target_capacity_mw"] == 25.0
    assert pva["panel_technology"] == "crystSi"
    assert pva["mounting_type"] == "free-standing"
    assert pva["system_losses_percent"] == 14.0
    assert pva["radiation_database"] == "PVGIS-SARAH3"
    assert pva["meteo_database"] == "ERA5"
    assert pva["climatology_years"] == "2005-2023"
    assert pva["is_modelled_estimate"] is True
    assert "not a guaranteed output" in pva["estimate_note"].lower()


def test_full_nwic_gsi_and_all_verified_datasets_report_reliable(
    client, auth_credentials, monkeypatch, tmp_path
):
    nwic_file = tmp_path / "nwic_gsi.geojson"
    nwic_file.write_text(
        json.dumps(
            {
                "type": "FeatureCollection",
                "features": [
                    {
                        "type": "Feature",
                        "properties": {"stname": "Telangana", "dtname": "Mahabubnagar"},
                        "geometry": MAHABUBNAGAR_POLYGON,
                    }
                ],
            }
        ),
        encoding="utf-8",
    )
    monkeypatch.setattr(suitability_service, "NWIC_GSI_LOCAL_PATH", nwic_file)

    def fake_get(url, params=None, headers=None, timeout=None):
        if "archive-api.open-meteo.com" in url:
            return _mock_response(200, _build_batch_era5_response(params or {}))
        if "power.larc.nasa.gov" in url:
            return _mock_response(200, _sample_nasa_power_payload())
        if "re.jrc.ec.europa.eu" in url:
            return _mock_response(200, _sample_pvgis_payload(1720.0))
        if "api.open-meteo.com/v1/elevation" in url:
            return _mock_response(200, _sample_elevation_payload(5))
        raise AssertionError(f"Unexpected GET URL: {url}")

    with (
        patch("suitability.service.requests.get", side_effect=fake_get),
        patch("suitability.service.requests.post", return_value=_mock_response(200, _sample_overpass_payload())),
    ):
        resp = client.post(
            "/site-suitability/analyze",
            json={"state": "Telangana", "district": "Mahabubnagar"},
            auth=auth_credentials,
        )

    assert resp.status_code == 200
    body = resp.json()
    assert body["boundary_is_fallback"] is False
    assert body["ranking_reliability"] == "reliable"
    assert all(c["ranking_confidence"] == "reliable" for c in body["candidates"])


def test_era5_batch_validates_coordinate_order_and_associates_locations():
    pts = [(16.65, 77.90), (16.75, 78.00), (16.85, 78.10)]
    batch_payload = [
        _sample_era5_payload(latitude=16.66, longitude=77.91, location_id=0, rad_values=[18.0, 18.0, 18.0, 18.0]),
        _sample_era5_payload(latitude=16.76, longitude=78.01, location_id=1, rad_values=[21.6, 21.6, 21.6, 21.6]),
        _sample_era5_payload(latitude=16.86, longitude=78.11, location_id=2, rad_values=[25.2, 25.2, 25.2, 25.2]),
    ]

    with patch(
        "suitability.service.requests.get",
        return_value=_mock_response(200, batch_payload),
    ) as mock_get:
        out = suitability_service.fetch_batch_open_meteo_era5_historical(pts)

    assert mock_get.call_count == 1
    assert [row["ghi_kwh_m2_day"] for row in out] == [5.0, 6.0, 7.0]


def test_era5_batch_rejects_mismatched_coordinate_order_without_fabricating():
    pts = [(16.65, 77.90), (16.85, 78.10)]
    # Deliberately swap/offset coordinates outside grid tolerance and flip location_id
    bad_payload = [
        _sample_era5_payload(latitude=19.00, longitude=81.00, location_id=1, rad_values=[18.0]),
        _sample_era5_payload(latitude=16.65, longitude=77.90, location_id=0, rad_values=[21.6]),
    ]

    with patch(
        "suitability.service.requests.get",
        return_value=_mock_response(200, bad_payload),
    ):
        out = suitability_service.fetch_batch_open_meteo_era5_historical(pts)

    assert all(row["status"] == "unavailable" for row in out)
    assert all(row["ghi_kwh_m2_day"] is None for row in out)


def test_era5_batch_retries_on_http_429_and_recovers(monkeypatch):
    monkeypatch.setattr(suitability_service.time, "sleep", lambda _s: None)
    pts = [(16.65, 77.90), (16.85, 78.10)]
    responses = [
        _mock_response(429, {}, headers={"Retry-After": "1"}),
        _mock_response(
            200,
            [
                _sample_era5_payload(latitude=16.65, longitude=77.90, location_id=0),
                _sample_era5_payload(latitude=16.85, longitude=78.10, location_id=1),
            ],
        ),
    ]

    with patch("suitability.service.requests.get", side_effect=responses) as mock_get:
        out = suitability_service.fetch_batch_open_meteo_era5_historical(pts)

    assert mock_get.call_count == 2
    assert all(row["status"] == "verified" for row in out)
    assert all(row["ghi_kwh_m2_day"] == 5.15 for row in out)


def test_era5_retries_without_cloud_cover_on_http_400():
    calls = []

    def fake_get(url, params=None, timeout=None):
        calls.append(params["daily"])
        if len(calls) == 1:
            return _mock_response(400, {"error": True, "reason": "invalid variable cloud_cover_mean"})
        return _mock_response(200, _sample_era5_payload())

    with patch("suitability.service.requests.get", side_effect=fake_get):
        result = suitability_service.fetch_open_meteo_era5_historical(17.38, 78.48)

    assert len(calls) == 2
    assert "cloud_cover_mean" in calls[0]
    assert "cloud_cover_mean" not in calls[1]
    assert result["status"] == "verified"
    assert result["ghi_kwh_m2_day"] == 5.15


# ---------------------------------------------------------------------------
# Provider Errors & Nullable Composite Score Under Insufficient Evidence
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("exc_or_resp", "expected_status", "detail_fragment"),
    [
        (requests_lib.exceptions.Timeout("read timed out"), 504, "timed out"),
        (requests_lib.exceptions.SSLError("certificate verify failed"), 502, "ssl/tls"),
        (requests_lib.exceptions.ProxyError("cannot connect to proxy"), 502, "proxy"),
        (
            requests_lib.exceptions.ConnectionError(
                "HTTPSConnectionPool: NameResolutionError: getaddrinfo failed"
            ),
            502,
            "resolve hostname",
        ),
        (
            requests_lib.exceptions.ConnectionError("Connection aborted: RemoteDisconnected"),
            502,
            "network connection",
        ),
        (_mock_response(429, {}), 503, "rate limit"),
        (_mock_response(403, {}), 502, "403"),
        (_mock_response(503, {}), 502, "503"),
        (_mock_response(200, []), 404, "could not find geographic boundaries"),
    ],
)
def test_boundary_provider_errors_map_to_expected_http_codes(
    client, auth_credentials, exc_or_resp, expected_status, detail_fragment
):
    call_count = 0

    def fake_get(url, params=None, headers=None, timeout=None):
        nonlocal call_count
        call_count += 1
        assert "User-Agent" in (headers or {})
        if isinstance(exc_or_resp, Exception):
            raise exc_or_resp
        return exc_or_resp

    with patch("suitability.service.requests.get", side_effect=fake_get):
        resp = client.post(
            "/site-suitability/analyze",
            json={"state": "Telangana", "district": "Hyderabad"},
            auth=auth_credentials,
        )

    assert resp.status_code == expected_status
    assert detail_fragment in resp.json()["detail"].lower()
    # Rate-limited (429) and 403/5xx/network errors must stop immediately without retry loops
    if expected_status != 404:
        assert call_count == 1


def test_nominatim_rejects_mismatched_state_or_district_without_silent_substitution():
    wrong_location_payload = [
        {
            "lat": "17.00",
            "lon": "79.00",
            "display_name": "Some Place, Karnataka, India",
            "address": {"state": "Karnataka", "state_district": "Bidar"},
            "boundingbox": ["16.9", "17.1", "78.9", "79.1"],
            "geojson": {
                "type": "Polygon",
                "coordinates": [[[78.9, 16.9], [79.1, 16.9], [79.1, 17.1], [78.9, 17.1], [78.9, 16.9]]],
            },
        }
    ]

    with patch(
        "suitability.service.requests.get",
        return_value=_mock_response(200, wrong_location_payload),
    ):
        with pytest.raises(suitability_service.SuitabilityProviderError) as exc_info:
            suitability_service.fetch_district_boundary("Telangana", "Hyderabad")

    assert exc_info.value.status_code == 404


def test_boundary_resolution_and_candidate_generation_for_hyderabad_and_mahabubnagar():
    hyderabad_poly = {
        "type": "Polygon",
        "coordinates": [
            [[78.38, 17.30], [78.58, 17.30], [78.58, 17.48], [78.38, 17.48], [78.38, 17.30]]
        ],
    }

    def fake_get(url, params=None, headers=None, timeout=None):
        query_text = f"{params.get('county', '')} {params.get('q', '')}".lower()
        if "hyderabad" in query_text:
            return _mock_response(
                200,
                [
                    {
                        "lat": "17.3850",
                        "lon": "78.4867",
                        "display_name": "Hyderabad, Telangana, India",
                        "address": {"state": "Telangana", "state_district": "Hyderabad"},
                        "boundingbox": ["17.30", "17.48", "78.38", "78.58"],
                        "geojson": hyderabad_poly,
                    }
                ],
            )
        return _mock_response(
            200,
            [
                {
                    "lat": "16.7488",
                    "lon": "78.0035",
                    "display_name": "Mahabubnagar, Telangana, India",
                    "address": {"state": "Telangana", "state_district": "Mahabubnagar"},
                    "boundingbox": ["16.55", "16.95", "77.80", "78.20"],
                    "geojson": MAHABUBNAGAR_POLYGON,
                }
            ],
        )

    with patch("suitability.service.requests.get", side_effect=fake_get):
        hyd = suitability_service.fetch_district_boundary("Telangana", "Hyderabad")
        mbnr = suitability_service.fetch_district_boundary("Telangana", "Mahabubnagar")

    for dist_name, boundary in (("Hyderabad", hyd), ("Mahabubnagar", mbnr)):
        assert boundary["geojson"] is not None
        assert boundary["geojson"]["type"] in ("Polygon", "MultiPolygon")
        zones = suitability_service.generate_candidate_zones(
            district=dist_name,
            center=boundary["center"],
            bbox=boundary["bbox"],
            geojson=boundary["geojson"],
        )
        assert len(zones) >= 3
        for z in zones:
            assert suitability_service.point_in_geojson(
                z["latitude"], z["longitude"], boundary["geojson"]
            )


@pytest.mark.parametrize(
    "nominatim_label",
    [
        "Medchal–Malkajgiri",
        "Medchal-Malkajgiri district",
        "Medchal Malkajgiri district",
    ],
)
def test_medchal_malkajgiri_resolves_across_legitimate_name_variants(nominatim_label):
    medchal_poly = {
        "type": "Polygon",
        "coordinates": [
            [[78.42, 17.44], [78.72, 17.44], [78.72, 17.66], [78.42, 17.66], [78.42, 17.44]]
        ],
    }

    def fake_get(url, params=None, headers=None, timeout=None):
        if params and "hyphen" not in params and params.get("county") == "Medchal Malkajgiri":
            # Simulate structured county query returning empty so hyphenated/text query runs
            return _mock_response(200, [])
        return _mock_response(
            200,
            [
                {
                    "lat": "17.55",
                    "lon": "78.57",
                    "class": "boundary",
                    "addresstype": "county",
                    "display_name": f"{nominatim_label}, Telangana, India",
                    "address": {"state": "Telangana", "state_district": nominatim_label},
                    "boundingbox": ["17.44", "17.66", "78.42", "78.72"],
                    "geojson": medchal_poly,
                }
            ],
        )

    with patch("suitability.service.requests.get", side_effect=fake_get):
        boundary = suitability_service.fetch_district_boundary("Telangana", "Medchal Malkajgiri")

    assert boundary["geojson"] == medchal_poly
    assert boundary["bbox"] == [17.44, 17.66, 78.42, 78.72]
    zones = suitability_service.generate_candidate_zones(
        district="Medchal Malkajgiri",
        center=boundary["center"],
        bbox=boundary["bbox"],
        geojson=boundary["geojson"],
    )
    assert len(zones) >= 3
    assert all(
        suitability_service.point_in_geojson(z["latitude"], z["longitude"], medchal_poly)
        for z in zones
    )


def test_medchal_malkajgiri_matches_hyphenated_nwic_gsi_feature(monkeypatch, tmp_path):
    medchal_poly = {
        "type": "Polygon",
        "coordinates": [
            [[78.42, 17.44], [78.72, 17.44], [78.72, 17.66], [78.42, 17.66], [78.42, 17.44]]
        ],
    }
    nwic_file = tmp_path / "nwic_gsi.geojson"
    nwic_file.write_text(
        json.dumps(
            {
                "type": "FeatureCollection",
                "features": [
                    {
                        "type": "Feature",
                        "properties": {"STNAME": "Telangana", "DTNAME": "Medchal–Malkajgiri"},
                        "geometry": medchal_poly,
                    }
                ],
            }
        ),
        encoding="utf-8",
    )
    monkeypatch.setattr(suitability_service, "NWIC_GSI_LOCAL_PATH", nwic_file)

    with patch("suitability.service.requests.get") as mock_get:
        boundary = suitability_service.fetch_district_boundary("Telangana", "Medchal Malkajgiri")

    mock_get.assert_not_called()
    assert boundary["is_fallback"] is False
    assert boundary["geojson"] == medchal_poly


def test_never_substitutes_neighboring_district_or_sublocality_for_medchal():
    neighboring_items = [
        {
            "lat": "17.3850",
            "lon": "78.4867",
            "display_name": "Hyderabad, Telangana, India",
            "address": {"state": "Telangana", "state_district": "Hyderabad"},
            "boundingbox": ["17.30", "17.48", "78.38", "78.58"],
            "geojson": MAHABUBNAGAR_POLYGON,
        },
        {
            "lat": "17.4500",
            "lon": "78.5300",
            "display_name": "Malkajgiri, Hyderabad, Telangana, India",
            "address": {"state": "Telangana", "suburb": "Malkajgiri", "city": "Hyderabad"},
            "boundingbox": ["17.42", "17.48", "78.50", "78.56"],
            "geojson": MAHABUBNAGAR_POLYGON,
        },
    ]

    with patch(
        "suitability.service.requests.get",
        return_value=_mock_response(200, neighboring_items),
    ):
        with pytest.raises(suitability_service.SuitabilityProviderError) as exc_info:
            suitability_service.fetch_district_boundary("Telangana", "Medchal Malkajgiri")

    assert exc_info.value.status_code == 404


def test_prefers_later_query_with_polygon_over_earlier_point_only_match():
    medchal_poly = {
        "type": "Polygon",
        "coordinates": [
            [[78.42, 17.44], [78.72, 17.44], [78.72, 17.66], [78.42, 17.66], [78.42, 17.44]]
        ],
    }
    responses = [
        _mock_response(
            200,
            [
                {
                    "lat": "17.55",
                    "lon": "78.57",
                    "display_name": "Medchal Malkajgiri, Telangana, India",
                    "address": {"state": "Telangana", "county": "Medchal–Malkajgiri"},
                    "boundingbox": ["17.44", "17.66", "78.42", "78.72"],
                }
            ],
        ),
        _mock_response(
            200,
            [
                {
                    "lat": "17.55",
                    "lon": "78.57",
                    "class": "boundary",
                    "display_name": "Medchal–Malkajgiri district, Telangana, India",
                    "address": {"state": "Telangana", "state_district": "Medchal–Malkajgiri"},
                    "boundingbox": ["17.44", "17.66", "78.42", "78.72"],
                    "geojson": medchal_poly,
                }
            ],
        ),
    ]

    with patch("suitability.service.requests.get", side_effect=responses) as mock_get:
        boundary = suitability_service.fetch_district_boundary("Telangana", "Medchal Malkajgiri")

    assert mock_get.call_count == 2
    assert boundary["geojson"] == medchal_poly


def test_overpass_429_degrades_gracefully_with_limited_confidence_label(client, auth_credentials):
    def fake_get(url, params=None, headers=None, timeout=None):
        if "nominatim" in url:
            return _mock_response(200, _sample_nominatim_payload())
        if "archive-api.open-meteo.com" in url:
            return _mock_response(200, _build_batch_era5_response(params or {}))
        if "power.larc.nasa.gov" in url:
            return _mock_response(200, _sample_nasa_power_payload())
        if "re.jrc.ec.europa.eu" in url:
            return _mock_response(200, _sample_pvgis_payload())
        if "api.open-meteo.com/v1/elevation" in url:
            return _mock_response(200, _sample_elevation_payload(5))
        raise AssertionError(f"Unexpected GET URL: {url}")

    with (
        patch("suitability.service.requests.get", side_effect=fake_get),
        patch("suitability.service.requests.post", return_value=_mock_response(429, {})),
    ):
        resp = client.post(
            "/site-suitability/analyze",
            json={"state": "Telangana", "district": "Mahabubnagar"},
            auth=auth_credentials,
        )

    assert resp.status_code == 200
    body = resp.json()
    assert body["ranking_reliability"] == "limited_confidence"
    assert body["overall_data_completeness_percent"] == 85.0
    assert any("Overpass" in w for w in body["warnings"])
    assert any("limited_confidence" in w for w in body["warnings"])
    first = body["candidates"][0]
    assert first["ranking_confidence"] == "limited_confidence"
    assert first["overall_score"] is not None
    assert first["rank"] == 1
    assert first["infrastructure"]["infrastructure_status"] == "unavailable"


def test_nullable_score_and_rank_when_evidence_insufficient(client, auth_credentials, monkeypatch):
    """When solar yield sources fail (PVGIS + ERA5 down), score and rank MUST stay null."""
    monkeypatch.setattr(suitability_service.time, "sleep", lambda _s: None)

    def fake_get(url, params=None, headers=None, timeout=None):
        if "nominatim" in url:
            return _mock_response(200, _sample_nominatim_payload())
        if "archive-api.open-meteo.com" in url:
            return _mock_response(502, {})
        if "power.larc.nasa.gov" in url:
            return _mock_response(502, {})
        if "re.jrc.ec.europa.eu" in url:
            return _mock_response(502, {})
        if "api.open-meteo.com/v1/elevation" in url:
            return _mock_response(200, _sample_elevation_payload(5))
        raise AssertionError(f"Unexpected GET URL: {url}")

    with (
        patch("suitability.service.requests.get", side_effect=fake_get),
        patch("suitability.service.requests.post", return_value=_mock_response(429, {})),
    ):
        resp = client.post(
            "/site-suitability/analyze",
            json={"state": "Telangana", "district": "Mahabubnagar"},
            auth=auth_credentials,
        )

    assert resp.status_code == 200
    body = resp.json()
    assert body["ranking_reliability"] == "insufficient_evidence"
    assert body["overall_data_completeness_percent"] < 65.0
    assert any("overall_score and rank are null" in w for w in body["warnings"])

    for cand in body["candidates"]:
        assert cand["ranking_confidence"] == "insufficient_evidence"
        assert cand["overall_score"] is None
        assert cand["rank"] is None
        assert cand["solar_potential"]["pvout_kwh_kwp_year"] is None


def test_pvgis_502_falls_back_to_era5_ghi_and_reports_limited_confidence(client, auth_credentials):
    def fake_get(url, params=None, headers=None, timeout=None):
        if "nominatim" in url:
            return _mock_response(200, _sample_nominatim_payload())
        if "archive-api.open-meteo.com" in url:
            return _mock_response(200, _build_batch_era5_response(params or {}))
        if "power.larc.nasa.gov" in url:
            return _mock_response(200, _sample_nasa_power_payload())
        if "re.jrc.ec.europa.eu" in url:
            return _mock_response(502, {})
        if "api.open-meteo.com/v1/elevation" in url:
            return _mock_response(200, _sample_elevation_payload(5))
        raise AssertionError(f"Unexpected GET URL: {url}")

    with (
        patch("suitability.service.requests.get", side_effect=fake_get),
        patch("suitability.service.requests.post", return_value=_mock_response(200, _sample_overpass_payload())),
    ):
        resp = client.post(
            "/site-suitability/analyze",
            json={"state": "Telangana", "district": "Mahabubnagar"},
            auth=auth_credentials,
        )

    assert resp.status_code == 200
    body = resp.json()
    assert body["ranking_reliability"] == "limited_confidence"
    assert any("PVGIS PVcalc output was unavailable" in w for w in body["warnings"])
    first = body["candidates"][0]
    assert first["solar_potential"]["pvout_kwh_kwp_year"] is None
    assert first["solar_potential"]["ghi_kwh_m2_day"] == 5.15
    assert first["overall_score"] is not None
    assert first["rank"] == 1


def test_scoring_threshold_requires_minimum_completeness():
    criteria = [
        suitability_service.score_solar_yield(1700.0, 5.2, "PVGIS", "ERA5"),
        suitability_service.score_thermal_climate(None, "ERA5"),
        suitability_service.score_terrain_slope(None),
        suitability_service.score_infrastructure_proximity(None, None, None),
    ]
    score, completeness, confidence = suitability_service.compute_composite_score(criteria)
    assert completeness == 50.0
    assert confidence == "insufficient_evidence"
    assert score is None


def test_point_in_geojson_respects_polygons_and_holes():
    polygon_with_hole = {
        "type": "Polygon",
        "coordinates": [
            [[77.0, 16.0], [79.0, 16.0], [79.0, 18.0], [77.0, 18.0], [77.0, 16.0]],
            [[77.8, 16.8], [78.2, 16.8], [78.2, 17.2], [77.8, 17.2], [77.8, 16.8]],
        ],
    }
    assert suitability_service.point_in_geojson(16.5, 77.5, polygon_with_hole) is True
    assert suitability_service.point_in_geojson(17.0, 78.0, polygon_with_hole) is False
    assert suitability_service.point_in_geojson(19.0, 78.0, polygon_with_hole) is False
