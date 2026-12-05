import { clearEl, el } from '../utils/dom.js';
import { iconEl } from '../utils/icons.js';
import { analyzeSiteSuitability, getSuitabilityRegions } from '../api/suitabilityApi.js';
import { StatusIndicator } from '../components/data-display/StatusIndicator.js';
import { EmptyState, ErrorState, LoadingState } from '../components/feedback/Feedback.js';
import { PageHeader } from '../components/layout/PageHeader.js';
import { createSiteSuitabilityMap } from '../components/maps/SiteSuitabilityMap.js';

const UNAVAILABLE_LABEL = 'Data unavailable';

const RELIABILITY_META = {
  reliable: {
    label: 'RELIABLE',
    tone: 'success',
    headline: 'Preliminary screening datasets verified across queried sources',
  },
  limited_confidence: {
    label: 'LIMITED CONFIDENCE (PROVISIONAL)',
    tone: 'warning',
    headline: 'Limited Confidence — Provisional Screening Result',
  },
  insufficient_evidence: {
    label: 'INSUFFICIENT EVIDENCE',
    tone: 'danger',
    headline: 'Insufficient Evidence — Composite Score & Rank Withheld (Null)',
  },
};

function formatMetric(value, unit = '', decimals = 1) {
  if (value === null || value === undefined || Number.isNaN(Number(value))) return UNAVAILABLE_LABEL;
  const formatted = Number(value).toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: decimals });
  return unit ? `${formatted} ${unit}` : formatted;
}

function renderVal(value, unit = '', decimals = 1) {
  const text = formatMetric(value, unit, decimals);
  if (text === UNAVAILABLE_LABEL) return el('span', { className: 'ssp-unavailableText' }, UNAVAILABLE_LABEL);
  return text;
}

function getReliabilityMeta(status) {
  return RELIABILITY_META[status] || RELIABILITY_META.limited_confidence;
}

