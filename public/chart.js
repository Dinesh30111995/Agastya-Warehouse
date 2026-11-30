/**
 * Area chart, drawn as inline SVG. No charting library.
 *
 * Usage:
 *   const chart = createAreaChart(document.getElementById('box'));
 *   chart.update({ points, valueKey: 'students', format: n => n.toLocaleString(),
 *                  label: 'Students reached' });
 *
 * Supports pointer hover and keyboard arrows, because a chart that can only be
 * read with a mouse is unreadable to anyone using a keyboard or screen reader.
 */
function createAreaChart(container, options = {}) {
  const NS = 'http://www.w3.org/2000/svg';
  const pad = { top: 18, right: 44, bottom: 26, left: 8 };
  const height = options.height || 210;
  const uid = `c${Math.random().toString(36).slice(2, 8)}`;

  let state = { points: [], valueKey: 'value', format: (n) => n, label: '' };
  let active = -1;

  container.classList.add('chart-box');
  container.innerHTML = `
    <div class="chart-surface">
      <svg class="chart-svg" role="img" tabindex="0" aria-label=""></svg>
      <div class="chart-tip" hidden></div>
    </div>`;

  const svg = container.querySelector('.chart-svg');
  const tip = container.querySelector('.chart-tip');

  const el = (name, attrs = {}) => {
    const node = document.createElementNS(NS, name);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    return node;
  };

  /** Rounded "nice" ceiling for the y axis, so ticks land on readable numbers. */
  function niceMax(max) {
    if (max <= 0) return 1;
    const pow = 10 ** Math.floor(Math.log10(max));
    for (const step of [1, 1.25, 1.5, 2, 2.5, 3, 4, 5, 7.5, 10]) {
      if (max <= pow * step) return pow * step;
    }
    return pow * 10;
  }

  /**
   * Monotone cubic interpolation.
   *
   * A plain Catmull-Rom or cardinal spline overshoots when neighbouring values
   * differ sharply, which would draw the line below zero after a spike. This
   * variant keeps the curve within the data range.
   */
  function smoothPath(pts) {
    if (pts.length === 0) return '';
    if (pts.length === 1) return `M${pts[0].x},${pts[0].y}`;
    if (pts.length === 2) return `M${pts[0].x},${pts[0].y}L${pts[1].x},${pts[1].y}`;

    const n = pts.length;
    const dx = [], dy = [], slope = [];
    for (let i = 0; i < n - 1; i++) {
      dx[i] = pts[i + 1].x - pts[i].x;
      dy[i] = pts[i + 1].y - pts[i].y;
      slope[i] = dy[i] / (dx[i] || 1);
    }

    const m = [slope[0]];
    for (let i = 1; i < n - 1; i++) {
      if (slope[i - 1] * slope[i] <= 0) {
        m[i] = 0; // local extremum: flatten to avoid overshoot
      } else {
        const w1 = 2 * dx[i] + dx[i - 1];
        const w2 = dx[i] + 2 * dx[i - 1];
        m[i] = (w1 + w2) / (w1 / slope[i - 1] + w2 / slope[i]);
      }
    }
    m[n - 1] = slope[n - 2];

    let d = `M${pts[0].x},${pts[0].y}`;
    for (let i = 0; i < n - 1; i++) {
      const c1x = pts[i].x + dx[i] / 3;
      const c1y = pts[i].y + (m[i] * dx[i]) / 3;
      const c2x = pts[i + 1].x - dx[i] / 3;
      const c2y = pts[i + 1].y - (m[i + 1] * dx[i]) / 3;
      d += `C${c1x},${c1y} ${c2x},${c2y} ${pts[i + 1].x},${pts[i + 1].y}`;
    }
    return d;
  }

  const monthShort = (iso) => {
    const [y, m, d] = String(iso).split('-').map(Number);
    if (!y) return String(iso);
    const name = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
                  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][m - 1];
    return state.granularity === 'month' ? `${name} ${String(y).slice(2)}` : `${d} ${name}`;
  };

  let layout = { xs: [], ys: [], width: 0 };

  function draw() {
    const width = container.clientWidth || 800;
    const { points, valueKey } = state;
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    svg.setAttribute('width', '100%');
    svg.setAttribute('height', height);
    svg.innerHTML = '';

    if (!points.length) {
      svg.appendChild(el('text', {
        x: width / 2, y: height / 2, 'text-anchor': 'middle', class: 'chart-empty',
      })).textContent = 'No activity in this period';
      layout = { xs: [], ys: [], width };
      svg.setAttribute('aria-label', ariaSummary());
      return;
    }

    const plotW = width - pad.left - pad.right;
    const plotH = height - pad.top - pad.bottom;
    const values = points.map((p) => Number(p[valueKey] || 0));
    const max = niceMax(Math.max(...values));

    const xAt = (i) => pad.left + (points.length === 1
      ? plotW / 2
      : (i / (points.length - 1)) * plotW);
    const yAt = (v) => pad.top + plotH - (v / max) * plotH;

    layout = { xs: points.map((_, i) => xAt(i)), ys: values.map(yAt), width };

    // Gradient for the area fill.
    const defs = el('defs');
    const grad = el('linearGradient', { id: `${uid}-fill`, x1: '0', y1: '0', x2: '0', y2: '1' });
    grad.appendChild(el('stop', { offset: '0%',   'stop-color': '#2563eb', 'stop-opacity': '.22' }));
    grad.appendChild(el('stop', { offset: '100%', 'stop-color': '#2563eb', 'stop-opacity': '0' }));
    defs.appendChild(grad);
    svg.appendChild(defs);

    // Horizontal gridlines with labels on the right, as in the reference.
    const ticks = 4;
    for (let t = 0; t <= ticks; t++) {
      const v = (max / ticks) * t;
      const y = yAt(v);
      svg.appendChild(el('line', {
        x1: pad.left, y1: y, x2: width - pad.right, y2: y,
        class: t === 0 ? 'chart-axis' : 'chart-grid',
      }));
      const label = el('text', {
        x: width - pad.right + 8, y: y + 3.5, class: 'chart-tick',
      });
      label.textContent = state.format(v, true);
      svg.appendChild(label);
    }

    const coords = points.map((_, i) => ({ x: layout.xs[i], y: layout.ys[i] }));
    const line = smoothPath(coords);

    svg.appendChild(el('path', {
      d: `${line}L${layout.xs[points.length - 1]},${yAt(0)}L${layout.xs[0]},${yAt(0)}Z`,
      fill: `url(#${uid}-fill)`,
    }));
    svg.appendChild(el('path', { d: line, class: 'chart-line' }));

    // X labels, thinned so they never collide.
    const every = Math.max(1, Math.ceil(points.length / Math.floor(plotW / 62)));
    points.forEach((p, i) => {
      if (i % every !== 0 && i !== points.length - 1) return;
      const label = el('text', {
        x: layout.xs[i], y: height - 8, 'text-anchor': 'middle', class: 'chart-xtick',
      });
      label.textContent = monthShort(p.date);
      svg.appendChild(label);
    });

    // Peak marker, labelled like the reference chart.
    const peak = values.indexOf(Math.max(...values));
    if (peak >= 0 && values[peak] > 0) {
      const t = el('text', {
        x: layout.xs[peak], y: layout.ys[peak] - 9,
        'text-anchor': 'middle', class: 'chart-peak',
      });
      t.textContent = state.format(values[peak]);
      svg.appendChild(t);
    }

    // Hover guide and dot, revealed on interaction.
    svg.appendChild(el('line', { class: 'chart-guide', id: `${uid}-guide`, y1: pad.top, y2: pad.top + plotH, opacity: '0' }));
    svg.appendChild(el('circle', { class: 'chart-dot', id: `${uid}-dot`, r: 4.5, opacity: '0' }));

    svg.setAttribute('aria-label', ariaSummary());
    if (active >= 0) highlight(active);
  }

  function ariaSummary() {
    const { points, valueKey, label } = state;
    if (!points.length) return `${label}: no data`;
    const values = points.map((p) => Number(p[valueKey] || 0));
    const total = values.reduce((a, b) => a + b, 0);
    const peak = Math.max(...values);
    return `${label}. ${points.length} points from ${points[0].date} to `
      + `${points[points.length - 1].date}. Total ${state.format(total)}, peak ${state.format(peak)}. `
      + 'Use left and right arrow keys to read individual values.';
  }

  function highlight(index) {
    const { points, valueKey } = state;
    if (index < 0 || index >= points.length) return;
    active = index;

    const guide = svg.querySelector(`#${uid}-guide`);
    const dot = svg.querySelector(`#${uid}-dot`);
    if (!guide || !dot) return;

    guide.setAttribute('x1', layout.xs[index]);
    guide.setAttribute('x2', layout.xs[index]);
    guide.setAttribute('opacity', '1');
    dot.setAttribute('cx', layout.xs[index]);
    dot.setAttribute('cy', layout.ys[index]);
    dot.setAttribute('opacity', '1');

    const p = points[index];
    tip.innerHTML = `<strong>${state.format(Number(p[valueKey] || 0))}</strong>`
      + `<span>${state.label}</span>`
      + `<span class="chart-tip-date">${state.granularity === 'month'
          ? monthShort(p.date) : `week ending ${p.date}`}</span>`;
    tip.hidden = false;

    // Keep the tooltip inside the chart box.
    const half = tip.offsetWidth / 2;
    const x = Math.min(Math.max(layout.xs[index], half + 4), layout.width - half - 4);
    tip.style.left = `${x}px`;
    tip.style.top = `${Math.max(layout.ys[index] - 56, 2)}px`;
  }

  function clearHighlight() {
    active = -1;
    tip.hidden = true;
    const guide = svg.querySelector(`#${uid}-guide`);
    const dot = svg.querySelector(`#${uid}-dot`);
    if (guide) guide.setAttribute('opacity', '0');
    if (dot) dot.setAttribute('opacity', '0');
  }

  /** Nearest point to a pointer position. */
  function indexFromEvent(event) {
    if (!layout.xs.length) return -1;
    const rect = svg.getBoundingClientRect();
    const x = ((event.clientX - rect.left) / rect.width) * layout.width;
    let best = 0;
    let bestDistance = Infinity;
    layout.xs.forEach((cx, i) => {
      const d = Math.abs(cx - x);
      if (d < bestDistance) { bestDistance = d; best = i; }
    });
    return best;
  }

  svg.addEventListener('pointermove', (e) => highlight(indexFromEvent(e)));
  svg.addEventListener('pointerleave', clearHighlight);
  svg.addEventListener('blur', clearHighlight);
  svg.addEventListener('focus', () => highlight(active >= 0 ? active : state.points.length - 1));

  svg.addEventListener('keydown', (e) => {
    const last = state.points.length - 1;
    const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (step) {
      e.preventDefault();
      highlight(Math.min(Math.max((active < 0 ? last : active) + step, 0), last));
    } else if (e.key === 'Home') { e.preventDefault(); highlight(0); }
    else if (e.key === 'End') { e.preventDefault(); highlight(last); }
    else if (e.key === 'Escape') clearHighlight();
  });

  let resizeTimer;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(draw, 120);
  });

  return {
    update(next) {
      state = { ...state, ...next };
      active = -1;
      tip.hidden = true;
      draw();
    },
    redraw: draw,
  };
}
