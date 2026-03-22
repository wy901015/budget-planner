import {
  buildModelFromRows,
  clampMonthRange,
  computeDelta,
  defaultDisplayRange,
  filterMonthsInRange,
  getMetricValueUnified,
  prevCalendarMonth,
  stripBom,
  yoyCalendarMonth,
} from "./metrics.mjs";

function parseSuishoujiCsv(text) {
  const lines = text.split(/\r?\n/);
  if (lines.length < 3) return { rows: [], header: [] };
  const body = lines.slice(1).join("\n");
  const parsed = Papa.parse(body, {
    header: true,
    skipEmptyLines: true,
    transformHeader: (h) => stripBom(h.trim()),
  });
  return { rows: parsed.data, errors: parsed.errors };
}

function buildModelFromText(text) {
  const { rows } = parseSuishoujiCsv(text);
  return buildModelFromRows(rows);
}

function formatMoney(n, currency) {
  const abs = Math.abs(n);
  const s =
    abs >= 1e8
      ? abs.toLocaleString("zh-CN", { maximumFractionDigits: 0 })
      : abs.toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const sign = n < 0 ? "-" : "";
  return `${sign}${s} ${currency}`;
}

const DISPLAY_CURRENCIES = ["CNY", "HKD", "USD", "EUR", "GBP", "JPY"];

let chartInstance = null;

/** Seaborn deep 调色板近似 + 玻璃下可读 */
const SEABORN_LINE = "rgb(76, 114, 176)";
const SEABORN_FILL_TOP = "rgba(76, 114, 176, 0.42)";
const SEABORN_FILL_BOT = "rgba(76, 114, 176, 0.02)";

async function fetchRates(display) {
  const remote = async () => {
    const r2 = await fetch(`https://api.frankfurter.app/latest?from=${encodeURIComponent(display)}`);
    if (!r2.ok) throw new Error(`HTTP ${r2.status}`);
    const j2 = await r2.json();
    return {
      ok: true,
      base: j2.base,
      date: j2.date,
      rates: j2.rates || {},
      provider: "frankfurter.app",
    };
  };

  if (window.location.protocol === "file:") {
    return remote();
  }

  try {
    const res = await fetch(`/api/fx?base=${encodeURIComponent(display)}`);
    const j = await res.json();
    if (j.ok && j.rates) return j;
    return remote();
  } catch {
    return remote();
  }
}

function renderRatesPanel(ratesPayload, modelCurrencies, display) {
  const el = document.getElementById("ratesPanel");
  if (!ratesPayload || !ratesPayload.rates) {
    el.innerHTML = `<span class="rates-muted">暂无汇率</span>`;
    return;
  }
  const rates = ratesPayload.rates;
  const date = ratesPayload.date || "—";
  const want = new Set((modelCurrencies || []).filter((c) => c && c !== "—" && c !== display));
  want.add("USD");
  want.add("HKD");
  want.add("CNY");
  const chips = [...want]
    .filter((c) => c !== display && rates[c] != null)
    .slice(0, 12)
    .map((c) => {
      const v = rates[c];
      return `<span class="rate-chip" title="1 ${display} = ${v} ${c}"><span class="cc">${c}</span><span class="eq">1 ${display} =</span><span class="nv">${Number(v).toLocaleString("zh-CN", { maximumFractionDigits: 4 })}</span></span>`;
    })
    .join("");
  el.innerHTML = `
    <div class="rates-head">
      <span class="glyph-mini fx" aria-hidden="true"></span>
      <strong>汇率</strong>
      <span class="rates-date">${ratesPayload.provider || "Frankfurter"} · ${date}</span>
    </div>
    <div class="rates-chips">${chips || `<span class="rates-muted">未返回交叉币种</span>`}</div>
    <p class="rates-hint">各原币金额 ÷ 表中系数 → ${display}。收支与资产类指标均已合并为该展示币种。</p>
  `;
}

function getMetricValue(model, metric, display, rates, month) {
  return getMetricValueUnified(model, metric, display, rates, month);
}

