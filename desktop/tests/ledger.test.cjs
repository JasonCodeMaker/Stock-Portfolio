const { test } = require("node:test"),
  assert = require("node:assert/strict"),
  fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os");
const { DatabaseSync } = require("node:sqlite");
const { createBook, migrate, putPref, preference } = require("../out/ledger.cjs");
const { encryptedCopy } = require("../bookStorage.cjs");
const key = Buffer.from("raw:" + require("node:crypto").randomBytes(32).toString("hex"));
const { dashboard } = require("../out/flows.cjs");
const { seedDemo, demoCsv, demoXml } = require("../out/demo.cjs");
const {
  batch,
  combinedBatch,
  compareStatement,
  addManual,
  amendEvent,
  deleteActivity,
  parseWebullCsv,
  mergeWebullFunds,
  detailedIbkr,
  refreshFund,
  network,
} = require("../out/services.cjs");
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "stack-book-")),
    book = path.join(dir, "portfolio.sqlite");
  const db = createBook(book, key);
  t.after(() => {
    if (db.open) db.close();
    for (const f of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir, f));
    fs.rmdirSync(dir);
  });
  return { dir, book, db };
}
test("sample reconciliation updates holdings, external cashflow and P&L exactly once", async (t) => {
  const { db, dir, book } = fixture(t);
  await seedDemo(db);
  let d = await dashboard(db);
  assert.equal(d.total, null);
  assert.equal(d.etfData.filter((e) => e.snapshot).length, 2);
  const w = "demo-webull",
    report = parseWebullCsv(demoCsv);
  assert.equal((await batch(db, w, "webull", report, "sample.csv")).added, 1);
  assert.equal((await batch(db, w, "webull", report, "sample.csv", true)).imported, 1);
  assert.equal((await batch(db, w, "webull", report, "sample.csv", true)).duplicate, 1);
  const evidence = {
    account: w,
    date: "2026-10-30",
    cash: { AUD: "7600" },
    positions: [
      { symbol: "A200", quantity: "200" },
      { symbol: "BHP", quantity: "150" },
    ],
    flowsReviewed: true,
  };
  assert.equal(compareStatement(db, evidence).ok, false);
  addManual(db, {
    account: w,
    date: "2026-10-28",
    type: "DEPOSIT",
    currency: "AUD",
    amount: "1000",
    reference: "DEMO-PL-1028",
  });
  compareStatement(db, evidence, true);
  d = await dashboard(db);
  assert.deepEqual([d.total, d.securities, d.cash, d.flows, d.pnl], [128400, 114800, 13600, 1000, 3200]);
  assert.equal((await dashboard(db, { ids: ["demo-ibkr"] })).flows, -1000);
  assert.equal((await dashboard(db, { ids: [w] })).flows, 2000);
  assert.throws(
    () =>
      addManual(db, {
        account: w,
        date: "2026-10-28",
        type: "DEPOSIT",
        currency: "AUD",
        amount: "1000",
        reference: "DEMO-PL-1028",
      }),
    /已经入账/,
  );
  const dest = path.join(dir, "backup.db");
  encryptedCopy(db, dest, key);
  const restored = createBook(dest, key);
  try {
    assert.equal((await dashboard(restored)).pnl, 3200);
  } finally {
    restored.close();
  }
});
test("historical allocation keeps a fund pending until the date of its cached constituents", async (t) => {
  const { db } = fixture(t);
  await seedDemo(db);
  const ids = ["demo-ibkr"];
  const historical = await dashboard(db, { ids, date: "2026-10-16" });
  const pending = historical.exposure.rows.find((row) => row.ticker === "IVV");

  assert.equal(pending?.sources[0].kind, "opaque");
  assert.equal(pending?.totalAud, 45_600);
  assert.equal(historical.exposure.rows.find((row) => row.ticker === "AAPL").viaEtfsAud, 0);
  assert.equal(historical.etfData[0].snapshot.asOfDate, "2026-10-30");

  const dated = await dashboard(db, { ids, date: "2026-10-30" });
  assert.equal(dated.exposure.rows.find((row) => row.ticker === "AAPL").viaEtfsAud.toFixed(2), "3255.00");
});

test("Webull AU corrects the original posting, resolves ANTD and values its USD cost and proceeds once", async (t) => {
  const { db } = fixture(t);
  const { createAccount, savePrice } = require("../out/ledger.cjs");
  const { brokerReport } = require("../out/services.cjs");
  const { publicListing } = require("../out/reviewMarket.cjs");
  const account = createAccount(db, "Webull", "AUD");
  const date = "2026-12-11";
  const original = { broker: "webull", brokerRecordId: "w1", date: date + "T15:00:00Z", symbol: "ANTD",
    activityType: "BUY", quantity: 1, unitPrice: 6.8755, fee: 0.01, currency: "AUD", exchangeMic: "XASX",
    importRevision: "webull-listing-v2", comment: "Webull order w1" };
  const sync = (report, commit = true) => batch(db, account, "webull", report, "Webull", commit);
  await sync({ activities: [original] });
  const posting = () => JSON.parse(db.prepare("SELECT data FROM sp_events WHERE json_extract(data,'$.sourceRecordId')='w1'").get().data);
  const old = posting();
  const calls = [], cashRows = [];
  t.mock.method(network, "request", async ({ url, headers }) => {
    const { pathname, hostname } = new URL(url);
    calls.push(pathname);
    const ok = (data, status = 200) => ({ status, body: JSON.stringify(data), headers: { date: "Fri, 11 Dec 2026 11:00:00 GMT" } });
    if (hostname === "query1.finance.yahoo.com") {
      assert.equal(headers, undefined);
      assert.equal(pathname, "/v8/finance/chart/ANTD");
      return ok({ chart: { result: [{ meta: { symbol: "ANTD", exchangeName: "NGM", currency: "USD",
        instrumentType: "EQUITY", longName: "Direxion Daily Anthropic Bear 2X ETF" } }] } });
    }
    if (pathname.endsWith("/positions/list")) return ok([{ symbol: "ANTD", currency: "USD", quantity: "1", last_price: "8" }]);
    if (pathname.endsWith("/balances/get")) return ok({ total_asset_currency: "AUD", total_market_value: "12.8",
      total_cash_balance: "20", account_currency_assets: [{ currency: "AUD", cash_balance: "20" }] });
    if (pathname.endsWith("/historical-orders/list")) return ok({ data: [{ client_order_id: "group", orders: [{
      order_id: "w1", symbol: "ANTD", side: "BUY", status: "FILLED", filled_quantity: "1",
      filled_price: "6.8755", filled_time: original.date, instrument_type: "STOCK",
    }] }] });
    if (pathname.endsWith("/orders/get")) return ok({ data: [{ order_id: "w1", commission: { actual_commission: "0.01" } }] });
    if (pathname.endsWith("/profiles/list")) return ok({}, 403);
    if (pathname.endsWith("/cash-activities/list")) return ok({ data: cashRows });
    throw Error(pathname);
  });
  const fetchReport = () => brokerReport(db, "webull", null, { accountId: "demo", appKey: "key", appSecret: "secret", accessToken: "token" });
  const report = await fetchReport();
  assert.equal(calls.filter(path => path.endsWith("/positions/list")).length, 1);
  assert.equal(report.valuation.positions[0].currency, "USD");
  const preview = await sync(report, false);
  assert.equal(preview.rows[0].status, "update");
  assert.deepEqual(posting(), old);
  const conflict = await sync({ activities: [{ ...report.activities[0], quantity: 2 }] });
  assert.equal(conflict.unknown.length, 1);
  assert.deepEqual(posting(), old);
  const saved = await sync(report);
  assert.equal(saved.webullFxCheck, true);
  assert.equal(db.prepare("SELECT count(*) n FROM sp_corrections WHERE event=?").get(old.id).n, 1);
  assert.deepEqual([saved.imported, saved.updated], [0, 1]);
  assert.equal(posting().id, old.id);
  assert.equal(posting().currency, "USD");
  assert.equal((await sync(report)).updated, 0);
  assert.equal(db.prepare("SELECT count(*) n FROM sp_events").get().n, 1);
  const asset = db.prepare("SELECT * FROM sp_assets WHERE id=?").get(posting().assetId);
  assert.deepEqual([asset.mic, asset.currency, asset.kind, publicListing(asset).symbol], ["XNAS", "USD", "ETF", "ANTD"]);
  assert.equal(db.prepare("SELECT currency FROM sp_assets WHERE id=?").get(old.assetId).currency, "AUD");
  savePrice(db, asset.id, date, "8", "close");
  const holding = async () => (await dashboard(db, { date })).rows.find(r => r.ticker === "ANTD");
  assert.equal((await holding()).audValue, null);
  savePrice(db, "FX:AUD/USD", date, "0.625", "close");
  const h = await holding();
  assert.deepEqual([h.type, h.costLocal, h.costAud, h.audValue, h.gainAud], ["etf", 6.8855, 11.0168, 12.8, 1.7832]);
  assert.equal(h.localCurrency, "USD");
  assert.equal((await dashboard(db, { date })).rows.find(r => r.localCurrency === "USD" && r.type === "cash").rawQuantity, "-6.8855");
  const pending = await dashboard(db, { date });
  assert.equal(pending.portfolio.totalAud, pending.valuation.total);
  assert.ok(pending.portfolio.totalAud > 0);
  assert.ok(pending.exposure.rows.find(r => r.ticker === "ANTD").portfolioWeight > 0);
  assert.ok(pending.portfolio.instrumentAllocation.find(r => r.label === "USD cash").weight < 0);
  assert.ok(Math.abs(pending.exposure.valueConservationDelta) < 1e-9);
  assert.equal(pending.etfData.find(f => f.asset.symbol === "ANTD").status, "Missing");
  cashRows.push(
    { date, activity_id: "fund", activity_type: "DEPOSIT", amount: 31.2, currency: "AUD" },
    { date, activity_id: "fx", activity_type: "CURRENCY_EXCHANGE", from_currency: "AUD",
      from_amount: "11.20", to_currency: "USD", to_amount: "6.8855" },
    { date, activity_id: "settle", activity_type: "TRADE_SETTLEMENT", amount: "-6.8855", currency: "USD" },
  );
  const settled = await fetchReport();
  assert.equal((await sync(settled)).imported, 3);
  assert.equal((await sync(settled)).imported, 0);
  const d = await dashboard(db, { date });
  assert.deepEqual([d.valuation.cash, d.valuation.total, d.flows], [20, 32.8, 31.2]);
  assert.equal(d.fx.accounts[0].exchanges[0].effectiveRate.toFixed(6), (11.2 / 6.8855).toFixed(6));
  assert.equal(d.fx.accounts[0].exchanges[0].fees, 0);
});

