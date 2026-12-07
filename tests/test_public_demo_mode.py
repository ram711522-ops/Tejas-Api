"""Tests for PUBLIC_DEMO_MODE: anonymous workflows, DB isolation, and rate limiting."""

from datetime import datetime, timedelta, timezone
from unittest.mock import MagicMock, patch

from fastapi.testclient import TestClient
import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

import api.main as main_module
from plants import database as db_module
from plants.database import Base, get_db
from plants.models import Plant
from suitability import service as suitability_service


def _mock_resp(status_code: int, payload):
    resp = MagicMock()
    resp.status_code = status_code
    resp.json.return_value = payload
    resp.headers = {}
    return resp


@pytest.fixture()
def public_db_session():
    engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(bind=engine)
    TestingSession = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)
    session = TestingSession()

    session.add_all(
        [
            Plant(
                plant_id="TEJAS001",
                plant_name="Public Demo Plant 1",
                plant_type="grid_tied",
                latitude=17.3850,
                longitude=78.4867,
                installed_capacity_mw=5.0,
            ),
            Plant(
                plant_id="TEJAS002",
                plant_name="Public Demo Plant 2",
                plant_type="utility_scale",
                latitude=17.9689,
                longitude=79.5941,
                installed_capacity_mw=3.0,
            ),
        ]
    )
    session.commit()

    try:
        yield session
    finally:
        session.close()
        Base.metadata.drop_all(bind=engine)
        engine.dispose()


@pytest.fixture()
def public_client(public_db_session, monkeypatch):
    monkeypatch.setenv("PUBLIC_DEMO_MODE", "true")

    def override_get_db():
        try:
            yield public_db_session
        finally:
            pass

    main_module.app.dependency_overrides[get_db] = override_get_db
    with TestClient(main_module.app) as test_client:
        yield test_client
    main_module.app.dependency_overrides.clear()


def test_public_health_and_svr_model_loaded(public_client):
    root_resp = public_client.get("/")
    assert root_resp.status_code == 200

    health_resp = public_client.get("/health")
    assert health_resp.status_code == 200
    body = health_resp.json()
    assert body["status"] == "ok"
    assert body["public_demo_mode"] is True
    assert body["model_loaded"] is True
    assert body["model_features"] == 6


def test_anonymous_plant_registration_list_edit_delete(public_client):
    create_resp = public_client.post(
        "/plants",
        json={
            "plant_name": "Nizamabad Solar Demo",
            "plant_type": "grid_tied",
            "latitude": 18.6725,
            "longitude": 78.0941,
            "installed_capacity_mw": 4.2,
        },
    )
    assert create_resp.status_code == 201
    created = create_resp.json()
    assert created["plant_id"].startswith("TEJAS-")

    list_resp = public_client.get("/plants")
    assert list_resp.status_code == 200
    assert any(p["plant_id"] == created["plant_id"] for p in list_resp.json())

    update_resp = public_client.put(
        f"/plants/{created['plant_id']}",
        json={"installed_capacity_mw": 6.5},
    )
    assert update_resp.status_code == 200
    assert update_resp.json()["installed_capacity_mw"] == 6.5

    del_resp = public_client.delete(f"/plants/{created['plant_id']}")
    assert del_resp.status_code == 204


