"""Comprehensive tests for automatic Reading vs Predicted verification, +/-30m matching,
retrospective IST SVR estimation, data-quality prioritization, idempotency, and fault isolation.
"""

from datetime import datetime, timedelta, timezone
import math
import os
from unittest.mock import patch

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

    session.add_all(
        [
            Plant(
                plant_id="TEJAS001",
                plant_name="TEJAS Test Solar Plant",
                plant_type="solar",
                latitude=17.3850,
                longitude=78.4867,
                installed_capacity_mw=5.0,
            ),
            Plant(
                plant_id="KMIT77",
                plant_name="KESHAV MEMORIAL INST OF TECHNOLOGY",
                plant_type="rooftop",
                latitude=17.3971,
                longitude=78.4902,
                installed_capacity_mw=1.0,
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


def test_post_reading_prefers_closest_saved_forecast_within_30_minutes(client, db_session):
    reading_utc = datetime(2026, 12, 5, 7, 30, 0, tzinfo=timezone.utc)
    f_farther = Forecast(
        plant_id="TEJAS001",
        forecast_timestamp=(reading_utc - timedelta(minutes=22)).replace(tzinfo=None),
        predicted_power_kw=3900.0,
        source="ml_model",
        model_version="svr-pipeline-sklearn-1.8.0",
    )
    f_closest = Forecast(
        plant_id="TEJAS001",
        forecast_timestamp=(reading_utc + timedelta(minutes=8)).replace(tzinfo=None),
        predicted_power_kw=4000.0,
        source="ml_model",
        model_version="svr-pipeline-sklearn-1.8.0",
    )
    # Different day should never match
    f_other_day = Forecast(
        plant_id="TEJAS001",
        forecast_timestamp=(reading_utc + timedelta(days=1)).replace(tzinfo=None),
        predicted_power_kw=500.0,
        source="ml_model",
        model_version="svr-pipeline-sklearn-1.8.0",
    )
    db_session.add_all([f_farther, f_closest, f_other_day])
    db_session.commit()

    resp = client.post(
        "/readings",
        auth=AUTH,
        json={
            "plant_id": "TEJAS001",
            "timestamp": reading_utc.isoformat(),
            "ambient_temperature": 30.0,
            "module_temperature": 44.0,
            "irradiation": 0.75,
            "actual_power_kw": 3850.0,
            "source": "scada",
        },
    )
    assert resp.status_code == 201
    ver = resp.json()["verification"]
    assert ver is not None
    assert ver["status"] == "nominal"
    assert ver["comparison_mode"] == "saved_forecast"
    assert ver["expected_source_label"] == "SAVED FORECAST"
    assert ver["is_retrospective_estimate"] is False
    assert ver["forecast_id"] == f_closest.id
    assert ver["time_gap_minutes"] == 8
    assert ver["predicted_power_kw"] == 4000.0
    assert ver["residual_kw"] == -150.0
    assert ver["alert_generated"] is False


def test_different_day_or_over_30_min_forecast_is_never_matched(client, db_session):
    reading_utc = datetime(2026, 12, 5, 7, 30, 0, tzinfo=timezone.utc)
    # Put forecasts at -31 min and previous day
    db_session.add_all(
        [
            Forecast(
                plant_id="TEJAS001",
                forecast_timestamp=(reading_utc - timedelta(minutes=31)).replace(tzinfo=None),
                predicted_power_kw=0.0,
                source="manual",
            ),
            Forecast(
                plant_id="TEJAS001",
                forecast_timestamp=(reading_utc - timedelta(days=1)).replace(tzinfo=None),
                predicted_power_kw=0.0,
                source="manual",
            ),
        ]
    )
    db_session.commit()

    # /compare without explicit forecast_id rejects stale out-of-window forecasts
    resp_save = client.post(
        "/readings",
        auth=AUTH,
        json={
            "plant_id": "TEJAS001",
            "timestamp": reading_utc.isoformat(),
            "ambient_temperature": 31.0,
            "module_temperature": 45.0,
            "irradiation": 0.80,
            "actual_power_kw": 3950.0,
            "source": "scada",
        },
    )
    assert resp_save.status_code == 201
    reading_id = resp_save.json()["id"]
    ver = resp_save.json()["verification"]
    assert ver["comparison_mode"] == "retrospective_svr_estimate"
    assert ver["forecast_id"] is None

    cmp_resp = client.get(f"/plants/TEJAS001/compare?reading_id={reading_id}", auth=AUTH)
    assert cmp_resp.status_code == 404
    assert "within" in cmp_resp.json()["detail"].lower()


def test_retrospective_svr_uses_ist_local_hour_measured_module_temp_and_no_forecast_write(client, db_session):
    # 07:30 UTC == 13:00 IST (solar afternoon, Asia/Kolkata UTC+05:30)
    reading_utc = datetime(2026, 12, 5, 7, 30, 0, tzinfo=timezone.utc)
    captured_frames = []

    def spy_predict(frame):
        captured_frames.append(frame.copy())
        # High expected ~22000 kW on 27057.12 training cap -> ~4065 kW on 5 MW plant -> triggers alert when actual=1000 kW
        return [22000.0]

    forecasts_before = db_session.scalar(select(func.count()).select_from(Forecast))

    with patch.object(main_module.model, "predict", side_effect=spy_predict):
        resp = client.post(
            "/readings",
            auth=AUTH,
            json={
                "plant_id": "TEJAS001",
                "timestamp": reading_utc.isoformat(),
                "ambient_temperature": 30.5,
                "module_temperature": 47.8,
                "irradiation": 0.78,
                "actual_power_kw": 1000.0,
                "source": "scada",
            },
        )

    assert resp.status_code == 201
    body = resp.json()
    ver = body["verification"]
    assert ver["status"] == "deviation_detected"
    assert ver["comparison_mode"] == "retrospective_svr_estimate"
    assert ver["expected_source_label"] == "RETROSPECTIVE MODEL ESTIMATE"
    assert ver["is_retrospective_estimate"] is True
    assert ver["persisted_to_forecasts"] is False
    assert ver["plant_timezone"] == "Asia/Kolkata"
    assert ver["module_temperature_source"] == "Measured panel module temperature"
    assert "RETROSPECTIVE MODEL ESTIMATE" in ver["explanation"]
    assert ver["alert_generated"] is True
    assert ver["alert_id"] is not None

    # Never persisted into forecasts table
    forecasts_after = db_session.scalar(select(func.count()).select_from(Forecast))
    assert forecasts_after == forecasts_before

    # Verify SVR received measured module_temperature (not estimated) and local IST hour 13.0 (not UTC 7.5)
    assert len(captured_frames) == 1
    row = captured_frames[0].iloc[0]
    assert row["MODULE_TEMPERATURE"] == pytest.approx(47.8)
    expected_angle = 2 * math.pi * 13.0 / 24.0
    assert row["hour_sin"] == pytest.approx(math.sin(expected_angle), abs=1e-5)
    assert row["hour_cos"] == pytest.approx(math.cos(expected_angle), abs=1e-5)


def test_over_capacity_and_suspicious_nighttime_readings_suppress_operational_alerts(client, db_session):
    # Case A: Plant 77 (1 MW = 1000 kW) receives 2190 kW over-capacity reading
    resp_over = client.post(
        "/readings",
        auth=AUTH,
        json={
            "plant_id": "KMIT77",
            "timestamp": "2026-12-05T07:30:00Z",
            "ambient_temperature": 28.5,
            "module_temperature": 41.2,
            "irradiation": 0.72,
            "actual_power_kw": 2190.0,
            "source": "scada",
        },
    )
    assert resp_over.status_code == 201
    r1 = resp_over.json()
    # Original reading preserved intact
    assert r1["actual_power_kw"] == 2190.0
    v1 = r1["verification"]
    assert v1["status"] == "data_quality_warning"
    assert v1["expected_source_label"] == "DATA QUALITY WARNING"
    assert v1["data_quality_warning"] is True
    assert "exceeds_rated_capacity" in v1["data_quality_flags"]
    assert v1["alert_generated"] is False
    assert v1["alert_id"] is None

    # Case B: Nighttime irradiance (0.01) with high generation (500 kW) on 5 MW plant
    resp_night = client.post(
        "/readings",
        auth=AUTH,
        json={
            "plant_id": "TEJAS001",
            "timestamp": "2026-12-05T20:00:00Z",
            "ambient_temperature": 21.0,
            "module_temperature": 21.5,
            "irradiation": 0.01,
            "actual_power_kw": 500.0,
            "source": "scada",
        },
    )
    assert resp_night.status_code == 201
    v2 = resp_night.json()["verification"]
    assert v2["status"] == "data_quality_warning"
    assert "nighttime_generation" in v2["data_quality_flags"]
    assert v2["alert_generated"] is False

    # Case C: Thermal sensor inconsistency (module 15 C vs ambient 34 C)
    resp_thermal = client.post(
        "/readings",
        auth=AUTH,
        json={
            "plant_id": "TEJAS001",
            "timestamp": "2026-12-05T07:45:00Z",
            "ambient_temperature": 34.0,
            "module_temperature": 15.0,
            "irradiation": 0.70,
            "actual_power_kw": 1200.0,
            "source": "manual",
        },
    )
    assert resp_thermal.status_code == 201
    v3 = resp_thermal.json()["verification"]
    assert v3["status"] == "data_quality_warning"
    assert "thermal_inconsistency" in v3["data_quality_flags"]
    assert v3["alert_generated"] is False

    # Confirm zero false operational alerts were created in DB
    total_alerts = db_session.scalar(select(func.count()).select_from(Alert))
    assert total_alerts == 0


def test_repeated_verification_is_idempotent_with_null_forecast_id(client, db_session):
    reading_utc = datetime(2026, 12, 5, 7, 30, 0, tzinfo=timezone.utc)
    with patch.object(main_module.model, "predict", return_value=[22000.0]):
        resp1 = client.post(
            "/readings",
            auth=AUTH,
            json={
                "plant_id": "TEJAS001",
                "timestamp": reading_utc.isoformat(),
                "ambient_temperature": 31.0,
                "module_temperature": 46.0,
                "irradiation": 0.82,
                "actual_power_kw": 900.0,
                "source": "scada",
            },
        )
        assert resp1.status_code == 201
        r_body = resp1.json()
        reading_id = r_body["id"]
        first_alert_id = r_body["verification"]["alert_id"]
        assert r_body["verification"]["alert_generated"] is True
        assert first_alert_id is not None

        # Re-verify via PUT /readings/{id} — same reading_id with forecast_id=None must NOT duplicate alert
        resp2 = client.put(
            f"/readings/{reading_id}",
            auth=AUTH,
            json={"actual_power_kw": 950.0},
        )
        assert resp2.status_code == 200
        v2 = resp2.json()["verification"]
        assert v2["alert_generated"] is False
        assert v2["alert_reused"] is True
        assert v2["alert_id"] == first_alert_id

    alert_count = db_session.scalar(
        select(func.count()).select_from(Alert).where(Alert.reading_id == reading_id)
    )
    assert alert_count == 1


def test_reading_persistence_survives_verification_failure(client, db_session):
    with patch("alerts.service.verify_saved_reading", side_effect=RuntimeError("SVR crashed")):
        resp = client.post(
            "/readings",
            auth=AUTH,
            json={
                "plant_id": "TEJAS001",
                "timestamp": "2026-12-05T07:30:00Z",
                "ambient_temperature": 29.0,
                "module_temperature": 41.0,
                "irradiation": 0.70,
                "actual_power_kw": 3100.0,
                "source": "scada",
            },
        )

    assert resp.status_code == 201
    body = resp.json()
    assert body["actual_power_kw"] == 3100.0
    assert body["verification"]["status"] == "unavailable"
    assert body["verification"]["verification_available"] is False
    assert body["verification"]["expected_source_label"] == "VERIFICATION UNAVAILABLE"
    assert "unavailable" in body["verification"]["explanation"].lower()

    # Confirm Reading actually saved in DB
    saved_row = db_session.get(Reading, body["id"])
    assert saved_row is not None
    assert saved_row.actual_power_kw == 3100.0


def test_updating_reading_to_normal_resolves_active_alert_without_deleting_history(client, db_session):
    reading_utc = datetime(2026, 12, 5, 7, 30, 0, tzinfo=timezone.utc)
    forecast = Forecast(
        plant_id="TEJAS001",
        forecast_timestamp=reading_utc.replace(tzinfo=None),
        predicted_power_kw=4000.0,
        source="ml_model",
        model_version="svr-pipeline-sklearn-1.8.0",
    )
    db_session.add(forecast)
    db_session.commit()

    resp_bad = client.post(
        "/readings",
        auth=AUTH,
        json={
            "plant_id": "TEJAS001",
            "timestamp": reading_utc.isoformat(),
            "ambient_temperature": 30.0,
            "module_temperature": 44.0,
            "irradiation": 0.80,
            "actual_power_kw": 900.0,
            "source": "scada",
        },
    )
    assert resp_bad.status_code == 201
    reading_id = resp_bad.json()["id"]
    alert_id = resp_bad.json()["verification"]["alert_id"]
    assert resp_bad.json()["verification"]["alert_generated"] is True
    assert alert_id is not None

    # Operator acknowledges the alert, then updates the reading to normal output
    ack_resp = client.put(f"/alerts/{alert_id}", auth=AUTH, json={"status": "acknowledged"})
    assert ack_resp.status_code == 200
    assert ack_resp.json()["status"] == "acknowledged"

    resp_norm = client.put(
        f"/readings/{reading_id}",
        auth=AUTH,
        json={"actual_power_kw": 3950.0},
    )
    assert resp_norm.status_code == 200
    ver = resp_norm.json()["verification"]
    assert ver["status"] == "nominal"
    assert ver["deviation_detected"] is False
    assert ver["alert_generated"] is False
    assert ver["alert_id"] is None

    db_session.expire_all()
    saved_alert = db_session.get(Alert, alert_id)
    assert saved_alert is not None
    assert saved_alert.status == "resolved"
    assert saved_alert.resolved_at is not None


def test_updating_reading_while_abnormal_retains_id_preserves_status_and_refreshes_metrics(client, db_session):
    reading_utc = datetime(2026, 12, 5, 7, 30, 0, tzinfo=timezone.utc)
    f_old = Forecast(
        plant_id="TEJAS001",
        forecast_timestamp=(reading_utc - timedelta(minutes=15)).replace(tzinfo=None),
        predicted_power_kw=4000.0,
        source="ml_model",
        model_version="svr-pipeline-sklearn-1.8.0",
    )
    db_session.add(f_old)
    db_session.commit()

    resp1 = client.post(
        "/readings",
        auth=AUTH,
        json={
            "plant_id": "TEJAS001",
            "timestamp": reading_utc.isoformat(),
            "ambient_temperature": 31.0,
            "module_temperature": 45.0,
            "irradiation": 0.80,
            "actual_power_kw": 1200.0,
            "source": "scada",
        },
    )
    assert resp1.status_code == 201
    reading_id = resp1.json()["id"]
    alert_id = resp1.json()["verification"]["alert_id"]
    assert alert_id is not None

    # Acknowledge existing alert and add a closer forecast so forecast_id also updates
    client.put(f"/alerts/{alert_id}", auth=AUTH, json={"status": "acknowledged"})
    f_closer = Forecast(
        plant_id="TEJAS001",
        forecast_timestamp=reading_utc.replace(tzinfo=None),
        predicted_power_kw=4200.0,
        source="ml_model",
        model_version="svr-pipeline-sklearn-1.8.0",
    )
    db_session.add(f_closer)
    db_session.commit()

    resp2 = client.put(
        f"/readings/{reading_id}",
        auth=AUTH,
        json={"actual_power_kw": 1050.0},
    )
    assert resp2.status_code == 200
    v2 = resp2.json()["verification"]
    assert v2["status"] == "deviation_detected"
    assert v2["alert_generated"] is False
    assert v2["alert_reused"] is True
    assert v2["alert_id"] == alert_id
    assert v2["alert_status"] == "acknowledged"

    db_session.expire_all()
    refreshed = db_session.get(Alert, alert_id)
    assert refreshed is not None
    assert refreshed.status == "acknowledged"
    assert refreshed.resolved_at is None
    assert refreshed.forecast_id == f_closer.id
    assert refreshed.predicted_power_kw == 4200.0
    assert refreshed.actual_power_kw == 1050.0
    assert refreshed.residual_kw == -3150.0
    assert refreshed.deviation_percent == pytest.approx(75.0)
    assert refreshed.severity == "high"
    assert f"[Forecast #{f_closer.id}]" in refreshed.message

    total_alerts = db_session.scalar(
        select(func.count()).select_from(Alert).where(Alert.reading_id == reading_id)
    )
    assert total_alerts == 1


def test_updating_reading_to_data_quality_warning_resolves_active_alert_and_creates_none(client, db_session):
    reading_utc = datetime(2026, 12, 5, 7, 30, 0, tzinfo=timezone.utc)
    forecast = Forecast(
        plant_id="TEJAS001",
        forecast_timestamp=reading_utc.replace(tzinfo=None),
        predicted_power_kw=4000.0,
        source="ml_model",
    )
    db_session.add(forecast)
    db_session.commit()

    resp1 = client.post(
        "/readings",
        auth=AUTH,
        json={
            "plant_id": "TEJAS001",
            "timestamp": reading_utc.isoformat(),
            "ambient_temperature": 30.0,
            "module_temperature": 44.0,
            "irradiation": 0.78,
            "actual_power_kw": 800.0,
            "source": "scada",
        },
    )
    assert resp1.status_code == 201
    reading_id = resp1.json()["id"]
    alert_id = resp1.json()["verification"]["alert_id"]
    assert alert_id is not None

    # Update reading above TEJAS001 rated capacity (5 MW = 5000 kW) -> data quality warning
    resp_dq = client.put(
        f"/readings/{reading_id}",
        auth=AUTH,
        json={"actual_power_kw": 6500.0},
    )
    assert resp_dq.status_code == 200
    body_dq = resp_dq.json()
    assert body_dq["actual_power_kw"] == 6500.0
    ver = body_dq["verification"]
    assert ver["status"] == "data_quality_warning"
    assert ver["data_quality_warning"] is True
    assert "exceeds_rated_capacity" in ver["data_quality_flags"]
    assert ver["alert_generated"] is False
    assert ver["alert_id"] is None

    db_session.expire_all()
    old_alert = db_session.get(Alert, alert_id)
    assert old_alert is not None
    assert old_alert.status == "resolved"
    assert old_alert.resolved_at is not None

    total_alerts = db_session.scalar(
        select(func.count()).select_from(Alert).where(Alert.reading_id == reading_id)
    )
    assert total_alerts == 1


def test_repeated_verification_does_not_create_duplicate_active_alerts(client, db_session):
    reading_utc = datetime(2026, 12, 5, 7, 30, 0, tzinfo=timezone.utc)
    forecast = Forecast(
        plant_id="TEJAS001",
        forecast_timestamp=reading_utc.replace(tzinfo=None),
        predicted_power_kw=4000.0,
        source="ml_model",
    )
    db_session.add(forecast)
    db_session.commit()

    resp1 = client.post(
        "/readings",
        auth=AUTH,
        json={
            "plant_id": "TEJAS001",
            "timestamp": reading_utc.isoformat(),
            "ambient_temperature": 30.0,
            "module_temperature": 44.0,
            "irradiation": 0.78,
            "actual_power_kw": 900.0,
            "source": "scada",
        },
    )
    assert resp1.status_code == 201
    reading_id = resp1.json()["id"]
    first_alert_id = resp1.json()["verification"]["alert_id"]

    # Repeated PUT verification and POST /compare must never create duplicate active alerts
    resp_put = client.put(f"/readings/{reading_id}", auth=AUTH, json={"actual_power_kw": 950.0})
    assert resp_put.status_code == 200
    assert resp_put.json()["verification"]["alert_id"] == first_alert_id
    assert resp_put.json()["verification"]["alert_generated"] is False

    resp_cmp = client.post(
        f"/plants/TEJAS001/compare",
        auth=AUTH,
        json={"forecast_id": forecast.id, "reading_id": reading_id, "create_alert": True},
    )
    assert resp_cmp.status_code == 200
    assert resp_cmp.json()["alert_generated"] is False
    assert resp_cmp.json()["alert"]["id"] == first_alert_id

    active_count = db_session.scalar(
        select(func.count())
        .select_from(Alert)
        .where(Alert.reading_id == reading_id, Alert.status.in_(("open", "acknowledged")))
    )
    assert active_count == 1


def test_new_deviation_after_manual_resolution_creates_new_alert_without_reopening_old(client, db_session):
    reading_utc = datetime(2026, 12, 5, 7, 30, 0, tzinfo=timezone.utc)
    forecast = Forecast(
        plant_id="TEJAS001",
        forecast_timestamp=reading_utc.replace(tzinfo=None),
        predicted_power_kw=4000.0,
        source="ml_model",
    )
    db_session.add(forecast)
    db_session.commit()

    resp1 = client.post(
        "/readings",
        auth=AUTH,
        json={
            "plant_id": "TEJAS001",
            "timestamp": reading_utc.isoformat(),
            "ambient_temperature": 30.0,
            "module_temperature": 44.0,
            "irradiation": 0.78,
            "actual_power_kw": 900.0,
            "source": "scada",
        },
    )
    assert resp1.status_code == 201
    reading_id = resp1.json()["id"]
    old_alert_id = resp1.json()["verification"]["alert_id"]

    resolve_resp = client.put(f"/alerts/{old_alert_id}", auth=AUTH, json={"status": "resolved"})
    assert resolve_resp.status_code == 200
    old_resolved_at = db_session.get(Alert, old_alert_id).resolved_at

    # Introduce a new deviation after operator resolved the first alert
    resp2 = client.put(
        f"/readings/{reading_id}",
        auth=AUTH,
        json={"actual_power_kw": 1150.0},
    )
    assert resp2.status_code == 200
    v2 = resp2.json()["verification"]
    new_alert_id = v2["alert_id"]
    assert v2["alert_generated"] is True
    assert v2["alert_reused"] is False
    assert v2["alert_status"] == "open"
    assert new_alert_id is not None
    assert new_alert_id != old_alert_id

    # Repeated verification of this new deviation must reuse the new active alert, not reopen old or duplicate
    resp3 = client.put(
        f"/readings/{reading_id}",
        auth=AUTH,
        json={"actual_power_kw": 1200.0},
    )
    assert resp3.status_code == 200
    v3 = resp3.json()["verification"]
    assert v3["alert_generated"] is False
    assert v3["alert_reused"] is True
    assert v3["alert_id"] == new_alert_id

    db_session.expire_all()
    old_row = db_session.get(Alert, old_alert_id)
    new_row = db_session.get(Alert, new_alert_id)
    assert old_row.status == "resolved"
    assert old_row.resolved_at == old_resolved_at
    assert old_row.actual_power_kw == 900.0

    assert new_row.status == "open"
    assert new_row.resolved_at is None
    assert new_row.actual_power_kw == 1200.0


def test_unavailable_verification_preserves_existing_active_alert(client, db_session):
    reading_utc = datetime(2026, 12, 5, 7, 30, 0, tzinfo=timezone.utc)
    forecast = Forecast(
        plant_id="TEJAS001",
        forecast_timestamp=reading_utc.replace(tzinfo=None),
        predicted_power_kw=4000.0,
        source="ml_model",
    )
    db_session.add(forecast)
    db_session.commit()

    resp1 = client.post(
        "/readings",
        auth=AUTH,
        json={
            "plant_id": "TEJAS001",
            "timestamp": reading_utc.isoformat(),
            "ambient_temperature": 30.0,
            "module_temperature": 44.0,
            "irradiation": 0.78,
            "actual_power_kw": 900.0,
            "source": "scada",
        },
    )
    assert resp1.status_code == 201
    reading_id = resp1.json()["id"]
    alert_id = resp1.json()["verification"]["alert_id"]

    with patch("alerts.service.verify_saved_reading", side_effect=RuntimeError("Verification crashed")):
        resp2 = client.put(
            f"/readings/{reading_id}",
            auth=AUTH,
            json={"actual_power_kw": 3950.0},
        )
    assert resp2.status_code == 200
    assert resp2.json()["verification"]["status"] == "unavailable"

    db_session.expire_all()
    existing_alert = db_session.get(Alert, alert_id)
    assert existing_alert is not None
    assert existing_alert.status == "open"
    assert existing_alert.resolved_at is None


def test_compare_rejects_mismatched_plant_out_of_window_and_future_forecasts_without_alerts(
    client, db_session
):
    reading_utc = datetime(2026, 12, 5, 7, 30, 0, tzinfo=timezone.utc)
    # Forecast for a DIFFERENT plant (KMIT77) at the exact same timestamp
    other_plant_forecast = Forecast(
        plant_id="KMIT77",
        forecast_timestamp=reading_utc.replace(tzinfo=None),
        predicted_power_kw=900.0,
        source="ml_model",
    )
    # Forecast for TEJAS001 that is 120 minutes away (outside +/-30 min tolerance)
    stale_forecast = Forecast(
        plant_id="TEJAS001",
        forecast_timestamp=(reading_utc - timedelta(minutes=120)).replace(tzinfo=None),
        predicted_power_kw=4000.0,
        source="ml_model",
    )
    # Future forecast for tomorrow
    future_forecast = Forecast(
        plant_id="TEJAS001",
        forecast_timestamp=(datetime.now(timezone.utc) + timedelta(days=1)).replace(tzinfo=None),
        predicted_power_kw=4000.0,
        source="ml_model",
    )
    reading = Reading(
        plant_id="TEJAS001",
        timestamp=reading_utc.replace(tzinfo=None),
        ambient_temperature=30.0,
        module_temperature=44.0,
        irradiation=0.78,
        actual_power_kw=800.0,
        source="scada",
    )
    db_session.add_all([other_plant_forecast, stale_forecast, future_forecast, reading])
    db_session.commit()

    # 1. Mismatched plant forecast_id -> 404
    resp_mismatch = client.post(
        "/plants/TEJAS001/compare",
        auth=AUTH,
        json={"forecast_id": other_plant_forecast.id, "reading_id": reading.id, "create_alert": True},
    )
    assert resp_mismatch.status_code == 404

    # 2. Explicit out-of-window forecast (120 min apart) -> within_tolerance=False, NO deviation, NO alert
    resp_stale = client.post(
        "/plants/TEJAS001/compare",
        auth=AUTH,
        json={"forecast_id": stale_forecast.id, "reading_id": reading.id, "create_alert": True},
    )
    assert resp_stale.status_code == 200
    stale_body = resp_stale.json()
    assert stale_body["within_tolerance"] is False
    assert stale_body["time_gap_minutes"] == 120
    assert stale_body["deviation_detected"] is False
    assert stale_body["alert_generated"] is False
    assert stale_body["alert"] is None

    # 3. Future forecast passed explicitly -> NO deviation, NO alert
    resp_future = client.post(
        "/plants/TEJAS001/compare",
        auth=AUTH,
        json={"forecast_id": future_forecast.id, "reading_id": reading.id, "create_alert": True},
    )
    assert resp_future.status_code == 200
    future_body = resp_future.json()
    assert future_body["deviation_detected"] is False
    assert future_body["alert_generated"] is False
    assert future_body["alert"] is None

    # Confirm zero false alerts were persisted
    assert db_session.scalar(select(func.count()).select_from(Alert)) == 0
