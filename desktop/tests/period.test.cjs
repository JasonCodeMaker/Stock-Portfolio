const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path");
const { randomBytes } = require("node:crypto");
const { createBook, createAccount, saveEvent, savePrice, resolveAsset } = require("../out/ledger.cjs");
const { resolvePeriod, periodSummary } = require("../out/periodSummary.cjs");
const { dashboard } = require("../out/flows.cjs");
const { portfolioReview } = require("../out/performance.cjs");
const { seedDemo, demoDay, demoCsv } = require("../out/demo.cjs");
const { batch, addManual, compareStatement, parseWebullCsv } = require("../out/services.cjs");

function book(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "period-summary-"));
  const db = createBook(path.join(dir, "test.sqlite"), Buffer.from("raw:" + randomBytes(32).toString("hex")));
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  let count = 0;
  const account = (name, opening, cash) => {
    const id = createAccount(db, name);
    db.prepare("INSERT INTO sp_anchors VALUES(?,?,?,?)").run(id, opening, "{}", JSON.stringify({ AUD: cash }));
    return id;
  };
  const event = (accountId, date, activityType, amount, extra = {}) =>
    saveEvent(db, { id: "e" + ++count, accountId, date, activityType, currency: "AUD", amount, ...extra });
  return { db, account, event };
}
function near(actual, expected) {
  assert.ok(typeof actual === "number" && Math.abs(actual - expected) < 1e-10, actual + " != " + expected);
}

const range = (to, period, earliest, from) => {
  const r = resolvePeriod({ to, period, earliest, from });
  return [r.from, r.to, r.days];
};

test("presets end on the valuation date and a year runs from the day after the same date last year", () => {
  assert.deepEqual(range("2026-11-24", "1d"), ["2026-11-24", "2026-11-24", 1]);
  assert.deepEqual(range("2026-01-03", "1w"), ["2025-12-28", "2026-01-03", 7]);
  assert.deepEqual(range("2024-08-31", "6m"), ["2024-03-01", "2024-08-31", 184]);
  assert.deepEqual(range("2025-12-31", "ytd"), ["2025-01-01", "2025-12-31", 365]);
  assert.deepEqual(range("2025-12-31", "1y"), ["2025-01-01", "2025-12-31", 365]);
  assert.deepEqual(range("2024-12-31", "1y"), ["2024-01-01", "2024-12-31", 366]);
  assert.deepEqual(range("2025-12-31", "3m"), ["2025-10-01", "2025-12-31", 92]);
  assert.deepEqual(range("2025-05-31", "3m"), ["2025-03-01", "2025-05-31", 92]);
  assert.deepEqual(range("2025-12-17", "mtd"), ["2025-12-01", "2025-12-17", 17]);
  assert.deepEqual(range("2025-12-17", "all", "2023-04-05"), ["2023-04-05", "2025-12-17", 988]);
  assert.deepEqual(range("2025-12-17", undefined, "2023-04-05", "2025-02-03"), ["2025-02-03", "2025-12-17", 318]);
});

test("a period reaching before the first record starts on that record", () => {
  const r = resolvePeriod({ to: "2025-12-31", period: "1y", earliest: "2025-06-10" });
  assert.deepEqual([r.from, r.base, r.requested, r.clipped, r.days], ["2025-06-10", "2025-06-09", "2025-01-01", true, 205]);
  assert.equal(resolvePeriod({ to: "2025-12-31", period: "custom", from: "2025-01-01", earliest: "2025-06-10" }).from, "2025-06-10");
  assert.throws(() => resolvePeriod({ to: "2025-01-01", from: "2025-02-01" }), /起点/);
});

test("the all-time period is empty when the valuation date precedes the first account record", async (t) => {
  const { db, account, event } = book(t);
  const a = account("With opening balance", "2026-09-30", 1000);
  const b = createAccount(db, "Opened by deposit");
  event(b, "2026-09-30", "DEPOSIT", 1000);
  const to = "2025-12-31";

  for (const ids of [[a], [b]]) {
    const overview = await dashboard(db, { ids, date: to, period: "all" });
    const review = portfolioReview(db, { ids, to, period: "all" });
    assert.deepEqual([overview.start, overview.end, overview.pnl, overview.points], [to, to, null, []]);
    assert.deepEqual([review.from, review.to, review.money, review.points], [to, to, null, []]);
  }
});

