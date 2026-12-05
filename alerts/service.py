"""Comparison, data-quality assessment, retrospective SVR verification, and deduplicated alert generation."""

from datetime import datetime, timedelta, timezone
import logging
import math
from typing import Optional

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from alerts.models import Alert
from alerts.schemas import AlertResponse, CompareResponse, ReadingVerificationResult
from api.ml_engine import (
    MODEL_VERSION,
    PLANT_MODEL_CODES,
    config as ML_CONFIG,
    resolve_plant_timezone,
    run_scaled_prediction,
    validate_retrospective_weather_inputs,
)
from forecasts.models import Forecast
from plants.models import Plant
from plants.router import get_plant_or_404
from readings.models import Reading

logger = logging.getLogger("tejas.alerts")

FORECAST_MATCH_TOLERANCE_MINUTES = 30
ACTIVE_ALERT_STATUSES = ("open", "acknowledged")


def _db_to_utc(value: datetime) -> datetime:
    if value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc)


def _utc_naive(value: datetime) -> datetime:
    return _db_to_utc(value).replace(tzinfo=None)


def _resolve_training_plant_id(plant_id: str, config: dict) -> str:
    code = PLANT_MODEL_CODES.get(plant_id, 0)
    return "4135001" if code == 0 else str(config["plant_2_id"])


def assess_reading_data_quality(
    plant: Plant,
    reading: Reading,
    config: Optional[dict] = None,
) -> dict:
    """
    Validate physical plausibility of a recorded reading against registered plant capacity
    and environmental constraints without modifying or deleting the stored reading.
    """
    cfg = config or ML_CONFIG
    daytime_cutoff = float(cfg["daytime_irradiation"])
    plant_capacity_kw = float(plant.installed_capacity_mw) * 1000.0
    actual = float(reading.actual_power_kw)
    irr = float(reading.irradiation)
    ambient = float(reading.ambient_temperature)
    module = float(reading.module_temperature)

    flags: list[str] = []
    reasons: list[str] = []
    operational_notes: list[str] = []

    if not math.isfinite(actual) or actual < 0:
        flags.append("invalid_power")
        reasons.append("Recorded actual power is missing or negative.")
    elif plant_capacity_kw > 0 and actual > plant_capacity_kw:
        flags.append("exceeds_rated_capacity")
        reasons.append(
            f"Recorded power ({actual:,.1f} kW) exceeds {plant.plant_name}'s registered nameplate "
            f"capacity ({plant_capacity_kw:,.1f} kW). Verify units (kW vs W) or meter scaling."
        )

    if not math.isfinite(irr) or irr < 0 or irr > 1.5:
        flags.append("irradiance_out_of_range")
        reasons.append(
            f"Recorded irradiation ({irr:.3f} kW/m²) is outside physically plausible pyranometer bounds (0 to 1.5 kW/m²)."
        )

    if not math.isfinite(ambient) or ambient < -20 or ambient > 60:
        flags.append("ambient_temp_out_of_range")
        reasons.append(
            f"Recorded ambient temperature ({ambient:.1f}°C) is outside valid operating bounds (-20°C to 60°C)."
        )

    if not math.isfinite(module) or module < -20 or module > 100:
        flags.append("module_temp_out_of_range")
        reasons.append(
            f"Recorded module temperature ({module:.1f}°C) is outside valid operating bounds (-20°C to 100°C)."
        )

    if math.isfinite(ambient) and math.isfinite(module) and module < ambient - 5.0:
        flags.append("thermal_inconsistency")
        reasons.append(
            f"Measured module temperature ({module:.1f}°C) is more than 5°C cooler than ambient air ({ambient:.1f}°C). Check temperature sensors."
        )

    # Suspicious nighttime generation (ignoring minor <= 5 kW / <= 2% inverter tare/noise)
    night_noise_floor_kw = max(5.0, 0.02 * plant_capacity_kw) if plant_capacity_kw > 0 else 5.0
    if math.isfinite(irr) and irr <= daytime_cutoff and math.isfinite(actual) and actual > night_noise_floor_kw:
        flags.append("nighttime_generation")
        reasons.append(
            f"Suspicious nighttime/low-sunlight generation: {actual:,.1f} kW recorded at {irr:.3f} kW/m² irradiation. Check reading timestamp/timezone or irradiance sensor."
        )

    # Valid daytime 0 kW reading is suspicious operationally (inverter trip), not sensor corruption
    if math.isfinite(irr) and irr > 0.25 and math.isfinite(actual) and actual == 0.0:
        operational_notes.append(
            f"Sunlight is strong ({irr:.2f} kW/m²) while actual output is 0 kW; check for inverter outage or grid curtailment."
        )

    return {
        "has_warning": len(flags) > 0,
        "flags": flags,
        "reasons": reasons,
        "operational_notes": operational_notes,
        "plant_capacity_kw": round(plant_capacity_kw, 2),
    }