export function mountSiteSuitabilityPage(container) {
  let destroyed = false;
  let regionsLoading = true;
  let regionsError = null;
  let regions = null;

  let selectedState = '';
  let selectedDistrict = '';
  let desiredCapacityMw = '';
  let validationError = '';

  let analyzing = false;
  let analyzeError = null;
  let analysisResult = null;
  let previousSuccessful = null;
  let selectedCandidateId = null;

  let analyzeAbortCtrl = null;
  let mapCtrl = null;

  const page = el('div', { className: 'ssp-root' });
  container.appendChild(page);

  const archiveActiveResult = () => {
    if (analysisResult) previousSuccessful = analysisResult;
    analysisResult = null;
    selectedCandidateId = null;
  };

  const loadRegions = async (force = false) => {
    regionsLoading = true;
    regionsError = null;
    render();
    try {
      const data = await getSuitabilityRegions(undefined, { force });
      if (destroyed) return;
      regions = data;
      const statesList = Array.isArray(data?.states) ? data.states : [];
      if (statesList.length > 0) {
        const defState = statesList.includes('Telangana') ? 'Telangana' : statesList[0];
        const dists = data?.districts_by_state?.[defState] || [];
        if (!selectedState || !statesList.includes(selectedState)) selectedState = defState;
        const availDists = data?.districts_by_state?.[selectedState] || dists;
        if (!selectedDistrict || !availDists.includes(selectedDistrict)) selectedDistrict = availDists[0] || '';
      }
      regionsLoading = false;
    } catch (err) {
      if (destroyed || err?.isCanceled) return;
      regionsError = err;
      regionsLoading = false;
    }
    render();
  };

  const runAnalysis = async () => {
    if (!selectedState || !selectedDistrict) {
      validationError = 'Please select both a state and a district before running analysis.';
      render();
      return;
    }
    if (desiredCapacityMw !== '') {
      const cap = Number(desiredCapacityMw);
      if (!Number.isFinite(cap) || cap <= 0 || cap > 5000) {
        validationError = 'Desired plant capacity must be greater than 0 and at most 5000 MW.';
        render();
        return;
      }
    }

    validationError = '';
    analyzeError = null;
    archiveActiveResult();
    analyzing = true;
    render();

    if (analyzeAbortCtrl) analyzeAbortCtrl.abort();
    const ctrl = new AbortController();
    analyzeAbortCtrl = ctrl;

    try {
      const result = await analyzeSiteSuitability(
        {
          state: selectedState,
          district: selectedDistrict,
          desired_capacity_mw: desiredCapacityMw === '' ? null : Number(desiredCapacityMw),
        },
        ctrl.signal
      );
      if (destroyed || ctrl.signal.aborted) return;
      analysisResult = result;
      previousSuccessful = null;
      const firstCand = Array.isArray(result?.candidates) ? result.candidates[0] : null;
      selectedCandidateId = firstCand ? firstCand.candidate_id : null;
      analyzing = false;
    } catch (err) {
      if (destroyed || ctrl.signal.aborted || err?.isCanceled) return;
      analysisResult = null;
      selectedCandidateId = null;
      analyzeError = err;
      analyzing = false;
    }
    render();
  };

  const selectCandidate = (candId) => {
    selectedCandidateId = candId;
    if (mapCtrl) mapCtrl.setSelected(candId);
    renderDetailsAndRows();
  };

  const mapHost = el('div');
  const resultsDetailsHost = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '20px' } });

  const renderDetailsAndRows = () => {
    clearEl(resultsDetailsHost);
    if (!analysisResult || analyzing) return;

    const candidates = Array.isArray(analysisResult.candidates) ? analysisResult.candidates : [];
    const selectedCandidate = candidates.find((c) => c.candidate_id === selectedCandidateId) || candidates[0] || null;

    // Comparison Table
    resultsDetailsHost.appendChild(
      el(
        'section',
        { className: 'surface-card ssp-panel', 'aria-label': 'Candidate comparison' },
        el(
          'div',
          { className: 'ssp-sectionHeadingRow' },
          el(
            'div',
            null,
            el('h2', { className: 'ssp-sectionTitle' }, 'Candidate Location Comparison'),
            el('p', { className: 'ssp-sectionSub' }, 'Click any indicative zone row or map marker to inspect full metrics, assumptions, and field-verification steps.')
          )
        ),
        candidates.length === 0
          ? EmptyState({ icon: 'map-pin', title: 'No candidate zones returned', description: 'The backend did not return any candidate zones for this district.' })
          : el(
              'div',
              { className: 'ssp-tableWrapper' },
              el(
                'table',
                { className: 'ssp-table' },
                el(
                  'thead',
                  null,
                  el(
                    'tr',
                    null,
                    el('th', null, 'Rank'),
                    el('th', null, 'Candidate Location'),
                    el('th', null, 'Coordinates'),
                    el('th', null, 'Solar GHI'),
                    el('th', null, 'PVOUT (Modelled)'),
                    el('th', null, 'Est. Annual Gen'),
                    el('th', null, 'Elevation'),
                    el('th', null, 'Slope'),
                    el('th', null, 'Suitability Score'),
                    el('th', null, 'Data Completeness'),
                    el('th', null, 'Ranking Confidence')
                  )
                ),
                el(
                  'tbody',
                  null,
                  ...candidates.map((cand) => {
                    const isSel = cand.candidate_id === selectedCandidate?.candidate_id;
                    const confMeta = getReliabilityMeta(cand.ranking_confidence);
                    return el(
                      'tr',
                      {
                        'aria-selected': String(isSel),
                        className: `ssp-tableRow ${isSel ? 'ssp-tableRowSelected' : ''}`,
                        onClick: () => selectCandidate(cand.candidate_id),
                      },
                      el('td', { className: 'mono' }, cand.rank !== null && cand.rank !== undefined ? `#${cand.rank}` : el('span', { className: 'ssp-unavailableText' }, UNAVAILABLE_LABEL)),
                      el(
                        'td',
                        null,
                        el('button', { type: 'button', className: 'ssp-selectBtn', onClick: (e) => { e.stopPropagation(); selectCandidate(cand.candidate_id); } }, cand.name),
                        el('div', { style: { fontSize: '11px', color: 'var(--text-muted)' } }, `${cand.sector_label} • Indicative zone (not a land parcel)`)
                      ),
                      el('td', { className: 'mono' }, `${Number(cand.latitude).toFixed(4)}°, ${Number(cand.longitude).toFixed(4)}°`),
                      el('td', { className: 'tabular-nums' }, renderVal(cand.solar_potential?.ghi_kwh_m2_day, 'kWh/m²/day', 2)),
                      el('td', { className: 'tabular-nums' }, renderVal(cand.solar_potential?.pvout_kwh_kwp_year, 'kWh/kWp/yr', 1)),
                      el('td', { className: 'tabular-nums' }, renderVal(cand.solar_potential?.estimated_annual_generation_mwh, 'MWh/yr', 1)),
                      el('td', { className: 'tabular-nums' }, renderVal(cand.terrain?.elevation_m, 'm', 1)),
                      el('td', { className: 'tabular-nums' }, renderVal(cand.terrain?.slope_percent, '%', 2)),
                      el('td', { className: 'tabular-nums' }, renderVal(cand.overall_score, '/ 100', 1)),
                      el('td', { className: 'tabular-nums' }, formatMetric(cand.data_completeness_percent, '%', 1)),
                      el('td', null, StatusIndicator({ tone: confMeta.tone, label: confMeta.label }))
                    );
                  })
                )
              )
            )
      )
    );

    if (selectedCandidate) {
      const sp = selectedCandidate.solar_potential;
      const pv = selectedCandidate.pv_assumptions;
      const tr = selectedCandidate.terrain;
      const inf = selectedCandidate.infrastructure;
      const conf = getReliabilityMeta(selectedCandidate.ranking_confidence);

      resultsDetailsHost.appendChild(
        el(
          'section',
          { className: 'surface-card ssp-panel', 'aria-label': 'Candidate detail assessment' },
          el(
            'div',
            { className: 'ssp-sectionHeadingRow' },
            el(
              'div',
              null,
              el('span', { className: 'eyebrow' }, `INDICATIVE ZONE ASSESSMENT • ${selectedCandidate.candidate_id}`),
              el('h2', { className: 'ssp-sectionTitle' }, selectedCandidate.name),
              el('p', { className: 'ssp-sectionSub' }, `Coordinates: ${Number(selectedCandidate.latitude).toFixed(5)}°, ${Number(selectedCandidate.longitude).toFixed(5)}° • Broad geographical screening zone only`)
            ),
            el(
              'div',
              { style: { display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' } },
              StatusIndicator({ tone: conf.tone, label: conf.label }),
              StatusIndicator({
                tone: 'info',
                label: selectedCandidate.overall_score !== null && selectedCandidate.overall_score !== undefined ? `Score ${selectedCandidate.overall_score} / 100` : `Score: ${UNAVAILABLE_LABEL}`,
              })
            )
          ),
          el(
            'div',
            { className: 'ssp-detailGrid' },
            el(
              'div',
              { className: 'ssp-subSection' },
              el('div', { className: 'ssp-subHeader' }, el('h3', { className: 'ssp-subTitle' }, iconEl('sun', { size: 14, style: { marginRight: '6px', color: 'var(--color-accent)' } }), 'Solar Potential Metrics'), StatusIndicator({ tone: 'info', label: 'Reanalysis vs Modelled', showDot: false })),
              el(
                'div',
                { className: 'ssp-kvList' },
                el('div', { className: 'ssp-kvItem' }, el('span', { className: 'ssp-kvKey' }, '20-Yr ERA5 GHI (Reanalysis)'), el('span', { className: 'ssp-kvVal' }, renderVal(sp?.ghi_kwh_m2_day, 'kWh/m²/day', 2))),
                el('div', { className: 'ssp-kvItem' }, el('span', { className: 'ssp-kvKey' }, 'NASA POWER GHI (Validation)'), el('span', { className: 'ssp-kvVal' }, renderVal(sp?.ghi_nasa_power_kwh_m2_day, 'kWh/m²/day', 2))),
                el('div', { className: 'ssp-kvItem' }, el('span', { className: 'ssp-kvKey' }, 'GHI Cross-Validation Diff'), el('span', { className: 'ssp-kvVal' }, renderVal(sp?.ghi_validation_diff_pct, '%', 1))),
                el('div', { className: 'ssp-kvItem' }, el('span', { className: 'ssp-kvKey' }, 'Direct Normal Irradiance (DNI)'), el('span', { className: 'ssp-kvVal' }, renderVal(sp?.direct_radiation_kwh_m2_day, 'kWh/m²/day', 2))),
                el('div', { className: 'ssp-kvItem' }, el('span', { className: 'ssp-kvKey' }, 'Diffuse Radiation'), el('span', { className: 'ssp-kvVal' }, renderVal(sp?.diffuse_radiation_kwh_m2_day, 'kWh/m²/day', 2))),
                el('div', { className: 'ssp-kvItem' }, el('span', { className: 'ssp-kvKey' }, 'Modelled PVOUT (PVGIS)'), el('span', { className: 'ssp-kvVal' }, renderVal(sp?.pvout_kwh_kwp_year, 'kWh/kWp/yr', 1))),
                el('div', { className: 'ssp-kvItem', style: { gridColumn: '1 / -1' } }, el('span', { className: 'ssp-kvKey' }, `Est. Annual Generation (${pv?.target_capacity_mw ?? 1} MW — Modelled Estimate)`), el('span', { className: 'ssp-kvVal' }, renderVal(sp?.estimated_annual_generation_mwh, 'MWh/yr', 1)))
              )
            ),
            el(
              'div',
              { className: 'ssp-subSection' },
              el('div', { className: 'ssp-subHeader' }, el('h3', { className: 'ssp-subTitle' }, iconEl('database', { size: 14, style: { marginRight: '6px', color: 'var(--color-predicted)' } }), 'Historical Climate & Seasonal Patterns'), StatusIndicator({ tone: 'neutral', label: 'Long-Term Climate', showDot: false })),
              el(
                'div',
                { className: 'ssp-kvList' },
                el('div', { className: 'ssp-kvItem' }, el('span', { className: 'ssp-kvKey' }, 'Mean Sunshine Duration'), el('span', { className: 'ssp-kvVal' }, renderVal(sp?.sunshine_duration_hours_day, 'hrs/day', 2))),
                el('div', { className: 'ssp-kvItem' }, el('span', { className: 'ssp-kvKey' }, 'Mean Ambient Temperature'), el('span', { className: 'ssp-kvVal' }, renderVal(sp?.average_temperature_c, '°C', 1))),
                el('div', { className: 'ssp-kvItem' }, el('span', { className: 'ssp-kvKey' }, 'Mean Cloud Cover'), el('span', { className: 'ssp-kvVal' }, renderVal(sp?.cloud_cover_percent, '%', 1))),
                el(
                  'div',
                  { className: 'ssp-kvItem' },
                  el('span', { className: 'ssp-kvKey' }, 'Annual Rainfall (Monsoon Share)'),
                  el(
                    'span',
                    { className: 'ssp-kvVal' },
                    sp?.annual_rainfall_mm !== null && sp?.annual_rainfall_mm !== undefined
                      ? `${formatMetric(sp.annual_rainfall_mm, 'mm/yr', 1)}${sp?.monsoon_rainfall_share_percent !== null && sp?.monsoon_rainfall_share_percent !== undefined ? ` (${sp.monsoon_rainfall_share_percent}% Jun–Sep)` : ''}`
                      : renderVal(null)
                  )
                )
              ),
              el('p', { className: 'ssp-metricHint' }, el('strong', null, 'Seasonal Pattern: '), sp?.seasonal_pattern_summary || UNAVAILABLE_LABEL),
              el('p', { className: 'ssp-metricHint' }, `Dataset: ${sp?.historical_dataset} (${sp?.historical_period_start} to ${sp?.historical_period_end}, ${sp?.historical_spatial_resolution})`)
            ),
            el(
              'div',
              { className: 'ssp-subSection' },
              el('div', { className: 'ssp-subHeader' }, el('h3', { className: 'ssp-subTitle' }, iconEl('sparkles', { size: 14, style: { marginRight: '6px', color: 'var(--color-accent)' } }), 'Modelled PV System Assumptions'), StatusIndicator({ tone: 'warning', label: 'Modelled Estimate', showDot: false })),
              el(
                'div',
                { className: 'ssp-kvList' },
                el('div', { className: 'ssp-kvItem' }, el('span', { className: 'ssp-kvKey' }, 'Reference / Target Capacity'), el('span', { className: 'ssp-kvVal' }, `${pv?.reference_capacity_kwp} kWp ref • ${pv?.target_capacity_mw ?? 1} MW scaled`)),
                el('div', { className: 'ssp-kvItem' }, el('span', { className: 'ssp-kvKey' }, 'Technology & Mounting'), el('span', { className: 'ssp-kvVal' }, `${pv?.panel_technology} • ${pv?.mounting_type}`)),
                el('div', { className: 'ssp-kvItem' }, el('span', { className: 'ssp-kvKey' }, 'Optimal Tilt / Azimuth'), el('span', { className: 'ssp-kvVal' }, renderVal(pv?.optimal_tilt_deg, '°', 1), ' / ', renderVal(pv?.optimal_azimuth_deg, '°', 1))),
                el('div', { className: 'ssp-kvItem' }, el('span', { className: 'ssp-kvKey' }, 'Assumed System Losses'), el('span', { className: 'ssp-kvVal' }, formatMetric(pv?.system_losses_percent, '%', 1))),
                el('div', { className: 'ssp-kvItem' }, el('span', { className: 'ssp-kvKey' }, 'Radiation / Meteo DB'), el('span', { className: 'ssp-kvVal' }, `${pv?.radiation_database || UNAVAILABLE_LABEL} / ${pv?.meteo_database || UNAVAILABLE_LABEL}`)),
                el('div', { className: 'ssp-kvItem' }, el('span', { className: 'ssp-kvKey' }, 'PVGIS Climatology Years'), el('span', { className: 'ssp-kvVal' }, pv?.climatology_years || UNAVAILABLE_LABEL))
              ),
              el('p', { className: 'ssp-metricHint' }, pv?.estimate_note)
            ),
            el(
              'div',
              { className: 'ssp-subSection' },
              el('div', { className: 'ssp-subHeader' }, el('h3', { className: 'ssp-subTitle' }, iconEl('layers', { size: 14, style: { marginRight: '6px', color: 'var(--color-teal)' } }), 'Terrain, Infrastructure & Land Cover'), StatusIndicator({ tone: inf?.infrastructure_status === 'verified' ? 'success' : 'warning', label: inf?.infrastructure_status === 'verified' ? 'OSM Features Mapped' : 'Infra Unverified', showDot: false })),
              el(
                'div',
                { className: 'ssp-kvList' },
                el('div', { className: 'ssp-kvItem' }, el('span', { className: 'ssp-kvKey' }, 'Elevation (90m DEM)'), el('span', { className: 'ssp-kvVal' }, renderVal(tr?.elevation_m, 'm', 1))),
                el('div', { className: 'ssp-kvItem' }, el('span', { className: 'ssp-kvKey' }, 'Estimated Slope'), el('span', { className: 'ssp-kvVal' }, renderVal(tr?.slope_percent, '%', 2))),
                el('div', { className: 'ssp-kvItem' }, el('span', { className: 'ssp-kvKey' }, 'Nearest Substation'), el('span', { className: 'ssp-kvVal' }, renderVal(inf?.nearest_substation_km, 'km', 2))),
                el('div', { className: 'ssp-kvItem' }, el('span', { className: 'ssp-kvKey' }, 'Nearest Power Line'), el('span', { className: 'ssp-kvVal' }, renderVal(inf?.nearest_power_line_km, 'km', 2))),
                el('div', { className: 'ssp-kvItem' }, el('span', { className: 'ssp-kvKey' }, 'Nearest Major Road'), el('span', { className: 'ssp-kvVal' }, renderVal(inf?.nearest_road_km, 'km', 2))),
                el('div', { className: 'ssp-kvItem' }, el('span', { className: 'ssp-kvKey' }, 'Land-Cover Status'), el('span', { className: 'ssp-kvVal' }, inf?.land_cover_status))
              ),
              el('p', { className: 'ssp-metricHint' }, el('strong', null, 'Land Cover Evidence: '), inf?.land_cover_summary || UNAVAILABLE_LABEL),
              el('p', { className: 'ssp-metricHint' }, inf?.source_note)
            )
          ),
          el(
            'div',
            { className: 'ssp-detailGrid' },
            el(
              'div',
              { className: 'ssp-subSection' },
              el('h3', { className: 'ssp-subTitle' }, 'Observed Strengths'),
              el('ul', { className: 'ssp-bulletList' }, ...(selectedCandidate.strengths || []).map((i) => el('li', null, i))),
              el('h3', { className: 'ssp-subTitle', style: { marginTop: '8px' } }, 'Weaknesses & Evidence Gaps'),
              el('ul', { className: 'ssp-bulletList' }, ...(selectedCandidate.weaknesses || []).map((i) => el('li', null, i)))
            ),
            el(
              'div',
              { className: 'ssp-subSection' },
              el('h3', { className: 'ssp-subTitle' }, 'Construction Challenges'),
              el('ul', { className: 'ssp-bulletList' }, ...(selectedCandidate.construction_challenges || []).map((i) => el('li', null, i))),
              el('h3', { className: 'ssp-subTitle', style: { marginTop: '8px' } }, 'Recommended Next Steps'),
              el('ul', { className: 'ssp-bulletList' }, ...(selectedCandidate.recommended_next_steps || []).map((i) => el('li', null, i)))
            )
          )
        )
      );
    }
  };

  const render = () => {
    if (mapCtrl) {
      mapCtrl.destroy();
      mapCtrl = null;
    }
    clearEl(mapHost);
    clearEl(page);

    page.appendChild(
      PageHeader({
        breadcrumb: 'SITE SUITABILITY',
        title: 'Solar Site Suitability & Recommendations',
        subtitle: 'On-demand district screening using 20-year irradiance, modelled PV yield, terrain slope, and optional mapped infrastructure.',
      })
    );

    const availableDistricts = regions?.districts_by_state?.[selectedState] || [];
    const stateSelect = el(
      'select',
      {
        id: 'suitability-state',
        'aria-label': 'State',
        className: 'select-field',
        value: selectedState,
        onChange: (e) => {
          selectedState = e.target.value;
          const nextDists = regions?.districts_by_state?.[selectedState] || [];
          selectedDistrict = nextDists[0] || '';
          validationError = '';
          analyzeError = null;
          archiveActiveResult();
          render();
        },
      },
      ...(regions?.states || []).map((st) => el('option', { value: st }, st))
    );
    stateSelect.value = selectedState;

    const districtSelect = el(
      'select',
      {
        id: 'suitability-district',
        'aria-label': 'District',
        className: 'select-field',
        value: selectedDistrict,
        onChange: (e) => {
          selectedDistrict = e.target.value;
          validationError = '';
          analyzeError = null;
          archiveActiveResult();
          render();
        },
      },
      ...availableDistricts.map((d) => el('option', { value: d }, d))
    );
    districtSelect.value = selectedDistrict;

    page.appendChild(
      el(
        'section',
        { className: 'surface-card ssp-panel', 'aria-label': 'Location selection' },
        el(
          'div',
          { className: 'ssp-sectionHeadingRow' },
          el('div', null, el('h2', { className: 'ssp-sectionTitle' }, 'Select Target District'), el('p', { className: 'ssp-sectionSub' }, 'Analysis runs strictly on demand when you click Analyse Solar Potential.')),
          regions?.country ? StatusIndicator({ tone: 'info', label: `${regions.country} • ${regions.states?.length || 0} States` }) : null
        ),
        regionsLoading
          ? LoadingState({ variant: 'skeleton', rows: 2, message: 'Loading supported states and districts...' })
          : regionsError
            ? ErrorState({ title: 'Failed to load region catalog', error: regionsError, onRetry: () => loadRegions(true) })
            : el(
                'form',
                { onSubmit: (e) => { e.preventDefault(); runAnalysis(); } },
                el(
                  'div',
                  { className: 'ssp-formGrid' },
                  el('div', { className: 'ssp-fieldGroup' }, el('label', { for: 'suitability-state', className: 'ssp-fieldLabel' }, 'State'), stateSelect),
                  el('div', { className: 'ssp-fieldGroup' }, el('label', { for: 'suitability-district', className: 'ssp-fieldLabel' }, 'District'), districtSelect),
                  el(
                    'div',
                    { className: 'ssp-fieldGroup' },
                    el('label', { for: 'suitability-capacity', className: 'ssp-fieldLabel' }, 'Desired Capacity (MW, Optional)'),
                    el('input', {
                      id: 'suitability-capacity',
                      'aria-label': 'Desired plant capacity in MW',
                      type: 'number',
                      step: 'any',
                      min: '0.01',
                      max: '5000',
                      placeholder: 'e.g. 25 (defaults to 1 MWp eq.)',
                      className: 'input-field',
                      value: desiredCapacityMw,
                      onInput: (e) => { desiredCapacityMw = e.target.value; validationError = ''; analyzeError = null; archiveActiveResult(); },
                    })
                  ),
                  el(
                    'button',
                    { type: 'submit', className: 'btn btn-primary', disabled: analyzing || !selectedState || !selectedDistrict },
                    iconEl('search', { size: 15 }),
                    el('span', null, analyzing ? 'Analysing...' : 'Analyse Solar Potential')
                  )
                ),
                validationError ? el('p', { role: 'alert', style: { color: 'var(--color-danger)', fontSize: '12.5px', marginTop: '10px' } }, validationError) : null
              )
      )
    );

    if (analyzing) {
      page.appendChild(LoadingState({ variant: 'cards', cards: 4, message: `Running geospatial, 20-year climate, PV yield, and terrain screening for ${selectedDistrict}, ${selectedState}...` }));
    }
    if (analyzeError && !analyzing) {
      page.appendChild(ErrorState({ title: `Site suitability analysis failed for ${selectedDistrict}, ${selectedState}`, error: analyzeError, onRetry: runAnalysis }));
    }
    if (!analyzing && !analysisResult && previousSuccessful) {
      page.appendChild(
        el(
          'aside',
          { className: 'ssp-previousBanner', 'aria-label': 'Previous successful analysis' },
          el(
            'div',
            null,
            el('div', { className: 'ssp-previousTitle' }, 'Previous successful analysis'),
            el('div', { className: 'ssp-previousMeta' }, `${previousSuccessful.district}, ${previousSuccessful.state} • ${previousSuccessful.desired_capacity_mw ?? '1 MWp eq.'} • ${getReliabilityMeta(previousSuccessful.ranking_reliability).label}`),
            el('p', { className: 'ssp-metricHint' }, `Shown for reference only — current selection is ${selectedDistrict}, ${selectedState}.`)
          ),
          el('button', { type: 'button', className: 'btn btn-ghost btn-sm', onClick: () => { previousSuccessful = null; render(); } }, 'Dismiss')
        )
      );
    }

    if (!analyzing && !analyzeError && !analysisResult) {
      page.appendChild(
        EmptyState({
          icon: 'compass',
          title: previousSuccessful ? `Ready to analyse ${selectedDistrict}, ${selectedState}` : 'No district analysis run yet',
          description: `Selected location: ${selectedDistrict || '—'}, ${selectedState || '—'} (${desiredCapacityMw ? `${desiredCapacityMw} MW` : '1 MWp eq. default'}). Click Analyse Solar Potential to screen candidate zones.`,
        })
      );
      return;
    }

    if (!analyzing && analysisResult) {
      const reliabilityMeta = getReliabilityMeta(analysisResult.ranking_reliability);
      const firstSolar = analysisResult?.candidates?.[0]?.solar_potential;
      const era5 = analysisResult?.data_sources_used?.find((d) => String(d.name || '').toLowerCase().includes('era5'));
      const histMeta = {
        dataset: firstSolar?.historical_dataset || era5?.name || UNAVAILABLE_LABEL,
        period: firstSolar?.historical_period || era5?.period_or_version || UNAVAILABLE_LABEL,
        resolution: firstSolar?.historical_spatial_resolution || era5?.spatial_resolution || UNAVAILABLE_LABEL,
      };

      page.appendChild(
        el(
          'section',
          {
            className: `ssp-disclaimerBanner ${analysisResult.ranking_reliability === 'insufficient_evidence' ? 'ssp-disclaimerBannerDanger' : analysisResult.ranking_reliability === 'reliable' ? 'ssp-disclaimerBannerReliable' : ''}`,
            'aria-label': 'Reliability and screening disclaimer',
          },
          iconEl('shield-alert', { size: 20, style: { marginTop: '2px', color: analysisResult.ranking_reliability === 'insufficient_evidence' ? 'var(--color-danger)' : 'var(--color-warning)' } }),
          el(
            'div',
            { style: { display: 'flex', flexDirection: 'column', gap: '6px' } },
            el('div', { style: { display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' } }, el('span', { className: 'ssp-disclaimerTitle' }, reliabilityMeta.headline), StatusIndicator({ tone: reliabilityMeta.tone, label: reliabilityMeta.label })),
            el('p', { className: 'ssp-disclaimerText' }, 'This is preliminary geographical screening, not confirmation of a suitable construction site. Land ownership, land availability, environmental approvals and actual grid connection capacity require independent verification.'),
            analysisResult.preliminary_screening_disclaimer ? el('p', { className: 'ssp-metricHint' }, analysisResult.preliminary_screening_disclaimer) : null
          )
        )
      );

      page.appendChild(
        el(
          'section',
          { className: 'surface-card ssp-panel', 'aria-label': 'Analysis overview' },
          el(
            'div',
            { className: 'ssp-sectionHeadingRow' },
            el('div', null, el('h2', { className: 'ssp-sectionTitle' }, `Analysis Overview — ${analysisResult.district}, ${analysisResult.state}`), el('p', { className: 'ssp-sectionSub' }, analysisResult.desired_capacity_mw ? `Target Plant Capacity: ${analysisResult.desired_capacity_mw} MW` : 'Reference Scale: 1.0 kWp unit yield (scaled at 1 MW equivalent)')),
            StatusIndicator({ tone: reliabilityMeta.tone, label: reliabilityMeta.label })
          ),
          el(
            'div',
            { className: 'ssp-overviewGrid' },
            el('div', { className: 'ssp-metricBox' }, el('span', { className: 'ssp-metricLabel' }, 'Ranking Reliability'), el('div', { style: { marginTop: '2px' } }, StatusIndicator({ tone: reliabilityMeta.tone, label: reliabilityMeta.label })), el('span', { className: 'ssp-metricHint' }, `Status: ${analysisResult.ranking_reliability}`)),
            el('div', { className: 'ssp-metricBox' }, el('span', { className: 'ssp-metricLabel' }, 'Dataset Completeness'), el('span', { className: 'tabular-nums ssp-metricValue' }, formatMetric(analysisResult.overall_data_completeness_percent, '%', 1)), el('span', { className: 'ssp-metricHint' }, 'Measures availability of the evaluated external datasets, NOT the probability that land is suitable for construction.')),
            el('div', { className: 'ssp-metricBox' }, el('span', { className: 'ssp-metricLabel' }, 'Historical Analysis Period'), el('span', { className: 'ssp-metricValue' }, histMeta.period), el('span', { className: 'ssp-metricHint' }, `${histMeta.dataset} • ${histMeta.resolution}`)),
            el('div', { className: 'ssp-metricBox' }, el('span', { className: 'ssp-metricLabel' }, 'District Boundary Source'), el('span', { className: 'ssp-metricValue', style: { fontSize: '13.5px' } }, analysisResult.boundary_source), el('span', { className: 'ssp-metricHint' }, analysisResult.boundary_is_fallback ? 'Fallback boundary active (official NWIC/GSI file/service unavailable).' : 'Official NWIC/GSI district boundary source active.'))
          ),
          el(
            'div',
            null,
            el('div', { className: 'ssp-fieldLabel', style: { marginBottom: '8px' } }, 'External Data Providers & Coverage Status'),
            el(
              'div',
              { className: 'ssp-sourcesGrid' },
              ...(analysisResult.data_sources_used || []).map((src) =>
                el(
                  'div',
                  { className: 'ssp-sourceChip' },
                  el('div', { className: 'ssp-sourceTop' }, el('span', { className: 'ssp-sourceName' }, src.name), StatusIndicator({ tone: src.status === 'verified' ? 'success' : 'warning', label: src.status === 'verified' ? 'VERIFIED' : 'UNAVAILABLE' })),
                  el('div', { className: 'ssp-sourceMeta' }, `${src.role} • ${src.period_or_version} (${src.spatial_resolution})`)
                )
              )
            )
          ),
          analysisResult.warnings?.length > 0
            ? el(
                'div',
                { style: { padding: '10px 14px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--color-warning-border)', background: 'var(--color-warning-bg)' } },
                el('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', fontWeight: 700, fontSize: '12px', color: 'var(--color-warning)', marginBottom: '6px' } }, iconEl('alert-triangle', { size: 14 }), el('span', null, 'Important Screening Warnings & Data Limitations')),
                el('ul', { className: 'ssp-warningsList' }, ...analysisResult.warnings.map((w) => el('li', null, w)))
              )
            : null
        )
      );

      mapCtrl = createSiteSuitabilityMap({
        district: analysisResult.district,
        stateName: analysisResult.state,
        districtCenter: analysisResult.district_center,
        districtBbox: analysisResult.district_bbox,
        boundaryGeoJson: analysisResult.boundary_geojson,
        boundarySource: analysisResult.boundary_source,
        candidates: analysisResult.candidates || [],
        selectedCandidateId,
        onSelectCandidate: (cid) => {
          selectedCandidateId = cid;
          renderDetailsAndRows();
        },
      });
      mapHost.appendChild(mapCtrl.element);
      page.appendChild(mapHost);
      page.appendChild(resultsDetailsHost);
      renderDetailsAndRows();
    }
  };

  loadRegions(false);

  return {
    destroy: () => {
      destroyed = true;
      if (analyzeAbortCtrl) analyzeAbortCtrl.abort();
      if (mapCtrl) mapCtrl.destroy();
    },
  };
}