test("a period of a full year has an annualised return and a drawdown with its peak, trough and recovery", (t) => {
  const { db, account, event } = book(t);
  const a = account("A", "2024-01-01", 1000);
  event(a, "2025-03-03", "FEE", 200);
  event(a, "2025-05-01", "INTEREST", 300);
  const summary = (period, to = "2025-12-31") => periodSummary(db, { ids: [a], to, period });
  for (const period of ["ytd", "1y"]) {
    const year = summary(period);
    assert.deepEqual([year.period.from, year.period.to, year.origin], ["2025-01-01", "2025-12-31", "2024-12-31"]);
    near(year.twr, 0.1);
    near(year.annualised, 0.1);
    assert.deepEqual([year.startValue, year.endValue, year.netFlow, year.gain], [1000, 1100, 0, 100]);
    const { depth, peak, trough, recovery } = year.drawdown;
    near(depth, -0.2);
    assert.deepEqual([peak, trough, recovery], ["2025-03-02", "2025-03-03", "2025-05-01"]);
    assert.equal(year.drawdownSeries.length, 366);
    near(year.drawdownSeries.find((p) => p.date === "2025-04-30").drawdown, -0.2);
  }
  near(summary("all").annualised, 1.1 ** (365 / 731) - 1);
  assert.equal(summary("3m").annualised, null);
  // Shorter than three months: the depth and dates remain, the series does not.
  const month = summary("mtd", "2025-03-20");
  near(month.drawdown.depth, -0.2);
  assert.deepEqual([month.drawdown.peak, month.drawdown.trough, month.drawdown.recovery], ["2025-03-02", "2025-03-03", null]);
  assert.equal(month.drawdownSeries, null);
});

test("annualisation requires a year of measurable returns through the valuation date", (t) => {
  const { db, account, event } = book(t);
  const a = account("A", "2024-12-31", 1000);
  const asset = resolveAsset(db, { symbol: "ABC", exchangeMic: "XASX" }, "AUD");
  event(a, "2025-01-02", "BUY", null, { assetId: asset, quantity: 10, unitPrice: 100 });
  savePrice(db, asset, "2025-01-02", 100, "close");
  savePrice(db, asset, "2025-12-29", 120, "close");

  const summary = periodSummary(db, { ids: [a], to: "2025-12-31", period: "1y" });
  // The last two days carry the close of 29 December and count towards the year.
  assert.equal(summary.asOf, "2025-12-31");
  near(summary.twr, 0.2);
  assert.equal(summary.measuredDays, 365);
  near(summary.annualised, 0.2);
  const short = periodSummary(db, { ids: [a], to: "2025-12-29", period: "1y" });
  assert.deepEqual([short.asOf, short.measuredDays, short.annualised], ["2025-12-29", 364, null]);
});

test("the overview and the review report the same investment gain and time-weighted return for a period", async (t) => {
  const { db, account, event } = book(t);
  const a = account("A", "2025-01-01", 1000);
  event(a, "2025-02-10", "INTEREST", 50);
  event(a, "2025-03-01", "DEPOSIT", 500);
  event(a, "2025-03-15", "FEE", 30);
  const to = "2025-03-31";
  for (const [period, from] of [["1d"], ["1w"], ["mtd"], ["3m"], ["6m"], ["ytd"], ["1y"], ["all"], [undefined, "2025-02-11"]]) {
    const overview = await dashboard(db, { ids: [a], date: to, period, from });
    const review = portfolioReview(db, { ids: [a], to, period, from });
    assert.equal(overview.pnl, review.money.gain, period || from);
    assert.equal(overview.summary.twr, review.metrics.portfolio.totalReturn, period || from);
    assert.equal(overview.start, review.from);
    near(Object.values(overview.breakdown.parts).reduce((sum, value) => sum + value, 0), overview.pnl);
    assert.equal(overview.fx.accounts[0].periodGain, overview.breakdown.parts.fx);
    assert.equal(overview.points.length, overview.summary.period.days + 1);
  }
  // A 5% interest gain, then a fee of 30 on 1,550 after the deposit.
  const year = periodSummary(db, { ids: [a], to, period: "ytd" });
  near(year.twr, 1.05 * (1520 / 1550) - 1);
  assert.deepEqual([year.startValue, year.netFlow, year.gain], [1000, 500, 20]);
});

test("the asset trend retains earlier contributions while investment gain starts at the review period", async (t) => {
  const { db, account, event } = book(t);
  const a = account("A", "2025-01-01", 1000);
  event(a, "2025-02-10", "INTEREST", 50);
  event(a, "2025-03-01", "DEPOSIT", 500);
  event(a, "2025-03-15", "FEE", 30);
  const to = "2025-03-31";
  const month = await dashboard(db, { ids: [a], date: to, period: "mtd" });
  const year = await dashboard(db, { ids: [a], date: to, period: "ytd" });
  const point = ({ points }, date) => {
    const { value, invested, gain } = points.find((p) => p.date === date);
    return [value, invested, gain];
  };
  assert.deepEqual(point(month, "2025-02-28"), [1050, 1000, 0]);
  assert.deepEqual(point(month, "2025-03-01"), [1550, 1500, 0]);
  assert.deepEqual(point(month, to), [1520, 1500, -30]);
  assert.deepEqual(point(year, to), [1520, 1500, 20]);
});

