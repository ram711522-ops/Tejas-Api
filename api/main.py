import logging
import math
import os
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

import pandas as pd
from dotenv import load_dotenv

from fastapi import Depends, FastAPI, HTTPException, Query, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from alerts.router import router as alerts_router
from api.auth import authenticate_user
from api.ml_engine import (
    CONFIG_PATH,
    MODEL_PATH,
    MODEL_VERSION,
    PLANT_IDS,
    PLANT_MODEL_CODES,
    PROJECT_DIR,
    SolarInput,
    config,
    model,
    run_scaled_prediction as _run_scaled_prediction,
)
from forecasts.router import create_forecast, router as forecasts_router
from forecasts.schemas import ForecastCreate
from plants.database import check_database_connection, get_db
from plants.router import (
    get_plant_or_404,
    raise_database_error,
    router as plants_router,
)
from readings.router import router as readings_router
from suitability.router import router as suitability_router
from weather.router import router as weather_router
from weather.service import (
    WeatherServiceError,
    fetch_current_weather,
    fetch_daily_hourly_weather,
    fetch_hourly_weather,
)


# --------------------------------------------------
# 1. Logging and paths
# --------------------------------------------------

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger("tejas.api")

BASE_DIR = Path(__file__).resolve().parent

load_dotenv(PROJECT_DIR / ".env")


# --------------------------------------------------
# 2. Authentication configuration
# --------------------------------------------------

if not os.getenv("API_USERNAME") or not os.getenv("API_PASSWORD"):
    raise RuntimeError(
        "API_USERNAME and API_PASSWORD must be configured in the .env file"
    )


# --------------------------------------------------
# 4. Create FastAPI application
# --------------------------------------------------

app = FastAPI(
    title="TEJAS Solar Prediction API",
    description="Solar power prediction and deviation detection",
    version="1.2",
)

allowed_origins = [
    origin.strip()
    for origin in os.getenv(
        "CORS_ORIGINS",
        "http://localhost:5173,http://127.0.0.1:5173,http://172.20.10.4:5173",
    ).split(",")
    if origin.strip()
]

app.add_middleware(
    CORSMiddleware,
    allow_origins=allowed_origins,
    allow_methods=["GET", "POST", "PUT", "DELETE", "OPTIONS"],
    allow_headers=["Content-Type", "Authorization"],
)


# --------------------------------------------------
# 5. Safe validation error handler
# --------------------------------------------------

@app.exception_handler(RequestValidationError)
async def validation_error_handler(request: Request, exc: RequestValidationError):
    problems = [
        {
            "loc": list(error["loc"]),
            "msg": error["msg"],
            "type": error["type"],
        }
        for error in exc.errors()
    ]
    return JSONResponse(status_code=422, content={"detail": problems})


# SolarInput & _run_scaled_prediction imported from api.ml_engine


# --------------------------------------------------
# 7. Home and health endpoints (public)
# --------------------------------------------------

@app.get("/")
def home():
    return {"message": "TEJAS Solar Prediction API is running"}


@app.get("/health")
def health():
    return {
        "status": "ok",
        "model_loaded": model is not None,
        "model_features": len(config["features"]),
        "database": check_database_connection(),
    }


# --------------------------------------------------
# 8. Manual prediction endpoint (unchanged behaviour)
# --------------------------------------------------

