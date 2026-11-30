/**
 * Layout preview for pages that are not wired to the database yet.
 *
 * Everything rendered here is placeholder content. No fetch, no API, no query.
 * A banner states this on the page so the numbers are never mistaken for real
 * figures when the page is presented.
 *
 * Driven by a config object, so Cohort and Batch Distribution share one
 * implementation and only differ in labels.
 */

/** Deterministic pseudo-random, so the same page always shows the same shape. */
function seededRandom(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** Weekly series ending on the given date, with a plausible wave shape. */
function previewSeries(weeks, seed, scale) {
  const rand = seededRandom(seed);
  const points = [];
  const end = new Date(Date.UTC(2025, 2, 23)); // same horizon as the live data

  for (let i = weeks - 1; i >= 0; i--) {
    const d = new Date(end.getTime() - i * 7 * 86400000);
    const season = 0.65 + 0.35 * Math.sin((weeks - i) / 7);
    const noise = 0.75 + rand() * 0.5;
    const value = Math.round(scale * season * noise);
    points.push({
      date: d.toISOString().slice(0, 10),
      value,
      secondary: Math.round(value * (0.45 + rand() * 0.2)),
    });
  }
  return points;
}

const nfmt = new Intl.NumberFormat();
const escapeText = (s) => String(s ?? '').replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function compact(value, isCompact) {
  const v = Math.round(Number(value) || 0);
  if (!isCompact) return nfmt.format(v);
  if (v >= 1000000) return `${(v / 1000000).toFixed(1)}m`;
  if (v >= 1000) return `${(v / 1000).toFixed(v % 1000 === 0 ? 0 : 1)}k`;
  return String(v);
}

/**
 * Renders a full preview page.
 *
 * @param {object} config
 *   title, intro, sourceTables, kpis[], chart{label,seed,scale},
 *   tables[{title, columns[], rows[][]}]
 */
function renderPreview(config) {
  document.getElementById('previewTitle').textContent = config.title;
  document.getElementById('previewIntro').innerHTML = config.intro;

  document.getElementById('previewNotice').innerHTML = `
    <strong>Layout preview.</strong> Every figure on this page is placeholder content.
    This page is not connected to the database yet, so nothing here reflects real data.
    ${config.sourceTables ? `<div class="small mt-1">Intended source:
      ${config.sourceTables.map((t) => `<span class="mono">${escapeText(t)}</span>`).join(', ')}.</div>` : ''}`;

  // KPI cards
  document.getElementById('previewKpis').innerHTML = config.kpis.map((k) => `
    <div class="col-6 col-md-4 col-xl-2">
      <div class="stat">
        <div class="label">${escapeText(k.label)}</div>
        <div class="value">${escapeText(k.value)}</div>
        <div class="text-muted" style="font-size:.72rem">${escapeText(k.note || '')}&nbsp;</div>
      </div>
    </div>`).join('');

  // Chart, reusing the same component as the volunteer page
  const points = previewSeries(52, config.chart.seed, config.chart.scale);
  const chart = createAreaChart(document.getElementById('previewChart'));
  chart.update({
    points,
    valueKey: 'value',
    granularity: 'week',
    format: compact,
    label: config.chart.label,
  });

  const total = points.reduce((sum, p) => sum + p.value, 0);
  const peak = Math.max(...points.map((p) => p.value));
  document.getElementById('previewChartTitle').textContent = `${config.chart.label} over time`;
  document.getElementById('previewChartSummary').innerHTML =
    `<strong>${compact(total)}</strong> across ${points.length} weeks, peak ${compact(peak)}`
    + ` <span class="text-muted">(placeholder)</span>`;

  // Range strip, inert but shown so the layout matches the live pages
  const ranges = [['4 weeks', 0.08], ['3 months', 0.25], ['6 months', 0.5],
                  ['12 months', 1], ['2 years', 1.8], ['All time', 2.4]];
  document.getElementById('previewRanges').innerHTML = ranges.map(([label, factor], i) => `
    <button class="range-btn${label === '12 months' ? ' active' : ''}" type="button" disabled>
      <span class="rb-label">${escapeText(label)}</span>
      <span class="rb-value">${compact(Math.round(total * factor), true)}</span>
    </button>`).join('');

  // Breakdown tables
  document.getElementById('previewTables').innerHTML = config.tables.map((t) => `
    <div class="col-lg-6">
      <div class="panel h-100">
        <div class="toolbar"><strong>${escapeText(t.title)}</strong>
          <span class="text-muted small ms-1">placeholder</span></div>
        <div class="table-responsive">
          <table class="table data align-middle mb-0">
            <thead><tr>${t.columns.map((c, i) =>
              `<th${i ? ' class="num"' : ''}>${escapeText(c)}</th>`).join('')}</tr></thead>
            <tbody>${t.rows.map((row) => `<tr>${row.map((cell, i) =>
              `<td${i ? ' class="num"' : ''}>${escapeText(cell)}</td>`).join('')}</tr>`).join('')}</tbody>
          </table>
        </div>
      </div>
    </div>`).join('');

  document.getElementById('previewBody').classList.remove('d-none');
}