test("the overview measures a custom range from the review through its own end, within the valuation date", async (t) => {
  const { db, account, event } = book(t);
  const a = account("A", "2025-01-01", 1000);
  event(a, "2025-02-10", "INTEREST", 50);
  event(a, "2025-03-15", "FEE", 30);
  const overview = await dashboard(db, { ids: [a], date: "2025-03-31", from: "2025-02-01", to: "2025-02-28" });
  const review = portfolioReview(db, { ids: [a], from: "2025-02-01", to: "2025-02-28" });
  assert.deepEqual([overview.start, overview.end, overview.pnl], [review.from, review.to, review.money.gain]);
  assert.equal(overview.pnl, 50);
  // An end after the valuation date stops at the valuation date.
  assert.equal((await dashboard(db, { ids: [a], date: "2025-03-10", from: "2025-02-01", to: "2025-03-31" })).end, "2025-03-10");
});

test("the dashboard covers every active account when asked for all accounts", async (t) => {
  const { db, account, event } = book(t);
  const a = account("A", "2025-01-01", 1000),
    b = account("B", "2025-01-01", 500);
  event(a, "2025-02-10", "INTEREST", 50);
  const d = await dashboard(db, { ids: "all", date: "2025-03-31" });
  assert.deepEqual([...d.selected].sort(), [a, b].sort());
  // An account no longer in the book is left out; when none is left, the scope is all accounts again.
  assert.deepEqual((await dashboard(db, { ids: [a, "gone"], date: "2025-03-31" })).selected, [a]);
  assert.deepEqual([...(await dashboard(db, { ids: ["gone"], date: "2025-03-31" })).selected].sort(), [a, b].sort());
});

test("on a valuation date after the latest close, both pages measure through the valuation date", async (t) => {
  const { db } = book(t);
  await seedDemo(db);
  // Reconcile the sample Webull statement, as the walkthrough does, so the ledger has no open check.
  const webull = "demo-webull";
  await batch(db, webull, "webull", parseWebullCsv(demoCsv), "sample.csv", true);
  addManual(db, { account: webull, date: "2026-10-28", type: "DEPOSIT", currency: "AUD", amount: "1000", reference: "DEMO-PL-1028" });
  const statement = { account: webull, date: demoDay, cash: { AUD: "7600" }, flowsReviewed: true };
  statement.positions = [{ symbol: "A200", quantity: "200" }, { symbol: "BHP", quantity: "150" }];
  compareStatement(db, statement, true);
  // A fixed valuation date three weeks after the last sample close, so the result does not depend on the day the test runs.
  const date = "2026-11-22";
  const ids = ["demo-ibkr", "demo-webull"];
  const pages = async (to, period) => {
    const overview = await dashboard(db, { ids, date: to, period });
    return { overview, review: portfolioReview(db, { ids, to, period }), s: overview.summary };
  };
  for (const period of ["mtd", "3m", "ytd", "1y", "all"]) {
    const { overview, review, s } = await pages(date, period);
    for (const value of [overview.pnl, overview.flows, s.twr, s.drawdown?.depth]) assert.equal(typeof value, "number", period);
    // The sample closes end on Friday 2026-10-30; later days are valued on them.
    assert.deepEqual([s.asOf, s.valuedThrough], [date, date], period);
    // The asset trend ends on that day, where it states the same gain as the period result.
    const end = overview.points.at(-1);
    assert.equal(end.date, s.valuedThrough, period);
    near(end.gain, overview.pnl);
    assert.deepEqual(
      [overview.pnl, overview.flows, s.twr, s.asOf],
      [review.money.gain, review.money.flows, review.metrics.portfolio.totalReturn, review.metrics.portfolio.asOf],
    );
  }
  // A month that starts after the last close has no valued close of its own: both pages carry
  // the last close through the valuation date and report no change.
  const { overview, review, s } = await pages("2026-12-03", "mtd");
  assert.deepEqual([s.asOf, s.valuedThrough, overview.pnl, overview.flows, s.twr], ["2026-12-03", "2026-12-03", 0, 0, 0]);
  assert.deepEqual(
    [review.money.gain, review.money.flows, review.metrics.portfolio.totalReturn, review.metrics.portfolio.asOf],
    [0, 0, 0, "2026-12-03"],
  );
  assert.deepEqual(overview.valuation, (await pages(date, "mtd")).overview.valuation);
});

