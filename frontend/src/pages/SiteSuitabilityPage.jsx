import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Compass,
  Database,
  Layers,
  MapPin,
  Search,
  ShieldAlert,
  Sparkles,
  Sun,
} from 'lucide-react';
import { analyzeSiteSuitability, getSuitabilityRegions } from '../api/suitabilityApi';
import { StatusIndicator } from '../components/data-display/StatusIndicator';
import { EmptyState } from '../components/feedback/EmptyState';
import { ErrorState } from '../components/feedback/ErrorState';
import { LoadingState } from '../components/feedback/LoadingState';
import { FieldHelp, HelpPanel, InfoTooltip, StatusExplanation } from '../components/help';
import { PageHeader } from '../components/layout/PageHeader';
import { SiteSuitabilityMap } from '../components/maps/SiteSuitabilityMap';
import styles from './SiteSuitabilityPage.module.css';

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
  if (value === null || value === undefined || Number.isNaN(Number(value))) {
    return UNAVAILABLE_LABEL;
  }
  const formatted = Number(value).toLocaleString(undefined, {
    minimumFractionDigits: 0,
    maximumFractionDigits: decimals,
  });
  return unit ? `${formatted} ${unit}` : formatted;
}

function renderVal(value, unit = '', decimals = 1) {
  const text = formatMetric(value, unit, decimals);
  if (text === UNAVAILABLE_LABEL) {
    return <span className={styles.unavailableText}>{UNAVAILABLE_LABEL}</span>;
  }
  return text;
}

function getReliabilityMeta(status) {
  return RELIABILITY_META[status] || RELIABILITY_META.limited_confidence;
}

