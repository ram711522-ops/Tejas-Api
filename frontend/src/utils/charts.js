import { clearEl, el, svgEl } from './dom.js';

let gradSeq = 0;

function formatPowerTick(v) {
  if (!Number.isFinite(v)) return '';
  if (Math.abs(v) >= 1000) return `${(v / 1000).toFixed(1)} MW`;
  return `${Math.round(v)} kW`;
}

function niceDomain(minVal, maxVal, includeZero = true) {
  let lo = includeZero ? Math.min(0, minVal) : minVal;
  let hi = includeZero ? Math.max(0, maxVal) : maxVal;
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return [0, 100];
  if (lo === hi) {
    lo = includeZero ? 0 : lo - 10;
    hi = hi === 0 ? 100 : hi * 1.2;
  }
  const pad = (hi - lo) * 0.08;
  hi += pad;
  if (lo < 0) lo -= pad;
  return [lo, hi];
}

function buildSmoothPath(points) {
  if (points.length === 0) return '';
  if (points.length === 1) return `M ${points[0].x} ${points[0].y}`;
  let d = `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
  for (let i = 0; i < points.length - 1; i += 1) {
    const p0 = points[i];
    const p1 = points[i + 1];
    const cx = (p0.x + p1.x) / 2;
    d += ` C ${cx.toFixed(1)} ${p0.y.toFixed(1)}, ${cx.toFixed(1)} ${p1.y.toFixed(1)}, ${p1.x.toFixed(1)} ${p1.y.toFixed(1)}`;
  }
  return d;
}

function splitSegments(data, getX, getY) {
  const segs = [];
  let cur = [];
  for (let i = 0; i < data.length; i += 1) {
    const v = getY(data[i], i);
    if (v !== null && v !== undefined && Number.isFinite(Number(v))) {
      cur.push({ x: getX(i), y: Number(v), idx: i });
    } else if (cur.length > 0) {
      segs.push(cur);
      cur = [];
    }
  }
  if (cur.length > 0) segs.push(cur);
  return segs;
}

function attachHoverTooltip(wrap, svg, padL, plotW, padT, plotH, count, onPointHover) {
  const tooltip = el('div', { className: 'tejas-chart-tooltip' });
  const guide = svgEl('line', {
    x1: 0,
    x2: 0,
    y1: padT,
    y2: padT + plotH,
    stroke: 'var(--border-strong)',
    'stroke-dasharray': '3 3',
    visibility: 'hidden',
  });
  svg.appendChild(guide);

  const hitRect = svgEl('rect', {
    x: padL,
    y: padT,
    width: Math.max(1, plotW),
    height: Math.max(1, plotH),
    fill: 'transparent',
    style: 'cursor: crosshair;',
  });

  hitRect.addEventListener('mousemove', (e) => {
    if (count <= 0) return;
    const rect = svg.getBoundingClientRect();
    if (!rect.width) return;
    const vbX = ((e.clientX - rect.left) / rect.width) * 760;
    const rel = Math.max(0, Math.min(1, (vbX - padL) / Math.max(1, plotW)));
    const idx = count === 1 ? 0 : Math.round(rel * (count - 1));
    const px = count === 1 ? padL + plotW / 2 : padL + (idx / (count - 1)) * plotW;

    guide.setAttribute('x1', px.toFixed(1));
    guide.setAttribute('x2', px.toFixed(1));
    guide.setAttribute('visibility', 'visible');

    const content = onPointHover(idx);
    if (!content) {
      tooltip.style.display = 'none';
      return;
    }
    clearEl(tooltip);
    tooltip.appendChild(content);
    tooltip.style.display = 'block';
    const leftPct = Math.max(15, Math.min(85, (px / 760) * 100));
    tooltip.style.left = `${leftPct}%`;
    tooltip.style.top = '48px';
  });

  hitRect.addEventListener('mouseleave', () => {
    guide.setAttribute('visibility', 'hidden');
    tooltip.style.display = 'none';
  });

  svg.appendChild(hitRect);
  wrap.appendChild(tooltip);
}

/**
 * Renders responsive Area/Line/Bar composed telemetry chart.
 */
export function renderComposedChart(
  container,
  data,
  {
    height = 280,
    xKey = 'label',
    series = [],
    rightAxis = null,
    yTickFormatter = formatPowerTick,
    tooltipRows = null,
  } = {}
) {
  clearEl(container);
  const wrap = el('div', { className: 'tejas-chart-wrap', style: { minHeight: `${height}px` } });

  // Legend
  if (series.length > 0) {
    const legend = el(
      'div',
      { className: 'tejas-chart-legend' },
      ...series.map((s) =>
        el(
          'span',
          { className: 'tejas-legend-item' },
          el('span', {
            className: 'tejas-legend-swatch',
            style: {
              backgroundColor: s.color,
              borderTop: s.dashed ? `2px dashed ${s.color}` : 'none',
            },
          }),
          el('span', null, s.name)
        )
      )
    );
    wrap.appendChild(legend);
  }

  const vbW = 760;
  const vbH = height;
  const padL = 56;
  const padR = rightAxis ? 46 : 16;
  const padT = 12;
  const padB = 28;
  const plotW = vbW - padL - padR;
  const plotH = vbH - padT - padB;

  const svg = svgEl('svg', {
    class: 'tejas-chart-svg',
    viewBox: `0 0 ${vbW} ${vbH}`,
    preserveAspectRatio: 'none',
    style: `height:${vbH}px`,
  });

  const defs = svgEl('defs');
  svg.appendChild(defs);

  // Left & Right domains
  const leftVals = [];
  const rightVals = [];
  for (const row of data) {
    for (const s of series) {
      const val = Number(row[s.key]);
      if (row[s.key] !== null && row[s.key] !== undefined && Number.isFinite(val)) {
        if (s.yAxis === 'right') rightVals.push(val);
        else leftVals.push(val);
      }
    }
  }

  const [yMin, yMax] = niceDomain(
    leftVals.length ? Math.min(...leftVals) : 0,
    leftVals.length ? Math.max(...leftVals) : 100,
    true
  );
  const [ryMin, ryMax] = rightAxis
    ? niceDomain(
        rightVals.length ? Math.min(...rightVals) : 0,
        rightVals.length ? Math.max(...rightVals) : 50,
        false
      )
    : [0, 1];

  const xPos = (i) =>
    data.length <= 1 ? padL + plotW / 2 : padL + (i / (data.length - 1)) * plotW;
  const yPosLeft = (v) => padT + plotH - ((v - yMin) / (yMax - yMin || 1)) * plotH;
  const yPosRight = (v) => padT + plotH - ((v - ryMin) / (ryMax - ryMin || 1)) * plotH;

  // Grid & Left Y ticks
  const gridTicks = 4;
  for (let t = 0; t <= gridTicks; t += 1) {
    const frac = t / gridTicks;
    const y = padT + plotH - frac * plotH;
    const val = yMin + frac * (yMax - yMin);
    svg.appendChild(
      svgEl('line', {
        x1: padL,
        x2: padL + plotW,
        y1: y,
        y2: y,
        stroke: 'var(--border-subtle)',
        'stroke-dasharray': '3 3',
      })
    );
    const lbl = svgEl('text', {
      x: padL - 8,
      y: y + 3,
      'text-anchor': 'end',
      fill: 'var(--text-muted)',
      'font-size': '10',
      'font-family': 'var(--font-mono)',
    });
    lbl.textContent = yTickFormatter(val);
    svg.appendChild(lbl);

    if (rightAxis) {
      const rVal = ryMin + frac * (ryMax - ryMin);
      const rLbl = svgEl('text', {
        x: padL + plotW + 8,
        y: y + 3,
        'text-anchor': 'start',
        fill: rightAxis.color || 'var(--text-muted)',
        'font-size': '10',
        'font-family': 'var(--font-mono)',
      });
      rLbl.textContent = rightAxis.formatter ? rightAxis.formatter(rVal) : rVal.toFixed(0);
      svg.appendChild(rLbl);
    }
  }

  // X Axis ticks (max ~7 ticks)
  const step = Math.max(1, Math.ceil(data.length / 7));
  for (let i = 0; i < data.length; i += step) {
    const x = xPos(i);
    const lbl = svgEl('text', {
      x,
      y: padT + plotH + 18,
      'text-anchor': 'middle',
      fill: 'var(--text-muted)',
      'font-size': '10',
      'font-family': 'var(--font-mono)',
    });
    lbl.textContent = String(data[i][xKey] || '');
    svg.appendChild(lbl);
  }

  // Render series (areas/bars first, lines second)
  for (const s of series) {
    const yFn = s.yAxis === 'right' ? yPosRight : yPosLeft;
    if (s.type === 'bar') {
      const barW = Math.max(4, Math.min(22, (plotW / Math.max(1, data.length)) * 0.55));
      for (let i = 0; i < data.length; i += 1) {
        const raw = data[i][s.key];
        if (raw === null || raw === undefined || !Number.isFinite(Number(raw))) continue;
        const val = Number(raw);
        const yZero = yFn(0);
        const yVal = yFn(val);
        const top = Math.min(yZero, yVal);
        const h = Math.max(1, Math.abs(yZero - yVal));
        svg.appendChild(
          svgEl('rect', {
            x: xPos(i) - barW / 2,
            y: top,
            width: barW,
            height: h,
            rx: 2,
            fill: s.colorFn ? s.colorFn(val) : s.color,
            opacity: s.opacity ?? 0.85,
          })
        );
      }
      continue;
    }

    const segs = splitSegments(data, xPos, (r) => r[s.key]);
    for (const seg of segs) {
      const mapped = seg.map((p) => ({ x: p.x, y: yFn(p.y) }));
      const lineD = buildSmoothPath(mapped);

      if (s.type === 'area') {
        gradSeq += 1;
        const gid = `tejas-grad-${gradSeq}`;
        const lg = svgEl('linearGradient', { id: gid, x1: '0', y1: '0', x2: '0', y2: '1' });
        lg.appendChild(svgEl('stop', { offset: '5%', 'stop-color': s.color, 'stop-opacity': '0.35' }));
        lg.appendChild(svgEl('stop', { offset: '95%', 'stop-color': s.color, 'stop-opacity': '0.02' }));
        defs.appendChild(lg);

        if (mapped.length >= 2) {
          const areaD = `${lineD} L ${mapped[mapped.length - 1].x.toFixed(1)} ${(padT + plotH).toFixed(1)} L ${mapped[0].x.toFixed(1)} ${(padT + plotH).toFixed(1)} Z`;
          svg.appendChild(svgEl('path', { d: areaD, fill: `url(#${gid})` }));
        }
      }

      if (mapped.length >= 2) {
        svg.appendChild(
          svgEl('path', {
            d: lineD,
            fill: 'none',
            stroke: s.color,
            'stroke-width': s.strokeWidth || 2,
            ...(s.dashed ? { 'stroke-dasharray': '5 4' } : {}),
          })
        );
      }

      if (s.dots || mapped.length === 1) {
        for (const p of mapped) {
          svg.appendChild(
            svgEl('circle', {
              cx: p.x,
              cy: p.y,
              r: mapped.length === 1 ? 4 : 2.5,
              fill: s.color,
            })
          );
        }
      }
    }
  }

  if (yMin < 0 && yMax > 0) {
    svg.appendChild(
      svgEl('line', {
        x1: padL,
        x2: padL + plotW,
        y1: yPosLeft(0),
        y2: yPosLeft(0),
        stroke: 'var(--border-strong)',
        'stroke-width': '1',
      })
    );
  }

  wrap.appendChild(svg);

  attachHoverTooltip(wrap, svg, padL, plotW, padT, plotH, data.length, (idx) => {
    const row = data[idx];
    if (!row) return null;
    const rows = tooltipRows
      ? tooltipRows(row)
      : series
          .filter((s) => row[s.key] !== null && row[s.key] !== undefined)
          .map((s) => ({
            label: s.name,
            color: s.colorFn ? s.colorFn(Number(row[s.key])) : s.color,
            value: `${Number(row[s.key]).toLocaleString()} ${s.unit || 'kW'}`,
          }));
    return el(
      'div',
      null,
      el('div', { className: 'tejas-chart-tooltip-title' }, row[xKey] || row.timestamp || ''),
      ...rows.map((r) =>
        el(
          'div',
          { className: 'tejas-chart-tooltip-row' },
          el('span', { style: { color: r.color } }, r.label),
          el('strong', { className: 'mono' }, r.value)
        )
      )
    );
  });

  container.appendChild(wrap);
}

