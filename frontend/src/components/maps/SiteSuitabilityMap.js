import { clearEl, el } from '../../utils/dom.js';
import { iconEl } from '../../utils/icons.js';

function computeBounds(L, boundaryGeoJson, districtBbox, candidates) {
  if (boundaryGeoJson) {
    try {
      const geoLayer = L.geoJSON(boundaryGeoJson);
      const geoBounds = geoLayer.getBounds();
      if (geoBounds && typeof geoBounds.isValid === 'function' && geoBounds.isValid()) {
        return geoBounds;
      }
    } catch {
      // Fall through
    }
  }
  if (Array.isArray(districtBbox) && districtBbox.length === 4) {
    const [south, north, west, east] = districtBbox.map(Number);
    if ([south, north, west, east].every((n) => Number.isFinite(n))) {
      const bboxBounds = L.latLngBounds([[south, west], [north, east]]);
      if (bboxBounds.isValid()) return bboxBounds;
    }
  }
  if (Array.isArray(candidates) && candidates.length > 0) {
    const pts = candidates
      .filter((c) => Number.isFinite(Number(c.latitude)) && Number.isFinite(Number(c.longitude)))
      .map((c) => [Number(c.latitude), Number(c.longitude)]);
    if (pts.length > 0) return L.latLngBounds(pts);
  }
  return null;
}

function getMarkerStyle(candidate, isSelected) {
  const isTopRank = candidate.rank === 1;
  const isUnranked = candidate.overall_score === null || candidate.overall_score === undefined;

  let fillColor = '#38bdf8';
  let strokeColor = '#bae6fd';
  if (isUnranked) {
    fillColor = '#94a3b8';
    strokeColor = '#e2e8f0';
  } else if (isTopRank) {
    fillColor = '#f59e0b';
    strokeColor = '#fef3c7';
  }

  return {
    radius: isSelected ? 12 : isTopRank ? 10 : 8,
    color: isSelected ? '#ffffff' : strokeColor,
    weight: isSelected ? 3 : 2,
    fillColor,
    fillOpacity: isSelected ? 0.95 : 0.82,
  };
}

