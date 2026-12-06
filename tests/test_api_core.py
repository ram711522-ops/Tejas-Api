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
        "plant_name": "Tejas Alpha",
        "plant_type": "utility",
        "latitude": 18.5204,
        "longitude": 73.8567,
        "installed_capacity_mw": 10.0,
        "tilt": 18.0,
        "azimuth": 180.0,
    }

    # Register plant without supplying a Plant ID.
    created = client.post("/plants", json=plant_payload, auth=AUTH)
    assert created.status_code == 201

    plant_id = created.json()["plant_id"]
    assert plant_id.startswith("TEJAS-")
    assert plant_id[6:].isdigit()

    # Registering another plant should generate a different ID.
    second_created = client.post("/plants", json=plant_payload, auth=AUTH)
    assert second_created.status_code == 201
    assert second_created.json()["plant_id"] != plant_id

    listed = client.get("/plants", auth=AUTH)
    assert listed.status_code == 200
    assert len(listed.json()) == 2

    updated = client.put(
        f"/plants/{plant_id}",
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
        weather_resp = client.get(
            f"/plants/{plant_id}/weather",
            auth=AUTH,
        )

    assert weather_resp.status_code == 200
    assert weather_resp.json()["weather"]["irradiation_kw_m2"] == 0.7

    deleted = client.delete(f"/plants/{plant_id}", auth=AUTH)
    assert deleted.status_code == 204
    assert client.get(f"/plants/{plant_id}", auth=AUTH).status_code == 404



def test_forecasts_readings_compare_and_alerts_flow(client):
    plant_response = client.post(
        "/plants",
        json={
            "plant_name": "Tejas Alpha",
            "plant_type": "utility",
            "latitude": 18.5204,
            "longitude": 73.8567,
            "installed_capacity_mw": 10.0,
        },
        auth=AUTH,
    )

    assert plant_response.status_code == 201
    plant_id = plant_response.json()["plant_id"]

    # Naive timestamp must be rejected with 422
    bad_forecast = client.post(
        "/forecasts",
        json={
            "plant_id": plant_id,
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
            "plant_id": plant_id,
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
            "plant_id": plant_id,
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
    reading_body = reading_resp.json()
    reading_id = reading_body["id"]

    ver = reading_body["verification"]
    assert ver is not None
    assert ver["comparison_mode"] == "saved_forecast"
    assert ver["expected_source_label"] == "SAVED FORECAST"
    assert ver["forecast_id"] == forecast_id
    assert ver["time_gap_minutes"] == 0
    assert ver["predicted_power_kw"] == 7000.0
    assert ver["actual_power_kw"] == 1200.0
    assert ver["residual_kw"] == -5800.0
    assert ver["deviation_kw"] == 5800.0
    assert ver["status"] == "deviation_detected"
    assert ver["deviation_detected"] is True
    assert ver["severity"] == "high"
    assert ver["alert_generated"] is True
    assert ver["alert_status"] == "open"
    alert_id = ver["alert_id"]
    assert alert_id is not None

    # GET comparison remains read-only
    preview_cmp = client.get(
        f"/plants/{plant_id}/compare?forecast_id={forecast_id}&reading_id={reading_id}",
        auth=AUTH,
    )
    assert preview_cmp.status_code == 200
    assert preview_cmp.json()["deviation_detected"] is True
    assert preview_cmp.json()["residual_kw"] == -5800.0
    assert preview_cmp.json()["alert_generated"] is False

    # POST comparison is idempotent
    run_cmp = client.post(f"/plants/{plant_id}/compare", auth=AUTH)
    assert run_cmp.status_code == 200
    run_body = run_cmp.json()
    assert run_body["alert_generated"] is False
    assert run_body["alert"] is not None
    assert run_body["alert"]["id"] == alert_id
    assert run_body["alert"]["reading_id"] == reading_id
    assert run_body["alert"]["forecast_id"] == forecast_id

    # Only one alert exists for the reading
    alerts_list = client.get(
        f"/alerts?plant_id={plant_id}&status=open",
        auth=AUTH,
    )
    assert alerts_list.status_code == 200
    alerts_data = alerts_list.json()
    assert len(alerts_data) == 1
    assert alerts_data[0]["id"] == alert_id
    assert alerts_data[0]["reading_id"] == reading_id
    assert alerts_data[0]["forecast_id"] == forecast_id

    # Resolve alert lifecycle
    resolved = client.put(
        f"/alerts/{alert_id}",
        json={"status": "resolved"},
        auth=AUTH,
    )
    assert resolved.status_code == 200
    assert resolved.json()["status"] == "resolved"
    assert resolved.json()["resolved_at"] is not None
