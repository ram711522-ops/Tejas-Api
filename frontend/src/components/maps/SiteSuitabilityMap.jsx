import { useEffect, useRef } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { Maximize2, ZoomIn } from 'lucide-react';
import { CircleMarker, GeoJSON, MapContainer, Popup, TileLayer, Tooltip, useMap } from 'react-leaflet';
import styles from './SiteSuitabilityMap.module.css';

function computeBounds(boundaryGeoJson, districtBbox, candidates) {
  if (boundaryGeoJson) {
    try {
      const geoLayer = L.geoJSON(boundaryGeoJson);
      const geoBounds = geoLayer.getBounds();
      if (geoBounds && typeof geoBounds.isValid === 'function' && geoBounds.isValid()) {
        return geoBounds;
      }
    } catch {
      // Fall through to bbox/candidates
    }
  }

  if (Array.isArray(districtBbox) && districtBbox.length === 4) {
    const [south, north, west, east] = districtBbox.map(Number);
    if ([south, north, west, east].every((n) => Number.isFinite(n))) {
      const bboxBounds = L.latLngBounds([
        [south, west],
        [north, east],
      ]);
      if (bboxBounds.isValid()) {
        return bboxBounds;
      }
    }
  }

  if (Array.isArray(candidates) && candidates.length > 0) {
    const pts = candidates
      .filter((c) => Number.isFinite(Number(c.latitude)) && Number.isFinite(Number(c.longitude)))
      .map((c) => [Number(c.latitude), Number(c.longitude)]);
    if (pts.length > 0) {
      return L.latLngBounds(pts);
    }
  }

  return null;
}

