"""API tests for GET /plants/{plant_id}/predict/future and regression checks."""

from datetime import datetime, timedelta, timezone
import os
from unittest.mock import patch
from zoneinfo import ZoneInfo

os.environ.setdefault("API_USERNAME", "tejas_test_user")
os.environ.setdefault("API_PASSWORD", "tejas_test_pass")

from fastapi.testclient import TestClient
import pytest
from sqlalchemy import create_engine, func, select
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from alerts.models import Alert
import api.main as main_module
from forecasts.models import Forecast
from plants.database import Base, get_db
from plants.models import Plant
from readings.models import Reading
from weather.service import WeatherServiceError


AUTH = (os.environ["API_USERNAME"], os.environ["API_PASSWORD"])

EXPECTED_FUTURE_KEYS = {
    "plant_id",
    "plant_name",
    "installed_capacity_kw",
    "predicted_power_kw",
    "capacity_factor",
    "model_version",
    "scaling_note",
    "forecast_timestamp_local",
    "target_date",
    "target_hour",
    "plant_timezone",
    "forecast_timestamp_utc",
    "ambient_temperature_c",
    "relative_humidity_percent",
    "irradiation_kw_m2",
    "shortwave_radiation_w_m2",
    "module_temperature_c",
    "warnings",
    "prediction_exceeds_capacity",
    "explanation",
    "preview_only",
}