@app.post("/predict")
def predict(
    data: SolarInput,
    username: str = Depends(authenticate_user),
):
    try:
        input_data = pd.DataFrame(
            [{feature: getattr(data, feature) for feature in config["features"]}]
        )

        raw_prediction = float(model.predict(input_data)[0])

        if not math.isfinite(raw_prediction):
            raise ValueError("Model returned an invalid prediction")

        predicted_power = max(0.0, raw_prediction)

        result = {
            "plant_code": data.plant_code,
            "predicted_power_kw": round(predicted_power, 2),
        }

        # Optional deviation detection (only when actual_power is supplied).
        if data.actual_power is not None:
            plant_id = PLANT_IDS[data.plant_code]

            residual = data.actual_power - predicted_power
            threshold = config["deviation_thresholds_kw"][plant_id]
            center = config["residual_center_kw"][plant_id]

            daytime = data.IRRADIATION > config["daytime_irradiation"]

            threshold_deviation = abs(residual - center) > threshold

            relative_deviation = (
                predicted_power >= config["relative_rule"]["min_predicted_kw"]
                and data.actual_power
                < config["relative_rule"]["ratio"] * predicted_power
            )

            result.update(
                {
                    "actual_power_kw": data.actual_power,
                    "residual_kw": round(residual, 2),
                    "daytime": daytime,
                    "deviation_detected": daytime
                    and (threshold_deviation or relative_deviation),
                }
            )

        return result

    except Exception:
        logger.exception("Prediction failed")
        raise HTTPException(
            status_code=500,
            detail="Prediction failed. Please try again later.",
        )


# --------------------------------------------------
# 9. Automatic prediction (shared helper + GET preview + POST save)
# --------------------------------------------------
# MODULE_TEMPERATURE is NOT measured. It is ESTIMATED from ambient
# temperature and irradiation with a linear formula
# (1.026476 * ambient + 28.363679 * irradiation - 2.138474).
#
# SCALE: the model predicts whole-plant AC power at the size of the plant
# it was TRAINED on (about 20-29 MW). To report power for the registered
# plant, the raw output is converted to a capacity factor using
# "training_capacity_kw" from models/model_config.json (the 99th percentile
# of the training plant's output) and scaled to the registered plant's
# installed capacity. This is an APPROXIMATION, not a calibrated forecast.
# The final value is also limited to the installed capacity.

def _load_plant_for_prediction(plant_id: str, db: Session) -> dict:
    """Fetch registered plant metadata for prediction (404 if missing)."""
    try:
        plant = get_plant_or_404(db, plant_id)
        return {
            "plant_name": plant.plant_name,
            "latitude": plant.latitude,
            "longitude": plant.longitude,
            "capacity_kw": float(plant.installed_capacity_mw) * 1000,
        }
    except SQLAlchemyError as error:
        raise_database_error(db, error, "reading a plant for prediction")


