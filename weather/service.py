"""
Fetches current and hourly forecast weather from Open-Meteo (no API key needed).
This file only talks to Open-Meteo. It does not touch the database.
"""

from datetime import date, datetime, timedelta, timezone
import logging
import math

import requests

logger = logging.getLogger("tejas.weather")

OPEN_METEO_URL = "https://api.open-meteo.com/v1/forecast"
REQUEST_TIMEOUT_SECONDS = 10


class WeatherServiceError(Exception):
    """Raised for weather problems. Carries a safe message and an HTTP status."""

    def __init__(self, message: str, status_code: int = 502):
        super().__init__(message)
        self.message = message
        self.status_code = status_code


def _clean_number(value):
    """Return a finite float, or None if the value is missing or invalid."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    value = float(value)
    return value if math.isfinite(value) else None


def _validate_coordinates(latitude, longitude) -> tuple[float, float]:
    """Validate and normalize plant latitude/longitude coordinates."""
    lat = _clean_number(latitude)
    lon = _clean_number(longitude)

    if lat is None or lon is None:
        raise WeatherServiceError("Plant has no valid coordinates.", 422)
    if not (-90 <= lat <= 90) or not (-180 <= lon <= 180):
        raise WeatherServiceError("Plant coordinates are out of range.", 422)

    return lat, lon


def _request_open_meteo(
    params: dict,
    *,
    target_date: date | None = None,
) -> dict:
    """Perform an Open-Meteo forecast GET request and return parsed JSON."""
    try:
        response = requests.get(
            OPEN_METEO_URL, params=params, timeout=REQUEST_TIMEOUT_SECONDS
        )
    except requests.exceptions.Timeout:
        logger.warning("Open-Meteo request timed out")
        raise WeatherServiceError("Weather service timed out.", 504) from None
    except requests.exceptions.RequestException:
        logger.exception("Open-Meteo request failed")
        raise WeatherServiceError("Could not reach the weather service.", 502) from None

    if response.status_code == 400 and target_date is not None:
        reason = ""
        try:
            err_body = response.json()
            if isinstance(err_body, dict):
                reason = str(err_body.get("reason") or "")
        except (ValueError, TypeError):
            reason = ""
        logger.warning("Open-Meteo rejected hourly forecast request: %s", reason)
        if target_date < datetime.now(timezone.utc).date():
            raise WeatherServiceError(
                "Target date and hour must be in the future.",
                422,
            )
        raise WeatherServiceError(
            "Requested date is outside the available Open-Meteo forecast horizon "
            "(up to 16 days ahead).",
            422,
        )

    if response.status_code != 200:
        logger.warning("Open-Meteo returned status %s", response.status_code)
        raise WeatherServiceError("Weather service returned an error.", 502)

    try:
        body = response.json()
    except (ValueError, TypeError):
        logger.exception("Invalid Open-Meteo JSON response")
        raise WeatherServiceError("Weather service returned invalid data.", 502) from None

    if not isinstance(body, dict):
        raise WeatherServiceError("Weather service returned invalid data.", 502)

    return body


def fetch_current_weather(latitude, longitude) -> dict:
    lat, lon = _validate_coordinates(latitude, longitude)

    params = {
        "latitude": lat,
        "longitude": lon,
        "current": "temperature_2m,relative_humidity_2m,shortwave_radiation",
        "timezone": "auto",
    }

    body = _request_open_meteo(params)

    try:
        current = body["current"]
        units = body.get("current_units", {})
    except (KeyError, TypeError):
        logger.exception("Invalid Open-Meteo response")
        raise WeatherServiceError("Weather service returned invalid data.", 502) from None

    temperature = _clean_number(current.get("temperature_2m"))
    humidity = _clean_number(current.get("relative_humidity_2m"))
    radiation = _clean_number(current.get("shortwave_radiation"))

    if temperature is None and humidity is None and radiation is None:
        raise WeatherServiceError("Weather service returned no usable values.", 502)

    return {
        "source": "open-meteo",
        "observed_at_local": current.get("time"),
        "timezone": body.get("timezone"),
        "ambient_temperature_c": temperature,
        "relative_humidity_percent": humidity,
        "shortwave_radiation_w_m2": radiation,
        # Plain unit conversion (W/m2 -> kW/m2) to match the model's
        # IRRADIATION scale. Still an estimate, not a panel sensor reading.
        "irradiation_kw_m2": round(radiation / 1000, 4) if radiation is not None else None,
        "units": {
            "temperature": units.get("temperature_2m", "°C"),
            "humidity": units.get("relative_humidity_2m", "%"),
            "radiation": units.get("shortwave_radiation", "W/m²"),
        },
    }


def fetch_hourly_weather(
    latitude,
    longitude,
    target_date: date | str,
    hour: int,
) -> dict:
    """Fetch hourly Open-Meteo weather for a specific local date and hour (0-23)."""
    lat, lon = _validate_coordinates(latitude, longitude)

    if isinstance(target_date, str):
        try:
            target_date = date.fromisoformat(target_date.strip())
        except ValueError:
            raise WeatherServiceError(
                "Target date must be a valid YYYY-MM-DD date.", 422
            ) from None
    elif not isinstance(target_date, date):
        raise WeatherServiceError("Target date must be a valid YYYY-MM-DD date.", 422)

    if isinstance(hour, bool) or not isinstance(hour, int) or not (0 <= hour <= 23):
        raise WeatherServiceError(
            "Target hour must be an integer between 0 and 23.", 422
        )

    date_str = target_date.isoformat()
    params = {
        "latitude": lat,
        "longitude": lon,
        "hourly": "temperature_2m,relative_humidity_2m,shortwave_radiation",
        "start_date": date_str,
        "end_date": date_str,
        "timezone": "auto",
    }

    body = _request_open_meteo(params, target_date=target_date)

    hourly = body.get("hourly")
    if not isinstance(hourly, dict):
        logger.warning("Open-Meteo hourly payload missing 'hourly' object")
        raise WeatherServiceError("Weather service returned invalid hourly data.", 502)

    times = hourly.get("time")
    temps = hourly.get("temperature_2m")
    humidities = hourly.get("relative_humidity_2m")
    radiations = hourly.get("shortwave_radiation")
    units = body.get("hourly_units") if isinstance(body.get("hourly_units"), dict) else {}

    if not isinstance(times, list) or not isinstance(temps, list) or not isinstance(radiations, list):
        raise WeatherServiceError("Weather service returned incomplete hourly series.", 502)

    target_slot = f"{date_str}T{hour:02d}:00"
    try:
        idx = times.index(target_slot)
    except ValueError:
        if target_date > datetime.now(timezone.utc).date() + timedelta(days=14):
            raise WeatherServiceError(
                "Requested date is outside the available Open-Meteo forecast horizon.",
                422,
            ) from None
        raise WeatherServiceError(
            "Weather service did not return hourly data for the requested date and hour.",
            502,
        ) from None

    if idx >= len(temps) or idx >= len(radiations):
        raise WeatherServiceError(
            "Weather service returned mismatched hourly data.", 502
        )

    temperature = _clean_number(temps[idx])
    humidity = (
        _clean_number(humidities[idx])
        if isinstance(humidities, list) and idx < len(humidities)
        else None
    )
    radiation = _clean_number(radiations[idx])

    if temperature is None and humidity is None and radiation is None:
        raise WeatherServiceError(
            "Weather service returned no usable values for the requested hour.", 502
        )

    return {
        "source": "open-meteo",
        "forecast_time_local": times[idx],
        "timezone": body.get("timezone"),
        "ambient_temperature_c": temperature,
        "relative_humidity_percent": humidity,
        "shortwave_radiation_w_m2": radiation,
        "irradiation_kw_m2": round(radiation / 1000, 4) if radiation is not None else None,
        "units": {
            "temperature": units.get("temperature_2m", "°C"),
            "humidity": units.get("relative_humidity_2m", "%"),
            "radiation": units.get("shortwave_radiation", "W/m²"),
        },
    }


def fetch_daily_hourly_weather(
    latitude,
    longitude,
    target_date: date | str | None = None,
) -> dict:
    """Fetch all 24 hourly Open-Meteo weather slots for a plant's local day."""
    lat, lon = _validate_coordinates(latitude, longitude)

    parsed_date: date | None = None
    if isinstance(target_date, str):
        try:
            parsed_date = date.fromisoformat(target_date.strip())
        except ValueError:
            raise WeatherServiceError(
                "Target date must be a valid YYYY-MM-DD date.", 422
            ) from None
    elif isinstance(target_date, date):
        parsed_date = target_date
    elif target_date is not None:
        raise WeatherServiceError("Target date must be a valid YYYY-MM-DD date.", 422)

    params = {
        "latitude": lat,
        "longitude": lon,
        "hourly": "temperature_2m,relative_humidity_2m,shortwave_radiation",
        "timezone": "auto",
    }
    if parsed_date is not None:
        date_str = parsed_date.isoformat()
        params["start_date"] = date_str
        params["end_date"] = date_str
    else:
        params["forecast_days"] = 1

    body = _request_open_meteo(params, target_date=parsed_date)

    hourly = body.get("hourly")
    if not isinstance(hourly, dict):
        logger.warning("Open-Meteo daily hourly payload missing 'hourly' object")
        raise WeatherServiceError("Weather service returned invalid hourly data.", 502)

    times = hourly.get("time")
    temps = hourly.get("temperature_2m")
    humidities = hourly.get("relative_humidity_2m")
    radiations = hourly.get("shortwave_radiation")
    units = body.get("hourly_units") if isinstance(body.get("hourly_units"), dict) else {}

    if not isinstance(times, list) or not isinstance(temps, list) or not isinstance(radiations, list):
        raise WeatherServiceError("Weather service returned incomplete hourly series.", 502)

    slots_by_hour: dict[int, dict] = {}
    first_date: str | None = None
    for idx, time_str in enumerate(times):
        if not isinstance(time_str, str) or "T" not in time_str:
            continue
        date_part, time_part = time_str.split("T", 1)
        if first_date is None and date_part:
            first_date = date_part
        try:
            hour_val = int(time_part.split(":", 1)[0])
        except ValueError:
            continue
        if not (0 <= hour_val <= 23) or hour_val in slots_by_hour:
            continue

        temp = _clean_number(temps[idx]) if idx < len(temps) else None
        hum = (
            _clean_number(humidities[idx])
            if isinstance(humidities, list) and idx < len(humidities)
            else None
        )
        rad = _clean_number(radiations[idx]) if idx < len(radiations) else None

        slots_by_hour[hour_val] = {
            "time_local": time_str,
            "hour": hour_val,
            "ambient_temperature_c": temp,
            "relative_humidity_percent": hum,
            "shortwave_radiation_w_m2": rad,
            "irradiation_kw_m2": round(rad / 1000, 4) if rad is not None else None,
        }

    if not slots_by_hour:
        raise WeatherServiceError(
            "Weather service returned no usable hourly slots.", 502
        )

    resolved_date = parsed_date.isoformat() if parsed_date is not None else first_date
    hours = [
        slots_by_hour.get(
            h,
            {
                "time_local": f"{resolved_date}T{h:02d}:00",
                "hour": h,
                "ambient_temperature_c": None,
                "relative_humidity_percent": None,
                "shortwave_radiation_w_m2": None,
                "irradiation_kw_m2": None,
            },
        )
        for h in range(24)
    ]

    return {
        "source": "open-meteo",
        "date": resolved_date,
        "timezone": body.get("timezone"),
        "hours": hours,
        "units": {
            "temperature": units.get("temperature_2m", "°C"),
            "humidity": units.get("relative_humidity_2m", "%"),
            "radiation": units.get("shortwave_radiation", "W/m²"),
        },
    }