def test_anonymous_forecasts_single_24h_and_combined_predictions(public_client):
    tomorrow = (datetime.now(timezone.utc) + timedelta(days=1)).date().isoformat()

    mock_weather = {
        "source": "open-meteo",
        "forecast_time_local": f"{tomorrow}T13:00",
        "timezone": "Asia/Kolkata",
        "ambient_temperature_c": 31.0,
        "relative_humidity_percent": 42.0,
        "shortwave_radiation_w_m2": 840.0,
        "irradiation_kw_m2": 0.84,
        "units": {"temperature": "°C", "humidity": "%", "radiation": "W/m²"},
    }
    with patch("api.main.fetch_hourly_weather", return_value=mock_weather):
        future_resp = public_client.get(f"/plants/TEJAS001/predict/future?date={tomorrow}&hour=13")
    assert future_resp.status_code == 200
    assert future_resp.json()["predicted_power_kw"] >= 0.0

    mock_daily = {
        "source": "open-meteo",
        "date": tomorrow,
        "timezone": "Asia/Kolkata",
        "hours": [
            {
                "time_local": f"{tomorrow}T{h:02d}:00",
                "hour": h,
                "ambient_temperature_c": 29.0,
                "relative_humidity_percent": 45.0,
                "shortwave_radiation_w_m2": 800.0 if h == 12 else (300.0 if 7 <= h <= 17 else 0.0),
                "irradiation_kw_m2": 0.8 if h == 12 else (0.3 if 7 <= h <= 17 else 0.0),
            }
            for h in range(24)
        ],
        "units": {},
    }
    with patch("api.main.fetch_daily_hourly_weather", return_value=mock_daily):
        h1 = public_client.get(f"/plants/TEJAS001/predict/hourly?date={tomorrow}")
        h2 = public_client.get(f"/plants/TEJAS002/predict/hourly?date={tomorrow}")
    assert h1.status_code == 200
    assert h2.status_code == 200
    assert len(h1.json()["hourly_predictions"]) == 24
    assert len(h2.json()["hourly_predictions"]) == 24

    save_resp = public_client.post(
        "/forecasts",
        json={
            "plant_id": "TEJAS001",
            "forecast_timestamp": f"{tomorrow}T07:30:00Z",
            "predicted_power_kw": future_resp.json()["predicted_power_kw"],
            "source": "ml_model",
        },
    )
    assert save_resp.status_code == 201
    fid = save_resp.json()["id"]

    list_resp = public_client.get("/forecasts?plant_id=TEJAS001")
    assert list_resp.status_code == 200
    assert any(item["id"] == fid for item in list_resp.json())

    del_resp = public_client.delete(f"/forecasts/{fid}")
    assert del_resp.status_code == 204


def test_anonymous_site_suitability_analysis(public_client, monkeypatch, tmp_path):
    suitability_service.clear_suitability_cache()
    monkeypatch.setattr(suitability_service, "NWIC_GSI_LOCAL_PATH", tmp_path / "missing.geojson")
    monkeypatch.setattr(suitability_service, "NWIC_GSI_DISTRICT_URL", "")
    monkeypatch.setattr(suitability_service, "NOMINATIM_MIN_INTERVAL_SECONDS", 0.0)

    regions = public_client.get("/site-suitability/regions")
    assert regions.status_code == 200
    assert regions.json()["states"] == ["Telangana"]

    poly = {
        "type": "Polygon",
        "coordinates": [[[77.80, 16.55], [78.20, 16.55], [78.20, 16.95], [77.80, 16.95], [77.80, 16.55]]],
    }

    def fake_get(url, params=None, headers=None, timeout=None):
        if "nominatim" in url:
            return _mock_resp(200, [{"lat": "16.7488", "lon": "78.0035", "boundingbox": ["16.55", "16.95", "77.80", "78.20"], "geojson": poly}])
        if "archive-api.open-meteo.com" in url:
            lats = str((params or {}).get("latitude", "")).split(",")
            lons = str((params or {}).get("longitude", "")).split(",")
            items = [
                {
                    "latitude": round(float(la) + 0.01, 4),
                    "longitude": round(float(lo) - 0.01, 4),
                    "location_id": idx,
                    "daily_units": {"shortwave_radiation_sum": "MJ/m²"},
                    "daily": {
                        "time": ["2020-01-15", "2020-04-15", "2020-07-15", "2020-12-15"],
                        "shortwave_radiation_sum": [18.0, 23.4, 15.12, 17.64],
                        "sunshine_duration": [30600, 34200, 21600, 29520],
                        "temperature_2m_mean": [24.0, 32.0, 26.0, 23.0],
                        "cloud_cover_mean": [20.0, 18.0, 72.0, 25.0],
                        "precipitation_sum": [0.1, 0.4, 6.5, 0.2],
                    },
                }
                for idx, (la, lo) in enumerate(zip(lats, lons))
            ]
            return _mock_resp(200, items[0] if len(items) == 1 else items)
        if "power.larc.nasa.gov" in url:
            return _mock_resp(200, {"properties": {"parameter": {"ALLSKY_SFC_SW_DWN": {"ANN": 5.38}, "ALLSKY_SFC_SW_DIFF": {"ANN": 1.82}, "ALLSKY_SFC_SW_DNI": {"ANN": 5.10}, "T2M": {"ANN": 26.6}, "CLOUD_AMT": {"ANN": 34.0}, "PRECTOTCORR": {"ANN": 2.1}}}})
        if "re.jrc.ec.europa.eu" in url:
            return _mock_resp(200, {"inputs": {"mounting_system": {"fixed": {"slope": {"value": 16.0}, "azimuth": {"value": 0.0}}}, "meteo_data": {"radiation_db": "PVGIS-SARAH3", "meteo_db": "ERA5", "year_min": 2005, "year_max": 2023}}, "outputs": {"totals": {"fixed": {"E_y": 1715.4}}}})
        if "api.open-meteo.com/v1/elevation" in url:
            return _mock_resp(200, {"elevation": [480.0 + i for i in range(25)]})
        raise AssertionError(f"Unexpected GET URL: {url}")

    with (
        patch("suitability.service.requests.get", side_effect=fake_get),
        patch("suitability.service.requests.post", return_value=_mock_resp(200, {"elements": []})),
    ):
        resp = public_client.post(
            "/site-suitability/analyze",
            json={"state": "Telangana", "district": "Mahabubnagar", "desired_capacity_mw": 10.0},
        )
    assert resp.status_code == 200
    assert resp.json()["state"] == "Telangana"
    suitability_service.clear_suitability_cache()