def _compute_automatic_prediction(plant_id: str, db: Session):
    """Shared pipeline for GET (preview) and POST (save).

    Returns (result_dict, local_time). Raises HTTPException on any failure,
    so callers never get a half-finished prediction. Never writes to the DB.
    """
    plant_info = _load_plant_for_prediction(plant_id, db)
    plant_name = plant_info["plant_name"]
    latitude = plant_info["latitude"]
    longitude = plant_info["longitude"]
    capacity_kw = plant_info["capacity_kw"]

    # Current weather at the plant's stored coordinates
    try:
        weather = fetch_current_weather(latitude, longitude)
    except WeatherServiceError as error:
        raise HTTPException(status_code=error.status_code, detail=error.message)

    ambient = weather["ambient_temperature_c"]
    irradiation = weather["irradiation_kw_m2"]

    if ambient is None or irradiation is None:
        raise HTTPException(
            status_code=502,
            detail="Weather data is missing temperature or radiation.",
        )

    # Time features from the plant's LOCAL observation time
    # (decimal hour, the same encoding used in training)
    try:
        observed_at = datetime.fromisoformat(weather["observed_at_local"])
        local_time = observed_at.replace(tzinfo=ZoneInfo(weather["timezone"]))
    except Exception:
        raise HTTPException(
            status_code=502,
            detail="Weather observation time is invalid.",
        )

    hour_decimal = local_time.hour + local_time.minute / 60
    pred = _run_scaled_prediction(
        plant_id=plant_id,
        capacity_kw=capacity_kw,
        ambient=ambient,
        irradiation=irradiation,
        hour_decimal=hour_decimal,
    )

    result = {
        "plant_id": plant_id,
        "plant_name": plant_name,
        "model_plant_code": pred["model_plant_code"],
        "plant_capacity_kw": round(capacity_kw, 2),
        # Raw output is at the TRAINING plant's scale. Do not read it as
        # this plant's power.
        "raw_model_prediction_kw": round(pred["raw_prediction"], 2),
        "training_plant_id": pred["training_plant_id"],
        "training_capacity_kw": pred["training_capacity_kw"],
        "capacity_factor": round(pred["capacity_factor"], 4),
        "scaled_prediction_kw": round(pred["scaled_prediction"], 2),
        "predicted_power_kw": round(pred["limited_prediction"], 2),
        # True when the scaled value had to be clipped to installed capacity.
        # Clipping is a safeguard, not calibration.
        "prediction_exceeds_capacity": pred["prediction_exceeds_capacity"],
        "scaling_note": (
            "Raw model output was converted to a capacity factor using the "
            "training plant's reference output and scaled to this plant's "
            "installed capacity. This is an approximation."
        ),
        "weather_source": weather["source"],
        "observed_at_local": weather["observed_at_local"],
        "timezone": weather["timezone"],
        "inputs_used": {
            "plant_code": {
                "value": pred["model_plant_code"],
                "source": (
                    "Mapped from registered plant ID"
                    if pred["is_mapped_plant"]
                    else f"Defaulted to training plant {pred['training_plant_id']} baseline"
                ),
            },
            "AMBIENT_TEMPERATURE": {
                "value": ambient,
                "unit": "°C",
                "source": "Open-Meteo weather data",
            },
            "IRRADIATION": {
                "value": irradiation,
                "unit": "kW/m²",
                "source": "Open-Meteo shortwave radiation",
            },
            "MODULE_TEMPERATURE": {
                "value": round(pred["module_temperature"], 2),
                "unit": "°C",
                "source": "Estimated, not measured",
                "method": "1.026476 × ambient + 28.363679 × irradiation - 2.138474",
            },
            "hour_sin": {
                "value": round(pred["hour_sin"], 6),
                "source": "Calculated from local observation time",
            },
            "hour_cos": {
                "value": round(pred["hour_cos"], 6),
                "source": "Calculated from local observation time",
            },
        },
    }
    result["explanation"] = _build_future_prediction_explanation(
        predicted_power_kw=result["predicted_power_kw"],
        installed_capacity_kw=capacity_kw,
        capacity_factor=result["capacity_factor"],
        irradiation_kw_m2=irradiation,
        ambient_temperature_c=ambient,
        module_temperature_c=round(pred["module_temperature"], 2),
        relative_humidity_percent=weather.get("relative_humidity_percent"),
        prediction_exceeds_capacity=pred["prediction_exceeds_capacity"],
    )
    return result, local_time


