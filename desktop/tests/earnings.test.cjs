const { test } = require("node:test");
const assert = require("node:assert/strict");
const { randomBytes } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { createBook, putPref, ALLOCATION } = require("../out/ledger.cjs");
const { earningsCalendar, heldCompanies, reconcileReleases } = require("../out/earnings.cjs");
const { parseYahoo, parseAsx, parseStatistics, parseAustralianDates } = require("../out/earningsSources.cjs");
const { displayDay, monthDays, shiftMonth } = require("../out/earningsDates.cjs");
const { seedDemo } = require("../out/demo.cjs");

const now = Date.parse("2026-12-12T01:00Z");
const ids = ["demo-ibkr", "demo-webull"];
async function book(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "earnings-test-"));
  const db = createBook(path.join(dir, "book.sqlite"), Buffer.from("raw:" + randomBytes(32).toString("hex")));
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  await seedDemo(db);
  return db;
}

function quote({ symbol = "AAPL", next = "2027-01-28", estimate = true, raw = 1801170000 } = {}) {
  const body = JSON.stringify({ quoteSummary: { result: [{
    price: { symbol, exchange: "NMS", currency: "USD", quoteType: "EQUITY" },
    calendarEvents: { earnings: { isEarningsDateEstimate: estimate, earningsDate: [{ fmt: next, raw }],
      earningsCallDate: [{ fmt: "2027-01-29" }] } },
    earnings: { earningsChart: { quarterly: [{ fiscalQuarter: "3Q2026",
      reportedDate: { raw: 1785443428, fmt: "2026-07-30" }, periodEndDate: { fmt: "2026-06-30" } }] } },
  }] } });
  return '<script data-sveltekit-fetched data-url="/finance/quoteSummary/AAPL?modules=calendarEvents">' +
    JSON.stringify({ body }) + "</script>";
}

test("month boundaries, leap years and Brisbane date projection", () => {
  assert.deepEqual([shiftMonth("2026-12", -12), shiftMonth("2026-12", 6)], ["2025-12", "2027-06"]);
  assert.ok(monthDays("2024-02").includes("2024-02-29"));
  assert.equal(monthDays("2026-08").length, 42);
  assert.equal(monthDays("2027-02").length, 28);
  assert.equal(displayDay({ instant: "2026-12-31T21:30:00Z" }), "2027-01-01");
  assert.equal(displayDay({ marketDay: "2026-12-31", session: "after" }), "2026-12-31");
});

test("US report timestamp crosses midnight, forecasts and calls cannot invent an exact time", () => {
  const listing = { symbol: "AAPL", exchanges: ["NMS"] };
  const [released, estimated] = parseYahoo(quote(), listing);
  assert.equal(displayDay(released), "2026-07-31");
  assert.equal(released.session, "after");
  assert.equal(released.period, "3Q2026");
  assert.equal(estimated.status, "estimated");
  assert.equal(estimated.instant, null);
  assert.equal(estimated.session, "after");
  assert.equal(displayDay(estimated), "2027-01-28");
  const confirmed = parseYahoo(quote({ estimate: false, raw: 1801171800 }), listing)[1];
  assert.equal(confirmed.status, "confirmed");
  assert.equal(displayDay(confirmed), "2027-01-29");
  assert.throws(() => parseYahoo(quote({ symbol: "MSFT" }), listing));
  assert.throws(() => parseYahoo(quote(), { ...listing, exchanges: ["ASX"] }));
  assert.throws(() => parseYahoo("<html></html>", listing));
  const fallback = parseStatistics('rel="canonical" href="example" dates:{text:"The next estimated earnings date is Thursday, January 28, 2027, after market close.",data:[{id:"earningsdate",title:"Earnings Date",value:"Jan 28, 2027"', "example");
  assert.equal(fallback[0].marketDay, "2027-01-28");
  assert.equal(fallback[0].session, "after");
});

test("ASX results use Sydney summer time, exclude slide decks and merge duplicate notices", () => {
  const notice = (heading, time) => '<tr><td>17/02/2026<br>' + time +
    '</td><td><a href="displayAnnouncement.do">' + heading + '<br></a></td></tr>';
  const rows = parseAsx("BHP (BHP)" + notice("Half Yearly Report and Accounts", "8:38 am") +
    notice("HY2026 Results Presentation", "8:20 am") + notice("Appendix 4D", "8:40 上午"), "BHP");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].instant, "2026-02-16T21:38:00.000Z");
  assert.equal(displayDay(rows[0]), "2026-02-17");
  assert.equal(rows[0].status, "reported");
  const calendar = parseAustralianDates('<h2 class="calendar-date">16 February 2027</h2>' +
    '<tr><td><span class="section-tag">CBA</span></td><td>Quarterly report</td></tr>' +
    '<tr><td><span class="section-tag"><a href="/">BHP</a></span></td><td>Half-year report</td></tr>');
  assert.equal(calendar.size, 1);
  assert.equal(calendar.get("BHP")[0].status, "estimated");
  assert.equal(calendar.get("BHP")[0].marketDay, "2027-02-16");
});

