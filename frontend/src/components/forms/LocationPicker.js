import { clearEl, el } from '../../utils/dom.js';
import { iconEl } from '../../utils/icons.js';
import { reverseGeocodeNominatim, searchNominatimPlaces } from '../../utils/nominatimGeocoder.js';
import { StatusIndicator } from '../data-display/StatusIndicator.js';

const DEFAULT_CENTER = [20.5937, 78.9629];

function formatCoord(value, posHem, negHem) {
  const num = Number(value);
  if (!Number.isFinite(num)) return '—';
  return `${Math.abs(num).toFixed(4)}° ${num >= 0 ? posHem : negHem}`;
}

export function createLocationPicker({
  latitude = '',
  longitude = '',
  address = '',
  placeName = '',
  latitudeError = '',
  longitudeError = '',
  disabled = false,
  onLocationChange,
  onManualCoordinateChange,
  onUsePlaceAsName,
}) {
  let latVal = latitude ?? '';
  let lonVal = longitude ?? '';
  let addrVal = address || '';
  let placeVal = placeName || '';

  let searchQuery = '';
  let searchLoading = false;
  let searchStatus = '';
  let suggestions = [];
  let activeIndex = -1;
  let geoLoading = false;

  let searchDebounce = null;
  let searchAbort = null;
  let reverseAbort = null;

  let map = null;
  let marker = null;

  const root = el('section', {
    className: `lp-container ${latitudeError || longitudeError ? 'lp-containerError' : ''}`,
    'aria-label': 'Solar plant location selector',
  });

  const hasValid = () => {
    const la = Number(latVal);
    const lo = Number(lonVal);
    return (
      latVal !== '' &&
      lonVal !== '' &&
      Number.isFinite(la) &&
      Number.isFinite(lo) &&
      la >= -90 &&
      la <= 90 &&
      lo >= -180 &&
      lo <= 180
    );
  };

  const syncLeafletMarker = (pan = true) => {
    const L = window.L;
    if (!L || !map) return;
    if (hasValid()) {
      const la = Number(latVal);
      const lo = Number(lonVal);
      if (!marker) {
        const solarPinIcon = L.divIcon({
          className: 'tejas-solar-pin',
          iconSize: [28, 28],
          iconAnchor: [14, 14],
          html: '<div style="width:24px;height:24px;margin:2px;border-radius:9999px;background:radial-gradient(circle,#fbbf24 35%,#f59e0b 78%,rgba(245,158,11,0.28) 100%);border:2px solid #ffffff;box-shadow:0 0 16px rgba(245,158,11,0.85);"></div>',
        });
        marker = L.marker([la, lo], { icon: solarPinIcon, draggable: !disabled }).addTo(map);
        marker.on('dragend', (ev) => {
          const pos = ev?.target?.getLatLng?.();
          if (pos) handleCoordinatePick(pos.lat, pos.lng);
        });
      } else {
        marker.setLatLng([la, lo]);
      }
      if (pan) {
        const z = map.getZoom?.() || 5;
        map.setView([la, lo], Math.max(z, 12), { animate: true });
      }
    } else if (marker) {
      map.removeLayer(marker);
      marker = null;
    }
  };

  const handleCoordinatePick = async (rawLat, rawLng) => {
    const nextLat = Number(Number(rawLat).toFixed(6));
    const nextLng = Number(Number(rawLng).toFixed(6));
    if (!Number.isFinite(nextLat) || !Number.isFinite(nextLng)) return;

    latVal = String(nextLat);
    lonVal = String(nextLng);
    placeVal = '';
    onLocationChange?.({
      latitude: nextLat,
      longitude: nextLng,
      address: addrVal,
      placeName: '',
    });
    updateDynamicSections();
    syncLeafletMarker(true);

    if (reverseAbort) reverseAbort.abort();
    const ctrl = new AbortController();
    reverseAbort = ctrl;
    const rev = await reverseGeocodeNominatim(nextLat, nextLng, { signal: ctrl.signal });
    if (ctrl.signal.aborted || !rev) return;

    addrVal = rev.formattedAddress || '';
    placeVal = rev.placeName || '';
    onLocationChange?.({
      latitude: nextLat,
      longitude: nextLng,
      address: addrVal,
      placeName: placeVal,
    });
    updateDynamicSections();
  };

  const runSearch = async (queryText) => {
    const trimmed = String(queryText || '').trim();
    if (trimmed.length < 3) {
      suggestions = [];
      searchStatus = trimmed.length > 0 ? 'Enter at least 3 characters to search.' : '';
      updateSearchDropdown();
      return;
    }
    if (searchAbort) searchAbort.abort();
    const ctrl = new AbortController();
    searchAbort = ctrl;
    searchLoading = true;
    searchStatus = '';
    updateSearchDropdown();

    try {
      const results = await searchNominatimPlaces(trimmed, { signal: ctrl.signal, limit: 5 });
      if (ctrl.signal.aborted) return;
      suggestions = results;
      activeIndex = -1;
      if (results.length === 0) searchStatus = 'No OpenStreetMap locations matched your query.';
    } catch (err) {
      if (err?.name !== 'AbortError') {
        suggestions = [];
        searchStatus = err?.message || 'Location search unavailable. Click directly on the map or enter coordinates.';
      }
    } finally {
      if (!ctrl.signal.aborted) {
        searchLoading = false;
        updateSearchDropdown();
      }
    }
  };

  const selectSuggestion = (item) => {
    if (!item) return;
    searchQuery = item.formattedAddress || item.placeName || '';
    suggestions = [];
    searchStatus = '';
    latVal = String(item.latitude);
    lonVal = String(item.longitude);
    addrVal = item.formattedAddress || '';
    placeVal = item.placeName || '';
    searchInput.value = searchQuery;
    onLocationChange?.({
      latitude: item.latitude,
      longitude: item.longitude,
      address: addrVal,
      placeName: placeVal,
    });
    updateSearchDropdown();
    updateDynamicSections();
    syncLeafletMarker(true);
  };

  // Persistent DOM elements so map does not reload on coordinate changes
  const badgeMount = el('div', { className: 'lp-headerActions' });
  const searchWrap = el('div', { className: 'lp-searchArea' });
  const statusBannerMount = el('div');
  const mapStageEl = el('div', { className: 'lp-leafletRoot' });
  const selectedMount = el('div');

  const searchInput = el('input', {
    type: 'text',
    className: 'input-field lp-searchInput',
    placeholder: 'Search plant location...',
    'aria-label': 'Search plant location',
    value: searchQuery,
    disabled,
    onInput: (e) => {
      searchQuery = e.target.value;
      if (searchDebounce) clearTimeout(searchDebounce);
      const trimmed = searchQuery.trim();
      if (trimmed.length < 3) {
        suggestions = [];
        searchStatus = '';
        updateSearchDropdown();
        return;
      }
      searchDebounce = setTimeout(() => runSearch(trimmed), 1150);
    },
    onKeydown: (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        if (suggestions.length > 0 && activeIndex >= 0) selectSuggestion(suggestions[activeIndex]);
        else runSearch(searchQuery);
      } else if (suggestions.length > 0 && e.key === 'ArrowDown') {
        e.preventDefault();
        activeIndex = Math.min(suggestions.length - 1, activeIndex + 1);
        updateSearchDropdown();
      } else if (suggestions.length > 0 && e.key === 'ArrowUp') {
        e.preventDefault();
        activeIndex = Math.max(0, activeIndex - 1);
        updateSearchDropdown();
      } else if (e.key === 'Escape') {
        suggestions = [];
        updateSearchDropdown();
      }
    },
  });

  const suggestionsMount = el('div');
  const searchIconMount = el('span', { className: 'lp-searchIcon' }, iconEl('search', { size: 14 }));

  const latInput = el('input', {
    id: 'plant-lat-input',
    type: 'number',
    step: 'any',
    min: '-90',
    max: '90',
    className: `input-field mono ${latitudeError ? 'lp-inputError' : ''}`,
    placeholder: 'e.g. 14.80',
    value: String(latVal),
    disabled,
    required: true,
    onInput: (e) => {
      latVal = e.target.value;
      onManualCoordinateChange?.('latitude', latVal);
      updateDynamicSections(false);
      syncLeafletMarker(true);
    },
  });

  const lonInput = el('input', {
    id: 'plant-lon-input',
    type: 'number',
    step: 'any',
    min: '-180',
    max: '180',
    className: `input-field mono ${longitudeError ? 'lp-inputError' : ''}`,
    placeholder: 'e.g. 78.18',
    value: String(lonVal),
    disabled,
    required: true,
    onInput: (e) => {
      lonVal = e.target.value;
      onManualCoordinateChange?.('longitude', lonVal);
      updateDynamicSections(false);
      syncLeafletMarker(true);
    },
  });

  function updateSearchDropdown() {
    clearEl(searchIconMount);
    searchIconMount.appendChild(iconEl(searchLoading ? 'loader' : 'search', { size: 14, className: searchLoading ? 'spin' : '' }));

    clearEl(suggestionsMount);
    if (suggestions.length > 0) {
      suggestionsMount.appendChild(
        el(
          'ul',
          { className: 'lp-suggestionsList', role: 'listbox', 'aria-label': 'Location suggestions' },
          ...suggestions.map((item, idx) =>
            el(
              'li',
              { role: 'option', 'aria-selected': String(idx === activeIndex) },
              el(
                'button',
                {
                  type: 'button',
                  className: `lp-suggestionItem ${idx === activeIndex ? 'lp-suggestionItemActive' : ''}`,
                  onClick: () => selectSuggestion(item),
                },
                iconEl('map-pin', { size: 14, style: { color: 'var(--color-accent)', marginTop: '2px' } }),
                el(
                  'div',
                  null,
                  el('div', { className: 'lp-suggestionMain' }, item.placeName || item.formattedAddress),
                  item.formattedAddress ? el('div', { className: 'lp-suggestionSub' }, item.formattedAddress) : null
                )
              )
            )
          )
        )
      );
    }

    clearEl(statusBannerMount);
    if (searchStatus) {
      statusBannerMount.appendChild(el('div', { className: 'lp-searchStatus', role: 'status' }, searchStatus));
    }
  }

  function updateDynamicSections(syncInputs = true) {
    clearEl(badgeMount);
    const valid = hasValid();
    badgeMount.appendChild(
      StatusIndicator({
        tone: valid ? 'success' : 'info',
        label: valid ? 'Location Selected' : 'Click Map or Search',
      })
    );
    if (valid) {
      badgeMount.appendChild(
        el(
          'button',
          {
            type: 'button',
            className: 'btn btn-ghost btn-sm',
            disabled,
            onClick: () => {
              searchQuery = '';
              suggestions = [];
              searchStatus = '';
              latVal = '';
              lonVal = '';
              addrVal = '';
              placeVal = '';
              searchInput.value = '';
              onLocationChange?.({ latitude: '', longitude: '', address: '', placeName: '' });
              updateSearchDropdown();
              updateDynamicSections();
              syncLeafletMarker(false);
            },
          },
          iconEl('compass', { size: 12 }),
          el('span', null, 'Reset')
        )
      );
    }

    if (syncInputs) {
      latInput.value = String(latVal);
      lonInput.value = String(lonVal);
    }

    clearEl(selectedMount);
    if (valid) {
      const la = Number(latVal);
      const lo = Number(lonVal);
      selectedMount.appendChild(
        el(
          'div',
          { className: 'lp-selectedCard' },
          el(
            'div',
            { className: 'lp-selectedInfo' },
            el(
              'div',
              { className: 'lp-placeTitle' },
              iconEl('check-circle', { size: 13, style: { color: 'var(--color-success)', marginRight: '6px', verticalAlign: 'middle' } }),
              placeVal || 'Coordinates Locked'
            ),
            el('div', { className: 'lp-placeAddress' }, addrVal || 'Pinned via OpenStreetMap coordinates'),
            el('div', { className: 'mono', style: { fontSize: '11px', color: 'var(--text-muted)' } }, `${formatCoord(la, 'N', 'S')} · ${formatCoord(lo, 'E', 'W')}`)
          ),
          placeVal && onUsePlaceAsName
            ? el(
                'button',
                {
                  type: 'button',
                  className: 'btn btn-secondary btn-sm',
                  disabled,
                  onClick: () => onUsePlaceAsName(placeVal),
                },
                iconEl('sparkles', { size: 12 }),
                el('span', null, 'Use as Plant Name')
              )
            : null
        )
      );
    }
  }

  // Header
  root.appendChild(
    el(
      'div',
      { className: 'lp-headerRow' },
      el(
        'div',
        { className: 'lp-titleBlock' },
        el('span', { className: 'eyebrow' }, 'OPENSTREETMAP · GEOSPATIAL SELECTOR'),
        el(
          'div',
          { className: 'lp-sectionTitle' },
          iconEl('compass', { size: 15, style: { color: 'var(--color-accent)' } }),
          el('span', null, 'Plant Location & Map Coordinates')
        )
      ),
      badgeMount
    )
  );

  // Search bar
  searchWrap.appendChild(
    el(
      'div',
      { className: 'lp-searchBar' },
      el('div', { className: 'lp-searchInputWrap' }, searchIconMount, searchInput),
      el(
        'button',
        {
          type: 'button',
          className: 'btn btn-secondary btn-sm',
          disabled,
          onClick: () => runSearch(searchInput.value),
        },
        iconEl('search', { size: 13 }),
        el('span', null, 'Search')
      ),
      el(
        'button',
        {
          type: 'button',
          className: 'btn btn-secondary btn-sm',
          disabled: disabled || geoLoading,
          title: 'Use current device coordinates',
          onClick: () => {
            if (!navigator?.geolocation) {
              searchStatus = 'Browser geolocation is unavailable in this environment.';
              updateSearchDropdown();
              return;
            }
            geoLoading = true;
            searchStatus = '';
            updateSearchDropdown();
            navigator.geolocation.getCurrentPosition(
              async (pos) => {
                geoLoading = false;
                await handleCoordinatePick(pos.coords.latitude, pos.coords.longitude);
              },
              (err) => {
                geoLoading = false;
                searchStatus = err?.message || 'Location permission denied.';
                updateSearchDropdown();
              },
              { timeout: 8000 }
            );
          },
        },
        iconEl('locate', { size: 13 }),
        el('span', null, 'GPS')
      )
    )
  );
  searchWrap.appendChild(suggestionsMount);
  root.appendChild(searchWrap);
  root.appendChild(statusBannerMount);

  // Map stage
  root.appendChild(
    el(
      'div',
      { className: 'lp-mapStage' },
      mapStageEl,
      el('div', { className: 'lp-reticleHint' }, 'Click map or drag solar marker to lock exact coordinates')
    )
  );

  root.appendChild(
    el('div', { className: 'lp-attributionNote' }, 'Free map tiles via OpenStreetMap • Geocoding powered by Nominatim (max 1 req/s)')
  );
  root.appendChild(selectedMount);

  // Manual coordinates row
  root.appendChild(
    el(
      'div',
      { className: 'lp-coordRow' },
      el(
        'div',
        { className: 'lp-coordField' },
        el('label', { for: 'plant-lat-input', className: 'lp-coordLabel' }, 'Latitude (°)', el('span', { className: 'lp-req' }, '*')),
        latInput,
        latitudeError ? el('span', { className: 'lp-fieldError' }, latitudeError) : null
      ),
      el(
        'div',
        { className: 'lp-coordField' },
        el('label', { for: 'plant-lon-input', className: 'lp-coordLabel' }, 'Longitude (°)', el('span', { className: 'lp-req' }, '*')),
        lonInput,
        longitudeError ? el('span', { className: 'lp-fieldError' }, longitudeError) : null
      )
    )
  );

  updateSearchDropdown();
  updateDynamicSections();

  // Initialize Leaflet after element is attached in layout
  requestAnimationFrame(() => {
    const L = window.L;
    if (!L) {
      mapStageEl.appendChild(
        el(
          'div',
          { style: { padding: '20px', fontSize: '12px', color: 'var(--text-muted)' } },
          'Map tiles unavailable offline — enter Latitude and Longitude manually below.'
        )
      );
      return;
    }
    const center = hasValid() ? [Number(latVal), Number(lonVal)] : DEFAULT_CENTER;
    map = L.map(mapStageEl, { center, zoom: hasValid() ? 12 : 4, scrollWheelZoom: true });
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors',
    }).addTo(map);
    map.on('click', (ev) => {
      if (disabled) return;
      if (ev?.latlng && Number.isFinite(ev.latlng.lat) && Number.isFinite(ev.latlng.lng)) {
        handleCoordinatePick(ev.latlng.lat, ev.latlng.lng);
      }
    });
    syncLeafletMarker(false);
    setTimeout(() => map?.invalidateSize?.(), 150);
  });

  return {
    element: root,
    destroy: () => {
      if (searchDebounce) clearTimeout(searchDebounce);
      if (searchAbort) searchAbort.abort();
      if (reverseAbort) reverseAbort.abort();
      if (map) {
        map.remove();
        map = null;
      }
    },
  };
}