/**
 * Renders a grouped/stacked vertical bar chart over categorical items.
 */
export function renderBarChart(
  container,
  data,
  {
    height = 280,
    xKey = 'plant_id',
    bars = [],
    stacked = false,
    yTickFormatter = (v) => String(Math.round(v)),
    zeroLine = false,
    unit = 'kW',
  } = {}
) {
  clearEl(container);
  const wrap = el('div', { className: 'tejas-chart-wrap', style: { minHeight: `${height}px` } });

  if (bars.length > 0) {
    wrap.appendChild(
      el(
        'div',
        { className: 'tejas-chart-legend' },
        ...bars.map((b) =>
          el(
            'span',
            { className: 'tejas-legend-item' },
            el('span', { className: 'tejas-legend-swatch', style: { backgroundColor: b.color, height: '8px' } }),
            el('span', null, b.name)
          )
        )
      )
    );
  }

  const vbW = 760;
  const vbH = height;
  const padL = 56;
  const padR = 16;
  const padT = 12;
  const padB = 30;
  const plotW = vbW - padL - padR;
  const plotH = vbH - padT - padB;

  const svg = svgEl('svg', {
    class: 'tejas-chart-svg',
    viewBox: `0 0 ${vbW} ${vbH}`,
    preserveAspectRatio: 'none',
    style: `height:${vbH}px`,
  });

  let minV = 0;
  let maxV = 10;
  if (data.length > 0) {
    if (stacked) {
      maxV = Math.max(
        1,
        ...data.map((r) => bars.reduce((s, b) => s + (Number(r[b.key]) || 0), 0))
      );
    } else {
      const vals = data.flatMap((r) => bars.map((b) => Number(r[b.key]) || 0));
      minV = Math.min(0, ...vals);
      maxV = Math.max(1, ...vals);
    }
  }
  const [yMin, yMax] = niceDomain(minV, maxV, true);
  const yPos = (v) => padT + plotH - ((v - yMin) / (yMax - yMin || 1)) * plotH;

  for (let t = 0; t <= 4; t += 1) {
    const frac = t / 4;
    const y = padT + plotH - frac * plotH;
    const val = yMin + frac * (yMax - yMin);
    svg.appendChild(
      svgEl('line', {
        x1: padL,
        x2: padL + plotW,
        y1: y,
        y2: y,
        stroke: 'var(--border-subtle)',
        'stroke-dasharray': '3 3',
      })
    );
    const lbl = svgEl('text', {
      x: padL - 8,
      y: y + 3,
      'text-anchor': 'end',
      fill: 'var(--text-muted)',
      'font-size': '10',
      'font-family': 'var(--font-mono)',
    });
    lbl.textContent = yTickFormatter(val);
    svg.appendChild(lbl);
  }

  if (zeroLine || yMin < 0) {
    svg.appendChild(
      svgEl('line', {
        x1: padL,
        x2: padL + plotW,
        y1: yPos(0),
        y2: yPos(0),
        stroke: 'var(--border-strong)',
        'stroke-width': '1',
      })
    );
  }

  const slotW = plotW / Math.max(1, data.length);
  data.forEach((row, idx) => {
    const cx = padL + idx * slotW + slotW / 2;
    const xLbl = svgEl('text', {
      x: cx,
      y: padT + plotH + 18,
      'text-anchor': 'middle',
      fill: 'var(--text-muted)',
      'font-size': '10',
      'font-family': 'var(--font-mono)',
    });
    xLbl.textContent = String(row[xKey] || '').slice(0, 14);
    svg.appendChild(xLbl);

    if (stacked) {
      const bw = Math.min(36, slotW * 0.55);
      let running = 0;
      for (const b of bars) {
        const val = Number(row[b.key]) || 0;
        if (val <= 0) continue;
        const yTop = yPos(running + val);
        const yBot = yPos(running);
        running += val;
        svg.appendChild(
          svgEl('rect', {
            x: cx - bw / 2,
            y: yTop,
            width: bw,
            height: Math.max(1, yBot - yTop),
            fill: b.color,
            rx: 1,
          })
        );
      }
    } else {
      const groupW = Math.min(72, slotW * 0.72);
      const bw = Math.max(6, groupW / Math.max(1, bars.length) - 3);
      const totalGroupW = bars.length * bw + Math.max(0, bars.length - 1) * 3;
      const startX = cx - totalGroupW / 2;
      bars.forEach((b, bIdx) => {
        const val = Number(row[b.key]) || 0;
        const yZ = yPos(0);
        const yV = yPos(val);
        svg.appendChild(
          svgEl('rect', {
            x: startX + bIdx * (bw + 3),
            y: Math.min(yZ, yV),
            width: bw,
            height: Math.max(1, Math.abs(yZ - yV)),
            fill: b.colorFn ? b.colorFn(val) : b.color,
            rx: 2,
          })
        );
      });
    }
  });

  wrap.appendChild(svg);

  attachHoverTooltip(wrap, svg, padL, plotW, padT, plotH, data.length, (idx) => {
    const row = data[idx];
    if (!row) return null;
    return el(
      'div',
      null,
      el('div', { className: 'tejas-chart-tooltip-title' }, row[xKey] || ''),
      ...bars.map((b) =>
        el(
          'div',
          { className: 'tejas-chart-tooltip-row' },
          el('span', { style: { color: b.colorFn ? b.colorFn(Number(row[b.key])) : b.color } }, b.name),
          el('strong', { className: 'mono' }, `${Number(row[b.key] ?? 0).toLocaleString()}${unit ? ` ${unit}` : ''}`)
        )
      )
    );
  });

  container.appendChild(wrap);
}

