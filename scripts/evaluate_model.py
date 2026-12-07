"""Standalone offline evaluation script for the existing TEJAS SVR model.

Inspects the saved model and configuration, enforces exact 6-feature ordering
and preprocessing, checks for training-data overlap, and prints MAE, RMSE, and R2
only when genuine unseen test data is supplied.
"""

from __future__ import annotations

import argparse
import json
import math
from pathlib import Path
import sys

import joblib
import numpy as np
import pandas as pd
from sklearn.metrics import mean_absolute_error, mean_squared_error, r2_score

PROJECT_DIR = Path(__file__).resolve().parent.parent
MODEL_PATH = PROJECT_DIR / "models" / "solar_model.joblib"
CONFIG_PATH = PROJECT_DIR / "models" / "model_config.json"
PROCESSED_DATA_PATH = PROJECT_DIR / "data" / "processed" / "solar_processed.csv"


def load_artifacts() -> tuple[object, dict]:
    """Load the saved SVR pipeline and configuration without modifying them."""
    if not MODEL_PATH.exists():
        raise FileNotFoundError(f"Model file not found: {MODEL_PATH}")
    if not CONFIG_PATH.exists():
        raise FileNotFoundError(f"Model config file not found: {CONFIG_PATH}")

    model = joblib.load(MODEL_PATH)
    with open(CONFIG_PATH, "r", encoding="utf-8") as handle:
        config = json.load(handle)
    return model, config


def prepare_features(df: pd.DataFrame, config: dict) -> tuple[pd.DataFrame, pd.Series]:
    """Prepare the exact 6 SVR input features and AC_POWER target."""
    data = df.copy()
    plant_2_id = int(config["plant_2_id"])
    plant_code_map = {4135001: 0, plant_2_id: 1}

    if "plant_code" not in data.columns:
        if "PLANT_ID" not in data.columns:
            raise ValueError("Test CSV must include 'PLANT_ID' or 'plant_code'.")
        data["PLANT_ID"] = pd.to_numeric(data["PLANT_ID"], errors="coerce")
        data["plant_code"] = data["PLANT_ID"].map(plant_code_map)

    if "hour_sin" not in data.columns or "hour_cos" not in data.columns:
        if "DATE_TIME" not in data.columns:
            raise ValueError("Test CSV must include 'DATE_TIME' or ('hour_sin', 'hour_cos').")
        dt = pd.to_datetime(data["DATE_TIME"], errors="coerce")
        hour_decimal = dt.dt.hour + dt.dt.minute / 60.0 + dt.dt.second / 3600.0
        angle = 2.0 * math.pi * hour_decimal / 24.0
        data["hour_sin"] = np.sin(angle)
        data["hour_cos"] = np.cos(angle)

    feature_names = list(config["features"])
    required = feature_names + ["AC_POWER"]
    missing = [col for col in required if col not in data.columns]
    if missing:
        raise ValueError(f"Test CSV is missing required columns: {missing}")

    for col in required:
        data[col] = pd.to_numeric(data[col], errors="coerce")

    data = data.dropna(subset=required).reset_index(drop=True)
    if data.empty:
        raise ValueError("No valid rows remain after removing missing/non-numeric values.")

    data["plant_code"] = data["plant_code"].astype(int)
    return data, data["AC_POWER"].astype(float)


def count_training_overlap(test_df: pd.DataFrame) -> int:
    """Count (PLANT_ID, DATE_TIME) rows shared with data/processed/solar_processed.csv."""
    if not PROCESSED_DATA_PATH.exists():
        return 0
    if "PLANT_ID" not in test_df.columns or "DATE_TIME" not in test_df.columns:
        return 0

    ref = pd.read_csv(PROCESSED_DATA_PATH, usecols=["PLANT_ID", "DATE_TIME"])
    ref_keys = set(zip(pd.to_numeric(ref["PLANT_ID"], errors="coerce"), pd.to_datetime(ref["DATE_TIME"], errors="coerce")))
    test_keys = zip(
        pd.to_numeric(test_df["PLANT_ID"], errors="coerce"),
        pd.to_datetime(test_df["DATE_TIME"], errors="coerce"),
    )
    return sum(1 for key in test_keys if key in ref_keys)