export function SiteSuitabilityPage() {
  const [regionsLoading, setRegionsLoading] = useState(true);
  const [regionsError, setRegionsError] = useState(null);
  const [regions, setRegions] = useState(null);

  const [selectedState, setSelectedState] = useState('');
  const [selectedDistrict, setSelectedDistrict] = useState('');
  const [desiredCapacityMw, setDesiredCapacityMw] = useState('');
  const [validationError, setValidationError] = useState('');

  const [analyzing, setAnalyzing] = useState(false);
  const [analyzeError, setAnalyzeError] = useState(null);
  const [analysisResult, setAnalysisResult] = useState(null);
  const [previousSuccessful, setPreviousSuccessful] = useState(null);
  const [selectedCandidateId, setSelectedCandidateId] = useState(null);

  const analyzeAbortRef = useRef(null);

  const archiveActiveResult = useCallback(() => {
    setAnalysisResult((prev) => {
      if (prev) {
        setPreviousSuccessful(prev);
      }
      return null;
    });
    setSelectedCandidateId(null);
  }, []);

  const loadRegions = useCallback(async (force = false) => {
    setRegionsLoading(true);
    setRegionsError(null);
    try {
      const data = await getSuitabilityRegions(undefined, { force });
      setRegions(data);
      const statesList = Array.isArray(data?.states) ? data.states : [];
      if (statesList.length > 0) {
        const defaultState = statesList.includes('Telangana') ? 'Telangana' : statesList[0];
        const dists = data?.districts_by_state?.[defaultState] || [];
        setSelectedState((prev) => (prev && statesList.includes(prev) ? prev : defaultState));
        setSelectedDistrict((prev) => (prev && dists.includes(prev) ? prev : dists[0] || ''));
      }
      setRegionsLoading(false);
    } catch (err) {
      if (err?.isCanceled) return;
      setRegionsError(err);
      setRegionsLoading(false);
    }
  }, []);

  useEffect(() => {
    loadRegions(false);
    return () => {
      if (analyzeAbortRef.current) {
        analyzeAbortRef.current.abort();
      }
    };
  }, [loadRegions]);

  const availableDistricts = useMemo(() => {
    if (!regions?.districts_by_state || !selectedState) return [];
    return regions.districts_by_state[selectedState] || [];
  }, [regions, selectedState]);

  const handleStateChange = (nextState) => {
    setSelectedState(nextState);
    const nextDists = regions?.districts_by_state?.[nextState] || [];
    setSelectedDistrict(nextDists[0] || '');
    setValidationError('');
    setAnalyzeError(null);
    archiveActiveResult();
  };

  const handleDistrictChange = (nextDistrict) => {
    setSelectedDistrict(nextDistrict);
    setValidationError('');
    setAnalyzeError(null);
    archiveActiveResult();
  };

  const handleCapacityChange = (nextCapacity) => {
    setDesiredCapacityMw(nextCapacity);
    setValidationError('');
    setAnalyzeError(null);
    archiveActiveResult();
  };

  const runAnalysis = useCallback(async () => {
    if (!selectedState || !selectedDistrict) {
      setValidationError('Please select both a state and a district before running analysis.');
      return;
    }

    if (desiredCapacityMw !== '') {
      const numericCap = Number(desiredCapacityMw);
      if (!Number.isFinite(numericCap) || numericCap <= 0 || numericCap > 5000) {
        setValidationError('Desired plant capacity must be greater than 0 and at most 5000 MW.');
        return;
      }
    }

    setValidationError('');
    setAnalyzeError(null);
    archiveActiveResult();
    setAnalyzing(true);

    if (analyzeAbortRef.current) {
      analyzeAbortRef.current.abort();
    }
    const controller = new AbortController();
    analyzeAbortRef.current = controller;

    try {
      const result = await analyzeSiteSuitability(
        {
          state: selectedState,
          district: selectedDistrict,
          desired_capacity_mw: desiredCapacityMw === '' ? null : Number(desiredCapacityMw),
        },
        controller.signal
      );
      if (controller.signal.aborted) return;

      setAnalysisResult(result);
      setPreviousSuccessful(null);
      const firstCand = Array.isArray(result?.candidates) ? result.candidates[0] : null;
      setSelectedCandidateId(firstCand ? firstCand.candidate_id : null);
      setAnalyzing(false);
    } catch (err) {
      if (controller.signal.aborted || err?.isCanceled) return;
      setAnalysisResult(null);
      setSelectedCandidateId(null);
      setAnalyzeError(err);
      setAnalyzing(false);
    }
  }, [selectedState, selectedDistrict, desiredCapacityMw, archiveActiveResult]);

  const handleSubmit = (e) => {
    e.preventDefault();
    runAnalysis();
  };

  const selectedCandidate = useMemo(() => {
    if (!analysisResult?.candidates?.length) return null;
    return (
      analysisResult.candidates.find((c) => c.candidate_id === selectedCandidateId) ||
      analysisResult.candidates[0]
    );
  }, [analysisResult, selectedCandidateId]);

  const historicalMeta = useMemo(() => {
    const firstSolar = analysisResult?.candidates?.[0]?.solar_potential;
    const era5Record = analysisResult?.data_sources_used?.find((d) =>
      String(d.name || '').toLowerCase().includes('era5')
    );
    return {
      dataset: firstSolar?.historical_dataset || era5Record?.name || UNAVAILABLE_LABEL,
      period: firstSolar?.historical_period || era5Record?.period_or_version || UNAVAILABLE_LABEL,
      resolution:
        firstSolar?.historical_spatial_resolution ||
        era5Record?.spatial_resolution ||
        UNAVAILABLE_LABEL,
    };
  }, [analysisResult]);

  const reliabilityMeta = getReliabilityMeta(analysisResult?.ranking_reliability);

  return (
    <div className={styles.root}>
      <PageHeader
        breadcrumb="SITE SUITABILITY"
        title="Solar Site Suitability & Recommendations"
        subtitle="Explore which parts of a district receive strong sunlight and suitable terrain before starting detailed land surveys."
      />

      <HelpPanel
        storageKey="tejas.help.siteSuitability"
        title="How District Solar Screening Works"
        summary="This tool screens districts using long-term sunlight, terrain elevation, and ground slope data. Highlighted spots are indicative screening areas only — not confirmed or available land parcels."
        needs="A State and District from the lists below, plus an optional target size in Megawatts (MW)."
        firstAction="Select a State and District, then run the analysis using the button in the form below."
        outcome="You will see an interactive district map, ranked screening locations, data confidence notes, and next survey checks."
      />

      {/* Location Selection Form */}
      <section className={`surface-card ${styles.panel}`} aria-label="Location selection">
        <div className={styles.sectionHeadingRow}>
          <div>
            <h2 className={styles.sectionTitle}>Select Target District</h2>
            <p className={styles.sectionSub}>
              Analysis runs strictly on demand when you click Analyse Solar Potential.
            </p>
          </div>
          {regions?.country ? (
            <StatusIndicator tone="info" label={`${regions.country} • ${regions.states?.length || 0} States`} />
          ) : null}
        </div>

        {regionsLoading ? (
          <LoadingState variant="skeleton" rows={2} message="Loading supported states and districts..." />
        ) : regionsError ? (
          <ErrorState
            title="Failed to load region catalog"
            error={regionsError}
            onRetry={() => loadRegions(true)}
          />
        ) : (
          <form onSubmit={handleSubmit}>
            <div className={styles.formGrid}>
              <div className={styles.fieldGroup}>
                <label htmlFor="suitability-state" className={styles.fieldLabel}>
                  State
                </label>
                <select
                  id="suitability-state"
                  aria-label="State"
                  className="select-field"
                  value={selectedState}
                  onChange={(e) => handleStateChange(e.target.value)}
                >
                  {(regions?.states || []).map((st) => (
                    <option key={st} value={st}>
                      {st}
                    </option>
                  ))}
                </select>
                <FieldHelp description="Pick the state where you want to evaluate solar potential." />
              </div>

              <div className={styles.fieldGroup}>
                <label htmlFor="suitability-district" className={styles.fieldLabel}>
                  District
                </label>
                <select
                  id="suitability-district"
                  aria-label="District"
                  className="select-field"
                  value={selectedDistrict}
                  onChange={(e) => handleDistrictChange(e.target.value)}
                >
                  {availableDistricts.map((dist) => (
                    <option key={dist} value={dist}>
                      {dist}
                    </option>
                  ))}
                </select>
                <FieldHelp description="Choose the district boundary to screen." />
              </div>

              <div className={styles.fieldGroup}>
                <label htmlFor="suitability-capacity" className={styles.fieldLabel}>
                  Desired Capacity (MW, Optional)
                </label>
                <input
                  id="suitability-capacity"
                  aria-label="Desired plant capacity in MW"
                  type="number"
                  step="any"
                  min="0.01"
                  max="5000"
                  placeholder="e.g. 25 (defaults to 1 MWp eq.)"
                  className="input-field"
                  value={desiredCapacityMw}
                  onChange={(e) => handleCapacityChange(e.target.value)}
                />
                <FieldHelp
                  optional
                  unit="MW (Megawatts)"
                  description="Used to estimate yearly energy yield at your planned project size (defaults to 1 MW equivalent if blank)."
                  example="25"
                />
              </div>

              <button
                type="submit"
                className="btn btn-primary"
                disabled={analyzing || !selectedState || !selectedDistrict}
              >
                <Search size={15} />
                <span>{analyzing ? 'Analysing...' : 'Analyse Solar Potential'}</span>
              </button>
            </div>

            {validationError ? (
              <p role="alert" style={{ color: 'var(--color-danger)', fontSize: 12.5, marginTop: 10 }}>
                {validationError}
              </p>
            ) : null}
          </form>
        )}
      </section>

      {analyzing ? (
        <LoadingState
          variant="cards"
          cards={4}
          message={`Running geospatial, 20-year climate, PV yield, and terrain screening for ${selectedDistrict}, ${selectedState}...`}
        />
      ) : null}

      {analyzeError && !analyzing ? (
        <ErrorState
          title={`Site suitability analysis failed for ${selectedDistrict}, ${selectedState}`}
          error={analyzeError}
          onRetry={runAnalysis}
        />
      ) : null}

      {!analyzing && !analysisResult && previousSuccessful ? (
        <aside className={styles.previousBanner} aria-label="Previous successful analysis">
          <div>
            <div className={styles.previousTitle}>Previous successful analysis</div>
            <div className={styles.previousMeta}>
              {previousSuccessful.district}, {previousSuccessful.state} •{' '}
              {previousSuccessful.desired_capacity_mw !== null &&
              previousSuccessful.desired_capacity_mw !== undefined
                ? `${previousSuccessful.desired_capacity_mw} MW`
                : '1 MWp eq.'}{' '}
              • {getReliabilityMeta(previousSuccessful.ranking_reliability).label}
            </div>
            <p className={styles.metricHint}>
              Shown for reference only — cleared from main results because current selection is{' '}
              {selectedDistrict}, {selectedState} (
              {desiredCapacityMw ? `${desiredCapacityMw} MW` : '1 MWp eq.'}).
            </p>
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => setPreviousSuccessful(null)}
          >
            Dismiss
          </button>
        </aside>
      ) : null}

      {!analyzing && !analyzeError && !analysisResult ? (
        <EmptyState
          icon={Compass}
          title={
            previousSuccessful
              ? `Ready to analyse ${selectedDistrict}, ${selectedState}`
              : 'No district analysis run yet'
          }
          description={`Selected location: ${selectedDistrict || '—'}, ${selectedState || '—'} (${
            desiredCapacityMw ? `${desiredCapacityMw} MW` : '1 MWp eq. default'
          }). Click Analyse Solar Potential to screen candidate zones.`}
        />
      ) : null}

      {!analyzing && analysisResult ? (
        <>
          {/* Screening Disclaimer & Reliability Callout */}
          <section
            className={`${styles.disclaimerBanner} ${
              analysisResult.ranking_reliability === 'insufficient_evidence'
                ? styles.disclaimerBannerDanger
                : analysisResult.ranking_reliability === 'reliable'
                ? styles.disclaimerBannerReliable
                : ''
            }`}
            aria-label="Reliability and screening disclaimer"
          >
            <ShieldAlert
              size={20}
              style={{
                flexShrink: 0,
                marginTop: 2,
                color:
                  analysisResult.ranking_reliability === 'insufficient_evidence'
                    ? 'var(--color-danger)'
                    : 'var(--color-warning)',
              }}
            />
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <span className={styles.disclaimerTitle}>{reliabilityMeta.headline}</span>
                <StatusIndicator tone={reliabilityMeta.tone} label={reliabilityMeta.label} />
              </div>
              <p className={styles.disclaimerText}>
                This is preliminary geographical screening, not confirmation of a suitable
                construction site. Land ownership, land availability, environmental approvals and
                actual grid connection capacity require independent verification.
              </p>
              {analysisResult.preliminary_screening_disclaimer ? (
                <p className={styles.metricHint}>{analysisResult.preliminary_screening_disclaimer}</p>
              ) : null}
            </div>
          </section>

          {/* Analysis Overview */}
          <section className={`surface-card ${styles.panel}`} aria-label="Analysis overview">
            <div className={styles.sectionHeadingRow}>
              <div>
                <h2 className={styles.sectionTitle}>
                  Analysis Overview — {analysisResult.district}, {analysisResult.state}
                </h2>
                <p className={styles.sectionSub}>
                  {analysisResult.desired_capacity_mw
                    ? `Target Plant Capacity: ${analysisResult.desired_capacity_mw} MW`
                    : 'Reference Scale: 1.0 kWp unit yield (scaled at 1 MW equivalent)'}
                </p>
              </div>
              <StatusIndicator tone={reliabilityMeta.tone} label={reliabilityMeta.label} />
            </div>

            <div className={styles.overviewGrid}>
              <div className={styles.metricBox}>
                <span className={styles.metricLabel}>Ranking Reliability</span>
                <div style={{ marginTop: 2 }}>
                  <StatusIndicator tone={reliabilityMeta.tone} label={reliabilityMeta.label} />
                </div>
                <span className={styles.metricHint}>
                  Status: {analysisResult.ranking_reliability}
                </span>
                <StatusExplanation
                  meaning={
                    analysisResult.ranking_reliability === 'reliable'
                      ? 'Core climate and terrain datasets were verified for this district.'
                      : analysisResult.ranking_reliability === 'insufficient_evidence'
                        ? 'Too many source datasets were unavailable, so overall score and rank are withheld rather than guessed.'
                        : 'Some environmental or grid datasets were incomplete; treat scores as provisional guidance.'
                  }
                  nextStep="Review provider availability below before comparing locations."
                />
              </div>

              <div className={styles.metricBox}>
                <span className={styles.metricLabel}>Dataset Completeness</span>
                <span className={`tabular-nums ${styles.metricValue}`}>
                  {formatMetric(analysisResult.overall_data_completeness_percent, '%', 1)}
                </span>
                <span className={styles.metricHint}>
                  Measures availability of the evaluated external datasets, NOT the probability that
                  land is suitable for construction.
                </span>
              </div>

              <div className={styles.metricBox}>
                <span className={styles.metricLabel}>Historical Analysis Period</span>
                <span className={styles.metricValue}>{historicalMeta.period}</span>
                <span className={styles.metricHint}>
                  {historicalMeta.dataset} • {historicalMeta.resolution}
                </span>
              </div>

              <div className={styles.metricBox}>
                <span className={styles.metricLabel}>District Boundary Source</span>
                <span className={styles.metricValue} style={{ fontSize: 13.5 }}>
                  {analysisResult.boundary_source}
                </span>
                <span className={styles.metricHint}>
                  {analysisResult.boundary_is_fallback
                    ? 'Fallback boundary active (official NWIC/GSI file/service unavailable).'
                    : 'Official NWIC/GSI district boundary source active.'}
                </span>
              </div>
            </div>

            <div>
              <div className={styles.fieldLabel} style={{ marginBottom: 8 }}>
                External Data Providers &amp; Coverage Status
              </div>
              <div className={styles.sourcesGrid}>
                {(analysisResult.data_sources_used || []).map((src) => (
                  <div key={src.name} className={styles.sourceChip}>
                    <div className={styles.sourceTop}>
                      <span className={styles.sourceName}>{src.name}</span>
                      <StatusIndicator
                        tone={src.status === 'verified' ? 'success' : 'warning'}
                        label={src.status === 'verified' ? 'VERIFIED' : 'UNAVAILABLE'}
                      />
                    </div>
                    <div className={styles.sourceMeta}>
                      {src.role} • {src.period_or_version} ({src.spatial_resolution})
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {analysisResult.warnings?.length > 0 ? (
              <div
                style={{
                  padding: '10px 14px',
                  borderRadius: 'var(--radius-sm)',
                  border: '1px solid var(--color-warning-border)',
                  background: 'var(--color-warning-bg)',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    fontWeight: 700,
                    fontSize: 12,
                    color: 'var(--color-warning)',
                    marginBottom: 6,
                  }}
                >
                  <AlertTriangle size={14} />
                  <span>Important Screening Warnings &amp; Data Limitations</span>
                </div>
                <ul className={styles.warningsList}>
                  {analysisResult.warnings.map((w, idx) => (
                    <li key={idx}>{w}</li>
                  ))}
                </ul>
              </div>
            ) : null}
          </section>

          {/* Interactive District Map */}
          <SiteSuitabilityMap
            district={analysisResult.district}
            stateName={analysisResult.state}
            districtCenter={analysisResult.district_center}
            districtBbox={analysisResult.district_bbox}
            boundaryGeoJson={analysisResult.boundary_geojson}
            boundarySource={analysisResult.boundary_source}
            candidates={analysisResult.candidates || []}
            selectedCandidateId={selectedCandidate?.candidate_id}
            onSelectCandidate={setSelectedCandidateId}
          />

          {/* Ranked Candidate Comparison Table */}
          <section className={`surface-card ${styles.panel}`} aria-label="Candidate comparison">
            <div className={styles.sectionHeadingRow}>
              <div>
                <h2 className={styles.sectionTitle}>Candidate Location Comparison</h2>
                <p className={styles.sectionSub}>
                  Click any indicative zone row or map marker to inspect full metrics, assumptions,
                  and field-verification steps.
                </p>
                <div style={{ marginTop: 6 }}>
                  <InfoTooltip
                    label="What do Suitability Score, Irradiation, Elevation & Slope mean?"
                    title="Plain-English Guide to Screening Columns"
                    summary="Suitability Score (0–100) indicates how suitable this area may be for installing a solar power plant based on the available assessment data. Solar GHI measures average daily sunlight reaching flat ground (higher = more sun). Elevation is height above sea level (meters). Slope measures steepness (flatter ground is easier and cheaper for solar mounting). Indicative locations are NOT confirmed land parcels."
                  />
                </div>
              </div>
            </div>

            {!analysisResult.candidates || analysisResult.candidates.length === 0 ? (
              <EmptyState
                icon={MapPin}
                title="No candidate zones returned"
                description="The backend did not return any candidate zones for this district."
              />
            ) : (
              <div className={styles.tableWrapper}>
                <table className={styles.table}>
                  <thead>
                    <tr>
                      <th>Rank</th>
                      <th>Candidate Location</th>
                      <th>Coordinates</th>
                      <th>Solar GHI</th>
                      <th>PVOUT (Modelled)</th>
                      <th>Est. Annual Gen</th>
                      <th>Elevation</th>
                      <th>Slope</th>
                      <th>Suitability Score</th>
                      <th>Data Completeness</th>
                      <th>Ranking Confidence</th>
                    </tr>
                  </thead>
                  <tbody>
                    {analysisResult.candidates.map((cand) => {
                      const isSelected = cand.candidate_id === selectedCandidate?.candidate_id;
                      const confMeta = getReliabilityMeta(cand.ranking_confidence);
                      return (
                        <tr
                          key={cand.candidate_id}
                          aria-selected={isSelected}
                          className={`${styles.tableRow} ${isSelected ? styles.tableRowSelected : ''}`}
                          onClick={() => setSelectedCandidateId(cand.candidate_id)}
                        >
                          <td className="mono">
                            {cand.rank !== null && cand.rank !== undefined ? (
                              `#${cand.rank}`
                            ) : (
                              <span className={styles.unavailableText}>{UNAVAILABLE_LABEL}</span>
                            )}
                          </td>
                          <td>
                            <button
                              type="button"
                              className={styles.selectBtn}
                              onClick={(e) => {
                                e.stopPropagation();
                                setSelectedCandidateId(cand.candidate_id);
                              }}
                            >
                              {cand.name}
                            </button>
                            <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                              {cand.sector_label} • Indicative zone (not a land parcel)
                            </div>
                          </td>
                          <td className="mono">
                            {Number(cand.latitude).toFixed(4)}°, {Number(cand.longitude).toFixed(4)}°
                          </td>
                          <td className="tabular-nums">
                            {renderVal(cand.solar_potential?.ghi_kwh_m2_day, 'kWh/m²/day', 2)}
                          </td>
                          <td className="tabular-nums">
                            {renderVal(cand.solar_potential?.pvout_kwh_kwp_year, 'kWh/kWp/yr', 1)}
                          </td>
                          <td className="tabular-nums">
                            {renderVal(
                              cand.solar_potential?.estimated_annual_generation_mwh,
                              'MWh/yr',
                              1
                            )}
                          </td>
                          <td className="tabular-nums">
                            {renderVal(cand.terrain?.elevation_m, 'm', 1)}
                          </td>
                          <td className="tabular-nums">
                            {renderVal(cand.terrain?.slope_percent, '%', 2)}
                          </td>
                          <td className="tabular-nums">
                            {renderVal(cand.overall_score, '/ 100', 1)}
                          </td>
                          <td className="tabular-nums">
                            {formatMetric(cand.data_completeness_percent, '%', 1)}
                          </td>
                          <td>
                            <StatusIndicator tone={confMeta.tone} label={confMeta.label} />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* Candidate Detail Panel */}
          {selectedCandidate ? (
            <section
              className={`surface-card ${styles.panel}`}
              aria-label="Candidate detail assessment"
            >
              <div className={styles.sectionHeadingRow}>
                <div>
                  <span className="eyebrow">
                    INDICATIVE ZONE ASSESSMENT • {selectedCandidate.candidate_id}
                  </span>
                  <h2 className={styles.sectionTitle}>{selectedCandidate.name}</h2>
                  <p className={styles.sectionSub}>
                    Coordinates: {Number(selectedCandidate.latitude).toFixed(5)}°,{' '}
                    {Number(selectedCandidate.longitude).toFixed(5)}° • Broad geographical screening
                    zone only
                  </p>
                </div>

                <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                  <StatusIndicator
                    tone={getReliabilityMeta(selectedCandidate.ranking_confidence).tone}
                    label={getReliabilityMeta(selectedCandidate.ranking_confidence).label}
                  />
                  <StatusIndicator
                    tone="info"
                    label={
                      selectedCandidate.overall_score !== null &&
                      selectedCandidate.overall_score !== undefined
                        ? `Score ${selectedCandidate.overall_score} / 100`
                        : `Score: ${UNAVAILABLE_LABEL}`
                    }
                  />
                </div>
              </div>

              <div className={styles.detailGrid}>
                {/* Solar Potential (Reanalysis/Satellite vs Modelled) */}
                <div className={styles.subSection}>
                  <div className={styles.subHeader}>
                    <h3 className={styles.subTitle}>
                      <Sun size={14} style={{ marginRight: 6, color: 'var(--color-accent)' }} />
                      Solar Potential Metrics
                    </h3>
                    <StatusIndicator tone="info" label="Reanalysis vs Modelled" showDot={false} />
                  </div>
                  <div className={styles.kvList}>
                    <div className={styles.kvItem}>
                      <span className={styles.kvKey}>20-Yr ERA5 GHI (Reanalysis)</span>
                      <span className={styles.kvVal}>
                        {renderVal(selectedCandidate.solar_potential?.ghi_kwh_m2_day, 'kWh/m²/day', 2)}
                      </span>
                    </div>
                    <div className={styles.kvItem}>
                      <span className={styles.kvKey}>NASA POWER GHI (Validation)</span>
                      <span className={styles.kvVal}>
                        {renderVal(
                          selectedCandidate.solar_potential?.ghi_nasa_power_kwh_m2_day,
                          'kWh/m²/day',
                          2
                        )}
                      </span>
                    </div>
                    <div className={styles.kvItem}>
                      <span className={styles.kvKey}>GHI Cross-Validation Diff</span>
                      <span className={styles.kvVal}>
                        {renderVal(
                          selectedCandidate.solar_potential?.ghi_validation_diff_pct,
                          '%',
                          1
                        )}
                      </span>
                    </div>
                    <div className={styles.kvItem}>
                      <span className={styles.kvKey}>Direct Normal Irradiance (DNI)</span>
                      <span className={styles.kvVal}>
                        {renderVal(
                          selectedCandidate.solar_potential?.direct_radiation_kwh_m2_day,
                          'kWh/m²/day',
                          2
                        )}
                      </span>
                    </div>
                    <div className={styles.kvItem}>
                      <span className={styles.kvKey}>Diffuse Radiation</span>
                      <span className={styles.kvVal}>
                        {renderVal(
                          selectedCandidate.solar_potential?.diffuse_radiation_kwh_m2_day,
                          'kWh/m²/day',
                          2
                        )}
                      </span>
                    </div>
                    <div className={styles.kvItem}>
                      <span className={styles.kvKey}>Modelled PVOUT (PVGIS)</span>
                      <span className={styles.kvVal}>
                        {renderVal(
                          selectedCandidate.solar_potential?.pvout_kwh_kwp_year,
                          'kWh/kWp/yr',
                          1
                        )}
                      </span>
                    </div>
                    <div className={styles.kvItem} style={{ gridColumn: '1 / -1' }}>
                      <span className={styles.kvKey}>
                        Est. Annual Generation ({selectedCandidate.pv_assumptions?.target_capacity_mw ?? 1}{' '}
                        MW — Modelled Estimate)
                      </span>
                      <span className={styles.kvVal}>
                        {renderVal(
                          selectedCandidate.solar_potential?.estimated_annual_generation_mwh,
                          'MWh/yr',
                          1
                        )}
                      </span>
                    </div>
                  </div>
                </div>

                {/* Historical Climate Metrics */}
                <div className={styles.subSection}>
                  <div className={styles.subHeader}>
                    <h3 className={styles.subTitle}>
                      <Database size={14} style={{ marginRight: 6, color: 'var(--color-predicted)' }} />
                      Historical Climate &amp; Seasonal Patterns
                    </h3>
                    <StatusIndicator tone="neutral" label="Long-Term Climate" showDot={false} />
                  </div>
                  <div className={styles.kvList}>
                    <div className={styles.kvItem}>
                      <span className={styles.kvKey}>Mean Sunshine Duration</span>
                      <span className={styles.kvVal}>
                        {renderVal(
                          selectedCandidate.solar_potential?.sunshine_duration_hours_day,
                          'hrs/day',
                          2
                        )}
                      </span>
                    </div>
                    <div className={styles.kvItem}>
                      <span className={styles.kvKey}>Mean Ambient Temperature</span>
                      <span className={styles.kvVal}>
                        {renderVal(selectedCandidate.solar_potential?.average_temperature_c, '°C', 1)}
                      </span>
                    </div>
                    <div className={styles.kvItem}>
                      <span className={styles.kvKey}>Mean Cloud Cover</span>
                      <span className={styles.kvVal}>
                        {renderVal(selectedCandidate.solar_potential?.cloud_cover_percent, '%', 1)}
                      </span>
                    </div>
                    <div className={styles.kvItem}>
                      <span className={styles.kvKey}>Annual Rainfall (Monsoon Share)</span>
                      <span className={styles.kvVal}>
                        {selectedCandidate.solar_potential?.annual_rainfall_mm !== null &&
                        selectedCandidate.solar_potential?.annual_rainfall_mm !== undefined
                          ? `${formatMetric(
                              selectedCandidate.solar_potential.annual_rainfall_mm,
                              'mm/yr',
                              1
                            )}${
                              selectedCandidate.solar_potential?.monsoon_rainfall_share_percent !==
                                null &&
                              selectedCandidate.solar_potential?.monsoon_rainfall_share_percent !==
                                undefined
                                ? ` (${selectedCandidate.solar_potential.monsoon_rainfall_share_percent}% Jun–Sep)`
                                : ''
                            }`
                          : renderVal(null)}
                      </span>
                    </div>
                  </div>
                  <p className={styles.metricHint}>
                    <strong>Seasonal Pattern:</strong>{' '}
                    {selectedCandidate.solar_potential?.seasonal_pattern_summary || UNAVAILABLE_LABEL}
                  </p>
                  <p className={styles.metricHint}>
                    Dataset: {selectedCandidate.solar_potential?.historical_dataset} (
                    {selectedCandidate.solar_potential?.historical_period_start} to{' '}
                    {selectedCandidate.solar_potential?.historical_period_end},{' '}
                    {selectedCandidate.solar_potential?.historical_spatial_resolution})
                  </p>
                </div>

                {/* PV System Assumptions */}
                <div className={styles.subSection}>
                  <div className={styles.subHeader}>
                    <h3 className={styles.subTitle}>
                      <Sparkles size={14} style={{ marginRight: 6, color: 'var(--color-accent)' }} />
                      Modelled PV System Assumptions
                    </h3>
                    <StatusIndicator tone="warning" label="Modelled Estimate" showDot={false} />
                  </div>
                  <div className={styles.kvList}>
                    <div className={styles.kvItem}>
                      <span className={styles.kvKey}>Reference / Target Capacity</span>
                      <span className={styles.kvVal}>
                        {selectedCandidate.pv_assumptions?.reference_capacity_kwp} kWp ref •{' '}
                        {selectedCandidate.pv_assumptions?.target_capacity_mw ?? 1} MW scaled
                      </span>
                    </div>
                    <div className={styles.kvItem}>
                      <span className={styles.kvKey}>Technology &amp; Mounting</span>
                      <span className={styles.kvVal}>
                        {selectedCandidate.pv_assumptions?.panel_technology} •{' '}
                        {selectedCandidate.pv_assumptions?.mounting_type}
                      </span>
                    </div>
                    <div className={styles.kvItem}>
                      <span className={styles.kvKey}>Optimal Tilt / Azimuth</span>
                      <span className={styles.kvVal}>
                        {renderVal(selectedCandidate.pv_assumptions?.optimal_tilt_deg, '°', 1)} /{' '}
                        {renderVal(selectedCandidate.pv_assumptions?.optimal_azimuth_deg, '°', 1)}
                      </span>
                    </div>
                    <div className={styles.kvItem}>
                      <span className={styles.kvKey}>Assumed System Losses</span>
                      <span className={styles.kvVal}>
                        {formatMetric(selectedCandidate.pv_assumptions?.system_losses_percent, '%', 1)}
                      </span>
                    </div>
                    <div className={styles.kvItem}>
                      <span className={styles.kvKey}>Radiation / Meteo DB</span>
                      <span className={styles.kvVal}>
                        {selectedCandidate.pv_assumptions?.radiation_database || UNAVAILABLE_LABEL} /{' '}
                        {selectedCandidate.pv_assumptions?.meteo_database || UNAVAILABLE_LABEL}
                      </span>
                    </div>
                    <div className={styles.kvItem}>
                      <span className={styles.kvKey}>PVGIS Climatology Years</span>
                      <span className={styles.kvVal}>
                        {selectedCandidate.pv_assumptions?.climatology_years || UNAVAILABLE_LABEL}
                      </span>
                    </div>
                  </div>
                  <p className={styles.metricHint}>{selectedCandidate.pv_assumptions?.estimate_note}</p>
                </div>

                {/* Terrain, Infrastructure Proximity & Land Cover */}
                <div className={styles.subSection}>
                  <div className={styles.subHeader}>
                    <h3 className={styles.subTitle}>
                      <Layers size={14} style={{ marginRight: 6, color: 'var(--color-teal)' }} />
                      Terrain, Infrastructure &amp; Land Cover
                    </h3>
                    <StatusIndicator
                      tone={
                        selectedCandidate.infrastructure?.infrastructure_status === 'verified'
                          ? 'success'
                          : 'warning'
                      }
                      label={
                        selectedCandidate.infrastructure?.infrastructure_status === 'verified'
                          ? 'OSM Features Mapped'
                          : 'Infra Unverified'
                      }
                      showDot={false}
                    />
                  </div>
                  <div className={styles.kvList}>
                    <div className={styles.kvItem}>
                      <span className={styles.kvKey}>Elevation (90m DEM)</span>
                      <span className={styles.kvVal}>
                        {renderVal(selectedCandidate.terrain?.elevation_m, 'm', 1)}
                      </span>
                    </div>
                    <div className={styles.kvItem}>
                      <span className={styles.kvKey}>Estimated Slope</span>
                      <span className={styles.kvVal}>
                        {renderVal(selectedCandidate.terrain?.slope_percent, '%', 2)}
                      </span>
                    </div>
                    <div className={styles.kvItem}>
                      <span className={styles.kvKey}>Nearest Substation</span>
                      <span className={styles.kvVal}>
                        {renderVal(selectedCandidate.infrastructure?.nearest_substation_km, 'km', 2)}
                      </span>
                    </div>
                    <div className={styles.kvItem}>
                      <span className={styles.kvKey}>Nearest Power Line</span>
                      <span className={styles.kvVal}>
                        {renderVal(selectedCandidate.infrastructure?.nearest_power_line_km, 'km', 2)}
                      </span>
                    </div>
                    <div className={styles.kvItem}>
                      <span className={styles.kvKey}>Nearest Major Road</span>
                      <span className={styles.kvVal}>
                        {renderVal(selectedCandidate.infrastructure?.nearest_road_km, 'km', 2)}
                      </span>
                    </div>
                    <div className={styles.kvItem}>
                      <span className={styles.kvKey}>Land-Cover Status</span>
                      <span className={styles.kvVal}>
                        {selectedCandidate.infrastructure?.land_cover_status}
                      </span>
                    </div>
                  </div>
                  <p className={styles.metricHint}>
                    <strong>Land Cover Evidence:</strong>{' '}
                    {selectedCandidate.infrastructure?.land_cover_summary || UNAVAILABLE_LABEL}
                  </p>
                  <p className={styles.metricHint}>
                    {selectedCandidate.infrastructure?.source_note}
                  </p>
                </div>
              </div>

              {/* Strengths, Weaknesses, Challenges, Next Steps */}
              <div className={styles.detailGrid}>
                <div className={styles.subSection}>
                  <h3 className={styles.subTitle}>Observed Strengths</h3>
                  <ul className={styles.bulletList}>
                    {(selectedCandidate.strengths || []).map((item, idx) => (
                      <li key={idx}>{item}</li>
                    ))}
                  </ul>
                  <h3 className={styles.subTitle} style={{ marginTop: 8 }}>
                    Weaknesses &amp; Evidence Gaps
                  </h3>
                  <ul className={styles.bulletList}>
                    {(selectedCandidate.weaknesses || []).map((item, idx) => (
                      <li key={idx}>{item}</li>
                    ))}
                  </ul>
                </div>

                <div className={styles.subSection}>
                  <h3 className={styles.subTitle}>Construction Challenges</h3>
                  <ul className={styles.bulletList}>
                    {(selectedCandidate.construction_challenges || []).map((item, idx) => (
                      <li key={idx}>{item}</li>
                    ))}
                  </ul>
                  <h3 className={styles.subTitle} style={{ marginTop: 8 }}>
                    Recommended Next Steps
                  </h3>
                  <ul className={styles.bulletList}>
                    {(selectedCandidate.recommended_next_steps || []).map((item, idx) => (
                      <li key={idx}>{item}</li>
                    ))}
                  </ul>
                </div>
              </div>
            </section>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