FORBIDDEN_INCOMPATIBLE_KEYS = {
    "plant_capacity_kw",
    "timezone",
    "forecast_date",
    "forecast_hour",
    "target_timestamp_local",
}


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

    session.add_all(
        [
            Plant(
                plant_id="TEJAS001",
                plant_name="Tejas Mapped Plant",
                plant_type="utility",
                latitude=18.5204,
                longitude=73.8567,
                installed_capacity_mw=10.0,
            ),
            Plant(
                plant_id="CUSTOM01",
                plant_name="Custom Baseline Plant",
                plant_type="commercial",
                latitude=40.7128,
                longitude=-74.0060,
                installed_capacity_mw=5.0,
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


def _table_counts(db_session) -> tuple[int, int, int, int]:
    return (
        db_session.scalar(select(func.count()).select_from(Plant)),
        db_session.scalar(select(func.count()).select_from(Forecast)),
        db_session.scalar(select(func.count()).select_from(Reading)),
        db_session.scalar(select(func.count()).select_from(Alert)),
    )


def test_future_prediction_success_mapped_plant_and_no_db_writes(client, db_session):
    tomorrow = (datetime.now(timezone.utc) + timedelta(days=1)).date()
    date_str = tomorrow.isoformat()

    mock_weather = {
        "source": "open-meteo",
        "forecast_time_local": f"{date_str}T13:00",
        "timezone": "Asia/Kolkata",
        "ambient_temperature_c": 31.5,
        "relative_humidity_percent": 40.0,
        "shortwave_radiation_w_m2": 820.0,
        "irradiation_kw_m2": 0.82,
        "units": {"temperature": "°C", "humidity": "%", "radiation": "W/m²"},
    }

    counts_before = _table_counts(db_session)

    with patch("api.main.fetch_hourly_weather", return_value=mock_weather):
        resp = client.get(
            f"/plants/TEJAS001/predict/future?date={date_str}&hour=13",
            auth=AUTH,
        )

    assert resp.status_code == 200
    body = resp.json()

    assert EXPECTED_FUTURE_KEYS.issubset(body.keys())
    assert FORBIDDEN_INCOMPATIBLE_KEYS.isdisjoint(body.keys())

    assert body["plant_id"] == "TEJAS001"
    assert body["plant_name"] == "Tejas Mapped Plant"
    assert body["installed_capacity_kw"] == 10000.0
    assert isinstance(body["predicted_power_kw"], (int, float))
    assert 0.0 <= body["predicted_power_kw"] <= 10000.0
    assert body["target_date"] == date_str
    assert body["target_hour"] == 13
    assert body["plant_timezone"] == "Asia/Kolkata"
    assert body["forecast_timestamp_local"] == f"{date_str}T13:00:00+05:30"
    assert body["forecast_timestamp_utc"].endswith("Z")
    assert body["ambient_temperature_c"] == 31.5
    assert body["relative_humidity_percent"] == 40.0
    assert body["irradiation_kw_m2"] == 0.82
    assert body["shortwave_radiation_w_m2"] == 820.0
    assert body["module_temperature_c"] == round(1.026476 * 31.5 + 28.363679 * 0.82 - 2.138474, 2)
    assert body["warnings"] == []
    assert body["prediction_exceeds_capacity"] is False
    assert body["preview_only"] is True
    assert body["explanation"]["title"] == "Why This Prediction?"
    assert isinstance(body["explanation"]["summary"], str)
    assert len(body["explanation"]["factors"]) >= 5
    factor_keys = {f["key"] for f in body["explanation"]["factors"]}
    assert {
        "irradiation",
        "ambient_temperature",
        "module_temperature",
        "humidity",
        "installed_capacity",
        "capacity_factor",
    }.issubset(factor_keys)

    # Strictly preview-only: no writes to plants, forecasts, readings, or alerts
    assert _table_counts(db_session) == counts_before


def test_future_prediction_unmapped_plant_includes_baseline_warning_and_clip(client):
    tomorrow = (datetime.now(timezone.utc) + timedelta(days=1)).date()
    date_str = tomorrow.isoformat()

    mock_weather = {
        "source": "open-meteo",
        "forecast_time_local": f"{date_str}T12:00",
        "timezone": "America/New_York",
        "ambient_temperature_c": 28.0,
        "relative_humidity_percent": None,
        "shortwave_radiation_w_m2": 950.0,
        "irradiation_kw_m2": 0.95,
        "units": {"temperature": "°C", "humidity": "%", "radiation": "W/m²"},
    }

    with (
        patch("api.main.fetch_hourly_weather", return_value=mock_weather),
        patch.object(main_module.model, "predict", return_value=[35000.0]),
    ):
        resp = client.get(
            f"/plants/CUSTOM01/predict/future?date={date_str}&hour=12",
            auth=AUTH,
        )

    assert resp.status_code == 200
    body = resp.json()
    assert body["plant_id"] == "CUSTOM01"
    assert body["installed_capacity_kw"] == 5000.0
    assert body["predicted_power_kw"] == 5000.0
    assert body["prediction_exceeds_capacity"] is True
    assert body["relative_humidity_percent"] is None
    assert any("exceeded installed capacity" in w.lower() for w in body["warnings"])
    assert any("baseline model approximation" in w.lower() for w in body["warnings"])


def test_future_prediction_requires_auth(client):
    tomorrow = (datetime.now(timezone.utc) + timedelta(days=1)).date().isoformat()
    resp = client.get(f"/plants/TEJAS001/predict/future?date={tomorrow}&hour=12")
    assert resp.status_code == 401


def test_future_prediction_rejects_past_date_and_past_local_hour(client):
    old_date = (datetime.now(timezone.utc) - timedelta(days=5)).date().isoformat()
    resp_old = client.get(
        f"/plants/TEJAS001/predict/future?date={old_date}&hour=12",
        auth=AUTH,
    )
    assert resp_old.status_code == 422

    # Plant-local timezone check for today's earlier hour
    ist = ZoneInfo("Asia/Kolkata")
    now_ist = datetime.now(ist)
    # If current IST hour > 0, hour 0 today is in the past; if hour == 0, yesterday 23:00 is past.
    if now_ist.hour > 0:
        past_local_date = now_ist.date().isoformat()
        past_local_hour = now_ist.hour - 1
    else:
        past_local_date = (now_ist.date() - timedelta(days=1)).isoformat()
        past_local_hour = 23

    mock_weather = {
        "source": "open-meteo",
        "forecast_time_local": f"{past_local_date}T{past_local_hour:02d}:00",
        "timezone": "Asia/Kolkata",
        "ambient_temperature_c": 26.0,
        "relative_humidity_percent": 50.0,
        "shortwave_radiation_w_m2": 300.0,
        "irradiation_kw_m2": 0.3,
        "units": {},
    }
    with patch("api.main.fetch_hourly_weather", return_value=mock_weather):
        resp_today_past = client.get(
            f"/plants/TEJAS001/predict/future?date={past_local_date}&hour={past_local_hour}",
            auth=AUTH,
        )
    assert resp_today_past.status_code == 422
    assert "future" in resp_today_past.json()["detail"].lower()


def test_future_prediction_invalid_query_params(client):
    tomorrow = (datetime.now(timezone.utc) + timedelta(days=1)).date().isoformat()

    assert client.get(
        f"/plants/TEJAS001/predict/future?date=2026-02-30&hour=12", auth=AUTH
    ).status_code == 422
    assert client.get(
        f"/plants/TEJAS001/predict/future?date={tomorrow}&hour=-1", auth=AUTH
    ).status_code == 422
    assert client.get(
        f"/plants/TEJAS001/predict/future?date={tomorrow}&hour=24", auth=AUTH
    ).status_code == 422
    assert client.get(
        f"/plants/TEJAS001/predict/future?date={tomorrow}&hour=noon", auth=AUTH
    ).status_code == 422


def test_future_prediction_unknown_plant_returns_404(client):
    tomorrow = (datetime.now(timezone.utc) + timedelta(days=1)).date().isoformat()
    resp = client.get(
        f"/plants/UNKNOWN99/predict/future?date={tomorrow}&hour=12",
        auth=AUTH,
    )
    assert resp.status_code == 404


def test_future_prediction_weather_failures_and_horizon_error(client):
    tomorrow = (datetime.now(timezone.utc) + timedelta(days=1)).date().isoformat()
    far_future = (datetime.now(timezone.utc) + timedelta(days=30)).date().isoformat()

    with patch(
        "api.main.fetch_hourly_weather",
        side_effect=WeatherServiceError("Requested date is outside horizon.", 422),
    ):
        resp_horizon = client.get(
            f"/plants/TEJAS001/predict/future?date={far_future}&hour=12",
            auth=AUTH,
        )
    assert resp_horizon.status_code == 422

    with patch(
        "api.main.fetch_hourly_weather",
        side_effect=WeatherServiceError("Weather service timed out.", 504),
    ):
        resp_timeout = client.get(
            f"/plants/TEJAS001/predict/future?date={tomorrow}&hour=12",
            auth=AUTH,
        )
    assert resp_timeout.status_code == 504

    missing_temp_weather = {
        "source": "open-meteo",
        "forecast_time_local": f"{tomorrow}T12:00",
        "timezone": "Asia/Kolkata",
        "ambient_temperature_c": None,
        "relative_humidity_percent": 40.0,
        "shortwave_radiation_w_m2": 500.0,
        "irradiation_kw_m2": 0.5,
        "units": {},
    }
    with patch("api.main.fetch_hourly_weather", return_value=missing_temp_weather):
        resp_missing = client.get(
            f"/plants/TEJAS001/predict/future?date={tomorrow}&hour=12",
            auth=AUTH,
        )
    assert resp_missing.status_code == 502


def test_automatic_prediction_endpoint_preserved(client):
    mock_current = {
        "source": "open-meteo",
        "observed_at_local": "2026-11-30T12:00",
        "timezone": "Asia/Kolkata",
        "ambient_temperature_c": 29.5,
        "relative_humidity_percent": 45.0,
        "shortwave_radiation_w_m2": 700.0,
        "irradiation_kw_m2": 0.7,
        "units": {},
    }
    with patch("api.main.fetch_current_weather", return_value=mock_current):
        resp = client.get("/plants/TEJAS001/predict/automatic", auth=AUTH)

    assert resp.status_code == 200
    body = resp.json()
    assert body["plant_capacity_kw"] == 10000.0
    assert body["timezone"] == "Asia/Kolkata"
    assert body["observed_at_local"] == "2026-11-30T12:00"
    assert "inputs_used" in body


def test_daily_hourly_predictions_returns_24_hours_and_peak(client, db_session):
    today_str = datetime.now(timezone.utc).date().isoformat()
    mock_daily = {
        "source": "open-meteo",
        "date": today_str,
        "timezone": "Asia/Kolkata",
        "hours": [
            {
                "time_local": f"{today_str}T{h:02d}:00",
                "hour": h,
                "ambient_temperature_c": 24.0 + (10.0 if 10 <= h <= 15 else 0.0),
                "relative_humidity_percent": 50.0,
                "shortwave_radiation_w_m2": 900.0 if h == 13 else (500.0 if 7 <= h <= 17 else 0.0),
                "irradiation_kw_m2": 0.9 if h == 13 else (0.5 if 7 <= h <= 17 else 0.0),
            }
            for h in range(24)
        ],
        "units": {"temperature": "°C", "humidity": "%", "radiation": "W/m²"},
    }

    counts_before = _table_counts(db_session)

    # Requires auth
    assert client.get("/plants/CUSTOM01/predict/hourly").status_code == 401

    with patch("api.main.fetch_daily_hourly_weather", return_value=mock_daily):
        resp = client.get("/plants/CUSTOM01/predict/hourly", auth=AUTH)

    assert resp.status_code == 200
    body = resp.json()
    assert body["plant_id"] == "CUSTOM01"
    assert body["installed_capacity_kw"] == 5000.0
    assert body["date"] == today_str
    assert body["timezone"] == "Asia/Kolkata"
    assert body["preview_only"] is True
    assert body["status"] == "ok"
    assert body["valid_hours_count"] == 24
    assert body["missing_hours_count"] == 0
    assert body["warning"] is None
    assert len(body["hourly_predictions"]) == 24
    assert [item["hour"] for item in body["hourly_predictions"]] == list(range(24))
    assert all(item["status"] == "predicted" and item["prediction_available"] is True for item in body["hourly_predictions"])
    assert body["peak_hour"] == 13
    assert body["peak_time_local"] == f"{today_str}T13:00"
    assert body["peak_power_kw"] == max(
        item["predicted_power_kw"] for item in body["hourly_predictions"]
    )
    assert all(
        0.0 <= item["predicted_power_kw"] <= 5000.0
        for item in body["hourly_predictions"]
    )
    # Must never write forecasts or readings
    assert _table_counts(db_session) == counts_before


def test_daily_hourly_predictions_preserves_24_slots_with_partial_missing_weather(client, db_session):
    today_str = datetime.now(timezone.utc).date().isoformat()
    hours = []
    for h in range(24):
        if h == 12:
            # Missing irradiation at hour 12
            hours.append(
                {
                    "time_local": f"{today_str}T{h:02d}:00",
                    "hour": h,
                    "ambient_temperature_c": 33.0,
                    "relative_humidity_percent": 40.0,
                    "shortwave_radiation_w_m2": None,
                    "irradiation_kw_m2": None,
                }
            )
        elif h == 14:
            # Missing ambient temperature at hour 14
            hours.append(
                {
                    "time_local": f"{today_str}T{h:02d}:00",
                    "hour": h,
                    "ambient_temperature_c": None,
                    "relative_humidity_percent": 42.0,
                    "shortwave_radiation_w_m2": 750.0,
                    "irradiation_kw_m2": 0.75,
                }
            )
        else:
            hours.append(
                {
                    "time_local": f"{today_str}T{h:02d}:00",
                    "hour": h,
                    "ambient_temperature_c": 26.0 + (6.0 if h == 13 else 0.0),
                    "relative_humidity_percent": 50.0,
                    "shortwave_radiation_w_m2": 900.0 if h == 13 else (400.0 if 7 <= h <= 17 else 0.0),
                    "irradiation_kw_m2": 0.9 if h == 13 else (0.4 if 7 <= h <= 17 else 0.0),
                }
            )

    mock_daily = {
        "source": "open-meteo",
        "date": today_str,
        "timezone": "America/New_York",
        "hours": hours,
        "units": {"temperature": "°C", "humidity": "%", "radiation": "W/m²"},
    }

    counts_before = _table_counts(db_session)
    with patch("api.main.fetch_daily_hourly_weather", return_value=mock_daily):
        resp = client.get("/plants/CUSTOM01/predict/hourly", auth=AUTH)

    assert resp.status_code == 200
    body = resp.json()
    assert body["timezone"] == "America/New_York"
    assert body["preview_only"] is True
    assert body["status"] == "partial_weather_data"
    assert body["valid_hours_count"] == 22
    assert body["missing_hours_count"] == 2
    assert body["warning"] is not None
    assert len(body["hourly_predictions"]) == 24
    assert [item["hour"] for item in body["hourly_predictions"]] == list(range(24))

    slot_12 = body["hourly_predictions"][12]
    assert slot_12["status"] == "missing_weather_data"
    assert slot_12["prediction_available"] is False
    assert slot_12["missing_fields"] == ["irradiation_kw_m2"]
    assert slot_12["predicted_power_kw"] is None
    assert slot_12["module_temperature_c"] is None

    slot_14 = body["hourly_predictions"][14]
    assert slot_14["status"] == "missing_weather_data"
    assert slot_14["prediction_available"] is False
    assert slot_14["missing_fields"] == ["ambient_temperature_c"]
    assert slot_14["predicted_power_kw"] is None

    valid_items = [item for item in body["hourly_predictions"] if item["prediction_available"]]
    assert len(valid_items) == 22
    assert body["peak_hour"] == 13
    assert body["peak_power_kw"] == max(item["predicted_power_kw"] for item in valid_items)
    assert _table_counts(db_session) == counts_before


def test_daily_hourly_predictions_handles_no_valid_predictions(client, db_session):
    today_str = datetime.now(timezone.utc).date().isoformat()
    mock_daily = {
        "source": "open-meteo",
        "date": today_str,
        "timezone": "Asia/Kolkata",
        "hours": [
            {
                "time_local": f"{today_str}T{h:02d}:00",
                "hour": h,
                "ambient_temperature_c": None,
                "relative_humidity_percent": 50.0,
                "shortwave_radiation_w_m2": None,
                "irradiation_kw_m2": None,
            }
            for h in range(24)
        ],
        "units": {"temperature": "°C", "humidity": "%", "radiation": "W/m²"},
    }

    counts_before = _table_counts(db_session)
    with patch("api.main.fetch_daily_hourly_weather", return_value=mock_daily):
        resp = client.get("/plants/TEJAS001/predict/hourly", auth=AUTH)

    assert resp.status_code == 200
    body = resp.json()
    assert body["timezone"] == "Asia/Kolkata"
    assert body["preview_only"] is True
    assert body["status"] == "no_valid_predictions"
    assert body["valid_hours_count"] == 0
    assert body["missing_hours_count"] == 24
    assert body["peak_power_kw"] is None
    assert body["peak_hour"] is None
    assert body["peak_time_local"] is None
    assert body["warning"] is not None
    assert len(body["hourly_predictions"]) == 24
    assert all(
        item["status"] == "missing_weather_data"
        and item["prediction_available"] is False
        and item["predicted_power_kw"] is None
        for item in body["hourly_predictions"]
    )
    assert _table_counts(db_session) == counts_before


def test_daily_hourly_predictions_unknown_plant_and_weather_error(client):
    assert client.get("/plants/MISSING99/predict/hourly", auth=AUTH).status_code == 404

    with patch(
        "api.main.fetch_daily_hourly_weather",
        side_effect=WeatherServiceError("Weather service timed out.", 504),
    ):
        resp = client.get("/plants/TEJAS001/predict/hourly", auth=AUTH)
    assert resp.status_code == 504