test("a later Webull profile fills a missing US market on the original asset, preserving manual overrides", async t => {
  const { db } = fixture(t);
  const { createAccount } = require("../out/ledger.cjs");
  const account = createAccount(db, "Webull", "AUD");
  const sync = (r, commit = true) => batch(db, account, "webull", { activities: [r] }, "Webull", commit);
  const date = "2026-11-23";
  const trade = { broker: "webull", brokerRecordId: "x", symbol: "ABC", currency: "USD", importRevision: "webull-us-v3",
    activityType: "BUY", unitPrice: 8, quantity: 1, date };
  await sync(trade);
  const asset = () => db.prepare("SELECT * FROM sp_assets").get();
  const old = asset();
  const improved = { ...trade, exchangeMic: "ARCX", instrumentType: "ETF", symbolName: "Example ETF" };
  assert.equal((await sync(improved, false)).enriched, 1);
  assert.equal(asset().mic, "");
  assert.equal((await sync(improved)).enriched, 1);
  assert.deepEqual([asset().id, asset().mic, asset().kind, asset().name], [old.id, "ARCX", "ETF", "Example ETF"]);
  assert.equal((await sync(improved)).enriched, 0);
  putPref(db, "portfolio-xray", "settings.v1", JSON.stringify({ typeOverrides: { [old.id]: "stock" } }));
  assert.equal((await dashboard(db, { date })).rows.find(row => row.assetId === old.id).type, "stock");
  const event = db.prepare("SELECT * FROM sp_events").get();
  amendEvent(db, { id: event.id, account, date, prior: event.data, reason: "Manual", quantity: 2, price: 8 });
  await sync(improved);
  assert.equal(JSON.parse(db.prepare("SELECT data FROM sp_events").get().data).quantity, "2");
});

test("Webull CSV prioritises the stated trading date and otherwise dates timestamped US fills in New York", () => {
  const header = "Order ID,Symbol,Side,Quantity,Price,Filled Time,Currency";
  const fill = "a,ANTD,BUY,1,6.8755,2026-12-12T00:30:00Z,USD";
  assert.equal(parseWebullCsv([header, fill].join("\n")).activities[0].date, "2026-12-11");
  assert.equal(parseWebullCsv([header + ",Trade Date", fill + ",2026-12-10"].join("\n")).activities[0].date, "2026-12-10");
});

test("Webull CSV distinguishes two IVVs and refuses conflicting or missing market evidence", async (t) => {
  const { db } = fixture(t);
  const { createAccount } = require("../out/ledger.cjs");
  const account = createAccount(db, "Webull", "AUD");
  const report = parseWebullCsv([
    "Order ID,Symbol,Side,Quantity,Price,Date,Market,Exchange,Security Type,Currency",
    "a,IVV.AX,BUY,2,AU$71,2026-11-23,AU,ASX,ETF,AUD",
    "b,IVV,BUY,0.5,US$650,2026-11-23,US,NYSE Arca,ETF,",
    "c,IVV,SELL,0.25,US$660,2026-11-24,,ARCX,ETF,USD",
    "d,IVV,BUY,1,200,2026-11-24,ASX,,,USD",
    "e,IVV,BUY,1,200,2026-11-24,,,,",
  ].join("\n"));
  assert.deepEqual(report.unknown.map(r => r.line), [5, 6]);
  assert.equal((await batch(db, account, "webull", report, "Webull.csv", true)).imported, 3);
  const assets = db.prepare("SELECT * FROM sp_assets ORDER BY currency").all();
  assert.deepEqual(assets.map(a => [a.symbol, a.currency, a.mic, a.kind]),
    [["IVV", "AUD", "XASX", "ETF"], ["IVV", "USD", "ARCX", "ETF"]]);
  const { savePrice } = require("../out/ledger.cjs");
  savePrice(db, "FX:USD/AUD", "2026-11-23", "1.6", "close");
  savePrice(db, "FX:USD/AUD", "2026-11-24", "1.5", "close");
  const view = await dashboard(db, { date: "2026-11-24" });
  assert.equal(view.cumulative.realised, 3.75);
  const rows = view.rows.filter(r => r.ticker === "IVV");
  assert.deepEqual(rows.map(r => [r.localCurrency, r.rawQuantity]).sort(), [["AUD", "2"], ["USD", "0.25"]]);
});

test("cash reconciliation compares each currency on the snapshot date and clears after the confirmed FX pair", async t => {
  const { db } = fixture(t);
  const { createAccount, savePrice, saveBrokerValue } = require("../out/ledger.cjs");
  const account = createAccount(db, "Webull", "AUD"), other = createAccount(db, "Other", "AUD");
  const date = "2026-11-23", next = "2026-11-24";
  savePrice(db, "FX:USD/AUD", date, 1.5, "close");
  addManual(db, { account, date, type: "DEPOSIT", currency: "AUD", amount: 200 });
  addManual(db, { account, date, type: "BUY", currency: "USD", symbol: "XYZ", mic: "XNYS", quantity: 1, price: "49.875" });
  addManual(db, { account: other, date, type: "DEPOSIT", currency: "USD", amount: 100 });
  addManual(db, { account, date: next, type: "DEPOSIT", currency: "AUD", amount: 10 });
  saveBrokerValue(db, account, { date, source: "Webull AU", base: "AUD", cash: { AUD: 124, USD: "0.13" },
    positions: [{ symbol: "XYZ", currency: "USD", price: 50, quantity: 1 }], nav: 199.20 });
  const selected = async (day) => (await dashboard(db, { date: day, ids: [account] })).byAccount[0];
  const security = (await selected(date)).rows.find(r => r.ticker === "XYZ");
  savePrice(db, security.assetId, date, 50, "close");
  const differences = { date, source: "Webull AU", differences: [
    { currency: "AUD", ledger: "200", broker: "124", delta: "-76" },
    { currency: "USD", ledger: "-49.875", broker: "0.13", delta: "50.005" },
  ] };
  assert.deepEqual((await selected(date)).cashComparison, differences);
  assert.deepEqual((await selected(next)).cashComparison, differences);
  assert.equal((await selected("2026-11-22")).cashComparison, null);
  const all = await dashboard(db, { ids: "all", current: true, now: Date.parse("2026-11-24T04:00Z") });
  assert.equal(all.byAccount.find(a => a.id === other).cashComparison, null);
  assert.deepEqual(all.byAccount.find(a => a.id === account).cashComparison, differences);
  assert.equal(all.portfolio.totalAud, 360.1875);
  // A reported balance rounded to cents need not match the internal amount exactly.
  addManual(db, { account, date, type: "FX_CONVERSION", currency: "AUD", amount: 76, toCurrency: "USD", toAmount: "50.004" });
  assert.equal((await selected(next)).cashComparison, null);
});

test("Webull FX statement CSV recovers a missing conversion once without recording a deposit", async t => {
  const { db } = fixture(t);
  const { createAccount, savePrice } = require("../out/ledger.cjs");
  const date = "2026-11-23", account = createAccount(db, "Webull", "AUD");
  savePrice(db, "FX:USD/AUD", date, "1.5", "close");
  addManual(db, { account, date, type: "DEPOSIT", currency: "AUD", amount: 125 });
  const header = "Activity ID,Date,From Currency,From Amount,To Currency,To Amount,Status";
  const csv = (id, values = "AUD,75,USD,49.8765,Completed") =>
    parseWebullCsv(header + "\n" + [id, date, values].join(","));
  const save = (report, commit = true) => batch(db, account, "webull", report, "fx.csv", commit);
  const view = () => dashboard(db, { ids: [account], date });
  assert.equal((await save(csv("conversion1"), false)).added, 2);
  assert.equal((await view()).valuation.cash, 125);
  assert.equal((await save(csv("conversion1"))).imported, 2);
  assert.equal((await save(csv("conversion1"))).imported, 0);
  const d = await view();
  assert.deepEqual([d.flows, d.valuation.cash], [125, 124.81475]);
  assert.equal(d.fx.accounts[0].exchanges[0].usd, 49.8765);
  assert.throws(() => addManual(db, { account, date, type: "FX_CONVERSION", currency: "AUD", amount: 75,
    toCurrency: "USD", toAmount: "49.8765" }), /换汇/);
  const later = csv("anotherID").activities.map(({ metadata, ...r }) => ({ ...r, metadata: { fx: metadata.fx } }));
  const duplicate = await save({ activities: later });
  assert.deepEqual([duplicate.imported, duplicate.unknown.length], [0, 2]);
  for (const fields of ["USD,20,AUD,,Completed", "AUD,20,AUD,14,Completed", "AUD,20,USD,14,Pending",
    "USD,20,AUD,-31,Completed", "AUD,0,USD,10,Completed", "AUD,10,US,12,Completed"]) {
    const result = await save(csv("invalid", fields));
    assert.deepEqual([result.imported, result.unknown.length], [0, 1]);
  }
  assert.equal((await save(csv("reverse", "USD,10,AUD,15,Completed"))).imported, 2);
  assert.equal((await view()).flows, 125);
});

test("Webull sync supplements API deposits with website FX, including on repeat or overlapping syncs", async t => {
  const { db } = fixture(t);
  const { createAccount, savePrice } = require("../out/ledger.cjs");
  const account = createAccount(db, "Webull", "AUD"), date = "2026-10-20";
  savePrice(db, "FX:USD/AUD", date, "1.5", "close");
  const deposit = { broker: "webull", brokerRecordId: "cash:d1", activityType: "DEPOSIT",
    date: date + "T12:00:00Z", currency: "AUD", amount: 300, symbol: "" };
  const pair = (id, website = true) => parseWebullCsv("Activity ID,Date,From Currency,From Amount,To Currency,To Amount,Status\n" +
    [id, date, "AUD,75,USD,50,Completed"].join(",")).activities.map(r => {
      delete r.metadata.webullFxCsv;
      if (website) r.metadata.webullExchange = { rate: "1AUD ≈ 0.6667USD" };
      return r;
    });
  const sync = (extra = [], web = pair("first"), commit = true) => {
    const report = { activities: [deposit, ...extra], audit: { warnings: [] } };
    mergeWebullFunds(report, { status: "loaded", activities: [
      { ...deposit, brokerRecordId: "funds:existing" }, ...web] });
    return batch(db, account, "webull", report, "sync", commit);
  };
  const preview = await sync([], undefined, false);
  assert.equal(preview.added, 3);
  assert.equal(preview.audit.webullExchangeCount, 1);
  assert.equal((await sync()).imported, 3);
  assert.equal((await sync()).imported, 0);
  assert.equal((await sync(pair("api", false))).imported, 0);
  assert.equal((await sync([], [...pair("first"), ...pair("next")])).imported, 2);
  const view = await dashboard(db, { ids: [account], date });
  assert.equal(view.flows, 300);
  assert.equal(view.fx.accounts[0].exchanges[0].usd, 100);
  const report = { activities: pair("native", false), audit: {} };
  mergeWebullFunds(report, { status: "partial", missing: ["deposits"], activities: pair("web") });
  assert.equal(report.activities.length, 2);
  assert.equal(report.webullFundsStatus, "partial");
});

