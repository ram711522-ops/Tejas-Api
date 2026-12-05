"""Unit tests for weather.service (current and hourly Open-Meteo fetching)."""

from datetime import date, datetime, timedelta, timezone
from unittest.mock import Mock, patch

import pytest
import requests

from weather.service import (
    WeatherServiceError,
    fetch_current_weather,
    fetch_daily_hourly_weather,
    fetch_hourly_weather,
)


def _mock_response(status_code: int, payload=None, json_error: bool = False):
    response = Mock()
    response.status_code = status_code
    if json_error:
        response.json.side_effect = ValueError("Invalid JSON")
    else:
        response.json.return_value = payload
    return response


def test_fetch_hourly_weather_success():
    target = datetime.now(timezone.utc).date() + timedelta(days=1)
    date_str = target.isoformat()
    payload = {
        "timezone": "Asia/Kolkata",
        "hourly": {
            "time": [f"{date_str}T12:00", f"{date_str}T13:00", f"{date_str}T14:00"],
            "temperature_2m": [30.1, 32.5, 31.8],
            "relative_humidity_2m": [48, 42, 44],
            "shortwave_radiation": [780.0, 845.5, 710.0],
        },
        "hourly_units": {
            "temperature_2m": "°C",
            "relative_humidity_2m": "%",
            "shortwave_radiation": "W/m²",
        },
    }

    with patch("weather.service.requests.get", return_value=_mock_response(200, payload)) as mock_get:
        result = fetch_hourly_weather(18.52, 73.85, target, 13)

    assert mock_get.called
    called_params = mock_get.call_args.kwargs["params"]
    assert called_params["start_date"] == date_str
    assert called_params["end_date"] == date_str
    assert called_params["timezone"] == "auto"

    assert result["source"] == "open-meteo"
    assert result["forecast_time_local"] == f"{date_str}T13:00"
    assert result["timezone"] == "Asia/Kolkata"
    assert result["ambient_temperature_c"] == 32.5
    assert result["relative_humidity_percent"] == 42.0
    assert result["shortwave_radiation_w_m2"] == 845.5
    assert result["irradiation_kw_m2"] == 0.8455


def test_fetch_hourly_weather_invalid_coordinates():
    with pytest.raises(WeatherServiceError) as exc_info:
        fetch_hourly_weather(95.0, 73.85, date(2026, 12, 1), 12)
    assert exc_info.value.status_code == 422


def test_fetch_hourly_weather_invalid_date_and_hour():
    with pytest.raises(WeatherServiceError) as exc_date:
        fetch_hourly_weather(18.5, 73.8, "2026-02-30", 12)
    assert exc_date.value.status_code == 422

    with pytest.raises(WeatherServiceError) as exc_hour:
        fetch_hourly_weather(18.5, 73.8, date(2026, 12, 1), 24)
    assert exc_hour.value.status_code == 422


def test_fetch_hourly_weather_out_of_horizon_400_returns_422():
    far_future = datetime.now(timezone.utc).date() + timedelta(days=30)
    err_payload = {
        "error": True,
        "reason": "Parameter 'start_date' is out of allowed range.",
    }
    with patch("weather.service.requests.get", return_value=_mock_response(400, err_payload)):
        with pytest.raises(WeatherServiceError) as exc_info:
            fetch_hourly_weather(18.5, 73.8, far_future, 12)
    assert exc_info.value.status_code == 422
    assert "horizon" in exc_info.value.message.lower()


def test_fetch_hourly_weather_timeout_and_request_error():
    target = datetime.now(timezone.utc).date() + timedelta(days=1)

    with patch("weather.service.requests.get", side_effect=requests.exceptions.Timeout):
        with pytest.raises(WeatherServiceError) as exc_timeout:
            fetch_hourly_weather(18.5, 73.8, target, 12)
    assert exc_timeout.value.status_code == 504

    with patch(
        "weather.service.requests.get",
        side_effect=requests.exceptions.ConnectionError("unreachable"),
    ):
        with pytest.raises(WeatherServiceError) as exc_net:
            fetch_hourly_weather(18.5, 73.8, target, 12)
    assert exc_net.value.status_code == 502