def evaluate_deviation_values(
    plant: Plant,
    predicted_power_kw: float,
    reading: Reading,
    config: Optional[dict] = None,
) -> dict:
    """Compare a predicted kW value (saved forecast or retrospective estimate) against a Reading using scaled model thresholds."""
    cfg = config or ML_CONFIG
    training_plant_id = _resolve_training_plant_id(plant.plant_id, cfg)

    training_capacity_kw = float(cfg["training_capacity_kw"][training_plant_id])
    plant_capacity_kw = float(plant.installed_capacity_mw) * 1000.0
    scale_factor = plant_capacity_kw / training_capacity_kw

    scaled_threshold = float(cfg["deviation_thresholds_kw"][training_plant_id]) * scale_factor
    scaled_center = float(cfg["residual_center_kw"][training_plant_id]) * scale_factor
    scaled_min_predicted = float(cfg["relative_rule"]["min_predicted_kw"]) * scale_factor
    relative_ratio = float(cfg["relative_rule"]["ratio"])
    daytime_cutoff = float(cfg["daytime_irradiation"])

    predicted = float(predicted_power_kw)
    actual = float(reading.actual_power_kw)
    residual = actual - predicted
    deviation_kw = abs(residual)
    deviation_percent = round((deviation_kw / predicted) * 100.0, 2) if predicted > 0 else None

    daytime = float(reading.irradiation) > daytime_cutoff
    threshold_deviation = abs(residual - scaled_center) > scaled_threshold
    relative_deviation = (
        predicted >= scaled_min_predicted and actual < relative_ratio * predicted
    )
    deviation_detected = daytime and (threshold_deviation or relative_deviation)

    severity: Optional[str] = None
    alert_type = "power_deviation"
    if not daytime:
        reason = "Nighttime or low irradiation; deviation check skipped."
    elif deviation_detected:
        if relative_deviation or abs(residual - scaled_center) > 2.0 * scaled_threshold:
            severity = "high"
        else:
            severity = "medium"

        if relative_deviation and actual < predicted:
            reason = (
                f"Actual power ({actual:.2f} kW) dropped below {int(relative_ratio * 100)}% "
                f"of expected ({predicted:.2f} kW)."
            )
        elif residual < 0:
            reason = (
                f"Under-generation detected: actual is {deviation_kw:.2f} kW below "
                f"expected (threshold {scaled_threshold:.2f} kW)."
            )
        else:
            reason = (
                f"Over-generation detected: actual is {deviation_kw:.2f} kW above "
                f"expected (threshold {scaled_threshold:.2f} kW)."
            )
    else:
        reason = "Actual generation is within normal operating range."

    return {
        "residual_kw": round(residual, 2),
        "deviation_kw": round(deviation_kw, 2),
        "deviation_percent": deviation_percent,
        "daytime": daytime,
        "threshold_kw": round(scaled_threshold, 2),
        "deviation_detected": deviation_detected,
        "alert_type": alert_type,
        "severity": severity,
        "reason": reason[:255],
    }


def evaluate_deviation(
    plant: Plant,
    forecast: Forecast,
    reading: Reading,
    config: Optional[dict] = None,
) -> dict:
    """Compare a saved Forecast ORM object and Reading ORM object using scaled model thresholds."""
    return evaluate_deviation_values(
        plant=plant,
        predicted_power_kw=float(forecast.predicted_power_kw),
        reading=reading,
        config=config,
    )