test("manual Webull settlement uses actual amounts and cannot inflate net contribution", async t => {
  const { db } = fixture(t);
  const { createAccount, savePrice } = require("../out/ledger.cjs");
  const account = createAccount(db, "Webull", "AUD"), date = "2026-12-11";
  savePrice(db, "FX:USD/AUD", date, "1.5", "close");
  addManual(db, { account, date, type: "DEPOSIT", amount: "1200", currency: "AUD" });
  const fx = { account, date, type: "FX_CONVERSION", currency: "AUD", amount: "1000", toCurrency: "USD", toAmount: "650", reference: "fx1" };
  const id = addManual(db, fx);
  assert.throws(() => addManual(db, fx));
  assert.throws(() => addManual(db, { ...fx, reference: "" }), /换汇/);
  assert.throws(() => addManual(db, { ...fx, reference: "fx2", toCurrency: "AUD" }));
  const get = () => db.prepare("SELECT data FROM sp_events WHERE id=?").get(id).data;
  const metadata = JSON.parse(get()).metadata;
  assert.equal(metadata.fx.impliedRate, "0.65");
  const fromBroker = ["OUT", "IN"].map((leg, i) => ({ date, broker: "webull", brokerRecordId: "cash:fx1:" + leg,
    amount: i ? 650 : 1000, currency: i ? "USD" : "AUD", activityType: "TRANSFER_" + leg, symbol: "", metadata: { fx: metadata.fx } }));
  const duplicate = await batch(db, account, "webull", { activities: fromBroker }, "Webull");
  assert.deepEqual(duplicate.rows.map(row => row.status), ["review", "review"]);
  const partial = { ...fromBroker[0], brokerRecordId: "partial", metadata: { fx: { rateSource: "single_leg" } } };
  const skipped = await batch(db, account, "webull", { activities: [partial] }, "Webull", true);
  assert.deepEqual([skipped.imported, skipped.unknown.length], [0, 1]);
  const view = await dashboard(db, { date });
  assert.equal(view.flows, 1200);
  assert.equal(view.valuation.cash, 1175);
  // Weight actual amounts within each direction, even without a market close for every trade.
  addManual(db, { ...fx, amount: "250", toAmount: "150", reference: "fx-extra" });
  addManual(db, { ...fx, amount: "100", currency: "USD", toAmount: "156", toCurrency: "AUD", fee: "1", reference: "reverse" });
  const detail = (await dashboard(db, { date })).fx.accounts[0].exchanges;
  assert.deepEqual(detail, [
    { direction: "buy", count: 2, aud: 1250, usd: 800, grossRate: 1.5625, effectiveRate: 1.5625, difference: -50, fees: 0 },
    { direction: "sell", count: 1, aud: 156, usd: 101, grossRate: 1.56, effectiveRate: 156 / 101, difference: 6, fees: 1.5 },
  ]);
  amendEvent(db, { ...fx, prior: get(), id, reason: "Statement", toAmount: "651" });
  assert.equal((await dashboard(db, { date })).valuation.cash, 1156);
  deleteActivity(db, { id, account, prior: get(), deleteGroup: true });
  const afterDelete = await dashboard(db, { date });
  assert.equal(afterDelete.valuation.cash, 1179.5);
  assert.equal(afterDelete.rows.find(r => r.localCurrency === "USD").rawQuantity, "49");
});

test("Webull ASX IVV and NDQ with only ticker metadata automatically look through to companies", async (t) => {
  const { db } = fixture(t);
  const { createAccount, savePrice } = require("../out/ledger.cjs");
  const account = createAccount(db, "Webull", "AUD");
  const report = parseWebullCsv([
    "Trade ID,Symbol,Side,Quantity,Price,Date,Market",
    "1,IVV,BUY,2,100,2026-11-23,ASX",
    "2,NDQ,BUY,3,100,2026-11-23,ASX",
  ].join("\n"));
  await batch(db, account, "webull", report, "Webull", true);
  const listings = db.prepare("SELECT id, symbol, kind FROM sp_assets ORDER BY symbol").all();
  assert.deepEqual(listings.map((row) => [row.symbol, row.kind]), [["IVV", "EQUITY"], ["NDQ", "EQUITY"]]);
  for (const row of listings) savePrice(db, row.id, "2026-11-24", "100", "Fixture");

  const urls = {
    ivv: "https://www.blackrock.com/au/products/275304/fund/1478358644060.ajax?dataType=fund&fileName=IVV_holdings&fileType=csv",
    ndq: "https://www.betashares.com.au/files/csv/NDQ_Portfolio_Holdings.csv",
  };
  const received = t.mock.method(network, "request", async ({ url }) => {
    if (url === urls.ivv) return { status: 200, body: [
      '\uFEFFFund Holdings as of,"26-Nov-2026"',
      "Ticker,Name,Sector,Asset Class,Weight (%),Exchange,Currency,Market Currency",
      "IVV,ISHARES CORE S&P ETF TRUST,Financials,Equity,100,NYSE Arca,AUD,USD",
      'Fund Holdings as of,"25-Nov-2026"',
      "Ticker,Name,Sector,Asset Class,Weight (%),Exchange,Currency,Market Currency",
      "AAPL,APPLE,Information Technology,Equity,100,NASDAQ,AUD,USD",
    ].join("\n") };
    if (url === urls.ndq) return { status: 200, body: [
      "Betashares Portfolio Holdings,",
      "Fund ASX Code,NDQ",
      "Date,2026-11-25",
      "Ticker,Name,Asset Class,Sector,Country,Currency,Weight (%)",
      "AAPL UW,APPLE INC,Equities,Information Technology,United States,USD,100",
    ].join("\n") };
    throw Error("Unexpected ETF URL: " + url);
  });

  const before = await dashboard(db, { date: "2026-11-25" });
  assert.deepEqual(before.etfData.map(({ asset }) => [asset.symbol, asset.mic]).sort(), [
    ["IVV", "XASX"], ["NDQ", "XASX"],
  ]);
  for (const { asset } of before.etfData) await refreshFund(db, asset);
  assert.deepEqual(received.mock.calls.map(({ arguments: [request] }) => request.url).sort(), Object.values(urls).sort());

  const after = await dashboard(db, { date: "2026-11-25" });
  assert.deepEqual(after.etfData.map(({ asset, snapshot }) => [asset.symbol, snapshot.asOfDate]).sort(), [
    ["IVV", "2026-11-25"], ["NDQ", "2026-11-25"],
  ]);
  const apple = after.exposure.rows.find((row) => row.ticker === "AAPL");
  assert.equal(apple.viaEtfsAud, 500);
  assert.deepEqual(apple.sources.map((source) => source.etfSymbol).sort(), ["IVV", "NDQ"]);
  assert.equal(after.exposure.rows.some((row) => row.ticker === "IVV"), false);
});

test("holdings, allocation and gains use the latest eligible quote, including in pre-fix books", async (t) => {
  const { db } = fixture(t);
  const { createAccount, resolveAsset, savePrice } = require("../out/ledger.cjs");
  const account = createAccount(db, "IBKR", "USD");
  const asset = resolveAsset(db, { symbol: "ORCL", exchangeMic: "XNYS" }, "USD");
  const trade = { account, type: "BUY", currency: "USD", symbol: "ORCL", mic: "XNYS" };
  const friday = "2026-11-20", saturday = "2026-11-21";
  addManual(db, { account, date: friday, type: "DEPOSIT", currency: "USD", amount: 2000, reference: "deposit" });
  addManual(db, { ...trade, date: friday, price: 120, quantity: 8, reference: "first" });
  const fill = { broker: "ibkr", brokerRecordId: "fill-2", date: saturday, activityType: "BUY",
    currency: "USD", symbol: "ORCL", exchangeMic: "XNYS", unitPrice: 107, quantity: 2 };
  await batch(db, account, "ibkr", { activities: [fill] }, "Flex", true);
  savePrice(db, "FX:USD/AUD", friday, "1.5", "结单汇率");
  savePrice(db, asset, friday, "101.19", "Yahoo Finance 日收盘", 12);
  savePrice(db, asset, friday, "105", "Twelve Data", 25);
  assert.equal(db.prepare("SELECT count(*) AS n FROM sp_prices WHERE source='成交价'").get().n, 0);
  // Earlier versions persisted every execution as a quote, even on non-market days.
  savePrice(db, asset, saturday, "107", "成交价", 1);
  savePrice(db, asset, "2026-11-23", "110", "手工报价", 40);
  const view = (date) => dashboard(db, { ids: [account], date });
  const d = await view(saturday);
  const row = d.rows.find((r) => r.assetId === asset);
  assert.deepEqual([row.price, row.quoteSource, row.priceUpdatedAt, row.rawQuantity],
    ["101.19", "Yahoo Finance 日收盘", friday, "10"]);
  assert.deepEqual([row.nativeValue, row.costLocal, row.gainLocal, row.gainAud], [1011.9, 1174, -162.1, -243.15]);
  assert.equal(d.securities, 1517.85);
  assert.equal(d.portfolio.instrumentAllocation.find((r) => r.label === "ORCL").valueAud, d.securities);
  assert.equal((await view("2026-11-23")).rows.find((r) => r.assetId === asset).price, "110");

  db.prepare("DELETE FROM sp_prices WHERE asset=? AND day=? AND source=?").run(asset, friday, "Yahoo Finance 日收盘");
  assert.equal((await view(saturday)).rows.find((r) => r.assetId === asset).price, "105");
  db.prepare("DELETE FROM sp_prices WHERE asset=? AND source=?").run(asset, "Twelve Data");
  const missing = await view(saturday);
  const unquoted = missing.rows.find((r) => r.assetId === asset);
  assert.deepEqual([unquoted.price, unquoted.priceUpdatedAt, unquoted.nativeValue, unquoted.gainAud, missing.securities],
    [null, null, null, undefined, null]);
  assert.equal(unquoted.costLocal, 1174);
});