def test_fetch_hourly_weather_missing_hour_or_usable_values():
    target = datetime.now(timezone.utc).date() + timedelta(days=1)
    date_str = target.isoformat()

    missing_slot = {
        "timezone": "Asia/Kolkata",
        "hourly": {
            "time": [f"{date_str}T12:00"],
            "temperature_2m": [30.0],
            "relative_humidity_2m": [40],
            "shortwave_radiation": [500.0],
        },
    }
    with patch("weather.service.requests.get", return_value=_mock_response(200, missing_slot)):
        with pytest.raises(WeatherServiceError) as exc_missing:
            fetch_hourly_weather(18.5, 73.8, target, 15)
    assert exc_missing.value.status_code == 502

    all_null = {
        "timezone": "Asia/Kolkata",
        "hourly": {
            "time": [f"{date_str}T13:00"],
            "temperature_2m": [None],
            "relative_humidity_2m": [None],
            "shortwave_radiation": [None],
        },
    }
    with patch("weather.service.requests.get", return_value=_mock_response(200, all_null)):
        with pytest.raises(WeatherServiceError) as exc_null:
            fetch_hourly_weather(18.5, 73.8, target, 13)
    assert exc_null.value.status_code == 502


def test_fetch_current_weather_preserved():
    payload = {
        "timezone": "Asia/Kolkata",
        "current": {
            "time": "2026-11-30T12:00",
            "temperature_2m": 29.4,
            "relative_humidity_2m": 50,
            "shortwave_radiation": 600.0,
        },
        "current_units": {},
    }
    with patch("weather.service.requests.get", return_value=_mock_response(200, payload)):
        result = fetch_current_weather(18.5, 73.8)
    assert result["observed_at_local"] == "2026-11-30T12:00"
    assert result["irradiation_kw_m2"] == 0.6


def test_fetch_daily_hourly_weather_returns_24_slots():
    today_str = datetime.now(timezone.utc).date().isoformat()
    payload = {
        "timezone": "Asia/Kolkata",
        "hourly": {
            "time": [f"{today_str}T{h:02d}:00" for h in range(24)],
            "temperature_2m": [25.0 + (h % 8) for h in range(24)],
            "relative_humidity_2m": [50 for _ in range(24)],
            "shortwave_radiation": [800.0 if h == 12 else 100.0 for h in range(24)],
        },
        "hourly_units": {"temperature_2m": "°C", "relative_humidity_2m": "%", "shortwave_radiation": "W/m²"},
    }
    with patch("weather.service.requests.get", return_value=_mock_response(200, payload)) as mock_get:
        result = fetch_daily_hourly_weather(18.5, 73.8)
    assert mock_get.call_args.kwargs["params"]["forecast_days"] == 1
    assert result["date"] == today_str
    assert result["timezone"] == "Asia/Kolkata"
    assert len(result["hours"]) == 24
    assert result["hours"][12]["irradiation_kw_m2"] == 0.8


def test_fetch_daily_hourly_weather_pads_missing_slots_to_24():
    today_str = datetime.now(timezone.utc).date().isoformat()
    payload = {
        "timezone": "Asia/Kolkata",
        "hourly": {
            "time": [f"{today_str}T10:00", f"{today_str}T12:00"],
            "temperature_2m": [30.0, 32.0],
            "relative_humidity_2m": [45, 40],
            "shortwave_radiation": [600.0, 850.0],
        },
        "hourly_units": {},
    }
    with patch("weather.service.requests.get", return_value=_mock_response(200, payload)):
        result = fetch_daily_hourly_weather(18.5, 73.8)
    assert len(result["hours"]) == 24
    assert [h["hour"] for h in result["hours"]] == list(range(24))
    assert result["hours"][10]["ambient_temperature_c"] == 30.0
    assert result["hours"][11]["ambient_temperature_c"] is None
    assert result["hours"][11]["irradiation_kw_m2"] is None