def find_closest_forecast_within_window(
    db: Session,
    plant_id: str,
    target_timestamp: datetime,
    tolerance_minutes: int = FORECAST_MATCH_TOLERANCE_MINUTES,
) -> tuple[Optional[Forecast], Optional[int]]:
    """
    Find the closest saved Forecast for `plant_id` within +/-`tolerance_minutes` of
    `target_timestamp`. Never matches forecasts from other hours/days outside the window.
    """
    target_utc = _db_to_utc(target_timestamp)
    target_naive = target_utc.replace(tzinfo=None)
    pad = timedelta(minutes=tolerance_minutes + 1)

    candidates = (
        db.execute(
            select(Forecast)
            .where(
                Forecast.plant_id == plant_id,
                Forecast.forecast_timestamp >= target_naive - pad,
                Forecast.forecast_timestamp <= target_naive + pad,
            )
            .order_by(Forecast.id.desc())
        )
        .scalars()
        .all()
    )

    best_forecast: Optional[Forecast] = None
    best_diff_seconds: Optional[float] = None
    max_diff_seconds = tolerance_minutes * 60.0
    max_allowed_forecast_utc = datetime.now(timezone.utc) + timedelta(
        minutes=tolerance_minutes
    )

    for cand in candidates:
        cand_utc = _db_to_utc(cand.forecast_timestamp)
        if cand_utc > max_allowed_forecast_utc:
            continue
        diff_seconds = abs((cand_utc - target_utc).total_seconds())
        if diff_seconds <= max_diff_seconds + 1e-6:
            if (
                best_diff_seconds is None
                or diff_seconds < best_diff_seconds - 1e-6
                or (abs(diff_seconds - best_diff_seconds) <= 1e-6 and cand.id > best_forecast.id)
            ):
                best_forecast = cand
                best_diff_seconds = diff_seconds

    if best_forecast is None or best_diff_seconds is None:
        return None, None
    return best_forecast, int(round(best_diff_seconds / 60.0))


def _find_active_alerts_for_reading(
    db: Session,
    plant_id: str,
    reading_id: int,
) -> list[Alert]:
    """
    Return all active ('open' or 'acknowledged') alerts for (plant_id, reading_id), newest first.
    Previously resolved alerts are excluded so they are never silently reopened.
    """
    return list(
        db.execute(
            select(Alert)
            .where(
                Alert.plant_id == plant_id,
                Alert.reading_id == reading_id,
                Alert.status.in_(ACTIVE_ALERT_STATUSES),
            )
            .order_by(Alert.id.desc())
        )
        .scalars()
        .all()
    )


def _find_existing_alert_for_reading(
    db: Session,
    plant_id: str,
    reading_id: int,
) -> Optional[Alert]:
    """Return the latest active alert for (plant_id, reading_id), if any."""
    active_alerts = _find_active_alerts_for_reading(db, plant_id, reading_id)
    return active_alerts[0] if active_alerts else None


def _resolve_active_alerts_for_reading(
    db: Session,
    plant_id: str,
    reading_id: int,
) -> list[Alert]:
    """
    Resolve all active ('open' or 'acknowledged') alerts for a reading using current UTC time,
    leaving historical records intact and untouched if already resolved.
    """
    active_alerts = _find_active_alerts_for_reading(db, plant_id, reading_id)
    if not active_alerts:
        return []

    now_utc = datetime.now(timezone.utc).replace(tzinfo=None)
    for alert in active_alerts:
        alert.status = "resolved"
        alert.resolved_at = now_utc

    db.commit()
    for alert in active_alerts:
        db.refresh(alert)
    return active_alerts


def _sync_active_alert(
    db: Session,
    *,
    active_alerts: list[Alert],
    forecast_id: Optional[int],
    predicted_power_kw: float,
    actual_power_kw: float,
    residual_kw: float,
    deviation_percent: Optional[float],
    severity: str,
    message: str,
) -> Alert:
    """
    Refresh metrics on the newest active alert while preserving its 'open' or 'acknowledged' status,
    and resolve any stale duplicate active alerts for the same reading.
    """
    primary = active_alerts[0]
    primary.forecast_id = forecast_id
    primary.predicted_power_kw = predicted_power_kw
    primary.actual_power_kw = actual_power_kw
    primary.residual_kw = residual_kw
    primary.deviation_percent = deviation_percent
    primary.severity = severity
    primary.message = message

    if len(active_alerts) > 1:
        now_utc = datetime.now(timezone.utc).replace(tzinfo=None)
        for duplicate in active_alerts[1:]:
            duplicate.status = "resolved"
            duplicate.resolved_at = now_utc

    db.commit()
    db.refresh(primary)
    return primary