def _build_future_prediction_explanation(
    *,
    predicted_power_kw: float,
    installed_capacity_kw: float,
    capacity_factor: float,
    irradiation_kw_m2: float,
    ambient_temperature_c: float,
    module_temperature_c: float,
    relative_humidity_percent: float | None,
    prediction_exceeds_capacity: bool,
) -> dict:
    """Build a factual, engineer-friendly explanation from forecast inputs and output."""
    predicted_mw = predicted_power_kw / 1000.0
    capacity_pct = (
        (predicted_power_kw / installed_capacity_kw) * 100.0
        if installed_capacity_kw > 0
        else capacity_factor * 100.0
    )

    factors: list[dict[str, str]] = []

    if irradiation_kw_m2 <= 0:
        irrad_text = (
            f"Solar irradiation: {irradiation_kw_m2:.3f} kW/m² (no sunlight at this hour), "
            "leaving no solar energy available for generation. Lower irradiation reduces expected generation."
        )
    elif irradiation_kw_m2 <= config["daytime_irradiation"]:
        irrad_text = (
            f"Solar irradiation: {irradiation_kw_m2:.3f} kW/m² (very low irradiance), "
            "which limits available solar energy. Lower irradiation generally reduces expected generation."
        )
    elif irradiation_kw_m2 < 0.35:
        irrad_text = (
            f"Solar irradiation: {irradiation_kw_m2:.3f} kW/m² (low to moderate irradiance), "
            "providing limited solar energy for generation. Lower irradiation generally reduces expected output compared with peak sun hours."
        )
    elif irradiation_kw_m2 < 0.70:
        irrad_text = (
            f"Solar irradiation: {irradiation_kw_m2:.3f} kW/m², providing reasonable solar energy for generation. "
            "Higher irradiation generally supports higher generation."
        )
    else:
        irrad_text = (
            f"Solar irradiation: {irradiation_kw_m2:.3f} kW/m² (strong irradiance), "
            "providing abundant solar energy that supports higher expected generation."
        )

    factors.append({"key": "irradiation", "label": "Solar Irradiation", "detail": irrad_text})

    factors.append(
        {
            "key": "ambient_temperature",
            "label": "Ambient Temperature",
            "detail": f"Ambient temperature: {ambient_temperature_c:.1f}°C.",
        }
    )

    if module_temperature_c >= 45.0:
        module_note = "Elevated module temperatures generally reduce solar panel efficiency."
    elif module_temperature_c >= 30.0:
        module_note = "Higher module temperature can reduce solar panel efficiency."
    else:
        module_note = (
            "Cooler module temperatures are generally favorable for panel efficiency, "
            "whereas higher module temperatures reduce efficiency."
        )

    factors.append(
        {
            "key": "module_temperature",
            "label": "Estimated Module Temperature",
            "detail": f"Estimated module temperature: {module_temperature_c:.1f}°C. {module_note}",
        }
    )

    if relative_humidity_percent is not None:
        if relative_humidity_percent >= 75.0:
            humidity_note = "reflecting humid forecast conditions at the plant site."
        else:
            humidity_note = "reflecting the forecast atmospheric moisture conditions for this hour."
        factors.append(
            {
                "key": "humidity",
                "label": "Relative Humidity",
                "detail": f"Relative humidity: {relative_humidity_percent:.0f}%, {humidity_note}",
            }
        )

    factors.append(
        {
            "key": "installed_capacity",
            "label": "Installed Capacity",
            "detail": f"Installed capacity: {installed_capacity_kw:,.0f} kW ({installed_capacity_kw / 1000.0:.2f} MW).",
        }
    )

    if prediction_exceeds_capacity:
        cf_detail = (
            f"Capacity factor: {capacity_pct:.1f}% — {predicted_power_kw:,.2f} kW from a "
            f"{installed_capacity_kw:,.0f} kW plant (the scaled prediction exceeded the rated limit and was capped at installed capacity)."
        )
    else:
        cf_detail = (
            f"Capacity factor: {capacity_pct:.1f}% — {predicted_power_kw:,.2f} kW from a "
            f"{installed_capacity_kw:,.0f} kW plant represents approximately {capacity_pct:.1f}% of installed capacity."
        )
    factors.append({"key": "capacity_factor", "label": "Capacity Factor", "detail": cf_detail})

    if irradiation_kw_m2 <= config["daytime_irradiation"]:
        weather_summary = (
            f"With minimal or zero solar irradiation ({irradiation_kw_m2:.3f} kW/m²) at this hour, "
            "very little or no solar generation is expected."
        )
    else:
        weather_summary = (
            f"The available solar irradiation ({irradiation_kw_m2:.3f} kW/m²) supports generation, "
            f"while module temperature ({module_temperature_c:.1f}°C) may affect panel efficiency."
        )

    cap_summary = (
        f" The scaled output exceeded the plant's rated limit and was capped at {installed_capacity_kw:,.0f} kW."
        if prediction_exceeds_capacity
        else ""
    )

    summary = (
        f"The model predicts approximately {predicted_mw:.2f} MW ({predicted_power_kw:,.2f} kW) "
        f"based on the forecast weather conditions and patterns learned by the SVR model. "
        f"{weather_summary} The prediction represents approximately {capacity_pct:.1f}% of the plant's installed capacity.{cap_summary}"
    )

    return {
        "title": "Why This Prediction?",
        "summary": summary,
        "factors": factors,
    }


