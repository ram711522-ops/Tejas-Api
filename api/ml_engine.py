"""
Shared ML SVR inference and capacity scaling for TEJAS.

Isolated from FastAPI routes in api/main.py so prediction endpoints can share
exact SVR math without circular imports.
"""

from __future__ import annotations

import json
import logging
import math
from pathlib import Path
from typing import Optional

from fastapi import HTTPException
import joblib
import pandas as pd
from pydantic import BaseModel, Field, ValidationError, model_validator

logger = logging.getLogger("tejas.ml_engine")

BASE_DIR = Path(__file__).resolve().parent
PROJECT_DIR = BASE_DIR.parent

MODEL_PATH = PROJECT_DIR / "models" / "solar_model.joblib"
CONFIG_PATH = PROJECT_DIR / "models" / "model_config.json"

try:
    model = joblib.load(MODEL_PATH)
    with open(CONFIG_PATH, "r", encoding="utf-8") as file:
        config = json.load(file)

    required_config_keys = [
        "features",
        "plant_2_id",
        "deviation_thresholds_kw",
        "residual_center_kw",
        "relative_rule",
        "daytime_irradiation",
        "training_capacity_kw",
    ]
    for key in required_config_keys:
        if key not in config:
            raise ValueError(f"Missing configuration key: {key}")
    logger.info("TEJAS ML model and configuration loaded successfully")
except Exception:
    logger.exception("Failed to load TEJAS ML model or configuration")
    raise

PLANT_IDS = {
    0: "4135001",
    1: str(config["plant_2_id"]),
}

PLANT_MODEL_CODES = {
    "4135001": 0,
    "4136001": 1,
    "TEJAS001": 0,
}

MODEL_VERSION = (str(config.get("model_version") or "")[:50]) or None


class SolarInput(BaseModel):
    plant_code: int = Field(ge=0, le=1)
    AMBIENT_TEMPERATURE: float = Field(ge=-20, le=60, allow_inf_nan=False)
    MODULE_TEMPERATURE: float = Field(ge=-20, le=100, allow_inf_nan=False)
    IRRADIATION: float = Field(ge=0, le=1.5, allow_inf_nan=False)
    hour_sin: float = Field(ge=-1, le=1, allow_inf_nan=False)
    hour_cos: float = Field(ge=-1, le=1, allow_inf_nan=False)

    @model_validator(mode="after")
    def validate_time_features(self):
        if abs(self.hour_sin**2 + self.hour_cos**2 - 1) > 0.02:
            raise ValueError("hour_sin and hour_cos must represent a valid time of day")
        return self


def estimate_module_temperature(ambient: float, irradiation: float) -> float:
    """Empirical linear module-temperature approximation when direct panel telemetry is absent."""
    return 1.026476 * ambient + 28.363679 * irradiation - 2.138474


def run_scaled_prediction(
    plant_id: str,
    capacity_kw: float,
    ambient: float,
    irradiation: float,
    hour_decimal: float,
    module_temperature: Optional[float] = None,
) -> dict:
    """
    Run SVR model prediction and scale output to the plant's installed capacity.
    Uses measured `module_temperature` when supplied (e.g. retrospective verification),
    otherwise falls back to empirical linear module-temperature approximation.
    """
    is_mapped_plant = plant_id in PLANT_MODEL_CODES
    model_plant_code = PLANT_MODEL_CODES.get(plant_id, 0)
    training_plant_id = PLANT_IDS[model_plant_code]

    training_capacity_kw = config["training_capacity_kw"].get(training_plant_id)
    if (
        isinstance(training_capacity_kw, bool)
        or not isinstance(training_capacity_kw, (int, float))
        or training_capacity_kw <= 0
    ):
        logger.error("Invalid training_capacity_kw for plant %s", training_plant_id)
        raise HTTPException(
            status_code=500,
            detail="Prediction is not configured correctly. Please contact the administrator.",
        )

    module_temp_used = (
        float(module_temperature)
        if module_temperature is not None
        else estimate_module_temperature(ambient, irradiation)
    )

    angle = 2 * math.pi * hour_decimal / 24
    hour_sin = math.sin(angle)
    hour_cos = math.cos(angle)

    try:
        model_input = SolarInput(
            plant_code=model_plant_code,
            AMBIENT_TEMPERATURE=ambient,
            MODULE_TEMPERATURE=module_temp_used,
            IRRADIATION=irradiation,
            hour_sin=hour_sin,
            hour_cos=hour_cos,
        )
    except ValidationError:
        raise HTTPException(
            status_code=502,
            detail="Weather values are outside the model's accepted range.",
        )

    try:
        input_frame = pd.DataFrame(
            [{f: getattr(model_input, f) for f in config["features"]}]
        )
        raw_prediction = float(model.predict(input_frame)[0])
        if not math.isfinite(raw_prediction):
            raise ValueError("Invalid model prediction")
    except Exception:
        logger.exception("Scaled SVR prediction failed")
        raise HTTPException(
            status_code=500,
            detail="Prediction failed. Please try again.",
        )

    if irradiation <= config["daytime_irradiation"]:
        raw_nonnegative = 0.0
    else:
        raw_nonnegative = max(0.0, raw_prediction)
    capacity_factor = raw_nonnegative / training_capacity_kw
    scaled_prediction = capacity_factor * capacity_kw
    limited_prediction = min(scaled_prediction, capacity_kw)

    return {
        "is_mapped_plant": is_mapped_plant,
        "model_plant_code": model_plant_code,
        "training_plant_id": training_plant_id,
        "training_capacity_kw": training_capacity_kw,
        "module_temperature": module_temp_used,
        "module_temperature_estimated": module_temperature is None,
        "hour_sin": hour_sin,
        "hour_cos": hour_cos,
        "raw_prediction": raw_prediction,
        "capacity_factor": capacity_factor,
        "scaled_prediction": scaled_prediction,
        "limited_prediction": limited_prediction,
        "prediction_exceeds_capacity": scaled_prediction > capacity_kw,
    }