def test_public_demo_database_isolation_never_falls_back_to_private_db(monkeypatch):
    monkeypatch.setenv("PUBLIC_DEMO_MODE", "true")
    monkeypatch.setenv("DB_NAME", "tejas_private_prod")
    monkeypatch.setenv("DB_USER", "private_admin")
    monkeypatch.setenv("DB_PASSWORD", "private_secret")
    monkeypatch.delenv("PUBLIC_DB_NAME", raising=False)
    monkeypatch.delenv("PUBLIC_DB_USER", raising=False)
    monkeypatch.delenv("PUBLIC_DB_PASSWORD", raising=False)

    with pytest.raises(RuntimeError, match="PUBLIC_DB_"):
        db_module._build_database_url()

    monkeypatch.setenv("PUBLIC_DB_NAME", "tejas_private_prod")
    monkeypatch.setenv("PUBLIC_DB_USER", "tejas_demo_user")
    monkeypatch.setenv("PUBLIC_DB_PASSWORD", "demo_secret")
    with pytest.raises(RuntimeError, match="separate public demo database"):
        db_module._build_database_url()

    monkeypatch.setenv("PUBLIC_DB_NAME", "tejas_public_demo")
    monkeypatch.setenv("PUBLIC_DB_USER", "private_admin")
    with pytest.raises(RuntimeError, match="separate least-privilege credentials"):
        db_module._build_database_url()

    monkeypatch.setenv("PUBLIC_DB_USER", "tejas_demo_user")
    url = db_module._build_database_url()
    assert url.database == "tejas_public_demo"
    assert url.username == "tejas_demo_user"


def test_public_demo_rate_limits_protect_writes_and_expensive_endpoints(public_client, monkeypatch):
    monkeypatch.setenv("PUBLIC_WRITE_RATE_LIMIT_PER_MIN", "2")
    monkeypatch.setenv("PUBLIC_PREDICT_RATE_LIMIT_PER_MIN", "2")

    payload = {
        "plant_name": "Rate Limit Test Plant",
        "plant_type": "grid_tied",
        "latitude": 17.4,
        "longitude": 78.5,
        "installed_capacity_mw": 1.5,
    }
    assert public_client.post("/plants", json=payload).status_code == 201
    assert public_client.post("/plants", json=payload).status_code == 201
    assert public_client.post("/plants", json=payload).status_code == 429

    pred_payload = {
        "plant_code": 0,
        "AMBIENT_TEMPERATURE": 30.0,
        "MODULE_TEMPERATURE": 45.0,
        "IRRADIATION": 0.8,
        "hour_sin": 0.0,
        "hour_cos": -1.0,
    }
    assert public_client.post("/predict", json=pred_payload).status_code == 200
    assert public_client.post("/predict", json=pred_payload).status_code == 200
    assert public_client.post("/predict", json=pred_payload).status_code == 429
