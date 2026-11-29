"""Core API tests covering /health, /predict, CRUD routers, weather, and compare/alerts."""

import os
from unittest.mock import patch

os.environ.setdefault("API_USERNAME", "tejas_test_user")
os.environ.setdefault("API_PASSWORD", "tejas_test_pass")

from fastapi.testclient import TestClient
import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

import api.main as main_module
from plants.database import Base, get_db


AUTH = (os.environ["API_USERNAME"], os.environ["API_PASSWORD"])


@pytest.fixture()
def db_session():
    engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(bind=engine)
    TestingSession = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)
    session = TestingSession()
    try:
        yield session
    finally:
        session.close()
        Base.metadata.drop_all(bind=engine)
        engine.dispose()


@pytest.fixture()
def client(db_session):
    def override_get_db():
        try:
            yield db_session
        finally:
            pass

    main_module.app.dependency_overrides[get_db] = override_get_db
    with TestClient(main_module.app) as test_client:
        yield test_client
    main_module.app.dependency_overrides.clear()


def test_public_home_and_health(client):
    home_resp = client.get("/")
    assert home_resp.status_code == 200
    assert "message" in home_resp.json()

    with patch(
        "api.main.check_database_connection",
        return_value={"connected": True, "message": "Database connection successful."},
    ):
        health_resp = client.get("/health")

    assert health_resp.status_code == 200
    body = health_resp.json()
    assert body["status"] == "ok"
    assert body["model_loaded"] is True
    assert body["database"]["connected"] is True


def test_predict_endpoint_auth_and_validation(client):
    valid_payload = {
        "plant_code": 0,
        "AMBIENT_TEMPERATURE": 28.0,
        "MODULE_TEMPERATURE": 42.0,
        "IRRADIATION": 0.75,
        "hour_sin": 0.0,
        "hour_cos": -1.0,
    }

    # Breaking change vs v1.0 main: HTTP Basic auth is now required
    unauth = client.post("/predict", json=valid_payload)
    assert unauth.status_code == 401

    ok = client.post("/predict", json=valid_payload, auth=AUTH)
    assert ok.status_code == 200
    assert ok.json()["plant_code"] == 0
    assert ok.json()["predicted_power_kw"] >= 0.0

    with_actual = client.post(
        "/predict",
        json={**valid_payload, "actual_power": 100.0},
        auth=AUTH,
    )
    assert with_actual.status_code == 200
    assert "deviation_detected" in with_actual.json()

    # Breaking change vs v1.0 main: stricter unit-circle & range validation
    bad_time = client.post(
        "/predict",
        json={**valid_payload, "hour_sin": 0.0, "hour_cos": 0.0},
        auth=AUTH,
    )
    assert bad_time.status_code == 422

    bad_irrad = client.post(
        "/predict",
        json={**valid_payload, "IRRADIATION": 2.5},
        auth=AUTH,
    )
    assert bad_irrad.status_code == 422


def test_plants_crud_and_weather_route(client):
    plant_payload = {
        "plant_id": "TEJAS001",
        "plant_name": "Tejas Alpha",
        "plant_type": "utility",
        "latitude": 18.5204,
        "longitude": 73.8567,
        "installed_capacity_mw": 10.0,
        "tilt": 18.0,
        "azimuth": 180.0,
    }

    created = client.post("/plants", json=plant_payload, auth=AUTH)
    assert created.status_code == 201
    assert created.json()["plant_id"] == "TEJAS001"

    dup = client.post("/plants", json=plant_payload, auth=AUTH)
    assert dup.status_code == 409

    listed = client.get("/plants", auth=AUTH)
    assert listed.status_code == 200
    assert len(listed.json()) == 1

    updated = client.put(
        "/plants/TEJAS001",
        json={"plant_name": "Tejas Alpha Updated"},
        auth=AUTH,
    )
    assert updated.status_code == 200
    assert updated.json()["plant_name"] == "Tejas Alpha Updated"

    mock_weather = {
        "source": "open-meteo",
        "observed_at_local": "2026-11-30T12:00",
        "timezone": "Asia/Kolkata",
        "ambient_temperature_c": 30.0,
        "relative_humidity_percent": 45.0,
        "shortwave_radiation_w_m2": 700.0,
        "irradiation_kw_m2": 0.7,
        "units": {"temperature": "°C", "humidity": "%", "radiation": "W/m²"},
    }
    with patch("weather.router.fetch_current_weather", return_value=mock_weather):
        weather_resp = client.get("/plants/TEJAS001/weather", auth=AUTH)
    assert weather_resp.status_code == 200
    assert weather_resp.json()["weather"]["irradiation_kw_m2"] == 0.7

    deleted = client.delete("/plants/TEJAS001", auth=AUTH)
    assert deleted.status_code == 204
    assert client.get("/plants/TEJAS001", auth=AUTH).status_code == 404


def test_forecasts_readings_compare_and_alerts_flow(client):
    client.post(
        "/plants",
        json={
            "plant_id": "TEJAS001",
            "plant_name": "Tejas Alpha",
            "plant_type": "utility",
            "latitude": 18.5204,
            "longitude": 73.8567,
            "installed_capacity_mw": 10.0,
        },
        auth=AUTH,
    )

    # Naive timestamp must be rejected with 422
    bad_forecast = client.post(
        "/forecasts",
        json={
            "plant_id": "TEJAS001",
            "forecast_timestamp": "2026-11-30T12:00:00",
            "predicted_power_kw": 7000.0,
            "source": "ml_model",
        },
        auth=AUTH,
    )
    assert bad_forecast.status_code == 422

    forecast_resp = client.post(
        "/forecasts",
        json={
            "plant_id": "TEJAS001",
            "forecast_timestamp": "2026-11-30T12:00:00Z",
            "predicted_power_kw": 7000.0,
            "source": "ml_model",
            "model_version": "svr-pipeline-sklearn-1.8.0",
        },
        auth=AUTH,
    )
    assert forecast_resp.status_code == 201
    forecast_id = forecast_resp.json()["id"]

    reading_resp = client.post(
        "/readings",
        json={
            "plant_id": "TEJAS001",
            "timestamp": "2026-11-30T12:00:00Z",
            "ambient_temperature": 31.0,
            "module_temperature": 44.0,
            "irradiation": 0.8,
            "actual_power_kw": 1200.0,
            "source": "inverter",
        },
        auth=AUTH,
    )
    assert reading_resp.status_code == 201
    reading_id = reading_resp.json()["id"]

    preview_cmp = client.get(
        f"/plants/TEJAS001/compare?forecast_id={forecast_id}&reading_id={reading_id}",
        auth=AUTH,
    )
    assert preview_cmp.status_code == 200
    assert preview_cmp.json()["deviation_detected"] is True
    assert preview_cmp.json()["alert_generated"] is False

    run_cmp = client.post("/plants/TEJAS001/compare", auth=AUTH)
    assert run_cmp.status_code == 200
    assert run_cmp.json()["alert_generated"] is True
    alert_id = run_cmp.json()["alert"]["id"]

    alerts_list = client.get("/alerts?plant_id=TEJAS001&status=open", auth=AUTH)
    assert alerts_list.status_code == 200
    assert len(alerts_list.json()) == 1

    resolved = client.put(f"/alerts/{alert_id}", json={"status": "resolved"}, auth=AUTH)
    assert resolved.status_code == 200
    assert resolved.json()["status"] == "resolved"
    assert resolved.json()["resolved_at"] is not None
