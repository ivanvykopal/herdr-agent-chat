// Line charts for Markdown tables: a table whose first column is an increasing
// number and whose other columns are all numbers becomes one line per column.
// The host draws no vector shapes, so the chart is an SVG file loaded by
// `image(...)` (see `ChartCache` in main.js).

const NUM = /^[*_`\s]*(-?\d+(?:[.,]\d+)?)\s*%?[*_`\s]*$/;

/** Whole-cell number, or NaN. */
function cellNumber(s) {
  const m = NUM.exec(s ?? "");
  return m ? Number(m[1].replace(",", ".")) : NaN;
}

const stripMd = (s) => String(s ?? "").replace(/[*_`]/g, "").trim();

/**
 * Reads a table block as chart data, or null when it is not one.
 * @param {{header?: string[], rows?: string[][]}} block
 * @returns {{xs: number[], xLabel: string, series: {name: string, values: number[]}[]} | null}
 */
export function tableChart(block) {
  const header = block.header || [];
  const rows = block.rows || [];
  if (header.length < 3 || rows.length < 3) return null;
  const xs = rows.map((r) => cellNumber(r[0]));
  if (xs.some((x) => !Number.isFinite(x))) return null;
  for (let i = 1; i < xs.length; i++) if (xs[i] <= xs[i - 1]) return null;
  const series = [];
  for (let c = 1; c < header.length; c++) {
    const values = rows.map((r) => cellNumber(r[c]));
    if (values.some((v) => !Number.isFinite(v))) return null;
    series.push({ name: stripMd(header[c]), values });
  }
  if (series.length < 2) return null;
  return { xs, xLabel: stripMd(header[0]), series };
}

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const fmt = (v, step) => {
  const d = step >= 1 ? 0 : Math.min(4, Math.max(1, Math.ceil(-Math.log10(step))));
  return v.toFixed(d);
};

export const CHART_W = 720;
export const CHART_H = 260;

/**
 * SVG text of the chart. Colors are baked in, so the theme belongs in the key.
 * @param {NonNullable<ReturnType<typeof tableChart>>} chart
 * @param {{foreground: string, dim: string, border: string, palette: string[]}} c
 */
export function chartSvg(chart, c) {
  const W = CHART_W;
  const H = CHART_H;
  const L = 46;
  const R = 170;
  const T = 14;
  const B = 32;
  const pw = W - L - R;
  const ph = H - T - B;
  const all = chart.series.flatMap((s) => s.values);
  let lo = Math.min(...all);
  let hi = Math.max(...all);
  if (hi === lo) {
    hi += 1;
    lo -= 1;
  }
  const pad = (hi - lo) * 0.06;
  lo -= pad;
  hi += pad;
  const ticks = 5;
  const step = (hi - lo) / (ticks - 1);
  const x0 = chart.xs[0];
  const x1 = chart.xs[chart.xs.length - 1];
  const px = (x) => L + ((x - x0) / (x1 - x0)) * pw;
  const py = (v) => T + (1 - (v - lo) / (hi - lo)) * ph;

  const out = [];
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="sans-serif" font-size="12">`);
  for (let i = 0; i < ticks; i++) {
    const v = lo + step * i;
    const y = py(v).toFixed(1);
    out.push(`<line x1="${L}" y1="${y}" x2="${L + pw}" y2="${y}" stroke="${c.border}" stroke-opacity="0.45" stroke-width="1"/>`);
    out.push(`<text x="${L - 8}" y="${(Number(y) + 4).toFixed(1)}" text-anchor="end" fill="${c.dim}">${esc(fmt(v, step))}</text>`);
  }
  let lastLabelX = -Infinity;
  for (const x of chart.xs) {
    const xx = px(x);
    if (xx - lastLabelX < 26) continue;
    lastLabelX = xx;
    out.push(`<text x="${xx.toFixed(1)}" y="${H - 10}" text-anchor="middle" fill="${c.dim}">${esc(x)}</text>`);
  }
  const ends = [];
  chart.series.forEach((s, i) => {
    const color = c.palette[i % c.palette.length];
    const pts = s.values.map((v, k) => `${px(chart.xs[k]).toFixed(1)},${py(v).toFixed(1)}`);
    out.push(`<polyline points="${pts.join(" ")}" fill="none" stroke="${color}" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>`);
    s.values.forEach((v, k) => out.push(`<circle cx="${px(chart.xs[k]).toFixed(1)}" cy="${py(v).toFixed(1)}" r="3" fill="${color}"/>`));
    ends.push({ name: s.name, value: s.values[s.values.length - 1], color, y: py(s.values[s.values.length - 1]) });
  });
  // End labels, top to bottom by final value, pushed apart so none overlap.
  ends.sort((a, b) => a.y - b.y);
  for (let i = 1; i < ends.length; i++) if (ends[i].y - ends[i - 1].y < 15) ends[i].y = ends[i - 1].y + 15;
  for (const e of ends) {
    const x = (L + pw + 10).toFixed(1);
    const y = (e.y + 4).toFixed(1);
    out.push(`<text x="${x}" y="${y}" fill="${e.color}" font-weight="bold">${esc(e.name)}</text>`);
    out.push(`<text x="${(L + pw + W - L - pw - 6).toFixed(1)}" y="${y}" text-anchor="end" fill="${c.dim}">${esc(fmt(e.value, step / 4))}</text>`);
  }
  out.push("</svg>");
  return out.join("");
}