def _compute_future_prediction(
    plant_id: str,
    target_date: date,
    target_hour: int,
    db: Session,
) -> dict:
    """Compute a read-only future solar power preview for a target local date & hour."""
    plant_info = _load_plant_for_prediction(plant_id, db)
    plant_name = plant_info["plant_name"]
    latitude = plant_info["latitude"]
    longitude = plant_info["longitude"]
    capacity_kw = plant_info["capacity_kw"]

    # Reject dates strictly before yesterday UTC immediately without calling Open-Meteo.
    if target_date < datetime.now(timezone.utc).date() - timedelta(days=1):
        raise HTTPException(
            status_code=422,
            detail="Target date and hour must be in the future (plant local time).",
        )

    try:
        weather = fetch_hourly_weather(latitude, longitude, target_date, target_hour)
    except WeatherServiceError as error:
        raise HTTPException(status_code=error.status_code, detail=error.message)

    tz_name = weather.get("timezone")
    if not isinstance(tz_name, str) or not tz_name.strip():
        raise HTTPException(
            status_code=502,
            detail="Weather service did not return the plant's local timezone.",
        )

    try:
        plant_tz = ZoneInfo(tz_name)
    except Exception:
        raise HTTPException(
            status_code=502,
            detail="Weather service returned an invalid timezone.",
        )

    target_local = datetime(
        target_date.year,
        target_date.month,
        target_date.day,
        target_hour,
        0,
        tzinfo=plant_tz,
    )
    now_local = datetime.now(plant_tz)
    if target_local <= now_local:
        raise HTTPException(
            status_code=422,
            detail="Target date and hour must be in the future (plant local time).",
        )

    ambient = weather["ambient_temperature_c"]
    irradiation = weather["irradiation_kw_m2"]
    radiation = weather["shortwave_radiation_w_m2"]
    humidity = weather["relative_humidity_percent"]

    if ambient is None or irradiation is None or radiation is None:
        raise HTTPException(
            status_code=502,
            detail="Weather data is missing temperature or radiation for the requested hour.",
        )

    pred = _run_scaled_prediction(
        plant_id=plant_id,
        capacity_kw=capacity_kw,
        ambient=ambient,
        irradiation=irradiation,
        hour_decimal=float(target_hour),
    )

    warnings: list[str] = []
    if pred["prediction_exceeds_capacity"]:
        warnings.append(
            f"Predicted generation ({round(pred['scaled_prediction'], 2)} kW) exceeded "
            f"installed capacity ({round(capacity_kw, 2)} kW) and was capped at the rated limit."
        )
    if not pred["is_mapped_plant"]:
        warnings.append(
            f"{plant_name} uses a baseline model approximation scaled from training "
            f"plant {pred['training_plant_id']} to its installed capacity."
        )

    target_utc = target_local.astimezone(timezone.utc)
    predicted_kw = round(pred["limited_prediction"], 2)
    installed_kw = round(capacity_kw, 2)
    rounded_cf = round(pred["capacity_factor"], 4)
    rounded_module_temp = round(pred["module_temperature"], 2)

    explanation = _build_future_prediction_explanation(
        predicted_power_kw=predicted_kw,
        installed_capacity_kw=installed_kw,
        capacity_factor=rounded_cf,
        irradiation_kw_m2=irradiation,
        ambient_temperature_c=ambient,
        module_temperature_c=rounded_module_temp,
        relative_humidity_percent=humidity,
        prediction_exceeds_capacity=pred["prediction_exceeds_capacity"],
    )

    return {
        "plant_id": plant_id,
        "plant_name": plant_name,
        "installed_capacity_kw": installed_kw,
        "predicted_power_kw": predicted_kw,
        "capacity_factor": rounded_cf,
        "model_version": MODEL_VERSION,
        "scaling_note": (
            "Raw model output was converted to a capacity factor using the "
            "training plant's reference output and scaled to this plant's "
            "installed capacity. This is an approximation."
        ),
        "forecast_timestamp_local": target_local.isoformat(),
        "target_date": target_date.isoformat(),
        "target_hour": target_hour,
        "plant_timezone": tz_name,
        "forecast_timestamp_utc": target_utc.isoformat().replace("+00:00", "Z"),
        "ambient_temperature_c": ambient,
        "relative_humidity_percent": humidity,
        "irradiation_kw_m2": irradiation,
        "shortwave_radiation_w_m2": radiation,
        "module_temperature_c": rounded_module_temp,
        "warnings": warnings,
        "prediction_exceeds_capacity": pred["prediction_exceeds_capacity"],
        "explanation": explanation,
        "preview_only": True,
    }