def _get_forecast_for_plant(
    db: Session,
    plant_id: str,
    forecast_id: Optional[int],
    reading: Reading,
) -> tuple[Forecast, Optional[int]]:
    if forecast_id is not None:
        forecast = db.get(Forecast, forecast_id)
        if forecast is None or forecast.plant_id != plant_id:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Forecast {forecast_id} not found for plant '{plant_id}'.",
            )
        gap_min = int(
            round(
                abs((_db_to_utc(forecast.forecast_timestamp) - _db_to_utc(reading.timestamp)).total_seconds()) / 60.0
            )
        )
        return forecast, gap_min

    matched, gap_min = find_closest_forecast_within_window(
        db,
        plant_id=plant_id,
        target_timestamp=reading.timestamp,
        tolerance_minutes=FORECAST_MATCH_TOLERANCE_MINUTES,
    )
    if matched is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=(
                f"No saved forecast found within ±{FORECAST_MATCH_TOLERANCE_MINUTES} minutes of reading #{reading.id} "
                f"for plant '{plant_id}'."
            ),
        )
    return matched, gap_min


def _get_reading_for_plant(
    db: Session, plant_id: str, reading_id: Optional[int]
) -> Reading:
    if reading_id is not None:
        reading = db.get(Reading, reading_id)
        if reading is None or reading.plant_id != plant_id:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Reading {reading_id} not found for plant '{plant_id}'.",
            )
        return reading

    reading = db.execute(
        select(Reading)
        .where(Reading.plant_id == plant_id)
        .order_by(Reading.timestamp.desc(), Reading.id.desc())
        .limit(1)
    ).scalar_one_or_none()

    if reading is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"No readings found for plant '{plant_id}'. Add an actual reading first.",
        )
    return reading


def compare_and_alert(
    db: Session,
    plant_id: str,
    forecast_id: Optional[int] = None,
    reading_id: Optional[int] = None,
    create_alert: bool = True,
) -> CompareResponse:
    """Compare predicted vs actual power (matching within +/-30 min when forecast_id is omitted) and optionally save an alert."""
    plant = get_plant_or_404(db, plant_id)
    reading = _get_reading_for_plant(db, plant_id, reading_id)
    forecast, gap_minutes = _get_forecast_for_plant(db, plant_id, forecast_id, reading)

    quality = assess_reading_data_quality(plant, reading)
    evaluation = evaluate_deviation(plant, forecast, reading)

    within_tol = (
        gap_minutes <= FORECAST_MATCH_TOLERANCE_MINUTES
        if gap_minutes is not None
        else False
    )
    is_future_forecast = _db_to_utc(forecast.forecast_timestamp) > (
        datetime.now(timezone.utc) + timedelta(minutes=FORECAST_MATCH_TOLERANCE_MINUTES)
    )

    alert_obj: Optional[Alert] = None
    alert_generated = False
    reason = evaluation["reason"]
    deviation_detected = evaluation["deviation_detected"]
    severity = evaluation["severity"]

    if is_future_forecast:
        deviation_detected = False
        severity = None
        reason = (
            f"Forecast #{forecast.id} is for a future timestamp and cannot be compared "
            "against an actual reading."
        )[:255]
    elif not within_tol:
        deviation_detected = False
        severity = None
        reason = (
            f"Forecast #{forecast.id} and reading #{reading.id} are {gap_minutes} minutes apart "
            f"(outside ±{FORECAST_MATCH_TOLERANCE_MINUTES}-minute tolerance); comparison skipped."
        )[:255]
    elif quality["has_warning"]:
        deviation_detected = False
        severity = None
        reason = f"DATA QUALITY WARNING: {' '.join(quality['reasons'])}"[:255]
        if create_alert:
            _resolve_active_alerts_for_reading(db, plant_id, reading.id)
    elif evaluation["deviation_detected"] and create_alert:
        active_alerts = _find_active_alerts_for_reading(db, plant_id, reading.id)
        if active_alerts:
            alert_obj = _sync_active_alert(
                db,
                active_alerts=active_alerts,
                forecast_id=forecast.id,
                predicted_power_kw=float(forecast.predicted_power_kw),
                actual_power_kw=float(reading.actual_power_kw),
                residual_kw=evaluation["residual_kw"],
                deviation_percent=evaluation["deviation_percent"],
                severity=evaluation["severity"] or "medium",
                message=reason,
            )
        else:
            alert_obj = Alert(
                plant_id=plant_id,
                forecast_id=forecast.id,
                reading_id=reading.id,
                predicted_power_kw=forecast.predicted_power_kw,
                actual_power_kw=reading.actual_power_kw,
                residual_kw=evaluation["residual_kw"],
                deviation_percent=evaluation["deviation_percent"],
                severity=evaluation["severity"] or "medium",
                status="open",
                message=reason,
                triggered_at=datetime.now(timezone.utc).replace(tzinfo=None),
            )
            db.add(alert_obj)
            db.commit()
            db.refresh(alert_obj)
            alert_generated = True
    elif create_alert:
        _resolve_active_alerts_for_reading(db, plant_id, reading.id)

    return CompareResponse(
        plant_id=plant.plant_id,
        plant_name=plant.plant_name,
        forecast_id=forecast.id,
        forecast_timestamp=_db_to_utc(forecast.forecast_timestamp),
        predicted_power_kw=forecast.predicted_power_kw,
        reading_id=reading.id,
        reading_timestamp=_db_to_utc(reading.timestamp),
        actual_power_kw=reading.actual_power_kw,
        irradiation=reading.irradiation,
        residual_kw=evaluation["residual_kw"],
        deviation_kw=evaluation["deviation_kw"],
        deviation_percent=evaluation["deviation_percent"],
        daytime=evaluation["daytime"],
        threshold_kw=evaluation["threshold_kw"],
        deviation_detected=deviation_detected,
        severity=severity,
        reason=reason,
        alert_generated=alert_generated,
        alert=AlertResponse.model_validate(alert_obj) if alert_obj is not None else None,
        time_gap_minutes=gap_minutes,
        within_tolerance=within_tol,
        data_quality_warning=quality["has_warning"],
        data_quality_reasons=quality["reasons"],
    )