def print_limitation_notice(config: dict) -> None:
    """Explain why offline evaluation cannot fabricate metrics from existing files."""
    print("=" * 68)
    print("TEJAS SVR Model - Offline Evaluation")
    print("=" * 68)
    print(f"Model file  : {MODEL_PATH}")
    print(f"Config file : {CONFIG_PATH}")
    print(f"Model ver.  : {config.get('model_version', 'unknown')}")
    print(f"Features (6): {config['features']}")
    print()
    print("EVALUATION SKIPPED: No independent unseen test dataset or reproducible")
    print("train/test split exists in this repository.")
    print()
    print("Why metrics were not generated from existing CSV files:")
    print("1. No model training script, notebook, or split metadata (random_state,")
    print("   cutoff timestamp, or held-out X_test/y_test file) exists in the repo.")
    print("2. data/processed/solar_processed.csv (built from data/raw/Plant_1_* and")
    print("   Plant_2_* for 2020-05-15 to 2020-06-17) is documented in")
    print("   models/model_config.json as the training dataset source.")
    print("3. Evaluating on rows overlapping with training data produces")
    print("   misleadingly optimistic in-sample metrics rather than generalization error.")
    print()
    print("How to run on genuine unseen test data:")
    print("  python scripts/evaluate_model.py --test-csv path/to/unseen_test_data.csv")
    print("=" * 68)


def evaluate(test_csv: Path) -> int:
    """Run offline evaluation on an external unseen test CSV file."""
    model, config = load_artifacts()
    if not test_csv.exists():
        print(f"Error: test CSV not found: {test_csv}", file=sys.stderr)
        return 1
    if PROCESSED_DATA_PATH.exists() and test_csv.resolve() == PROCESSED_DATA_PATH.resolve():
        print(
            f"Error: {test_csv} is the processed training dataset. "
            "Refusing to report invalid in-sample metrics.",
            file=sys.stderr,
        )
        return 1

    raw_df = pd.read_csv(test_csv)
    overlap_count = count_training_overlap(raw_df)
    if overlap_count > 0:
        print(
            f"Error: {overlap_count} row(s) in {test_csv} overlap with "
            f"{PROCESSED_DATA_PATH}. Refusing to report invalid metrics.",
            file=sys.stderr,
        )
        return 1

    data, y_true = prepare_features(raw_df, config)
    feature_names = list(config["features"])
    daytime_cutoff = float(config["daytime_irradiation"])

    raw_pred = np.asarray(model.predict(data[feature_names]), dtype=float)
    y_pred = np.where(
        data["IRRADIATION"].to_numpy(dtype=float) <= daytime_cutoff,
        0.0,
        np.maximum(raw_pred, 0.0),
    )

    mae = float(mean_absolute_error(y_true, y_pred))
    rmse = float(math.sqrt(mean_squared_error(y_true, y_pred)))
    r2 = float(r2_score(y_true, y_pred))

    print("=" * 68)
    print("TEJAS SVR Model - Offline Evaluation Results (Unseen Test Data)")
    print("=" * 68)
    print(f"Model version : {config.get('model_version', 'unknown')}")
    print(f"Test dataset  : {test_csv}")
    print(f"Rows evaluated: {len(data)}")
    print(f"MAE  (kW)     : {mae:,.2f}")
    print(f"RMSE (kW)     : {rmse:,.2f}")
    print(f"R2 score      : {r2:.4f}")
    print("=" * 68)
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Offline evaluation for TEJAS SVR model.")
    parser.add_argument(
        "--test-csv",
        type=Path,
        default=None,
        help="Path to an independent unseen test CSV file.",
    )
    args = parser.parse_args()

    if args.test_csv is None:
        _, config = load_artifacts()
        print_limitation_notice(config)
        return 0

    return evaluate(args.test_csv)


if __name__ == "__main__":
    raise SystemExit(main())
