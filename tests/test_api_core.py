"""Core API tests covering health, prediction, plant CRUD, weather, and forecasts."""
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


def test_forecasts_and_removed_readings(client):
    # Register a plant
    plant = client.post(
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

    assert plant.status_code == 201
    plant_id = plant.json()["plant_id"]

    # Reject timestamp without timezone
    forecast_data = {
        "plant_id": plant_id,
        "forecast_timestamp": "2026-11-30T12:00:00",
        "predicted_power_kw": 7000.0,
        "source": "ml_model",
    }

    bad_forecast = client.post(
        "/forecasts",
        json=forecast_data,
        auth=AUTH,
    )
    assert bad_forecast.status_code == 422

    # Save a valid forecast
    forecast_data["forecast_timestamp"] = "2026-11-30T12:00:00Z"
    forecast_data["model_version"] = "svr-pipeline-sklearn-1.8.0"

    forecast = client.post(
        "/forecasts",
        json=forecast_data,
        auth=AUTH,
    )

    assert forecast.status_code == 201
    forecast_id = forecast.json()["id"]

    # Check saved forecast
    saved = client.get(
        f"/forecasts/{forecast_id}",
        auth=AUTH,
    )

    assert saved.status_code == 200
    assert saved.json()["id"] == forecast_id

    # Readings feature is no longer available
    readings = client.get("/readings", auth=AUTH)
    assert readings.status_code == 404
