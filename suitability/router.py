"""REST API endpoints for Solar Site Suitability & Location Recommendations.

GET  /site-suitability/regions   Return India state and district catalog
POST /site-suitability/analyze   Run on-demand district solar site screening
"""

from fastapi import APIRouter, Depends, HTTPException

from api.rate_limit import limit_suitability_requests

from suitability.schemas import (
    DistrictRegionsResponse,
    SuitabilityAnalyzeRequest,
    SuitabilityAnalyzeResponse,
)
from suitability.service import (
    INDIA_STATES_AND_DISTRICTS,
    SuitabilityProviderError,
    analyze_district_suitability,
)

router = APIRouter(prefix="/site-suitability", tags=["Site Suitability"])


@router.get("/regions", response_model=DistrictRegionsResponse)
def list_suitability_regions():
    """Return supported Telangana districts for solar site suitability screening."""
    return DistrictRegionsResponse(
        country="India",
        states=["Telangana"],
        districts_by_state={"Telangana": INDIA_STATES_AND_DISTRICTS["Telangana"]},
    )


@router.post(
    "/analyze",
    response_model=SuitabilityAnalyzeResponse,
    dependencies=[Depends(limit_suitability_requests)],
)
def analyze_site_suitability(payload: SuitabilityAnalyzeRequest):
    """Run on-demand solar site suitability screening for a selected district."""
    try:
        return analyze_district_suitability(
            state=payload.state,
            district=payload.district,
            desired_capacity_mw=payload.desired_capacity_mw,
        )
    except SuitabilityProviderError as error:
        raise HTTPException(
            status_code=error.status_code,
            detail=error.message,
        ) from None