function MapViewportSync({
  boundaryGeoJson,
  districtBbox,
  districtCenter,
  candidates,
  selectedCandidateId,
  mapActionRef,
}) {
  const map = useMap();
  const lastAnalysisKeyRef = useRef('');
  const analysisKey = `${districtCenter?.latitude ?? ''}-${districtCenter?.longitude ?? ''}-${candidates?.length ?? 0}`;

  useEffect(() => {
    if (!map) return;

    const fitDistrict = () => {
      const bounds = computeBounds(boundaryGeoJson, districtBbox, candidates);
      if (bounds && bounds.isValid() && typeof map.fitBounds === 'function') {
        map.fitBounds(bounds, { padding: [26, 26], maxZoom: 12 });
      } else if (
        districtCenter &&
        Number.isFinite(Number(districtCenter.latitude)) &&
        Number.isFinite(Number(districtCenter.longitude)) &&
        typeof map.setView === 'function'
      ) {
        map.setView([Number(districtCenter.latitude), Number(districtCenter.longitude)], 10);
      }
    };

    const zoomToSelected = () => {
      const target = candidates.find((c) => c.candidate_id === selectedCandidateId);
      if (
        target &&
        Number.isFinite(Number(target.latitude)) &&
        Number.isFinite(Number(target.longitude)) &&
        typeof map.setView === 'function'
      ) {
        map.setView([Number(target.latitude), Number(target.longitude)], 12, { animate: true });
      }
    };

    if (mapActionRef) {
      mapActionRef.current = { fitDistrict, zoomToSelected };
    }

    if (lastAnalysisKeyRef.current !== analysisKey) {
      lastAnalysisKeyRef.current = analysisKey;
      fitDistrict();
    }
  }, [map, analysisKey, boundaryGeoJson, districtBbox, districtCenter, candidates, selectedCandidateId, mapActionRef]);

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

export function SiteSuitabilityMap({
  district,
  stateName,
  districtCenter,
  districtBbox,
  boundaryGeoJson,
  boundarySource,
  candidates = [],
  selectedCandidateId,
  onSelectCandidate,
}) {
  const mapActionRef = useRef(null);

  const fallbackCenter = [
    Number.isFinite(Number(districtCenter?.latitude)) ? Number(districtCenter.latitude) : 17.385,
    Number.isFinite(Number(districtCenter?.longitude)) ? Number(districtCenter.longitude) : 78.4867,
  ];

  const boundaryKey = `${stateName}-${district}-${boundarySource || 'none'}`;

  return (
    <section className={`surface-card ${styles.mapCard}`} aria-label="District suitability map">
      <div className={styles.mapHeader}>
        <div>
          <h2 className={styles.mapTitle}>
            District Screening Map — {district}, {stateName}
          </h2>
          <p className={styles.mapSubtitle}>
            Indicative geographic zones inside resolved district boundary (click any marker or row to inspect)
          </p>
        </div>

        <div className={styles.headerRight}>
          <div className={styles.mapControls}>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={!selectedCandidateId}
              onClick={() => mapActionRef.current?.zoomToSelected?.()}
              title="Zoom map to the currently selected candidate zone"
            >
              <ZoomIn size={13} />
              <span>Zoom to Selected</span>
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => mapActionRef.current?.fitDistrict?.()}
              title="Reset map zoom to full district boundary"
            >
              <Maximize2 size={13} />
              <span>Fit District</span>
            </button>
          </div>

          <div className={styles.legend} aria-label="Map marker legend">
            <span className={styles.legendItem}>
              <span className={styles.swatchTop} />
              <span>Top Rank (#1)</span>
            </span>
            <span className={styles.legendItem}>
              <span className={styles.swatchSecondary} />
              <span>Ranked Zone (#2+)</span>
            </span>
            <span className={styles.legendItem}>
              <span className={styles.swatchUnranked} />
              <span>Unranked</span>
            </span>
          </div>
        </div>
      </div>

      <div className={styles.mapViewport}>
        <MapContainer
          center={fallbackCenter}
          zoom={9}
          scrollWheelZoom
          style={{ width: '100%', height: '100%' }}
        >
          <TileLayer
            attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
            url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
          />

          <MapViewportSync
            boundaryGeoJson={boundaryGeoJson}
            districtBbox={districtBbox}
            districtCenter={districtCenter}
            candidates={candidates}
            selectedCandidateId={selectedCandidateId}
            mapActionRef={mapActionRef}
          />

          {boundaryGeoJson ? (
            <GeoJSON
              key={boundaryKey}
              data={boundaryGeoJson}
              style={{
                color: '#f59e0b',
                weight: 2.2,
                dashArray: '6 4',
                fillColor: '#f59e0b',
                fillOpacity: 0.08,
              }}
            />
          ) : null}

          {candidates.map((cand) => {
            const isSelected = cand.candidate_id === selectedCandidateId;
            const pathOptions = getMarkerStyle(cand, isSelected);
            const scoreLabel =
              cand.overall_score !== null && cand.overall_score !== undefined
                ? `${cand.overall_score} / 100`
                : 'Data unavailable';
            const rankLabel = cand.rank !== null && cand.rank !== undefined ? `#${cand.rank}` : 'Unranked';

            return (
              <CircleMarker
                key={cand.candidate_id}
                center={[Number(cand.latitude), Number(cand.longitude)]}
                radius={pathOptions.radius}
                pathOptions={pathOptions}
                eventHandlers={{
                  click: () => onSelectCandidate?.(cand.candidate_id),
                }}
              >
                <Tooltip direction="top" offset={[0, -8]}>
                  <span>
                    {rankLabel} • {cand.sector_label} ({scoreLabel})
                  </span>
                </Tooltip>
                <Popup>
                  <div className={styles.popupContent}>
                    <div className={styles.popupTitle}>{cand.name}</div>
                    <div>
                      Rank: <strong>{rankLabel}</strong> • Score: <strong>{scoreLabel}</strong>
                    </div>
                    <div>
                      Coordinates: {Number(cand.latitude).toFixed(4)}°,{' '}
                      {Number(cand.longitude).toFixed(4)}°
                    </div>
                    <div>Confidence: {cand.ranking_confidence}</div>
                  </div>
                </Popup>
              </CircleMarker>
            );
          })}
        </MapContainer>
      </div>

      <div className={styles.attributionBar}>
        <span>Boundary Source: {boundarySource || 'Not specified'}</span>
        <span>Base Map: © OpenStreetMap contributors • Indicative screening zones only</span>
      </div>
    </section>
  );
}
