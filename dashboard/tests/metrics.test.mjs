import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  addMonths,
  buildCurrencyAwareSnapshots,
  buildMonthlySeries,
  buildModelFromRows,
  convertToDisplay,
  defaultDisplayRange,
  filterMonthsInRange,
  getMetricValueUnified,
  mergeSeries,
  parseAmount,
  prevCalendarMonth,
} from "../metrics.mjs";

describe("parseAmount", () => {
  it("parses numbers", () => {
    assert.equal(parseAmount("399.00"), 399);
    assert.equal(parseAmount(""), 0);
  });
});

describe("convertToDisplay", () => {
  it("converts using Frankfurter-style rates (1 展示币 = rates[cur] 单位 cur)", () => {
    const rates = { HKD: 1.09, USD: 0.14 };
    assert.equal(convertToDisplay(109, "HKD", "CNY", rates), 100);
    assert.equal(convertToDisplay(100, "CNY", "CNY", rates), 100);
    assert.equal(convertToDisplay(0, "HKD", "CNY", rates), 0);
  });
});

describe("buildModelFromRows", () => {
  it("aggregates income by month and currency", () => {
    const rows = [
      { 交易类型: "收入", 日期: "2024-01-15 10:00:00", 账户: "A", 账户币种: "CNY", 金额: "1000" },
      { 交易类型: "收入", 日期: "2024-01-20 10:00:00", 账户: "B", 账户币种: "HKD", 金额: "500" },
      { 交易类型: "支出", 日期: "2024-01-21 10:00:00", 账户: "A", 账户币种: "CNY", 金额: "200" },
    ];
    const model = buildModelFromRows(rows);
    const rates = { HKD: 1.09 };
    const inc = getMetricValueUnified(model, "income", "CNY", rates, "2024-01");
    assert.ok(Math.abs(inc.value - (1000 + 500 / 1.09)) < 1e-9);
    const exp = getMetricValueUnified(model, "expense", "CNY", rates, "2024-01");
    assert.equal(exp.value, 200);
  });
});

describe("month range helpers", () => {
  it("addMonths and prevCalendarMonth", () => {
    assert.equal(addMonths("2024-03", -1), "2024-02");
    assert.equal(prevCalendarMonth("2024-01"), "2023-12");
  });

  it("filterMonthsInRange", () => {
    const sm = ["2023-01", "2023-02", "2024-06"];
    assert.deepEqual(filterMonthsInRange(sm, "2023-01", "2023-02"), ["2023-01", "2023-02"]);
    assert.deepEqual(filterMonthsInRange(sm, "2024-01", "2024-12"), ["2024-06"]);
  });

  it("defaultDisplayRange", () => {
    const sm = ["2024-01", "2024-02", "2024-03"];
    const d = defaultDisplayRange(sm);
    assert.equal(d.end, "2024-03");
    assert.equal(d.start, "2024-01");
  });
});

describe("mergeSeries", () => {
  it("merges currency lists", () => {
    const base = buildMonthlySeries([
      { 交易类型: "收入", 日期: "2024-02-01", 账户: "x", 账户币种: "USD", 金额: "1" },
    ]);
    const aware = buildCurrencyAwareSnapshots([]);
    const m = mergeSeries(base, aware);
    assert.ok(m.currencies.includes("USD"));
  });
});