export function createSiteSuitabilityMap({
  district,
  stateName,
  districtCenter,
  districtBbox,
  boundaryGeoJson,
  boundarySource,
  candidates = [],
  selectedCandidateId = null,
  onSelectCandidate,
}) {
  let map = null;
  let geoLayer = null;
  const markerById = new Map();

  const zoomBtn = el(
    'button',
    {
      type: 'button',
      className: 'btn btn-secondary btn-sm',
      disabled: !selectedCandidateId,
      title: 'Zoom map to the currently selected candidate zone',
      onClick: () => zoomToSelected(),
    },
    iconEl('zoom-in', { size: 13 }),
    el('span', null, 'Zoom to Selected')
  );

  const fitBtn = el(
    'button',
    {
      type: 'button',
      className: 'btn btn-ghost btn-sm',
      title: 'Reset map zoom to full district boundary',
      onClick: () => fitDistrict(),
    },
    iconEl('maximize-2', { size: 13 }),
    el('span', null, 'Fit District')
  );

  const viewport = el('div', { className: 'ssm-mapViewport' });

  const section = el(
    'section',
    { className: 'surface-card ssm-mapCard', 'aria-label': 'District suitability map' },
    el(
      'div',
      { className: 'ssm-mapHeader' },
      el(
        'div',
        null,
        el('h2', { className: 'ssm-mapTitle' }, `District Screening Map — ${district}, ${stateName}`),
        el(
          'p',
          { className: 'ssm-mapSubtitle' },
          'Indicative geographic zones inside resolved district boundary (click any marker or row to inspect)'
        )
      ),
      el(
        'div',
        { className: 'ssm-headerRight' },
        el('div', { className: 'ssm-mapControls' }, zoomBtn, fitBtn),
        el(
          'div',
          { className: 'ssm-legend', 'aria-label': 'Map marker legend' },
          el('span', { className: 'ssm-legendItem' }, el('span', { className: 'ssm-swatchTop' }), el('span', null, 'Top Rank (#1)')),
          el('span', { className: 'ssm-legendItem' }, el('span', { className: 'ssm-swatchSecondary' }), el('span', null, 'Ranked Zone (#2+)')),
          el('span', { className: 'ssm-legendItem' }, el('span', { className: 'ssm-swatchUnranked' }), el('span', null, 'Unranked'))
        )
      )
    ),
    viewport,
    el(
      'div',
      { className: 'ssm-attributionBar' },
      el('span', null, `Boundary Source: ${boundarySource || 'Not specified'}`),
      el('span', null, 'Base Map: © OpenStreetMap contributors • Indicative screening zones only')
    )
  );

  const fitDistrict = () => {
    const L = window.L;
    if (!L || !map) return;
    const bounds = computeBounds(L, boundaryGeoJson, districtBbox, candidates);
    if (bounds && bounds.isValid()) {
      map.fitBounds(bounds, { padding: [26, 26], maxZoom: 12 });
    } else if (districtCenter && Number.isFinite(Number(districtCenter.latitude)) && Number.isFinite(Number(districtCenter.longitude))) {
      map.setView([Number(districtCenter.latitude), Number(districtCenter.longitude)], 10);
    }
  };

  let currentSelectedId = selectedCandidateId;

  const zoomToSelected = () => {
    const target = candidates.find((c) => c.candidate_id === currentSelectedId);
    if (map && target && Number.isFinite(Number(target.latitude)) && Number.isFinite(Number(target.longitude))) {
      map.setView([Number(target.latitude), Number(target.longitude)], 12, { animate: true });
    }
  };

  const setSelected = (candId) => {
    currentSelectedId = candId;
    zoomBtn.disabled = !candId;
    for (const cand of candidates) {
      const m = markerById.get(cand.candidate_id);
      if (m) m.setStyle(getMarkerStyle(cand, cand.candidate_id === candId));
    }
  };

  requestAnimationFrame(() => {
    const L = window.L;
    if (!L) {
      clearEl(viewport);
      viewport.appendChild(
        el(
          'div',
          { style: { padding: '24px', color: 'var(--text-muted)', fontSize: '13px' } },
          'Interactive Leaflet map unavailable (offline or CDN blocked). Candidate table and assessments remain accessible below.'
        )
      );
      return;
    }

    const fallbackCenter = [
      Number.isFinite(Number(districtCenter?.latitude)) ? Number(districtCenter.latitude) : 17.385,
      Number.isFinite(Number(districtCenter?.longitude)) ? Number(districtCenter.longitude) : 78.4867,
    ];
    map = L.map(viewport, { center: fallbackCenter, zoom: 9, scrollWheelZoom: true });
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors',
    }).addTo(map);

    if (boundaryGeoJson) {
      geoLayer = L.geoJSON(boundaryGeoJson, {
        style: {
          color: '#f59e0b',
          weight: 2.2,
          dashArray: '6 4',
          fillColor: '#f59e0b',
          fillOpacity: 0.08,
        },
      }).addTo(map);
    }

    for (const cand of candidates) {
      const isSelected = cand.candidate_id === currentSelectedId;
      const style = getMarkerStyle(cand, isSelected);
      const scoreLabel =
        cand.overall_score !== null && cand.overall_score !== undefined
          ? `${cand.overall_score} / 100`
          : 'Data unavailable';
      const rankLabel = cand.rank !== null && cand.rank !== undefined ? `#${cand.rank}` : 'Unranked';

      const m = L.circleMarker([Number(cand.latitude), Number(cand.longitude)], style).addTo(map);
      m.bindTooltip(`${rankLabel} • ${cand.sector_label} (${scoreLabel})`, { direction: 'top', offset: [0, -8] });
      const popupHtml = `
        <div class="ssm-popupContent">
          <div class="ssm-popupTitle">${cand.name}</div>
          <div>Rank: <strong>${rankLabel}</strong> • Score: <strong>${scoreLabel}</strong></div>
          <div>Coordinates: ${Number(cand.latitude).toFixed(4)}°, ${Number(cand.longitude).toFixed(4)}°</div>
          <div>Confidence: ${cand.ranking_confidence}</div>
        </div>
      `;
      m.bindPopup(popupHtml);
      m.on('click', () => {
        setSelected(cand.candidate_id);
        onSelectCandidate?.(cand.candidate_id);
      });
      markerById.set(cand.candidate_id, m);
    }

    fitDistrict();
    setTimeout(() => map?.invalidateSize?.(), 150);
  });

  return {
    element: section,
    setSelected,
    destroy: () => {
      if (map) {
        map.remove();
        map = null;
      }
      geoLayer = null;
      markerById.clear();
    },
  };
}