@app.get("/plants/{plant_id}/predict/automatic")
def automatic_prediction(
    plant_id: str,
    db: Session = Depends(get_db),
    _: str = Depends(authenticate_user),
):
    """Read-only preview. Does NOT save anything."""
    result, _local_time = _compute_automatic_prediction(plant_id, db)
    return result


@app.get("/plants/{plant_id}/predict/future")
def future_prediction(
    plant_id: str,
    target_date: date = Query(..., alias="date", description="Target local date (YYYY-MM-DD)"),
    target_hour: int = Query(..., alias="hour", ge=0, le=23, description="Target local hour (0-23)"),
    db: Session = Depends(get_db),
    _: str = Depends(authenticate_user),
):
    """Read-only future solar power preview for a plant, date, and hour. Does NOT save anything."""
    return _compute_future_prediction(plant_id, target_date, target_hour, db)


def _compute_daily_hourly_predictions(
    plant_id: str,
    target_date: date | None,
    db: Session,
) -> dict:
    """Compute hourly solar power predictions for a plant's day and identify peak hour/power."""
    plant_info = _load_plant_for_prediction(plant_id, db)
    plant_name = plant_info["plant_name"]
    latitude = plant_info["latitude"]
    longitude = plant_info["longitude"]
    capacity_kw = plant_info["capacity_kw"]

    try:
        daily = fetch_daily_hourly_weather(latitude, longitude, target_date)
    except WeatherServiceError as error:
        raise HTTPException(status_code=error.status_code, detail=error.message)

    slots_by_hour = {
        slot["hour"]: slot
        for slot in daily["hours"]
        if isinstance(slot.get("hour"), int) and 0 <= slot["hour"] <= 23
    }

    hourly_predictions: list[dict] = []
    for hour in range(24):
        slot = slots_by_hour.get(
            hour,
            {
                "hour": hour,
                "time_local": f"{daily['date']}T{hour:02d}:00",
                "ambient_temperature_c": None,
                "relative_humidity_percent": None,
                "shortwave_radiation_w_m2": None,
                "irradiation_kw_m2": None,
            },
        )
        ambient = slot.get("ambient_temperature_c")
        irradiation = slot.get("irradiation_kw_m2")

        missing_fields: list[str] = []
        if ambient is None:
            missing_fields.append("ambient_temperature_c")
        if irradiation is None:
            missing_fields.append("irradiation_kw_m2")

        if missing_fields:
            hourly_predictions.append(
                {
                    "hour": hour,
                    "time_local": slot.get("time_local") or f"{daily['date']}T{hour:02d}:00",
                    "status": "missing_weather_data",
                    "prediction_available": False,
                    "missing_fields": missing_fields,
                    "detail": "Incomplete weather data for this hour; prediction skipped.",
                    "ambient_temperature_c": ambient,
                    "relative_humidity_percent": slot.get("relative_humidity_percent"),
                    "shortwave_radiation_w_m2": slot.get("shortwave_radiation_w_m2"),
                    "irradiation_kw_m2": irradiation,
                    "module_temperature_c": None,
                    "predicted_power_kw": None,
                    "capacity_factor": None,
                    "prediction_exceeds_capacity": None,
                }
            )
            continue

        pred = _run_scaled_prediction(
            plant_id=plant_id,
            capacity_kw=capacity_kw,
            ambient=ambient,
            irradiation=irradiation,
            hour_decimal=float(hour),
        )
        hourly_predictions.append(
            {
                "hour": hour,
                "time_local": slot.get("time_local") or f"{daily['date']}T{hour:02d}:00",
                "status": "predicted",
                "prediction_available": True,
                "missing_fields": [],
                "detail": None,
                "ambient_temperature_c": ambient,
                "relative_humidity_percent": slot.get("relative_humidity_percent"),
                "shortwave_radiation_w_m2": slot.get("shortwave_radiation_w_m2"),
                "irradiation_kw_m2": irradiation,
                "module_temperature_c": round(pred["module_temperature"], 2),
                "predicted_power_kw": round(pred["limited_prediction"], 2),
                "capacity_factor": round(pred["capacity_factor"], 4),
                "prediction_exceeds_capacity": pred["prediction_exceeds_capacity"],
            }
        )

    valid_predictions = [
        item for item in hourly_predictions if item["prediction_available"]
    ]
    valid_count = len(valid_predictions)
    missing_count = len(hourly_predictions) - valid_count

    if valid_predictions:
        peak_entry = max(valid_predictions, key=lambda item: item["predicted_power_kw"])
        peak_power_kw = peak_entry["predicted_power_kw"]
        peak_hour = peak_entry["hour"]
        peak_time_local = peak_entry["time_local"]
        overall_status = "ok" if missing_count == 0 else "partial_weather_data"
        warning = (
            f"Weather data was incomplete for {missing_count} hour(s); those slots were marked as missing_weather_data."
            if missing_count > 0
            else None
        )
    else:
        peak_power_kw = None
        peak_hour = None
        peak_time_local = None
        overall_status = "no_valid_predictions"
        warning = "Weather data was incomplete for all 24 hours; no valid hourly predictions could be generated."

    return {
        "plant_id": plant_id,
        "plant_name": plant_name,
        "installed_capacity_kw": round(capacity_kw, 2),
        "date": daily["date"],
        "timezone": daily["timezone"],
        "weather_source": daily["source"],
        "model_version": MODEL_VERSION,
        "status": overall_status,
        "valid_hours_count": valid_count,
        "missing_hours_count": missing_count,
        "warning": warning,
        "peak_power_kw": peak_power_kw,
        "peak_hour": peak_hour,
        "peak_time_local": peak_time_local,
        "hourly_predictions": hourly_predictions,
        "preview_only": True,
    }