test("IBKR and Webull keep execution prices separate and share portfolio FX across accounts and returns", async t => {
  const { db } = fixture(t);
  const { createAccount, savePrice } = require("../out/ledger.cjs");
  const { portfolioReview, reviewDay } = require("../out/performance.cjs");
  const ib = createAccount(db, "IBKR"), webull = createAccount(db, "Webull");
  const start = "2026-11-20", buy = "2026-11-23", end = "2026-11-24";
  const ids = [ib, webull];
  for (const account of ids) addManual(db, { account, date: start, type: "DEPOSIT", currency: "AUD", amount: 200 });
  const xml = `<FlexStatement fromDate="20261123" toDate="20261124" baseCurrency="AUD"><Trades>
    <Trade assetCategory="CASH" symbol="USD.AUD" currency="AUD" ibExecID="fx" buySell="BUY"
      quantity="100" tradePrice="1.51" proceeds="-151" netCash="-152" ibCommission="-1" ibCommissionCurrency="AUD" tradeDate="20261123" />
    <Trade assetCategory="STK" symbol="XYZ" listingExchange="NYSE" currency="USD" ibExecID="buy" buySell="BUY"
      quantity="1" tradePrice="50" tradeDate="20261123" reportDate="20261123" fxRateToBase="1.48"/>
    </Trades><ConversionRates>
    <ConversionRate reportDate="20261123" fromCurrency="USD" toCurrency="AUD" rate="1.49"/>
    <ConversionRate reportDate="20261124" fromCurrency="USD" toCurrency="AUD" rate="1.58"/>
    </ConversionRates></FlexStatement>`;
  await batch(db, ib, "ibkr", detailedIbkr(xml), "Flex", true);
  assert.throws(() => addManual(db, { account: ib, date: buy, type: "FX_CONVERSION",
    currency: "AUD", amount: 151, toCurrency: "USD", toAmount: 100, fee: 1 }), /换汇/);
  addManual(db, { account: webull, date: buy, type: "FX_CONVERSION", currency: "AUD", amount: 154, toCurrency: "USD", toAmount: 100 });
  const csv = "Order ID,Symbol,Side,Quantity,Price,Date,Market,Exchange,Currency\nw1,XYZ,BUY,1,50,2026-11-23,US,NYSE,USD";
  await batch(db, webull, "webull", parseWebullCsv(csv), "Webull", true);
  const asset = db.prepare("SELECT id FROM sp_assets WHERE symbol='XYZ'").get().id;
  for (const date of [buy, end]) savePrice(db, asset, date, 50, "close");
  for (const date of [buy, end]) for (const index of ["SP500TR", "XNDX"])
    db.prepare("INSERT INTO sp_benchmark_levels VALUES(?,?,?,?)").run(index, date, 100, "fixture");
  const review = (selected = ids, from = buy) => portfolioReview(db, { ids: selected, from, to: end });
  // A missing common series may use this account's dated report, never another account's rate.
  assert.equal(reviewDay(db, { ids: [ib], date: end }).total, 206);
  assert.equal(reviewDay(db, { ids: [webull], date: end }).total, null);
  savePrice(db, "FX:USD/AUD", buy, 1.5, "Yahoo Finance", 10);
  savePrice(db, "FX:AUD/USD", end, 0.625, "Yahoo Finance", 6);
  const options = { ids, from: buy, to: end, current: true, now: Date.parse("2026-11-24T23:00:00Z") };
  const d = await dashboard(db, options);
  assert.deepEqual([d.valuation.total, d.portfolio.totalAud, d.valuation.cash, d.securities], [414, 414, 254, 160]);
  assert.deepEqual(review().money, { start: 400, flows: 0, end: 414, gain: 14 });
  assert.deepEqual(d.breakdown.parts, { unrealised: 0, realised: 0, income: 0, fees: -1, fx: 15 });
  assert.deepEqual(review().breakdown, d.breakdown);
  const accountFx = id => d.fx.accounts.find(row => row.id === id);
  assert.deepEqual(accountFx(ib).exchanges, [
    { direction: "buy", count: 1, aud: 152, usd: 100, grossRate: 1.51, effectiveRate: 1.52, difference: -1, fees: 1 },
  ]);
  assert.deepEqual(accountFx(webull).exchanges, [
    { direction: "buy", count: 1, aud: 154, usd: 100, grossRate: 1.54, effectiveRate: 1.54, difference: -4, fees: 0 },
  ]);
  assert.equal(accountFx(ib).reportedRate.price, "1.58");
  assert.equal(accountFx(webull).reportedRate, null);
  const { saveBrokerValue } = require("../out/ledger.cjs");
  saveBrokerValue(db, webull, { date: end, source: "Webull AU", base: "AUD", observedUsdAud: "1.53",
    cash: { AUD: 46, USD: 50 }, cashTotal: 122.5, securities: 76.5,
    positions: [{ symbol: "XYZ", currency: "USD", quantity: 1, price: 50 }] });
  const brokerView = await dashboard(db, options);
  assert.equal(brokerView.fx.accounts.find(row => row.id === webull).reportedRate.price, "1.53");
  assert.equal(brokerView.fx.accounts.find(row => row.id === webull).reportedValue.nav, 199);
  assert.equal(brokerView.valuation.total, 414);
  assert.equal(compareStatement(db, { account: webull, date: end, cash: { AUD: 46, USD: 50 }, nav: 199,
    positions: [{ symbol: "XYZ", currency: "USD", quantity: 1, mic: "XNYS" }] }).ok, true);
  assert.equal(d.result.period.end, d.valuation.total);
  assert.equal(d.holdings.cost, 160);
  assert.equal(d.holdings.securities.length, 1);
  assert.equal(d.holdings.openGain, 0);
  assert.deepEqual([d.fx.exposureUsd, d.fx.impact, d.fx.periodDifference], [200, 20, 0]);
  assert.deepEqual(d.currentMarket.recentCloseChange, { price: 0, fx: 20, total: 20 });
  assert.equal((await dashboard(db, { ids, date: end })).today.change, 20);
  for (const [id, total, periodFx] of [[ib, 208, 9], [webull, 206, 6]]) {
    const single = await dashboard(db, { ...options, ids: [id] });
    const fx = d.fx.accounts.find(a => a.id === id);
    assert.deepEqual([fx.holdingsImpact, fx.cashImpact, fx.periodGain], [5, 5, periodFx]);
    assert.equal(single.valuation.total, total);
    assert.equal(single.summary.endValue, total);
    assert.equal(review([id]).money.end, total);
    assert.equal(d.byAccount.find(a => a.id === id).valuation.total, total);
    assert.equal(review([id], end).breakdown.parts.fx, 10);
  }
  assert.equal(review(ids, end).metrics.portfolio.totalReturn.toFixed(8), (20 / 394).toFixed(8));
  assert.equal(review(ids, end).breakdown.parts.fx, 20);
  for (const index of ["SP500TR", "XNDX"])
    assert.equal(review(ids, end).metrics[index].totalReturn.toFixed(8), (1.6 / 1.5 - 1).toFixed(8));
  // Same date, opposite direction. Higher-priority manual evidence wins for both accounts.
  savePrice(db, "FX:USD/AUD", end, 1.55, "Yahoo Finance", 10);
  savePrice(db, "FX:AUD/USD", end, 0.5, "手工报价", 40);
  assert.equal(review().money.end, 494);
  assert.equal((await dashboard(db, options)).valuation.total, 494);
});