test("companies combine share classes and accounts without collisions between markets", () => {
  const assets = ["GOOG","GOOGL","GOOG","BHP"].map(symbol => ({ mic:"XNAS", currency:"USD", symbol }));
  assets.push({ mic:"XASX", currency:"AUD", symbol:"BHP" });
  const groups = heldCompanies(assets);
  assert.equal(groups.length, 3);
  assert.deepEqual(groups[0].tickers, ["GOOG","GOOGL"]);
  assert.equal(groups[0].company, "Alphabet");
  assert.equal(groups[2].listing.symbol, "BHP.AX");
});

test("new schedules replace predictions, releases win, old history is bounded", () => {
  const previous = { events: [
    { marketDay: "2025-11-30", status: "reported" }, { marketDay: "2026-12-05", status: "reported" },
    { marketDay: "2027-03-06", status: "estimated" },
  ] };
  const result = { events: [
    { marketDay: "2026-12-07", status: "estimated" }, { marketDay: "2027-03-07", status: "confirmed" },
    { marketDay: "2027-07-01", status: "estimated" },
  ] };
  assert.deepEqual(reconcileReleases(previous, result, now).events.map(e => e.marketDay), ["2026-12-05", "2027-03-07"]);
});

test("a secondary forecast cannot displace a confirmed release and a corrected quarter appears once", () => {
  const previous = { events: [
    { marketDay: "2026-10-27", status: "reported", period: "3Q2026" },
    { marketDay: "2027-01-28", status: "confirmed" },
  ] };
  const result = { partial: true, events: [
    { marketDay: "2026-10-28", status: "reported", period: "3Q2026" },
    { marketDay: "2027-01-27", status: "estimated" },
  ] };
  const rows = reconcileReleases(previous, result, now).events;
  assert.deepEqual(rows.map(e => e.marketDay), ["2026-10-28", "2027-01-28"]);
  assert.equal(rows[1].status, "confirmed");
});

test("account filters include today's stocks only, honour type overrides and exclude closed holdings", async t => {
  const db = await book(t);
  const read = accounts => earningsCalendar(db, { ids: accounts, now });
  assert.deepEqual((await read(ids)).pending.map(e => e.tickers[0]).sort(), ["AAPL", "BHP"]);
  assert.deepEqual((await read(ids.slice(0,1))).pending[0].tickers, ["AAPL"]);
  assert.equal((await read([])).count, 0);
  db.prepare("INSERT INTO sp_anchors VALUES(?,?,?,?)").run("demo-ibkr", "2026-12-01", '{"aapl":"0"}', "{}");
  assert.equal((await read(ids)).count, 1);
  putPref(db, ALLOCATION, "settings.v1", JSON.stringify({ schemaVersion: 1, typeOverrides: { bhp: "etf" } }));
  assert.equal((await read(ids)).count, 0);
});

test("local cache, manual refresh, offline retention and concurrent re-entry", async t => {
  const db = await book(t);
  let requests = 0;
  const options = { ids: ["demo-ibkr"], now, fetch: async (url, init) => {
    requests++;
    assert.equal(url, "https://finance.yahoo.com/quote/AAPL/");
    assert.equal(init.credentials, "omit");
    return new Response(quote());
  } };
  assert.equal((await earningsCalendar(db, options)).pending.length, 1);
  assert.equal(requests, 0);
  const [loaded] = await Promise.all([1,2].map(() => earningsCalendar(db, { ...options, refresh:true })));
  assert.equal(requests, 1);
  assert.equal(loaded.events.length, 2);
  assert.equal(loaded.pending.length, 0);
  assert.deepEqual((await earningsCalendar(db, options)).events, loaded.events);
  await earningsCalendar(db, { ...options, refresh:true });
  assert.equal(requests, 2);
  const offline = await earningsCalendar(db, { ...options, now: now+60000, refresh:true, fetch: async () => { throw Error("offline"); } });
  assert.deepEqual(offline.events, loaded.events);
  assert.equal(offline.stale, true);
  assert.equal(offline.updatedAt, loaded.updatedAt);
  assert.equal((await earningsCalendar(db, { ...options, demo:true, refresh:true })).demo, true);
  assert.equal(requests, 2);
});
