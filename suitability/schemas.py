"""Pydantic v2 schemas for Solar Site Suitability & Location Recommendations."""

from typing import Any, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, field_validator


DataStatus = Literal["verified", "unavailable"]
ReliabilityStatus = Literal["reliable", "limited_confidence", "insufficient_evidence"]


class SuitabilityAnalyzeRequest(BaseModel):
    """On-demand request body for analyzing solar site suitability in a district."""

    model_config = ConfigDict(str_strip_whitespace=True)

    state: str = Field(default="Telangana", min_length=2, max_length=100)
    district: str = Field(min_length=2, max_length=100)
    desired_capacity_mw: Optional[float] = Field(
        default=None,
        gt=0,
        le=5000,
        allow_inf_nan=False,
    )

    @field_validator("state", "district")
    @classmethod
    def reject_blank_text(cls, value: str) -> str:
        cleaned = " ".join(value.strip().split())
        if len(cleaned) < 2:
            raise ValueError("Must contain at least 2 characters.")
        return cleaned


class PVAssumptions(BaseModel):
    """Explicit modelled PV estimation assumptions for reproducibility."""

    reference_capacity_kwp: float
    target_capacity_mw: Optional[float] = None
    panel_technology: str
    mounting_type: str
    orientation_mode: str
    optimal_tilt_deg: Optional[float] = None
    optimal_azimuth_deg: Optional[float] = None
    system_losses_percent: float
    radiation_database: Optional[str] = None
    meteo_database: Optional[str] = None
    climatology_years: Optional[str] = None
    pv_source: str
    is_modelled_estimate: bool = True
    estimate_note: str


class SolarPotentialMetrics(BaseModel):
    """Long-term historical solar & climate indicators for a candidate zone."""

    ghi_kwh_m2_day: Optional[float] = None
    ghi_nasa_power_kwh_m2_day: Optional[float] = None
    ghi_validation_diff_pct: Optional[float] = None
    direct_radiation_kwh_m2_day: Optional[float] = None
    diffuse_radiation_kwh_m2_day: Optional[float] = None
    pvout_kwh_kwp_year: Optional[float] = None
    estimated_annual_generation_mwh: Optional[float] = None
    sunshine_duration_hours_day: Optional[float] = None
    average_temperature_c: Optional[float] = None
    cloud_cover_percent: Optional[float] = None
    annual_rainfall_mm: Optional[float] = None
    monsoon_rainfall_share_percent: Optional[float] = None
    seasonal_pattern_summary: str
    historical_dataset: str
    historical_period: str
    historical_period_start: str
    historical_period_end: str
    historical_spatial_resolution: str
    metric_availability: dict[str, str]


class TerrainMetrics(BaseModel):
    """Terrain elevation and computed slope."""

    elevation_m: Optional[float] = None
    slope_percent: Optional[float] = None
    terrain_source: Optional[str] = None


class InfrastructureMetrics(BaseModel):
    """Mapped infrastructure proximity & land cover tags (never extrapolated when absent)."""

    nearest_substation_km: Optional[float] = None
    nearest_power_line_km: Optional[float] = None
    nearest_road_km: Optional[float] = None
    land_cover_summary: str
    land_cover_status: DataStatus
    infrastructure_status: DataStatus
    source_note: str


class CriterionEvaluation(BaseModel):
    """Transparent per-criterion score and verification state."""

    key: str
    label: str
    category: str
    raw_value: Optional[float] = None
    unit: Optional[str] = None
    display_value: str
    weight: float
    score: Optional[float] = None
    status: DataStatus
    source: str
    explanation: str


class CandidateLocation(BaseModel):
    """Indicative candidate geographical zone evaluated within the district."""

    rank: Optional[int] = None
    candidate_id: str
    name: str
    sector_label: str
    is_indicative_screening_zone: bool = True
    latitude: float
    longitude: float
    overall_score: Optional[float] = None
    data_completeness_percent: float
    ranking_confidence: ReliabilityStatus
    solar_potential: SolarPotentialMetrics
    pv_assumptions: PVAssumptions
    terrain: TerrainMetrics
    infrastructure: InfrastructureMetrics
    criteria_breakdown: list[CriterionEvaluation]
    strengths: list[str]
    weaknesses: list[str]
    construction_challenges: list[str]
    recommended_next_steps: list[str]


class ScoringCriterionSpec(BaseModel):
    """Methodology criterion specification exposed transparently in the API."""

    key: str
    label: str
    provisional_weight: float
    scoring_thresholds: str
    note: str


class ScoringMethodology(BaseModel):
    """Documents weights, anti-double-counting choices, and provisional status."""

    provisional: bool = True
    provisional_notice: str
    minimum_data_completeness_for_reliable_ranking_pct: float
    missing_data_policy: str
    correlated_solar_handling: str
    criteria: list[ScoringCriterionSpec]


class DataSourceRecord(BaseModel):
    """Attribution & coverage summary of external datasets queried."""

    name: str
    role: str
    status: DataStatus
    period_or_version: str
    spatial_resolution: str
    attribution: Optional[str] = None


class DistrictRegionsResponse(BaseModel):
    """Supported India states and districts catalog."""

    country: str
    states: list[str]
    districts_by_state: dict[str, list[str]]


class SuitabilityAnalyzeResponse(BaseModel):
    """Full on-demand district solar site screening response."""

    state: str
    district: str
    desired_capacity_mw: Optional[float] = None
    district_center: dict[str, float]
    district_bbox: Optional[list[float]] = None
    boundary_geojson: Optional[dict[str, Any]] = None
    boundary_source: str
    boundary_is_fallback: bool
    ranking_reliability: ReliabilityStatus
    overall_data_completeness_percent: float
    preliminary_screening_disclaimer: str
    candidates: list[CandidateLocation]
    scoring_methodology: ScoringMethodology
    data_sources_used: list[DataSourceRecord]
    warnings: list[str]