test("IBKR enriches a booked fill without changing its cash, uses separate execution and valuation rates, and isolates accounts", async (t) => {
  const { db } = fixture(t);
  const { createAccount, savePrice, saveBrokerValue } = require("../out/ledger.cjs");
  const ib = createAccount(db, "IBKR"), other = createAccount(db, "Other");
  const friday = "2026-11-20", saturday = "2026-11-21";
  const xml = (evidence) => `<FlexStatement fromDate="20261120" toDate="20261120" baseCurrency="AUD"><Trades>
    <Trade assetCategory="STK" symbol="XYZ" listingExchange="NYSE" currency="USD" ibExecID="fill1" tradeID="1"
      buySell="BUY" quantity="2" tradePrice="10" ibCommission="-1" tradeDate="20261120" reportDate="20261120"
      ${evidence ? 'fxRateToBase="1.5" closePrice="12"' : ''}/>
    <Trade assetCategory="CASH" symbol="AUD.USD" currency="USD" ibExecID="fx1" buySell="SELL"
      quantity="-35" tradePrice="0.6" proceeds="21" ibCommission="0" ibCommissionCurrency="AUD" tradeDate="20261120"
      reportDate="20261120" ${evidence ? 'fxRateToBase="1.5" notes="AFx"' : ''}/></Trades>
    ${evidence ? '<ConversionRates><ConversionRate reportDate="20261120" fromCurrency="USD" toCurrency="AUD" rate="1.52"/></ConversionRates>' : ''}
    </FlexStatement>`;
  for (const account of [ib, other]) {
    db.prepare("INSERT INTO sp_anchors VALUES(?,?,?,?)").run(account, "2026-11-19", "{}", '{"AUD":"0"}');
    addManual(db, { account, date: friday, type: "DEPOSIT", currency: "AUD", amount: 40, reference: "funds" });
  }
  const run = (source, write = false) => batch(db, ib, "ibkr", detailedIbkr(source), "Flex", write);
  await run(xml(false), true);
  const event = () => JSON.parse(db.prepare("SELECT data FROM sp_events WHERE account=? AND json_extract(data,'$.activityType')='BUY'").get(ib).data);
  const old = event();
  // A local annotation and stable ID must survive enrichment of a previously imported row.
  db.prepare("UPDATE sp_events SET data=? WHERE id=?").run(JSON.stringify({ ...old, comment: "local note", isUserModified: true }), old.id);
  savePrice(db, old.assetId, friday, "13", "Yahoo Finance 日收盘", 12);
  savePrice(db, "FX:USD/AUD", friday, "1.6", "YAHOO", 10);
  savePrice(db, "FX:AUD/USD", saturday, "0.625", "Yahoo Finance", 6);
  const view = (id, date = saturday) => dashboard(db, { ids: [id], date });
  assert.equal((await view(ib)).holdings.securities[0].cost, 33.6);
  const preview = await run(xml(true));
  assert.equal(preview.added, 0);
  assert.ok(preview.rows.some(r => r.status === "evidence"));
  assert.equal((await view(ib)).holdings.securities[0].cost, 33.6);
  await run(xml(true), true);
  assert.deepEqual([event().id, event().comment, event().isUserModified], [old.id, "local note", true]);
  assert.deepEqual([event().quantity, event().unitPrice, event().fee], [old.quantity, old.unitPrice, old.fee]);
  const d = await view(ib), h = d.rows.find(r => r.assetId === old.assetId);
  const { loadBook, accountSnapshot } = require("../out/flows.cjs");
  const statementRow = () => {
    const raw = loadBook(db);
    return accountSnapshot(raw, raw.accounts.find(a => a.id === ib), saturday).rows.find(r => r.assetId === old.assetId);
  };
  const reported = statementRow();
  assert.deepEqual([Number(reported.fx), reported.fxDate, reported.audValue], [1.52, friday, 36.48]);
  assert.match(reported.fxSource, /IBKR/);
  assert.deepEqual([h.rawQuantity, h.costAud, h.audValue, h.gainAud, d.cash], ["2", 33.6, 38.4, 4.8, 5]);
  assert.deepEqual([Number(h.fx), h.fxDate, h.priceUpdatedAt, Number(h.price)], [1.6, saturday, friday, 12]);
  assert.match(h.fxSource, /Yahoo/);
  const exchange = db.prepare("SELECT data FROM sp_events WHERE account=? AND json_extract(data,'$.activityType')='TRANSFER_OUT'").get(ib);
  assert.equal(JSON.parse(exchange.data).metadata.ibkrExecution.autoFx, true);
  const again = await run(xml(true), true);
  assert.deepEqual([again.imported, again.rows.length, again.priceEdits.length], [0, 0, 0]);
  addManual(db, { account:other, date:friday, type:"BUY", symbol:"XYZ", mic:"XNYS", currency:"USD", quantity:1, price:10, reference:"buy" });
  const second = (await view(other)).rows.find(r=>r.assetId === old.assetId);
  assert.deepEqual([Number(second.fx), Number(second.price), second.costAud], [1.6, 13, 16]);
  saveBrokerValue(db, ib, { date:saturday, base:"AUD", nav:"44", cashTotal:"5", cash:{AUD:"5",USD:"0"},
    positions:[{symbol:"XYZ",mic:"XNYS",currency:"USD",quantity:"2"}], source:"券商账户页面（手工核对）" });
  const reconciled = await view(ib);
  assert.deepEqual([reconciled.total, reconciled.securities, reconciled.itemizedTotal, reconciled.valuationDifference], [44,38.4,43.4,0.6]);
  assert.deepEqual(reconciled.valuation, { cash: 5, total: 43.4 });
  assert.equal(reconciled.portfolio.totalAud, 43.4);
  // A narrower export in a different base must preserve the verified historical AUD receipt.
  await run(xml(true).replace('baseCurrency="AUD"', 'baseCurrency="EUR"').replaceAll('fxRateToBase="1.5"', 'fxRateToBase="0.82"'), true);
  assert.equal(event().metadata.ibkrExecution.fxRateToBase, "1.5");
  assert.equal((await view(ib)).holdings.securities[0].cost, 33.6);
  const conflict = xml(true).replace("</ConversionRates>", '<ConversionRate reportDate="20261120" fromCurrency="USD" toCurrency="AUD" rate="1.55"/></ConversionRates>');
  assert.equal((await run(conflict)).priceWarnings.length, 1);
  assert.equal(Number(statementRow().fx), 1.52);
  await run(conflict, true);
  assert.equal(Number(statementRow().fx), 1.5);
  savePrice(db, "FX:USD/AUD", "2026-11-23", "1.62", "Yahoo Finance", 10);
  assert.equal(Number((await view(ib, "2026-11-23")).rows.find(r=>r.assetId===old.assetId).fx),1.62);
});

test("upgrading a book scopes legacy IBKR quotes without sharing them with a second broker", (t) => {
  const { db, book } = fixture(t);
  const { createAccount, savePrice, saveBrokerValue } = require("../out/ledger.cjs");
  const { loadBook, rate } = require("../out/flows.cjs");
  const ib = createAccount(db, "IBKR"), other = createAccount(db, "other broker");
  const date = "2026-11-20";
  saveBrokerValue(db, ib, { source:"IBKR Flex", date, base:"AUD", nav:"10", cash:{AUD:"10"}, positions:[] });
  savePrice(db, "FX:USD/AUD", date, "1.5", "IBKR 结单汇率", 30);
  savePrice(db, "FX:USD/AUD", date, "1.6", "Yahoo Finance", 10);
  db.exec("DROP TABLE sp_broker_prices");
  db.close();
  for (let opening = 0; opening < 2; opening++) {
    const upgraded = createBook(book, key);
    try {
      const loaded = loadBook(upgraded);
      assert.equal(rate(loaded, "USD", date, ib).price, "1.5");
      assert.equal(rate(loaded, "USD", date, other).price, "1.6");
      assert.equal(upgraded.prepare("SELECT count(*) AS n FROM sp_broker_prices").get().n, 1);
    } finally { upgraded.close(); }
  }
});

test("Flex repairs a verified cross-midnight date once without changing the fill or overwriting edits", async (t) => {
  const { db } = fixture(t);
  const { createAccount } = require("../out/ledger.cjs");
  const account = createAccount(db, "IBKR", "USD");
  const xml = `<FlexStatement><Trades><Trade symbol="ORCL" currency="USD" assetCategory="STK"
    listingExchange="NYSE" ibExecID="E1" tradeID="T1" buySell="BUY" quantity="2" tradePrice="107"
    dateTime="20261121;021639" tradeDate="20261120" /></Trades></FlexStatement>`;
  const report = detailedIbkr(xml);
  const old = detailedIbkr(xml.replace('tradeDate="20261120"', ""));
  const apply = (r, commit) => batch(db, account, "ibkr", r, "Flex", commit);
  await apply(old, true);
  const event = () => db.prepare("SELECT id,day,data FROM sp_events WHERE account=?").get(account);
  const before = event();
  const preview = await apply(report, false);
  assert.deepEqual(preview.rows.map((r) => [r.status, r.edits?.map((e) => e.label)]), [["update", ["日期"]]]);
  assert.equal(event().day, "2026-11-21");
  const conflict = await apply(detailedIbkr(xml.replace('tradePrice="107"', 'tradePrice="207"')), false);
  assert.equal(conflict.rows[0].status, "review");
  assert.equal((await apply(report, true)).updated, 1);
  assert.equal((await apply(report, true)).duplicate, 1);
  assert.deepEqual([event().day, event().id], ["2026-11-20", before.id]);
  assert.equal(db.prepare("SELECT count(*) AS n FROM sp_corrections WHERE event=?").get(before.id).n, 1);
  assert.equal(db.prepare("SELECT count(*) AS n FROM sp_events").get().n, 1);
  const corrected = JSON.parse(event().data);
  assert.deepEqual([corrected.quantity, corrected.unitPrice], ["2", "107"]);
  const other = createAccount(db, "Edited", "USD");
  await batch(db, other, "ibkr", old, "Flex", true);
  const edited = db.prepare("SELECT * FROM sp_events WHERE account=?").get(other);
  amendEvent(db, { account: other, id: edited.id, prior: edited.data, date: edited.day,
    reason: "Broker confirmation", quantity: "2", price: "108", fee: "0" });
  await batch(db, other, "ibkr", report, "Flex", true);
  const kept = db.prepare("SELECT day,data FROM sp_events WHERE id=?").get(edited.id);
  assert.deepEqual([kept.day, JSON.parse(kept.data).unitPrice], ["2026-11-21", "108"]);
});

test("IBKR Flex preview, import and repeat preserve broker identity", async (t) => {
  const { db } = fixture(t);
  await seedDemo(db);
  const r = detailedIbkr(demoXml);
  assert.equal(r.statement.positions.length, 2);
  assert.equal(r.statement.date, "2026-10-30");
  assert.equal((await batch(db, "demo-ibkr", "ibkr", r, "statement.xml", true)).imported, 1);
  assert.equal((await batch(db, "demo-ibkr", "ibkr", r, "statement.xml", true)).duplicate, 1);
  const d = await dashboard(db, { ids: ["demo-ibkr"] });
  assert.equal(d.total, 83700);
  assert.equal(compareStatement(db, { account: "demo-ibkr", ...r.statement }).ok, true);
});

test("average cost preserves reported fill order across midnight within a Flex trading day", async (t) => {
  const { db } = fixture(t);
  const { createAccount } = require("../out/ledger.cjs");
  const account = createAccount(db, "IBKR", "USD");
  const trades = [
    ["20261120;235500", "BUY", 2, 107], ["20261121;021639", "SELL", 1, 110], ["20261121;031500", "BUY", 1, 99],
  ].map(([time, side, qty, price], i) => `<Trade symbol="ORCL" tradeID="T${i}" currency="USD" assetCategory="STK"
    listingExchange="NYSE" dateTime="${time}" tradeDate="20261120" buySell="${side}" quantity="${qty}" tradePrice="${price}" />`);
  await batch(db, account, "ibkr", detailedIbkr("<FlexStatement>" + trades.join("") + "</FlexStatement>"), "Flex", true);
  const row = (await dashboard(db, { ids: [account], date: "2026-11-20" })).rows.find((r) => r.ticker === "ORCL");
  assert.deepEqual([row.rawQuantity, row.averageCost, row.price], ["2", 103, null]);
});
test("an unknown CSV row and changed broker amount remain pending", async (t) => {
  const { db } = fixture(t);
  await seedDemo(db);
  const emptyId = parseWebullCsv(demoCsv.replace("WB-DEMO-173,", " ,"));
  assert.equal(emptyId.unknown.length, 1);
  await batch(db, "demo-webull", "webull", parseWebullCsv(demoCsv), "sample.csv", true);
  const changed = await batch(
    db,
    "demo-webull",
    "webull",
    parseWebullCsv(demoCsv.replace(",10,44.00", ",15,44.00")),
    "correction.csv",
    true,
  );
  assert.equal(changed.unknown.length, 1);
  assert.equal(changed.imported, 0);
  assert.deepEqual(changed.rows.map((r) => [r.status, r.symbol, r.quantity, r.unitPrice]), [["review", "BHP", 15, 44]]);
  assert.deepEqual(changed.rows[0].edits.map((e) => [e.label, Number(e.before), Number(e.after)]), [["数量", 10, 15]]);
});