/**
 * Renders an XY Scatter Chart (e.g., Solar Irradiation vs Actual Generation).
 */
export function renderScatterChart(
  container,
  data,
  { height = 280, xKey = 'irradiation', yKey = 'actual_power_kw', dotColor = '#f59e0b' } = {}
) {
  clearEl(container);
  const wrap = el('div', { className: 'tejas-chart-wrap', style: { minHeight: `${height}px` } });

  const vbW = 760;
  const vbH = height;
  const padL = 56;
  const padR = 20;
  const padT = 14;
  const padB = 30;
  const plotW = vbW - padL - padR;
  const plotH = vbH - padT - padB;

  const svg = svgEl('svg', {
    class: 'tejas-chart-svg',
    viewBox: `0 0 ${vbW} ${vbH}`,
    preserveAspectRatio: 'none',
    style: `height:${vbH}px`,
  });

  const xVals = data.map((d) => Number(d[xKey])).filter(Number.isFinite);
  const yVals = data.map((d) => Number(d[yKey])).filter(Number.isFinite);
  const [xMin, xMax] = niceDomain(xVals.length ? Math.min(...xVals) : 0, xVals.length ? Math.max(...xVals) : 1, true);
  const [yMin, yMax] = niceDomain(yVals.length ? Math.min(...yVals) : 0, yVals.length ? Math.max(...yVals) : 100, true);

  const xPos = (v) => padL + ((v - xMin) / (xMax - xMin || 1)) * plotW;
  const yPos = (v) => padT + plotH - ((v - yMin) / (yMax - yMin || 1)) * plotH;

  for (let t = 0; t <= 4; t += 1) {
    const frac = t / 4;
    const y = padT + plotH - frac * plotH;
    const yVal = yMin + frac * (yMax - yMin);
    svg.appendChild(
      svgEl('line', {
        x1: padL,
        x2: padL + plotW,
        y1: y,
        y2: y,
        stroke: 'var(--border-subtle)',
        'stroke-dasharray': '3 3',
      })
    );
    const yLbl = svgEl('text', {
      x: padL - 8,
      y: y + 3,
      'text-anchor': 'end',
      fill: 'var(--text-muted)',
      'font-size': '10',
      'font-family': 'var(--font-mono)',
    });
    yLbl.textContent = formatPowerTick(yVal);
    svg.appendChild(yLbl);

    const x = padL + frac * plotW;
    const xVal = xMin + frac * (xMax - xMin);
    const xLbl = svgEl('text', {
      x,
      y: padT + plotH + 18,
      'text-anchor': 'middle',
      fill: 'var(--text-muted)',
      'font-size': '10',
      'font-family': 'var(--font-mono)',
    });
    xLbl.textContent = `${xVal.toFixed(2)} kW/m²`;
    svg.appendChild(xLbl);
  }

  const tooltip = el('div', { className: 'tejas-chart-tooltip' });
  for (const pt of data) {
    const xv = Number(pt[xKey]);
    const yv = Number(pt[yKey]);
    if (!Number.isFinite(xv) || !Number.isFinite(yv)) continue;
    const cx = xPos(xv);
    const cy = yPos(yv);
    const circle = svgEl('circle', {
      cx,
      cy,
      r: 4,
      fill: dotColor,
      'fill-opacity': '0.82',
      stroke: 'var(--bg-surface)',
      'stroke-width': '1',
      style: 'cursor:pointer;',
    });
    circle.addEventListener('mouseenter', () => {
      clearEl(tooltip);
      tooltip.appendChild(
        el(
          'div',
          null,
          el('div', { className: 'tejas-chart-tooltip-title' }, pt.plant_id || 'Reading'),
          el(
            'div',
            { className: 'tejas-chart-tooltip-row' },
            el('span', null, 'Irradiation'),
            el('strong', { className: 'mono' }, `${xv.toFixed(3)} kW/m²`)
          ),
          el(
            'div',
            { className: 'tejas-chart-tooltip-row' },
            el('span', { style: { color: dotColor } }, 'Actual Power'),
            el('strong', { className: 'mono' }, `${yv.toLocaleString()} kW`)
          )
        )
      );
      tooltip.style.display = 'block';
      tooltip.style.left = `${Math.max(15, Math.min(85, (cx / vbW) * 100))}%`;
      tooltip.style.top = `${Math.max(55, (cy / vbH) * 100)}%`;
    });
    circle.addEventListener('mouseleave', () => {
      tooltip.style.display = 'none';
    });
    svg.appendChild(circle);
  }

  wrap.appendChild(svg);
  wrap.appendChild(tooltip);
  container.appendChild(wrap);
}