def verify_saved_reading(
    db: Session,
    plant: Plant,
    reading: Reading,
    create_alert: bool = True,
) -> ReadingVerificationResult:
    """
    Automatic post-save verification for a persisted Reading:
      1) Checks physical data quality (capacity & environmental plausibility). Suppresses operational alerts on suspicious data.
      2) Finds closest saved forecast within +/-30 minutes; if none, runs an explicit unpersisted RETROSPECTIVE MODEL ESTIMATE
         using measured module_temperature and plant local timezone.
      3) Evaluates deviation thresholds and creates at most one operational Alert per reading_id when justified.
    """
    quality = assess_reading_data_quality(plant, reading)
    actual_kw = float(reading.actual_power_kw)

    matched_forecast, gap_minutes = find_closest_forecast_within_window(
        db,
        plant_id=plant.plant_id,
        target_timestamp=reading.timestamp,
        tolerance_minutes=FORECAST_MATCH_TOLERANCE_MINUTES,
    )

    predicted_kw: Optional[float] = None
    comparison_mode: str
    expected_source_label: str
    is_retro = False
    tz_label: Optional[str] = None
    module_source: Optional[str] = None
    model_version: Optional[str] = None
    skip_reason: Optional[str] = None

    if matched_forecast is not None:
        predicted_kw = round(float(matched_forecast.predicted_power_kw), 2)
        comparison_mode = "saved_forecast"
        expected_source_label = "SAVED FORECAST"
        model_version = matched_forecast.model_version
    else:
        invalid_msg = validate_retrospective_weather_inputs(
            ambient=float(reading.ambient_temperature),
            module_temperature=float(reading.module_temperature),
            irradiation=float(reading.irradiation),
        )
        if invalid_msg is not None:
            comparison_mode = "skipped_invalid_inputs"
            expected_source_label = "VERIFICATION UNAVAILABLE"
            skip_reason = invalid_msg
        else:
            tz_info, tz_label = resolve_plant_timezone(plant.latitude, plant.longitude)
            reading_utc = _db_to_utc(reading.timestamp)
            local_dt = reading_utc.astimezone(tz_info)
            hour_decimal = local_dt.hour + local_dt.minute / 60.0 + local_dt.second / 3600.0
            capacity_kw = float(plant.installed_capacity_mw) * 1000.0

            pred = run_scaled_prediction(
                plant_id=plant.plant_id,
                capacity_kw=capacity_kw,
                ambient=float(reading.ambient_temperature),
                irradiation=float(reading.irradiation),
                hour_decimal=hour_decimal,
                module_temperature=float(reading.module_temperature),
            )
            predicted_kw = round(float(pred["limited_prediction"]), 2)
            comparison_mode = "retrospective_svr_estimate"
            expected_source_label = "RETROSPECTIVE MODEL ESTIMATE"
            is_retro = True
            module_source = "Measured panel module temperature"
            model_version = MODEL_VERSION

    # Priority Decision 2: Data quality warnings suppress operational fault alerts
    # and resolve any previously active operational alert tied to this reading.
    if quality["has_warning"]:
        resolved_alerts = _resolve_active_alerts_for_reading(db, plant.plant_id, reading.id) if create_alert else []
        dq_summary = " ".join(quality["reasons"])
        resolved_note = (
            f" Previously active Alert #{resolved_alerts[0].id} was automatically resolved."
            if resolved_alerts
            else ""
        )
        return ReadingVerificationResult(
            status="data_quality_warning",
            verification_available=True,
            comparison_mode="skipped_data_quality" if predicted_kw is None else comparison_mode,
            expected_source_label="DATA QUALITY WARNING",
            is_retrospective_estimate=is_retro,
            persisted_to_forecasts=False,
            data_quality_warning=True,
            data_quality_flags=quality["flags"],
            data_quality_reasons=quality["reasons"],
            operational_notes=quality["operational_notes"],
            forecast_id=matched_forecast.id if matched_forecast else None,
            forecast_timestamp=_db_to_utc(matched_forecast.forecast_timestamp) if matched_forecast else None,
            time_gap_minutes=gap_minutes,
            predicted_power_kw=predicted_kw,
            actual_power_kw=actual_kw,
            residual_kw=round(actual_kw - predicted_kw, 2) if predicted_kw is not None else None,
            deviation_kw=round(abs(actual_kw - predicted_kw), 2) if predicted_kw is not None else None,
            plant_timezone=tz_label,
            module_temperature_source=module_source,
            model_version=model_version,
            deviation_detected=False,
            alert_generated=False,
            explanation=(
                f"DATA QUALITY WARNING: {dq_summary} "
                f"The reading was preserved without modification, and no operational generation alert was created.{resolved_note}"
            ),
        )

    if predicted_kw is None:
        return ReadingVerificationResult(
            status="skipped_invalid_inputs",
            verification_available=True,
            comparison_mode="skipped_invalid_inputs",
            expected_source_label=expected_source_label,
            is_retrospective_estimate=False,
            persisted_to_forecasts=False,
            data_quality_warning=False,
            operational_notes=quality["operational_notes"],
            actual_power_kw=actual_kw,
            explanation=f"Reading saved. Retrospective verification skipped: {skip_reason}",
        )

    evaluation = evaluate_deviation_values(plant, predicted_kw, reading)
    residual_kw = evaluation["residual_kw"]
    alert_obj: Optional[Alert] = None
    alert_generated = False
    alert_reused = False
    resolved_alerts: list[Alert] = []

    if evaluation["deviation_detected"] and create_alert:
        prefix = (
            f"[Forecast #{matched_forecast.id}] "
            if matched_forecast is not None
            else "[Retrospective SVR Estimate] "
        )
        alert_msg = f"{prefix}{evaluation['reason']}"[:255]
        active_alerts = _find_active_alerts_for_reading(db, plant.plant_id, reading.id)
        if active_alerts:
            alert_obj = _sync_active_alert(
                db,
                active_alerts=active_alerts,
                forecast_id=matched_forecast.id if matched_forecast else None,
                predicted_power_kw=predicted_kw,
                actual_power_kw=actual_kw,
                residual_kw=residual_kw,
                deviation_percent=evaluation["deviation_percent"],
                severity=evaluation["severity"] or "medium",
                message=alert_msg,
            )
            alert_reused = True
        else:
            alert_obj = Alert(
                plant_id=plant.plant_id,
                forecast_id=matched_forecast.id if matched_forecast else None,
                reading_id=reading.id,
                predicted_power_kw=predicted_kw,
                actual_power_kw=actual_kw,
                residual_kw=residual_kw,
                deviation_percent=evaluation["deviation_percent"],
                severity=evaluation["severity"] or "medium",
                status="open",
                message=alert_msg,
                triggered_at=datetime.now(timezone.utc).replace(tzinfo=None),
            )
            db.add(alert_obj)
            db.commit()
            db.refresh(alert_obj)
            alert_generated = True
    elif create_alert:
        resolved_alerts = _resolve_active_alerts_for_reading(db, plant.plant_id, reading.id)

    if not evaluation["daytime"]:
        ver_status = "nighttime_skipped"
    elif evaluation["deviation_detected"]:
        ver_status = "deviation_detected"
    else:
        ver_status = "nominal"

    source_desc = (
        f"closest saved forecast (#{matched_forecast.id}, {gap_minutes} min difference)"
        if matched_forecast is not None
        else (
            f"a RETROSPECTIVE MODEL ESTIMATE (calculated from your reading's measured weather in {tz_label}; "
            "not a previously saved forecast and not stored in forecast history)"
        )
    )
    sign_str = "+" if residual_kw >= 0 else ""
    alert_note = ""
    if alert_generated and alert_obj is not None:
        alert_note = f" Alert #{alert_obj.id} ({alert_obj.severity}) was created for operator review."
    elif alert_reused and alert_obj is not None:
        alert_note = f" Active Alert #{alert_obj.id} ({alert_obj.status}) was updated with the latest comparison values."
    elif resolved_alerts:
        resolved_ids = ", ".join(f"#{a.id}" for a in resolved_alerts)
        alert_note = f" Previously active Alert {resolved_ids} automatically resolved because no deviation remains."

    explanation = (
        f"Compared recorded output ({actual_kw:,.1f} kW) against {source_desc} of {predicted_kw:,.1f} kW "
        f"(difference: {sign_str}{residual_kw:,.1f} kW, threshold ±{evaluation['threshold_kw']:,.1f} kW). "
        f"{evaluation['reason']}{alert_note}"
    )

    return ReadingVerificationResult(
        status=ver_status,
        verification_available=True,
        comparison_mode=comparison_mode,
        expected_source_label=expected_source_label,
        is_retrospective_estimate=is_retro,
        persisted_to_forecasts=False,
        data_quality_warning=False,
        data_quality_flags=[],
        data_quality_reasons=[],
        operational_notes=quality["operational_notes"],
        forecast_id=matched_forecast.id if matched_forecast else None,
        forecast_timestamp=_db_to_utc(matched_forecast.forecast_timestamp) if matched_forecast else None,
        time_gap_minutes=gap_minutes,
        predicted_power_kw=predicted_kw,
        actual_power_kw=actual_kw,
        residual_kw=residual_kw,
        deviation_kw=evaluation["deviation_kw"],
        deviation_percent=evaluation["deviation_percent"],
        threshold_kw=evaluation["threshold_kw"],
        daytime=evaluation["daytime"],
        deviation_detected=evaluation["deviation_detected"],
        severity=evaluation["severity"],
        plant_timezone=tz_label,
        module_temperature_source=module_source,
        model_version=model_version,
        alert_generated=alert_generated,
        alert_reused=alert_reused,
        alert_id=alert_obj.id if alert_obj else None,
        alert_status=alert_obj.status if alert_obj else None,
        explanation=explanation,
    )


def verify_saved_reading_safe(
    db: Session,
    plant: Plant,
    reading: Reading,
    create_alert: bool = True,
) -> ReadingVerificationResult:
    """Fault-isolated wrapper ensuring reading saves never fail if verification encounters an unexpected error."""
    try:
        return verify_saved_reading(db, plant, reading, create_alert=create_alert)
    except Exception:
        logger.exception("Automatic verification failed for reading id=%s", getattr(reading, "id", None))
        try:
            db.rollback()
        except Exception:
            pass
        return ReadingVerificationResult(
            status="unavailable",
            verification_available=False,
            comparison_mode="unavailable",
            expected_source_label="VERIFICATION UNAVAILABLE",
            is_retrospective_estimate=False,
            persisted_to_forecasts=False,
            actual_power_kw=float(reading.actual_power_kw),
            explanation=(
                "The actual reading was saved successfully, but automatic forecast verification "
                "is temporarily unavailable."
            ),
        )