test("preview omits booked rows and keeps new and unresolved records by broker identity", async (t) => {
  const { db } = fixture(t);
  const { createAccount, saveBrokerValue } = require("../out/ledger.cjs");
  const id = createAccount(db, "Flex account");
  const deposit = { broker: "ibkr", brokerRecordId: "wire-a", activityType: "DEPOSIT", date: "2025-04-01", amount: 100, currency: "AUD" };
  const withdrawal = { ...deposit, brokerRecordId: "wire-b", activityType: "WITHDRAWAL", amount: 60 };
  const returned = { ...deposit, brokerRecordId: "wire-c", date: "2025-04-02", amount: 60 };
  const invalid = { ...deposit, brokerRecordId: "", amount: 30 };
  await batch(db, id, "ibkr", { activities: [deposit, withdrawal] }, "Flex", true);
  saveBrokerValue(db, id, {
    date: "2025-04-04", source: "手工结单", base: "AUD", cash: { AUD: "40" }, cashTotal: "40", nav: "40", positions: [],
  });
  db.exec("PRAGMA query_only=ON");
  const result = await batch(db, id, "ibkr", {
    activities: [deposit, returned, withdrawal, invalid], statement: { date: "2025-04-03", cash: {} },
  }, "Flex");
  assert.deepEqual(result.rows.map((r) => [r.type, r.amount, r.status]), [
    ["DEPOSIT", 60, "new"], ["DEPOSIT", 30, "review"],
  ]);
  assert.equal(result.duplicate, 2);
  assert.deepEqual(result.amountEdits, []);
  assert.equal(result.valueChange, null);
  assert.equal(result.previousValue.date, "2025-04-04");
  assert.equal(result.previousValue.nav, "40");
  assert.equal(result.statement.nav, undefined);
  assert.equal(result.prices, 0);
});

test("a revised broker record already booked under the same revision still exposes a changed amount", async (t) => {
  const { db } = fixture(t);
  const { createAccount } = require("../out/ledger.cjs");
  const id = createAccount(db, "Funding");
  const original = { broker: "ibkr", brokerRecordId: "wire-only", importRevision: "cash-v2", activityType: "DEPOSIT",
    date: "2025-03-18", currency: "AUD", amount: 120 };
  await batch(db, id, "ibkr", { activities: [original] }, "Flex", true);
  const same = await batch(db, id, "ibkr", { activities: [original] }, "Flex");
  assert.deepEqual(same.rows, []);
  const changed = await batch(db, id, "ibkr", { activities: [{ ...original, amount: 150 }] }, "Flex");
  assert.equal(changed.rows[0].status, "review");
  assert.deepEqual(changed.rows[0].edits.map((e) => [e.label, Number(e.before), e.after]), [["金额", 120, 150]]);
});
test("migration leaves original data intact and preserves decimal text, source IDs and preferences", async (t) => {
  const { dir } = fixture(t),
    source = path.join(dir, "wealth.db"),
    dest = path.join(dir, "target.sqlite"),
    s = new DatabaseSync(source);
  s.exec(`CREATE TABLE accounts(id,name,currency,is_active,tracking_mode);INSERT INTO accounts VALUES('a','Broker','AUD',1,'TRANSACTIONS');
    CREATE TABLE activities(id,account_id,activity_type,activity_date,currency,amount,source_record_id,is_user_modified);
    INSERT INTO activities VALUES('ev','a','DEPOSIT','2026-10-01','AUD','1234.567890123456789','broker-id',1);
    CREATE TABLE assets(id,display_code);CREATE TABLE addon_storage(addon_id,key,value);
    INSERT INTO addon_storage VALUES('portfolio-xray','rebalance.v1','{"schemaVersion":1,"tolerance":0.01,"targets":{"strategy:cash":1}}');`);
  s.close();
  const original = fs.readFileSync(source);
  const summary = migrate(source, dest, key);
  assert.equal(summary.activities, 1);
  assert.equal(summary.allocation, 1);
  const db = createBook(dest, key);
  try {
    const e = JSON.parse(db.prepare("SELECT data FROM sp_events").get().data);
    assert.equal(e.amount, "1234.567890123456789");
    assert.equal(e.isUserModified, true);
    assert.equal(e.sourceRecordId, "broker-id");
    assert.equal((await dashboard(db)).targets.tolerance, 0.01);
  } finally {
    db.close();
  }
  assert.deepEqual(fs.readFileSync(source), original);
  assert.throws(() => migrate(source, dest, key), /存在/);
});
test("a dual-broker batch rolls back both accounts when the second account is invalid", async (t) => {
  const { db } = fixture(t);
  await seedDemo(db);
  const first = { account: "demo-ibkr", broker: "ibkr", report: detailedIbkr(demoXml), source: "IBKR XML" };
  const second = {
    account: "unknown",
    broker: "webull",
    report: parseWebullCsv(demoCsv),
    source: "Webull CSV",
  };
  await assert.rejects(() => combinedBatch(db, [first, second], true));
  assert.equal((await batch(db, first.account, first.broker, first.report, first.source)).added, 1);
  second.account = "demo-webull";
  assert.equal((await combinedBatch(db, [first, second], true)).imported, 2);
  assert.equal((await combinedBatch(db, [first, second], true)).duplicate, 2);
});

test("a migrated IBKR fill with a local timestamp and booked amount is linked without another cash posting", async (t) => {
  const { db } = fixture(t);
  const { createAccount, resolveAsset, saveEvent } = require("../out/ledger.cjs");
  const { loadBook, positions } = require("../out/flows.cjs");
  const id = createAccount(db, "Test", "AUD");
  const assetId = resolveAsset(db, { symbol: "ABC", exchangeMic: "XASX" }, "AUD");
  const row = {
    broker: "ibkr",
    brokerRecordId: "exec-A",
    activityType: "BUY",
    currency: "AUD",
    symbol: "ABC",
    exchangeMic: "XASX",
    quantity: 2,
    unitPrice: 30,
    fee: 1,
    date: "2025-03-11T01:12:00Z",
    comment: "IBKR Flex trade 91001",
  };
  const old = {
    ...row,
    id: "prior",
    accountId: id,
    date: "2025-03-11T00:00:00Z",
    amount: "60",
    assetId,
    assetSymbol: "ABC",
    sourceSystem: "MANUAL",
    isUserModified: true,
    status: "POSTED",
  };
  saveEvent(db, old, true);
  const report = { activities: [row] };
  const linked = await batch(db, id, "ibkr", report, "Flex");
  assert.equal(linked.added, 0);
  assert.equal(linked.rows[0].status, "link");
  assert.equal((await batch(db, id, "ibkr", report, "Flex", true)).imported, 0);
  saveEvent(db, {
    ...old,
    id: "extra",
    amount: null,
    date: row.date,
    isUserModified: false,
    sourceSystem: "IBKR",
    sourceRecordId: "exec-A",
  });
  const tax = {
    broker: "ibkr",
    brokerRecordId: "tax-A",
    activityType: "TAX",
    date: row.date,
    comment: "ABC CASH DIVIDEND - US TAX",
    amount: 0.5,
    currency: "AUD",
    symbol: "",
    importRevision: "cash-semantics-v2",
  };
  saveEvent(db, { ...tax, id: "levy", accountId: id, sourceSystem: "IBKR", sourceRecordId: "tax-A" }, true);
  saveEvent(
    db,
    { ...tax, id: "legacy-income", accountId: id, activityType: "DIVIDEND", sourceSystem: "MANUAL" },
    true,
  );
  const fresh = { ...row, brokerRecordId: "exec-B", comment: "IBKR Flex trade 91002" };
  const input = { activities: [row, fresh, tax] };
  const before = db.prepare("SELECT data FROM sp_events WHERE id='extra'").get().data;
  const preview = await batch(db, id, "ibkr", input, "Flex");
  assert.equal(preview.repaired, 2);
  assert.equal(db.prepare("SELECT data FROM sp_events WHERE id='extra'").get().data, before);
  const first = await batch(db, id, "ibkr", input, "Flex", true);
  assert.equal(first.imported, 1);
  assert.equal(first.repaired, 2);
  assert.equal((await batch(db, id, "ibkr", input, "Flex", true)).repaired, 0);
  assert.equal(db.prepare("SELECT count(*) n FROM sp_corrections").get().n, 2);
  assert.equal(positions(loadBook(db), { id }, "2025-03-11").cash.get("AUD").toFixed(), "-122.5");
});

test("migrated FX fees are charged once when a legacy cash snapshot included the gross transfer", (t) => {
  const { db } = fixture(t);
  const { createAccount, saveEvent, putPref } = require("../out/ledger.cjs");
  const { loadBook, positions } = require("../out/flows.cjs");
  const id = createAccount(db, "Test", "AUD");
  putPref(db, "app", "migration", "{}");
  const day = "2025-04-23",
    event = { accountId: id, date: day, currency: "AUD", status: "POSTED" };
  saveEvent(db, { ...event, id: "fund", activityType: "DEPOSIT", amount: "100" }, true);
  saveEvent(
    db,
    {
      ...event,
      id: "conversion",
      activityType: "TRANSFER_OUT",
      amount: "20",
      fee: "2",
      metadata: { brokerSync: { broker: "ibkr", recordId: "fx-out" }, flow: { is_external: false }, fx: {} },
    },
    true,
  );
  const get = () => positions(loadBook(db), { id }, day).cash.get("AUD").toFixed();
  const anchor = db.prepare("INSERT OR REPLACE INTO sp_anchors VALUES(?,?,?,?)");
  anchor.run(id, day, "{}", '{"AUD":"80"}');
  assert.equal(get(), "78");
  anchor.run(id, day, "{}", '{"AUD":"78"}');
  assert.equal(get(), "78");
  anchor.run(id, day, "{}", '{"AUD":"300"}');
  assert.equal(get(), "300");
});