function renderChart(model, state) {
  const { metric, compare, display, rates, rangeStart, rangeEnd } = state;
  const { sortedMonths } = model;
  const metricKey =
    metric === "income"
      ? "收入"
      : metric === "expense"
        ? "支出"
        : metric === "surplus"
          ? "收支结余"
          : metric === "totalAssets"
            ? "总资产"
            : "净资产";

  const { start: rs, end: re } = clampMonthRange(rangeStart, rangeEnd, sortedMonths);
  const monthsInRange = filterMonthsInRange(sortedMonths, rs, re);

  const rangeHint = document.getElementById("tableRangeHint");
  if (rangeHint) {
    rangeHint.textContent =
      monthsInRange.length > 0
        ? `与上图一致：${rs} ～ ${re}（共 ${monthsInRange.length} 个月，仅包含有数据的月份）`
        : `所选区间 ${rs} ～ ${re} 内无数据点，请调整范围`;
  }

  const lastN = monthsInRange;
  const values = lastN.map((m) => getMetricValue(model, metric, display, rates, m).value);
  const missing = lastN.map((m) => getMetricValue(model, metric, display, rates, m).missing);

  const compareLabel = compare === "mom" ? "环比 (MoM)" : "同比 (YoY)";

  const tick = "rgba(255,255,255,0.72)";

  const ctx = document.getElementById("mainChart");
  if (chartInstance) chartInstance.destroy();
  chartInstance = new Chart(ctx, {
    type: "line",
    data: {
      labels: lastN,
      datasets: [
        {
          label: `${metricKey}（${display}）`,
          data: values.map((v) => (v === null ? NaN : v)),
          borderColor: SEABORN_LINE,
          backgroundColor: (c) => {
            const chart = c.chart;
            const { ctx: cctx, chartArea } = chart;
            if (!chartArea) return SEABORN_FILL_TOP;
            const g = cctx.createLinearGradient(0, chartArea.top, 0, chartArea.bottom);
            g.addColorStop(0, SEABORN_FILL_TOP);
            g.addColorStop(1, SEABORN_FILL_BOT);
            return g;
          },
          fill: true,
          tension: 0.38,
          spanGaps: false,
          borderWidth: 2.4,
          pointRadius: 0,
          pointHoverRadius: 6,
          pointHoverBorderWidth: 2,
          pointHoverBackgroundColor: SEABORN_LINE,
          pointHoverBorderColor: "rgba(255,255,255,0.9)",
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: "index", intersect: false },
      plugins: {
        legend: { labels: { color: tick } },
        tooltip: {
          callbacks: {
            label(ctx) {
              const v = ctx.parsed.y;
              const idx = ctx.dataIndex;
              if (missing[idx]) return `缺少汇率: ${missing[idx]}`;
              if (Number.isNaN(v)) return "—";
              return `${ctx.dataset.label}: ${formatMoney(v, display)}`;
            },
          },
        },
      },
      scales: {
        x: {
          ticks: { color: tick, maxRotation: 40, minRotation: 0, autoSkip: true, maxTicksLimit: 14 },
          grid: { display: false, drawOnChartArea: false },
          border: { display: false },
        },
        y: {
          ticks: {
            color: tick,
            callback(v) {
              return Number(v).toLocaleString("zh-CN");
            },
          },
          grid: { display: false, drawOnChartArea: false },
          border: { display: false },
        },
      },
      elements: {
        line: { borderCapStyle: "round", borderJoinStyle: "round" },
      },
    },
  });

  document.getElementById("chartSubtitle").textContent = `${rs} — ${re} · ${metricKey} · ${compareLabel} · ${display}`;

  if (!lastN.length) {
    document.getElementById("kpiLabel").textContent = "—";
    document.getElementById("kpiValue").textContent = "—";
    document.getElementById("kpiDelta").textContent = "请调整时间范围";
    document.getElementById("kpiDelta").className = "delta neutral";
    const tbody = document.querySelector("#dataTable tbody");
    tbody.innerHTML = "";
    return;
  }

  let lastIdx = values.length - 1;
  while (lastIdx > 0 && (values[lastIdx] === 0 || values[lastIdx] === null) && metric !== "surplus") lastIdx--;
  const mKey = lastN[lastIdx];
  const cur = values[lastIdx] ?? 0;

  const compareMonth = compare === "mom" ? prevCalendarMonth(mKey) : yoyCalendarMonth(mKey);
  const prevRes = getMetricValue(model, metric, display, rates, compareMonth);
  const prevVal = prevRes.value;

  const delta =
    cur !== null && prevVal !== null && prevVal !== 0 ? computeDelta(cur, prevVal) : null;
  const kpiDelta = document.getElementById("kpiDelta");
  const kpiValue = document.getElementById("kpiValue");
  const kpiLabel = document.getElementById("kpiLabel");

  kpiLabel.textContent = `${mKey} · ${metricKey}（区间内最近一期）`;
  if (values[lastIdx] === null) {
    kpiValue.textContent = "—";
    kpiDelta.className = "delta neutral";
    kpiDelta.textContent = `缺少汇率：${missing[lastIdx] || "?"}`;
  } else {
    kpiValue.textContent = formatMoney(cur, display);
    if (prevVal === null) {
      kpiDelta.className = "delta neutral";
      kpiDelta.textContent = `对比月 ${compareMonth} 无法计算（缺汇率或无数值）`;
    } else if (delta) {
      const cls = delta.pct > 0 ? "up" : delta.pct < 0 ? "down" : "neutral";
      const arrow = delta.pct > 0 ? "↑" : delta.pct < 0 ? "↓" : "→";
      kpiDelta.className = `delta ${cls}`;
      kpiDelta.textContent = `${compare === "mom" ? "环比" : "同比"} ${arrow} ${delta.pct.toFixed(1)}%（${formatMoney(delta.abs, display)}）`;
    } else {
      kpiDelta.className = "delta neutral";
      kpiDelta.textContent = "对比期为 0 或无法计算百分比";
    }
  }

  const tbody = document.querySelector("#dataTable tbody");
  tbody.innerHTML = "";
  for (const m of lastN) {
    const vr = getMetricValue(model, metric, display, rates, m);
    const v = vr.value;
    let momPct = "—";
    let yoyPct = "—";
    if (v === null) {
      const tr = document.createElement("tr");
      tr.innerHTML = `<td>${m}</td><td colspan="3" class="cell-warn">缺少汇率：${vr.missing}</td>`;
      tbody.appendChild(tr);
      continue;
    }
    const prevM = prevCalendarMonth(m);
    const pvMom = getMetricValue(model, metric, display, rates, prevM).value;
    if (pvMom !== null && pvMom !== 0) {
      const d = computeDelta(v, pvMom);
      if (d) momPct = `${d.pct.toFixed(1)}%`;
    }
    const yM = yoyCalendarMonth(m);
    const pvYoy = getMetricValue(model, metric, display, rates, yM).value;
    if (pvYoy !== null && pvYoy !== 0) {
      const d = computeDelta(v, pvYoy);
      if (d) yoyPct = `${d.pct.toFixed(1)}%`;
    }
    const tr = document.createElement("tr");
    tr.innerHTML = `<td>${m}</td><td>${formatMoney(v, display)}</td><td>${momPct}</td><td>${yoyPct}</td>`;
    tbody.appendChild(tr);
  }
}

async function loadFromApi() {
  const res = await fetch("/api/data-files");
  const j = await res.json();
  if (!j.ok || !j.recommended) throw new Error(j.error || "无 CSV");
  const raw = await fetch(`/api/raw-csv?name=${encodeURIComponent(j.recommended)}`);
  if (!raw.ok) throw new Error("读取 CSV 失败");
  return { text: await raw.text(), filename: j.recommended, list: j.files };
}

function init() {
  const metricEl = document.getElementById("metric");
  const compareEl = document.getElementById("compare");
  const displayEl = document.getElementById("displayCurrency");
  const rangeStartEl = document.getElementById("rangeStart");
  const rangeEndEl = document.getElementById("rangeEnd");
  const statusEl = document.getElementById("status");
  const fileEl = document.getElementById("file");
  const refreshFxEl = document.getElementById("refreshFx");

  let model = null;
  let ratesPayload = null;
  let ratesMap = {};

  function displayCurrency() {
    return displayEl.value || "CNY";
  }

  function syncRangeInputsFromModel() {
    if (!model) return;
    const sm = model.sortedMonths;
    if (!sm.length) return;
    const lo = sm[0];
    const hi = sm[sm.length - 1];
    rangeStartEl.min = lo;
    rangeStartEl.max = hi;
    rangeEndEl.min = lo;
    rangeEndEl.max = hi;
    const dr = defaultDisplayRange(sm);
    rangeStartEl.value = dr.start;
    rangeEndEl.value = dr.end;
  }

  function renderChartOnly() {
    if (!model) return;
    renderChart(model, {
      metric: metricEl.value,
      compare: compareEl.value,
      display: displayCurrency(),
      rates: ratesMap,
      rangeStart: rangeStartEl.value || "",
      rangeEnd: rangeEndEl.value || "",
    });
  }

  async function loadRates() {
    const d = displayCurrency();
    if (model) {
      statusEl.textContent = "正在获取汇率…";
      statusEl.className = "status";
    }
    try {
      ratesPayload = await fetchRates(d);
      ratesMap = ratesPayload.rates || {};
      renderRatesPanel(ratesPayload, model ? model.currencies : [], d);
      if (model) {
        statusEl.textContent = ratesPayload.date ? `汇率日期 ${ratesPayload.date}` : "汇率已更新";
        statusEl.className = "status ok";
      }
      renderChartOnly();
      return true;
    } catch (e) {
      if (model) {
        statusEl.textContent = `汇率加载失败：${e.message || e}`;
        statusEl.className = "status err";
      }
      return false;
    }
  }

  function fillDisplaySelect() {
    displayEl.innerHTML = "";
    for (const c of DISPLAY_CURRENCIES) {
      const o = document.createElement("option");
      o.value = c;
      o.textContent = c;
      displayEl.appendChild(o);
    }
    displayEl.value = "CNY";
  }

  async function loadText(text, label) {
    try {
      model = buildModelFromText(text);
      fillDisplaySelect();
      if (model.currencies.includes("HKD") && !model.currencies.includes("CNY")) {
        displayEl.value = "HKD";
      }
      syncRangeInputsFromModel();
      statusEl.textContent = `已加载：${label}（${model.sortedMonths.length} 个月）`;
      statusEl.className = "status ok";
      await loadRates();
    } catch (e) {
      statusEl.textContent = `解析失败：${e.message || e}`;
      statusEl.className = "status err";
    }
  }

  fillDisplaySelect();

  metricEl.addEventListener("change", renderChartOnly);
  compareEl.addEventListener("change", renderChartOnly);
  displayEl.addEventListener("change", () => {
    loadRates();
  });
  rangeStartEl.addEventListener("change", renderChartOnly);
  rangeEndEl.addEventListener("change", renderChartOnly);
  refreshFxEl.addEventListener("click", () => loadRates());

  fileEl.addEventListener("change", (ev) => {
    const f = ev.target.files?.[0];
    if (!f) return;
    const reader = new FileReader();
    reader.onload = () => loadText(String(reader.result), f.name);
    reader.readAsText(f, "UTF-8");
  });

  loadFromApi()
    .then(({ text, filename }) => loadText(text, filename))
    .catch(async () => {
      const csvErr = "未能自动加载 CSV（请运行 serve.py 或手动选择文件）。";
      statusEl.textContent = csvErr;
      statusEl.className = "status err";
      await loadRates();
      if (!model && ratesPayload?.date) {
        statusEl.textContent = `${csvErr} 汇率参考日 ${ratesPayload.date}。`;
      }
    });
}

document.addEventListener("DOMContentLoaded", init);
