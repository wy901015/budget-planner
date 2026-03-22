/** 随手记 CSV 解析与指标聚合（纯函数，可单元测试） */

export function stripBom(s) {
  return s.replace(/^\uFEFF/, "");
}

export function parseAmount(raw) {
  if (raw === undefined || raw === null || raw === "") return 0;
  const n = parseFloat(String(raw).replace(/,/g, ""));
  return Number.isFinite(n) ? n : 0;
}

export function parseRowDate(s) {
  if (!s) return null;
  const m = String(s).match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return null;
  return new Date(+m[1], +m[2] - 1, +m[3]);
}

export function monthKey(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

export function isLiabilityAccount(name) {
  if (!name) return false;
  return /信用卡|白金卡|贷记卡|贷款|按揭|花呗|借款|借钱|欠款|Mortgage|Loan/i.test(name);
}

export function applyTransaction(type, account, amount, assetMap, liabMap) {
  const a = account || "(未命名账户)";
  const liab = isLiabilityAccount(a);
  const getA = () => assetMap.get(a) || 0;
  const getL = () => liabMap.get(a) || 0;
  const setA = (v) => assetMap.set(a, v);
  const setL = (v) => liabMap.set(a, v);

  switch (type) {
    case "支出":
      if (liab) setL(getL() + amount);
      else setA(getA() - amount);
      break;
    case "收入":
      if (liab) setL(getL() - amount);
      else setA(getA() + amount);
      break;
    case "转入":
      if (liab) setL(getL() - amount);
      else setA(getA() + amount);
      break;
    case "转出":
      if (liab) setL(getL() + amount);
      else setA(getA() - amount);
      break;
    case "余额变更":
      if (liab) setL(getL() + amount);
      else setA(getA() + amount);
      break;
    case "负债变更":
      setL(getL() + amount);
      break;
    case "债权变更":
      setA(getA() + amount);
      break;
    default:
      break;
  }
}

export function sortRowsChronological(rows) {
  return [...rows].sort((r1, r2) => {
    const d1 = parseRowDate(r1["日期"]);
    const d2 = parseRowDate(r2["日期"]);
    const t1 = d1 ? d1.getTime() : 0;
    const t2 = d2 ? d2.getTime() : 0;
    return t1 - t2;
  });
}

export function buildMonthlySeries(rows) {
  const income = new Map();
  const expense = new Map();
  const curKeys = new Set();

  for (const r of rows) {
    if (!r["交易类型"]) continue;
    const d = parseRowDate(r["日期"]);
    if (!d) continue;
    const ck = r["账户币种"] || "—";
    curKeys.add(ck);
    const mk = monthKey(d);
    const t = r["交易类型"];
    const amt = parseAmount(r["金额"]);
    if (t === "收入") {
      const k = `${mk}|${ck}`;
      income.set(k, (income.get(k) || 0) + amt);
    } else if (t === "支出") {
      const k = `${mk}|${ck}`;
      expense.set(k, (expense.get(k) || 0) + amt);
    }
  }

  return {
    income,
    expense,
    currencies: [...curKeys].sort(),
  };
}

export function buildCurrencyAwareSnapshots(rows) {
  const sorted = sortRowsChronological(rows);
  const accountCurrency = new Map();
  for (const r of rows) {
    const acc = r["账户"];
    const c = r["账户币种"];
    if (!acc || !c) continue;
    accountCurrency.set(acc, c);
  }

  const assetByAcc = new Map();
  const liabByAcc = new Map();

  const monthEndAssetByCur = new Map();
  const monthEndNetByCur = new Map();

  let currentMonth = null;

  function flush() {
    if (!currentMonth) return;
    const ta = new Map();
    const tl = new Map();
    for (const [acc, bal] of assetByAcc) {
      const c = accountCurrency.get(acc) || "—";
      ta.set(c, (ta.get(c) || 0) + bal);
    }
    for (const [acc, bal] of liabByAcc) {
      const c = accountCurrency.get(acc) || "—";
      tl.set(c, (tl.get(c) || 0) + bal);
    }
    monthEndAssetByCur.set(currentMonth, ta);
    const net = new Map();
    const curs = new Set([...ta.keys(), ...tl.keys()]);
    for (const c of curs) {
      net.set(c, (ta.get(c) || 0) - (tl.get(c) || 0));
    }
    monthEndNetByCur.set(currentMonth, net);
  }

  for (const r of sorted) {
    if (!r["交易类型"]) continue;
    const d = parseRowDate(r["日期"]);
    if (!d) continue;
    const mk = monthKey(d);
    if (currentMonth === null) currentMonth = mk;
    if (mk !== currentMonth) {
      flush();
      currentMonth = mk;
    }
    const type = r["交易类型"];
    const amt = parseAmount(r["金额"]);
    const account = r["账户"];
    applyTransaction(type, account, amt, assetByAcc, liabByAcc);
  }
  flush();

  return { monthEndAssetByCur, monthEndNetByCur, accountCurrency };
}

export function mergeSeries(baseMonthly, currencyAware) {
  const { income, expense, currencies } = baseMonthly;
  const { monthEndAssetByCur, monthEndNetByCur } = currencyAware;

  const months = new Set();
  for (const k of income.keys()) months.add(k.split("|")[0]);
  for (const k of expense.keys()) months.add(k.split("|")[0]);
  for (const m of monthEndAssetByCur.keys()) months.add(m);
  const sortedMonths = [...months].sort();

  const curSet = new Set(currencies);
  for (const ta of monthEndAssetByCur.values()) {
    for (const c of ta.keys()) curSet.add(c);
  }

  return {
    sortedMonths,
    income,
    expense,
    currencies: [...curSet].sort(),
    monthEndAssetByCur,
    monthEndNetByCur,
  };
}

/**
 * Frankfurter: from=展示币种 时 rates[X] 表示 1 展示币 = X 单位的外币（即 X 的单位为对应货币）
 * 将 amount（原币 from）换算为展示币：amount / rates[from]
 */
export function convertToDisplay(amount, from, display, ratesFromDisplay) {
  if (from === "—" || from == null) return 0;
  if (from === display) return amount;
  const r = ratesFromDisplay[from];
  if (r == null || r === 0) return null;
  return amount / r;
}

export function sumMapInDisplay(map, month, display, ratesFromDisplay) {
  let sum = 0;
  for (const [k, v] of map) {
    if (!k.startsWith(`${month}|`)) continue;
    const cur = k.split("|")[1];
    const cv = convertToDisplay(v, cur, display, ratesFromDisplay);
    if (cv === null) return { value: null, missing: cur };
    sum += cv;
  }
  return { value: sum, missing: null };
}

export function sumBalanceMapInDisplay(byCurMap, display, ratesFromDisplay) {
  if (!byCurMap) return { value: 0, missing: null };
  let sum = 0;
  for (const [cur, amt] of byCurMap) {
    const cv = convertToDisplay(amt, cur, display, ratesFromDisplay);
    if (cv === null) return { value: null, missing: cur };
    sum += cv;
  }
  return { value: sum, missing: null };
}

/**
 * @returns {{ value: number | null, missing: string | null }}
 */
export function getMetricValueUnified(model, metric, display, ratesFromDisplay, month) {
  const { income, expense, monthEndAssetByCur, monthEndNetByCur } = model;

  if (metric === "income") {
    return sumMapInDisplay(income, month, display, ratesFromDisplay);
  }
  if (metric === "expense") {
    return sumMapInDisplay(expense, month, display, ratesFromDisplay);
  }
  if (metric === "surplus") {
    const a = sumMapInDisplay(income, month, display, ratesFromDisplay);
    const b = sumMapInDisplay(expense, month, display, ratesFromDisplay);
    if (a.value === null) return { value: null, missing: a.missing };
    if (b.value === null) return { value: null, missing: b.missing };
    return { value: a.value - b.value, missing: null };
  }
  if (metric === "totalAssets") {
    const m = monthEndAssetByCur.get(month);
    return sumBalanceMapInDisplay(m, display, ratesFromDisplay);
  }
  if (metric === "netWorth") {
    const m = monthEndNetByCur.get(month);
    return sumBalanceMapInDisplay(m, display, ratesFromDisplay);
  }
  return { value: 0, missing: null };
}

export function computeDelta(current, previous) {
  if (previous === 0 || previous === undefined) return null;
  const pct = ((current - previous) / Math.abs(previous)) * 100;
  return { pct, abs: current - previous };
}

export function buildModelFromRows(rows) {
  const base = buildMonthlySeries(rows);
  const aware = buildCurrencyAwareSnapshots(rows);
  return mergeSeries(base, aware);
}

/** YYYY-MM 字符串，按月加减 delta 月 */
export function addMonths(ymKey, delta) {
  const [y, m] = ymKey.split("-").map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

export function prevCalendarMonth(ymKey) {
  return addMonths(ymKey, -1);
}

export function yoyCalendarMonth(ymKey) {
  const [y, m] = ymKey.split("-").map(Number);
  return `${y - 1}-${String(m).padStart(2, "0")}`;
}

/** sortedMonths 已按时间升序；返回 [start, end] 闭区间内的月份（含无交易但需展示的月由调用方保证在 sortedMonths 中） */
export function filterMonthsInRange(sortedMonths, start, end) {
  if (!sortedMonths.length || start > end) return [];
  return sortedMonths.filter((k) => k >= start && k <= end);
}

export function clampMonthRange(start, end, sortedMonths) {
  if (!sortedMonths.length) return { start, end };
  const lo = sortedMonths[0];
  const hi = sortedMonths[sortedMonths.length - 1];
  let s = start < lo ? lo : start > hi ? hi : start;
  let e = end > hi ? hi : end < lo ? lo : end;
  if (s > e) {
    const t = s;
    s = e;
    e = t;
  }
  return { start: s, end: e };
}

/** 默认展示最近 24 个自然月（含结束月） */
export function defaultDisplayRange(sortedMonths) {
  if (!sortedMonths.length) return { start: "", end: "" };
  const hi = sortedMonths[sortedMonths.length - 1];
  const lo = sortedMonths[0];
  const candidateStart = addMonths(hi, -23);
  const start = candidateStart < lo ? lo : candidateStart;
  return { start, end: hi };
}