test("Webull website deposits enter the ledger once and surface an earlier matching deposit for review", async (t) => {
  const { db } = fixture(t);
  await seedDemo(db);
  const account = "demo-webull";
  const date = "2026-11-24";
  addManual(db, { account, date, type: "DEPOSIT", currency: "AUD", amount: "900", reference: "already-recorded" });
  const activity = (id, amount) => ({
    broker: "webull", brokerRecordId: "funds:" + id, activityType: "DEPOSIT",
    date: date + "T12:00:00Z", symbol: "", currency: "AUD", amount,
  });
  const report = {
    webullFundsStatus: "loaded",
    activities: [activity("matches-manual", 900), activity("new-deposit", 1300)],
  };

  const preview = await batch(db, account, "webull", report, "Webull");
  assert.equal(preview.webullFundsStatus, "loaded");
  assert.deepEqual(preview.rows.map(({ amount, status }) => [String(amount), status]), [["1300", "new"], ["900", "review"]]);
  assert.equal((await batch(db, account, "webull", report, "Webull", true)).imported, 1);
  assert.equal((await batch(db, account, "webull", report, "Webull", true)).imported, 0);
  const rows = db.prepare("SELECT count(*) AS n FROM sp_events WHERE account=? AND day=?").get(account, date);
  assert.equal(rows.n, 2);
});

test("a deleted deposit leaves cash and stays deleted on broker resync", async (t) => {
  const { db } = fixture(t);
  await seedDemo(db);
  const { loadBook, positions } = require("../out/flows.cjs");
  const account = "demo-webull";
  const date = "2026-11-24";
  const report = { webullFundsStatus: "loaded", activities: [{
    broker: "webull", brokerRecordId: "funds:void-test", activityType: "DEPOSIT",
    date: date + "T12:00:00Z", amount: 600, currency: "AUD", symbol: "",
  }] };
  const cash = () => Number(positions(loadBook(db), { id: account }, date).cash.get("AUD"));
  const before = cash();
  await batch(db, account, "webull", report, "Webull", true);
  const row = () => db.prepare("SELECT id,data FROM sp_events WHERE account=? AND day=?").get(account, date);
  const imported = row();
  assert.equal(cash() - before, 600);
  const deletion = { account, id: imported.id, prior: imported.data };
  deleteActivity(db, deletion);
  assert.equal(cash(), before);
  assert.equal(JSON.parse(row().data).sourceRecordId, "funds:void-test");
  assert.throws(() => deleteActivity(db, deletion), /重新加载/);
  assert.equal((await batch(db, account, "webull", report, "Webull", true)).imported, 0);
  assert.equal(cash(), before);
  assert.equal(JSON.parse(row().data).status, "VOID");
  assert.equal(db.prepare("SELECT prior FROM sp_corrections WHERE event=?").get(imported.id).prior, imported.data);
});

test("deleting one side of a linked transfer requires explicit group confirmation", async (t) => {
  const { db } = fixture(t);
  await seedDemo(db);
  const instrument = { currency: "AUD", date: "2026-11-24", amount: 50, group: "test-paired-transfer" };
  const first = addManual(db, { ...instrument, type: "TRANSFER_OUT", account: "demo-webull", reference: "paired-out" });
  const second = addManual(db, { ...instrument, type: "TRANSFER_IN", account: "demo-ibkr", reference: "paired-in" });
  const get = db.prepare("SELECT data FROM sp_events WHERE id=?");
  const deletion = { account: "demo-webull", id: first, prior: get.get(first).data };
  assert.throws(() => deleteActivity(db, deletion), /确认删除同组转账/);
  assert.equal(JSON.parse(get.get(second).data).status, "POSTED");
  deleteActivity(db, { ...deletion, deleteGroup: true });
  assert.equal(JSON.parse(get.get(first).data).status, "VOID");
  assert.equal(JSON.parse(get.get(second).data).status, "VOID");
});

test("a dated Webull snapshot values matched local holdings with broker marks even during a duplicate-only sync", async (t) => {
  const { db } = fixture(t);
  const { createAccount, resolveAsset, savePrice } = require("../out/ledger.cjs");
  const { accountSnapshot, loadBook } = require("../out/flows.cjs");
  const id = createAccount(db, "Webull", "AUD"),
    other = createAccount(db, "Other", "AUD"),
    day = "2025-04-23";
  const a = resolveAsset(db, { symbol: "ABC", exchangeMic: "XASX" }, "AUD");
  for (const key of [id, other])
    db.prepare("INSERT INTO sp_anchors VALUES(?,?,?,?)").run(
      key,
      day,
      JSON.stringify({ [a]: "2" }),
      '{"AUD":"12"}',
    );
  savePrice(db, a, day, "11", "YAHOO", 10);
  const observation = {
    date: day,
    source: "Webull AU",
    base: "AUD",
    cash: { AUD: "12" },
    positions: [{ symbol: "ABC", currency: "AUD", quantity: "2", price: "10" }],
    cashTotal: "12",
    securities: "20",
    nav: "32",
    unrealized: "-3",
  };
  const report = { activities: [], valuation: observation, statement: observation };
  const view = (key) => accountSnapshot(loadBook(db), { id: key, currency: "AUD" }, day);
  const first = await batch(db, id, "webull", report, "Webull", false);
  assert.equal(first.previousValue, null);
  assert.equal(first.valueChange, "value");
  assert.ok(first.amountEdits.some((e) => e.label === "现金余额" && e.before === null && e.after === "12"));
  assert.equal(view(id).total, 34);
  await batch(db, id, "webull", report, "Webull", true);
  assert.equal((await batch(db, id, "webull", report, "Webull")).valueChange, null);
  const again = { ...observation, observedAt: day + "T10:00:00Z" };
  const timeOnly = { activities: [], valuation: again, statement: again };
  assert.equal((await batch(db, id, "webull", timeOnly, "Webull")).valueChange, "time");
  assert.deepEqual((await batch(db, id, "webull", timeOnly, "Webull")).amountEdits, []);
  assert.equal((await batch(db, id, "webull", timeOnly, "Webull", true)).valueChange, "time");
  const stale = { ...again, observedAt: day + "T09:00:00Z" };
  assert.equal((await batch(db, id, "webull", { activities: [], valuation: stale }, "Webull")).valueChange, null);
  const fresh = { ...observation, observedAt: day + "T12:00:00Z", cashTotal: "0", cash: { AUD: "0" }, nav: "20" };
  const updated = await batch(db, id, "webull", { activities: [], valuation: fresh, statement: fresh }, "Webull");
  assert.equal(updated.valueChange, "value");
  assert.equal(updated.previousValue.nav, "32");
  assert.equal(updated.statement.cashTotal, "0");
  assert.deepEqual(updated.amountEdits.map(({ label, before, after }) => [label, before, after]),
    [["账户总额", "32", "20"], ["现金余额", "12", "0"]]);
  const nextDay = { ...again, date: "2025-04-24", cashTotal: "12.000", positions: [{ ...again.positions[0], quantity: "2.0" }] };
  assert.deepEqual((await batch(db, id, "webull", { activities: [], valuation: nextDay }, "Webull")).amountEdits, []);
  const holding = { ...again, observedAt: day + "T13:00:00Z", positions: [{ symbol: "XYZ", currency: "AUD", quantity: "4", price: "5" }] };
  const onlyHoldings = await batch(db, id, "webull", { activities: [], valuation: holding }, "Webull");
  assert.deepEqual(onlyHoldings.amountEdits.map(({ label, before, after }) => [label, before, after]),
    [["ABC 持仓数量", "2", 0], ["XYZ 持仓数量", 0, "4"], ["XYZ 持仓报价", null, "5"]]);
  assert.deepEqual([view(id).cash, view(id).securities, view(id).total], [12, 20, 32]);
  assert.equal(view(other).total, 34);
  db.prepare("UPDATE sp_anchors SET cash=? WHERE account=?").run('{"AUD":"13"}', id);
  assert.notEqual(view(id).total, 32);
});

test("a broker page NAV requires independently matched cash and holdings and keeps approximate P&L separate", (t) => {
  const { db } = fixture(t);
  const { createAccount, resolveAsset, savePrice } = require("../out/ledger.cjs");
  const { recordAccountValue } = require("../out/services.cjs");
  const { loadBook, accountSnapshot } = require("../out/flows.cjs");
  const id = createAccount(db, "Test", "AUD"),
    day = "2025-04-23";
  const assetId = resolveAsset(db, { symbol: "ABC", exchangeMic: "XASX" }, "AUD");
  db.prepare("INSERT INTO sp_anchors VALUES(?,?,?,?)").run(
    id,
    day,
    JSON.stringify({ [assetId]: "2" }),
    '{"AUD":"12"}',
  );
  savePrice(db, assetId, day, "11", "YAHOO", 10);
  const input = {
    account: id,
    date: day,
    cash: { AUD: "12" },
    positions: [{ symbol: "ABC", quantity: "2", currency: "AUD" }],
    nav: "32",
    unrealized: "-3",
    approximatePnl: true,
  };
  assert.throws(() => recordAccountValue(db, { ...input, cash: { AUD: "13" } }), /核齐/);
  assert.throws(() => recordAccountValue(db, { ...input, positions: [] }), /核齐/);
  recordAccountValue(db, input);
  const view = accountSnapshot(loadBook(db), { id, currency: "AUD" }, day);
  assert.deepEqual(
    [
      view.total,
      view.cash,
      view.securities,
      view.itemizedTotal,
      view.valuationDifference,
      view.unrealized,
      view.approximatePnl,
    ],
    [32, 12, 22, 34, -2, -3, true],
  );
  assert.equal(accountSnapshot(loadBook(db), { id, currency: "AUD" }, "2025-04-24").valuationSource, null);
});
test("manual corrections keep their original identity, evidence and protection against re-import", async (t) => {
  const { db } = fixture(t);
  await seedDemo(db);
  const a = "demo-webull";
  await batch(db, a, "webull", parseWebullCsv(demoCsv), "Webull.csv", true);
  const row = db
    .prepare("SELECT * FROM sp_events WHERE account=? AND json_extract(data,'$.activityType')='BUY'")
    .get(a);
  const args = {
    id: row.id,
    account: a,
    prior: row.data,
    reason: "corrected broker receipt",
    date: "2026-10-27",
    quantity: "12",
    price: "44",
    fee: "0",
  };
  amendEvent(db, args);
  assert.throws(() => amendEvent(db, args), /重新加载/);
  await batch(db, a, "webull", parseWebullCsv(demoCsv), "Webull.csv", true);
  const e = JSON.parse(db.prepare("SELECT data FROM sp_events WHERE id=?").get(row.id).data);
  assert.equal(e.quantity, "12");
  assert.equal(e.sourceRecordId, "WB-DEMO-173");
  assert.equal(e.isUserModified, true);
  assert.equal(db.prepare("SELECT reason FROM sp_corrections WHERE event=?").get(row.id).reason, args.reason);
});