@app.get("/plants/{plant_id}/predict/hourly")
def hourly_predictions(
    plant_id: str,
    target_date: date | None = Query(
        default=None,
        alias="date",
        description="Optional local date (YYYY-MM-DD); defaults to current day",
    ),
    db: Session = Depends(get_db),
    _: str = Depends(authenticate_user),
):
    """Read-only 24-hour predictions for a plant with peak power and peak hour. Does NOT save anything."""
    return _compute_daily_hourly_predictions(plant_id, target_date, db)


@app.post("/plants/{plant_id}/predict/automatic", status_code=201)
def automatic_prediction_and_save(
    plant_id: str,
    response: Response,
    db: Session = Depends(get_db),
    _: str = Depends(authenticate_user),
):
    """Run the automatic prediction and save it as a forecast."""
    # Any failure inside the helper raises before anything is saved.
    result, local_time = _compute_automatic_prediction(plant_id, db)

    try:
        saved = create_forecast(
            ForecastCreate(
                plant_id=plant_id,
                forecast_timestamp=local_time.astimezone(timezone.utc),
                predicted_power_kw=result["predicted_power_kw"],
                source="ml_model",
                model_version=MODEL_VERSION,
            ),
            db,
        )
    except Exception:
        # A good prediction is not thrown away because saving failed.
        logger.exception("Could not save automatic forecast")
        db.rollback()
        response.status_code = 200
        return {
            **result,
            "forecast_saved": False,
            "forecast_id": None,
            "warning": "Prediction succeeded but the forecast could not be saved.",
        }

    return {
        **result,
        "forecast_saved": True,
        "forecast_id": saved.id,
        "model_version": saved.model_version,
    }


# --------------------------------------------------
# 10. Register CRUD routers (all require authentication)
# --------------------------------------------------

for _router in (
    plants_router,
    readings_router,
    forecasts_router,
    weather_router,
    alerts_router,
    suitability_router,
):
    app.include_router(_router, dependencies=[Depends(authenticate_user)])