test("an open reconciliation check leaves the period valued from the local ledger on both pages", async (t) => {
  const { db } = book(t);
  await seedDemo(db);
  const ids = ["demo-ibkr", "demo-webull"];
  assert.equal(db.prepare("SELECT COUNT(*) n FROM sp_checks").get().n, 1);
  const date = "2026-11-22";
  const overview = await dashboard(db, { ids, date, period: "mtd" });
  const review = portfolioReview(db, { ids, to: date, period: "mtd" });
  for (const value of [overview.pnl, overview.flows, overview.summary.twr, overview.summary.drawdown?.depth])
    assert.equal(typeof value, "number");
  assert.deepEqual(
    [overview.pnl, overview.flows, overview.summary.twr],
    [review.money.gain, review.money.flows, review.metrics.portfolio.totalReturn],
  );
  assert.deepEqual(overview.valuation, { cash: 13040, total: 127400 });
  assert.deepEqual(overview.byAccount.find((a) => a.id === "demo-webull").valuation, { cash: 7040, total: 43700 });
  // The check itself remains for the imports page.
  assert.equal(db.prepare("SELECT COUNT(*) n FROM sp_checks").get().n, 1);
});

test("a security that has never had a quote leaves the valuation and the period unmeasured", async (t) => {
  const { db, account } = book(t);
  const a = account("A", "2025-02-03", 100);
  const stock = resolveAsset(db, { symbol: "ABC", exchangeMic: "XASX" }, "AUD");
  db.prepare("UPDATE sp_anchors SET positions=? WHERE account=?").run(JSON.stringify({ [stock]: 1 }), a);
  const s = periodSummary(db, { ids: [a], from: "2025-02-04", to: "2025-02-06" });
  assert.deepEqual([s.twr, s.gain, s.drawdown], [null, null, null]);
  assert.equal((await dashboard(db, { ids: [a], date: "2025-02-06" })).valuation.total, null);
  savePrice(db, stock, "2025-02-03", 10, "close");
  near(periodSummary(db, { ids: [a], from: "2025-02-04", to: "2025-02-06" }).twr, 0);
});

test("a matched transfer between selected accounts is internal; one account alone sees it as money put in", async (t) => {
  const { db, account, event } = book(t);
  const a = account("A", "2025-02-03", 5000),
    b = account("B", "2025-02-03", 500);
  event(a, "2025-02-05", "TRANSFER_OUT", 1000, { group: "pair" });
  event(b, "2025-02-05", "TRANSFER_IN", 1000, { group: "pair" });
  const range = { to: "2025-02-06", from: "2025-02-04" };
  for (const [ids, flow] of [[[a, b], 0], [[b], 1000], [[a], -1000]]) {
    const s = periodSummary(db, { ids, ...range });
    assert.deepEqual([s.netFlow, s.gain, s.twr], [flow, 0, 0], ids.join());
    const d = await dashboard(db, { ids, date: range.to, from: range.from });
    assert.deepEqual([d.flows, d.pnl], [flow, 0]);
  }
});

test("the overview states how far each account is reconciled and when its records last changed", async (t) => {
  const { db } = book(t);
  await seedDemo(db);
  const ids = ["demo-ibkr", "demo-webull"];
  const status = async (date = demoDay) =>
    Object.fromEntries((await dashboard(db, { ids, date, period: "ytd" })).byAccount.map((a) =>
      [a.id, [a.reconciledThrough, a.checkPending, a.checkCount, typeof a.recordsUpdated]]));
  // The sample ledger has no statement; its Webull account carries an open check.
  assert.deepEqual(await status(), { "demo-ibkr": [null, false, 0, "object"], "demo-webull": [null, true, 1, "object"] });

  const webull = "demo-webull";
  await batch(db, webull, "webull", parseWebullCsv(demoCsv), "sample.csv", true);
  addManual(db, { account: webull, date: "2026-10-28", type: "DEPOSIT", currency: "AUD", amount: "1000", reference: "DEMO-PL-1028" });
  const statement = { account: webull, date: demoDay, cash: { AUD: "7600" }, flowsReviewed: true };
  statement.positions = [{ symbol: "A200", quantity: "200" }, { symbol: "BHP", quantity: "150" }];
  compareStatement(db, statement, true);
  assert.deepEqual((await status())[webull], [demoDay, false, 0, "string"]);
  // A statement does not reach back before its own date.
  assert.deepEqual((await status("2026-10-29"))[webull], [null, false, 0, "string"]);

  // A later record change on or before the statement date reopens it.
  addManual(db, { account: webull, date: "2026-10-29", type: "DEPOSIT", currency: "AUD", amount: "10", reference: "DEMO-PL-1029" });
  assert.deepEqual((await status())[webull], [null, true, 1, "string"]);
});
