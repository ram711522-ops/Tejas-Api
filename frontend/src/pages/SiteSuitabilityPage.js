import { clearEl, el } from '../utils/dom.js';
import { iconEl } from '../utils/icons.js';
import { analyzeSiteSuitability, getTelanganaDistricts } from '../api/suitabilityApi.js';
import { StatusIndicator } from '../components/data-display/StatusIndicator.js';
import { EmptyState, ErrorState, LoadingState } from '../components/feedback/Feedback.js';
import { PageHeader } from '../components/layout/PageHeader.js';
import { createSiteSuitabilityMap } from '../components/maps/SiteSuitabilityMap.js';

const fmt = (val, unit = '', d = 1) =>
  val === null || val === undefined || Number.isNaN(Number(val))
    ? 'Data unavailable'
    : `${Number(val).toLocaleString(undefined, { maximumFractionDigits: d })}${unit ? ` ${unit}` : ''}`;

export function mountSiteSuitabilityPage(container) {
  let destroyed = false;
  let districts = [];
  let district = '';
  let capacityMw = '';
  let regionsLoading = true;
  let analyzing = false;
  let error = null;
  let result = null;
  let selectedId = null;
  let mapCtrl = null;
  let abortCtrl = null;

  const page = el('div', { className: 'ssp-root' });
  container.appendChild(page);

  const loadDistricts = async () => {
    regionsLoading = true;
    error = null;
    render();
    try {
      districts = await getTelanganaDistricts();
      if (destroyed) return;
      district = districts.includes('Hyderabad') ? 'Hyderabad' : districts[0] || '';
    } catch (err) {
      if (!destroyed && !err?.isCanceled) error = err;
    } finally {
      regionsLoading = false;
      if (!destroyed) render();
    }
  };

  const runAnalysis = async (e) => {
    e?.preventDefault();
    if (!district) return;
    if (abortCtrl) abortCtrl.abort();
    abortCtrl = new AbortController();
    analyzing = true;
    error = null;
    result = null;
    render();
    try {
      const data = await analyzeSiteSuitability({ district, desired_capacity_mw: capacityMw || null }, abortCtrl.signal);
      if (destroyed || abortCtrl.signal.aborted) return;
      result = data;
      selectedId = data?.candidates?.[0]?.candidate_id || null;
    } catch (err) {
      if (!destroyed && !err?.isCanceled) error = err;
    } finally {
      analyzing = false;
      if (!destroyed) render();
    }
  };

  const render = () => {
    if (mapCtrl) { mapCtrl.destroy(); mapCtrl = null; }
    clearEl(page);

    page.appendChild(PageHeader({
      breadcrumb: 'SOLAR SITE RECOMMENDATION · TELANGANA',
      title: 'Telangana Solar Site Recommendation',
      subtitle: 'Screen Telangana districts using 20-year solar irradiance, PVGIS yield, terrain slope, and infrastructure proximity.',
    }));

    const distSelect = el(
      'select',
      { id: 'ssp-district', className: 'select-field', value: district, disabled: regionsLoading || analyzing, onChange: (e) => { district = e.target.value; } },
      ...districts.map((d) => el('option', { value: d }, d))
    );
    distSelect.value = district;

    page.appendChild(
      el(
        'section',
        { className: 'surface-card ssp-panel' },
        regionsLoading
          ? LoadingState({ variant: 'skeleton', rows: 2, message: 'Loading Telangana districts...' })
          : el(
              'form',
              { onSubmit: runAnalysis },
              el(
                'div',
                { className: 'ssp-formGrid' },
                el('div', { className: 'ssp-fieldGroup' }, el('label', { for: 'ssp-district', className: 'ssp-fieldLabel' }, 'Telangana District'), distSelect),
                el('div', { className: 'ssp-fieldGroup' }, el('label', { for: 'ssp-cap', className: 'ssp-fieldLabel' }, 'Desired Capacity (MW, Optional)'), el('input', { id: 'ssp-cap', type: 'number', step: 'any', min: '0.1', max: '5000', placeholder: 'Default 1 MW', className: 'input-field', value: capacityMw, onInput: (e) => { capacityMw = e.target.value; } })),
                el('button', { type: 'submit', className: 'btn btn-primary', disabled: analyzing || !district }, iconEl('search', { size: 15 }), el('span', null, analyzing ? 'Analysing...' : 'Recommend Sites'))
              )
            )
      )
    );

    if (analyzing) {
      page.appendChild(LoadingState({ variant: 'cards', cards: 3, message: `Screening candidate zones in ${district}, Telangana...` }));
      return;
    }
    if (error) {
      page.appendChild(ErrorState({ title: 'Site recommendation failed', error, onRetry: districts.length ? runAnalysis : loadDistricts }));
      return;
    }
    if (!result) {
      page.appendChild(EmptyState({ icon: 'compass', title: 'Select a Telangana district', description: 'Choose a district above and click Recommend Sites to view candidate zones and scores on the map.' }));
      return;
    }

    const candidates = Array.isArray(result.candidates) ? result.candidates : [];
    const selected = candidates.find((c) => c.candidate_id === selectedId) || candidates[0] || null;

    page.appendChild(
      el(
        'div',
        { className: 'ssp-disclaimerBanner' },
        iconEl('info', { size: 18 }),
        el('div', null, el('strong', null, `${result.district}, Telangana · Reliability: ${result.ranking_reliability}`), el('p', { className: 'ssp-disclaimerText' }, result.preliminary_screening_disclaimer))
      )
    );

    mapCtrl = createSiteSuitabilityMap({
      district: result.district,
      stateName: 'Telangana',
      districtCenter: result.district_center,
      districtBbox: result.district_bbox,
      boundaryGeoJson: result.boundary_geojson,
      boundarySource: result.boundary_source,
      candidates,
      selectedCandidateId: selectedId,
      onSelectCandidate: (cid) => { selectedId = cid; render(); },
    });
    page.appendChild(mapCtrl.element);

    page.appendChild(
      el(
        'section',
        { className: 'surface-card ssp-panel' },
        el('h2', { className: 'ssp-sectionTitle' }, 'Candidate Locations & Suitability Scores'),
        el(
          'div',
          { className: 'ssp-tableWrapper' },
          el(
            'table',
            { className: 'ssp-table' },
            el('thead', null, el('tr', null, el('th', null, 'Rank'), el('th', null, 'Zone'), el('th', null, 'Coordinates'), el('th', null, 'Solar GHI'), el('th', null, 'PVOUT'), el('th', null, 'Slope'), el('th', null, 'Score'))),
            el(
              'tbody',
              null,
              ...candidates.map((c) =>
                el(
                  'tr',
                  { className: `ssp-tableRow ${c.candidate_id === selected?.candidate_id ? 'ssp-tableRowSelected' : ''}`, onClick: () => { selectedId = c.candidate_id; render(); } },
                  el('td', { className: 'mono' }, c.rank ? `#${c.rank}` : '—'),
                  el('td', null, c.name),
                  el('td', { className: 'mono' }, `${Number(c.latitude).toFixed(4)}°, ${Number(c.longitude).toFixed(4)}°`),
                  el('td', { className: 'tabular-nums' }, fmt(c.solar_potential?.ghi_kwh_m2_day, 'kWh/m²/day', 2)),
                  el('td', { className: 'tabular-nums' }, fmt(c.solar_potential?.pvout_kwh_kwp_year, 'kWh/kWp/yr', 0)),
                  el('td', { className: 'tabular-nums' }, fmt(c.terrain?.slope_percent, '%', 2)),
                  el('td', { className: 'tabular-nums' }, StatusIndicator({ tone: c.overall_score >= 70 ? 'success' : 'info', label: fmt(c.overall_score, '/ 100', 1) }))
                )
              )
            )
          )
        ),
        selected
          ? el('p', { className: 'ssp-metricHint' }, `${selected.name}: Est. Annual Gen ${fmt(selected.solar_potential?.estimated_annual_generation_mwh, 'MWh/yr')} · Elevation ${fmt(selected.terrain?.elevation_m, 'm', 0)} · Nearest Substation ${fmt(selected.infrastructure?.nearest_substation_km, 'km', 2)}`)
          : null
      )
    );
  };

  loadDistricts();
  return { destroy: () => { destroyed = true; abortCtrl?.abort(); mapCtrl?.destroy(); } };
}