test("dated share evidence reconciles independent fills, retains receipts and never supplies a purchase price", async (t) => {
  const { db } = fixture(t);
  const { createAccount, savePrice } = require("../out/ledger.cjs");
  const { recordHolding } = require("../out/services.cjs");
  const account = createAccount(db, "Broker");
  const on = "2026-10-16";
  const holding = {
    account,
    date: on,
    symbol: "IVV",
    mic: "XASX",
    currency: "AUD",
    quantity: "10",
    reference: "shares-10",
  };
  const asset = recordHolding(db, holding);
  savePrice(db, asset, on, 110, "结单市价");
  const view = () => dashboard(db, { ids: [account], date: on });
  let d = await view();
  assert.equal(d.total, null);
  assert.deepEqual(
    [d.securities, d.cash, d.holdings.gain, d.holdings.securities[0].cost],
    [1100, null, null, null],
  );
  addManual(db, {
    account,
    type: "DEPOSIT",
    date: "2026-10-10",
    currency: "AUD",
    amount: 1000,
    reference: "funds",
  });
  const buy = { ...holding, type: "BUY", date: "2026-10-12", price: "80" };
  addManual(db, { ...buy, quantity: 8, reference: "buy-eight" });
  d = await view();
  const comparison = { account, date: on, cash: { AUD: 360 }, positions: [{ symbol: "IVV", quantity: 10 }] };
  assert.equal(d.holdings.securities[0].quantity, "10");
  assert.equal(d.holdings.securities[0].cost, null);
  assert.equal(d.quantityReports[0].difference, "2");
  assert.equal(compareStatement(db, comparison).rows.find((r) => r.symbol === "IVV").delta, "-2");
  addManual(db, { ...buy, quantity: 2, reference: "buy-two" });
  d = await view();
  assert.equal(d.quantityReports[0].difference, "0");
  assert.deepEqual([d.holdings.securities[0].quantity, d.holdings.gain, d.cash], ["10", 300, 200]);
  assert.ok(compareStatement(db, { ...comparison, cash: { AUD: 200 } }).ok);
  const receipt = {
    ...holding,
    assetId: asset,
    costOnly: true,
    audCost: "810",
    reference: "documented-cost",
  };
  recordHolding(db, receipt);
  recordHolding(db, receipt);
  assert.equal((await view()).holdings.gain, 290);
  assert.equal(db.prepare("SELECT count(*) n FROM sp_holding_evidence").get().n, 2);
  addManual(db, { ...buy, type: "SELL", date: "2026-10-20", quantity: 10, reference: "sell" });
  assert.equal((await dashboard(db)).holdings.securities.length, 0);
  assert.equal((await dashboard(db)).quantityReports[0].reference, "shares-10");
});

test("a foreign holding needs native cost evidence to translate a legacy AUD-only receipt", async (t) => {
  const { db } = fixture(t);
  const { createAccount, savePrice } = require("../out/ledger.cjs");
  const { recordHolding } = require("../out/services.cjs");
  const account = createAccount(db, "Broker");
  const holding = { account, date: "2026-11-19", symbol: "ABC", mic: "XNYS", currency: "USD", quantity: "10" };
  const asset = recordHolding(db, { ...holding, audCost: "140", reference: "historical AUD cost" });
  const date = "2026-11-20";
  savePrice(db, asset, date, 10, "close");
  savePrice(db, "FX:USD/AUD", date, 1.6, "close");
  const view = () => dashboard(db, { ids: [account], date });
  const legacy = (await view()).rows.find(r => r.assetId === asset);
  assert.deepEqual([legacy.audValue, legacy.costAud, legacy.gainAud, legacy.costReceipt.historicalAud],
    [160, undefined, undefined, "140"]);
  recordHolding(db, { ...holding, assetId: asset, localCost: "100", costOnly: true, reference: "USD cost on statement" });
  const d = await view(), row = d.rows.find(r => r.assetId === asset);
  assert.deepEqual([row.costLocal, row.costAud, row.gainAud, row.gainRate, d.holdings.gain], [100, 160, 0, 0, 0]);
});

test("coverage counts securities by listing across accounts and does not net unrelated tickers", async (t) => {
  const { db } = fixture(t);
  const { createAccount, savePrice, resolveAsset, ALLOCATION, putPref } = require("../out/ledger.cjs");
  const { recordHolding } = require("../out/services.cjs");
  const { targetScope } = require("../out/flows.cjs");
  const a = createAccount(db, "IBKR"),
    b = createAccount(db, "Webull"),
    date = "2026-10-16";
  for (const [account, symbol, mic, quantity, cost] of [
    [a, "ONE", "XASX", 8, 480],
    [b, "ONE", "XASX", 2, 120],
    [a, "ONE", "XNYS", 3, 100],
    [b, "IVV", "XASX", 2, null],
  ]) {
    const id = recordHolding(db, {
      account,
      date,
      symbol,
      mic,
      currency: "AUD",
      quantity,
      audCost: cost,
      reference: mic + symbol,
    });
    savePrice(db, id, date, 100, "statement");
  }
  const d = await dashboard(db, { ids: [a, b], date });
  assert.equal(d.holdings.securities.length, 3);
  assert.equal(d.holdings.count, 2);
  assert.equal(d.holdings.gain, 600);
  assert.equal(d.securities, 1500);
  const merged = d.holdings.securities.find((r) => r.ticker === "ONE" && r.mic === "XASX");
  assert.deepEqual([merged.quantity, merged.gain, merged.rowIds.length], ["10", 400, 2]);
  assert.equal((await dashboard(db, { ids: [a, b], date, period: "ytd" })).holdings.gain, 600);
  assert.equal(targetScope(db, [b, a]), ALLOCATION);
  const key = "targets.instruments.v1";
  putPref(
    db,
    ALLOCATION,
    key,
    JSON.stringify({ schemaVersion: 1, tolerance: 0.05, targets: { "mic:XASX:IVV": 0.45 } }),
  );
  const one = await dashboard(db, { ids: [b], date });
  assert.equal(one.globalTargets.instruments.targets["mic:XASX:IVV"], 0.45);
  assert.deepEqual(one.instrumentTargets.targets, {});
});

test("legacy individual targets roll up to stocks and cash for their original account scope", async (t) => {
  const { db } = fixture(t);
  const { ALLOCATION, createAccount } = require("../out/ledger.cjs");
  await seedDemo(db);
  const old = { "mic:ARCX:IVV": 0.45, "mic:XNAS:AAPL": 0.25, "mic:XASX:BHP": 0.10, "cash:AUD": 0.15, "cash:USD": 0.05 };
  putPref(db, ALLOCATION, "targets.instruments.v1", JSON.stringify({ tolerance: 0.02, targets: old }));
  const view = (ids) => dashboard(db, { ids, date: "2026-10-30" });
  const first = await view("all");
  assert.deepEqual(first.targets.targets, { "mic:ARCX:IVV": 0.45, "strategy:individual-stocks": 0.35, "strategy:cash": 0.2 });
  assert.equal(first.targets.tolerance, 0.02);
  assert.deepEqual(first.instrumentTargets.targets, old);
  createAccount(db, "新增账户");
  assert.deepEqual((await view("all")).targets.targets, {});
  assert.deepEqual((await view(first.selected)).targets, first.targets);
});

test("an ambiguous import is confirmed for that broker record and account only", async (t) => {
  const { db } = fixture(t);
  const { createAccount, resolveAsset, rememberListing, listingMatch } = require("../out/ledger.cjs");
  const account = createAccount(db, "IBKR"),
    account2 = createAccount(db, "IBKR 2");
  const ny = resolveAsset(db, { symbol: "ABC", exchangeMic: "XNYS", name: "ABC New York" }, "USD");
  resolveAsset(db, { symbol: "ABC", exchangeMic: "XNAS", name: "ABC Nasdaq" }, "USD");
  const fill = {
    broker: "ibkr",
    brokerRecordId: "trade-123",
    date: "2026-10-16",
    activityType: "BUY",
    currency: "USD",
    symbol: "ABC",
    quantity: 1,
    unitPrice: 80,
  };
  const report = { activities: [fill] };
  const preview = await batch(db, account, "ibkr", report, "Flex");
  assert.equal(preview.choices[0].candidates.length, 2);
  await assert.rejects(batch(db, account, "ibkr", report, "Flex", true), /上市证券/);
  const choice = preview.choices[0];
  rememberListing(db, { ...choice, assetId: ny });
  assert.equal(listingMatch(db, { ...choice, account: account2 }).match, undefined);
  assert.equal(listingMatch(db, { ...choice, source: "webull" }).match, undefined);
  assert.equal(listingMatch(db, { ...choice, record: "another-fill" }).match, undefined);
  assert.equal((await batch(db, account, "ibkr", report, "Flex", true)).imported, 1);
  assert.equal((await batch(db, account, "ibkr", report, "Flex", true)).duplicate, 1);
  assert.equal(JSON.parse(db.prepare("SELECT data FROM sp_events").get().data).assetId, ny);
});

test("a priced security keeps its weight when a confirmed broker NAV covers another unpriced security", async (t) => {
  const { db } = fixture(t);
  const { createAccount, resolveAsset, savePrice } = require("../out/ledger.cjs");
  const account = createAccount(db, "Portfolio"), date = "2026-10-16";
  const ids = ["IVV", "ABC"].map((symbol) => resolveAsset(db, { symbol, exchangeMic:"XASX" }, "AUD"));
  db.prepare("INSERT INTO sp_anchors VALUES(?,?,?,?)").run(account, date,
    JSON.stringify({[ids[0]]:"10",[ids[1]]:"10"}), JSON.stringify({AUD:"200"}));
  savePrice(db, ids[0], date, 40, "statement");
  db.prepare("INSERT INTO sp_broker_values VALUES(?,?,?,?)").run(account, date, "券商结单",
    JSON.stringify({nav:1000,cash:{AUD:"200"},cashTotal:200,securities:800,
      positions:["IVV","ABC"].map((symbol) => ({symbol,quantity:"10",currency:"AUD",mic:"XASX"}))}));
  const d = await dashboard(db,{ids:[account],date});
  assert.equal(d.portfolio.totalAud,1000);
  assert.equal(d.portfolio.instrumentAllocation.find((r) => r.label === "IVV").weight,0.4);
  assert.equal(d.holdings.securities.find((r) => r.ticker === "ABC").value,null);
});
