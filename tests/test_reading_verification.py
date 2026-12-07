"""Core workflow tests for the simplified 3-feature TEJAS backend."""

from datetime import datetime, timezone
import os

os.environ.setdefault("API_USERNAME", "tejas_test_user")
os.environ.setdefault("API_PASSWORD", "tejas_test_pass")

from fastapi.testclient import TestClient
import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

import api.main as main_module
from plants.database import Base, get_db
from plants.models import Plant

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

    session.add(
        Plant(
            plant_id="TEJAS001",
            plant_name="TEJAS Test Solar Plant",
            plant_type="solar",
            latitude=17.3850,
            longitude=78.4867,
            installed_capacity_mw=5.0,
        )
    )
    session.commit()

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


def test_plant_crud_and_auth_protection(client):
    assert client.get("/plants").status_code == 401
    assert client.delete("/plants/TEJAS001").status_code == 401

    create_resp = client.post(
        "/plants",
        auth=AUTH,
        json={
            "plant_name": "Warangal Solar Park",
            "plant_type": "grid_tied",
            "latitude": 17.9689,
            "longitude": 79.5941,
            "installed_capacity_mw": 2.5,
        },
    )
    assert create_resp.status_code == 201
    created = create_resp.json()
    assert created["plant_id"].startswith("TEJAS-")

    del_resp = client.delete(f"/plants/{created['plant_id']}", auth=AUTH)
    assert del_resp.status_code == 204


def test_forecast_crud_preserved(client):
    create_resp = client.post(
        "/forecasts",
        auth=AUTH,
        json={
            "plant_id": "TEJAS001",
            "forecast_timestamp": datetime(2026, 12, 8, 7, 0, tzinfo=timezone.utc).isoformat(),
            "predicted_power_kw": 3100.5,
            "source": "ml_model",
        },
    )
    assert create_resp.status_code == 201
    forecast_id = create_resp.json()["id"]

    list_resp = client.get("/forecasts?plant_id=TEJAS001", auth=AUTH)
    assert list_resp.status_code == 200
    assert any(item["id"] == forecast_id for item in list_resp.json())

    assert client.delete(f"/forecasts/{forecast_id}", auth=AUTH).status_code == 204


def test_predict_returns_power_without_deviation_comparison(client):
    resp = client.post(
        "/predict",
        auth=AUTH,
        json={
            "plant_code": 0,
            "AMBIENT_TEMPERATURE": 30.0,
            "MODULE_TEMPERATURE": 45.0,
            "IRRADIATION": 0.8,
            "hour_sin": 0.0,
            "hour_cos": -1.0,
        },
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["plant_code"] == 0
    assert isinstance(body["predicted_power_kw"], float)
    assert "deviation_detected" not in body
    assert "residual_kw" not in body


def test_suitability_restricted_to_telangana_only(client):
    regions = client.get("/site-suitability/regions", auth=AUTH)
    assert regions.status_code == 200
    assert regions.json()["states"] == ["Telangana"]

    non_telangana = client.post(
        "/site-suitability/analyze",
        auth=AUTH,
        json={"state": "Karnataka", "district": "Bidar"},
    )
    assert non_telangana.status_code == 422


def test_removed_feature_routes_return_404(client):
    assert client.get("/alerts", auth=AUTH).status_code == 404
    assert client.get("/readings", auth=AUTH).status_code == 404
    assert client.get("/kaggle/plants", auth=AUTH).status_code == 404
    assert client.get("/plants/TEJAS001/compare", auth=AUTH).status_code == 404
