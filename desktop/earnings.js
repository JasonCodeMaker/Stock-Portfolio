import { canonicalCompanyIdentity, usListingKey } from "./allocation/domain/identifiers";
import { directStocks } from "./flows.js";
import { preference, putPref, json } from "./ledger.js";
import { marketFor, shiftDay } from "./marketDays.js";
import { publicListing } from "./reviewMarket.js";
import { displayDay, exchangeZones, localDay, shiftMonth } from "./earningsDates.js";
import { earningsSources } from "./earningsSources.js";

const scope = "earnings.v1";
const inflight = new WeakMap();

export function heldCompanies(stocks) {
  const companies = new Map();
  for (const stock of stocks) {
    const ticker = stock.symbol.trim().toUpperCase();
    const asset = marketFor(stock) === "WEEKDAY" && usListingKey(stock) ? { ...stock, mic: "NASDAQ" } : stock;
    const listing = publicListing(asset);
    const market = listing && /^[A-Z0-9][A-Z0-9.-]{0,23}$/.test(listing.symbol) &&
      asset.currency === (marketFor(asset) === "US" ? "USD" : "AUD") ? marketFor(asset) : null;
    const issuer = market === "US" ? canonicalCompanyIdentity({ symbol: ticker }) : null;
    const id = issuer?.key ?? (market ? market + ":" + listing.symbol : "unknown:" + asset.id);
    if (!companies.has(id)) companies.set(id, { id, company: issuer?.label ?? stock.name ?? ticker, tickers: [], market, listing });
    const group = companies.get(id);
    if (!group.tickers.includes(ticker)) group.tickers.push(ticker);
  }
  return [...companies.values()];
}

function windowFor(today) {
  const month = today.slice(0, 7);
  return { start: shiftMonth(month, -12) + "-01", end: shiftMonth(month, 7) + "-01" };
}

// Preserve verified releases when a provider rolls its history forward. A new
// schedule replaces the old prediction, even when the company moved the date.
export function reconcileReleases(previous, result, now) {
  const fetchedAt = new Date(now).toISOString();
  const { start, end } = windowFor(localDay(now));
  const history = new Map();
  const schedule = new Map();
  const merge = (event, fresh) => {
    const day = displayDay(event);
    if (day < start || day >= end) return;
    const value = fresh ? { ...event, fetchedAt } : event;
    if (event.status === "reported") {
      // A corrected release date for an identified fiscal quarter replaces
      // the prior date. Half/year labels alone do not identify a fiscal year.
      const key = event.periodEnd || (/^[1-4]Q\d{4}$/.test(event.period) ? event.period : event.marketDay);
      history.set(key, value);
    } else if (fresh || result.scheduleFailed) {
      schedule.set(event.marketDay, value);
    }
  };
  for (const item of previous?.events ?? []) merge(item, false);
  for (const item of result.events) merge(item, true);
  // A secondary estimate must not displace a confirmed date during an outage.
  if (result.partial && !result.scheduleFailed) {
    for (const prior of previous?.events ?? []) {
      if (prior.status !== "confirmed" || displayDay(prior) < localDay(now)) continue;
      for (const [date, candidate] of schedule) {
        if (candidate.status === "estimated" && Math.abs(Date.parse(date) - Date.parse(prior.marketDay)) < 21 * 86400000) {
          schedule.delete(date);
          schedule.set(prior.marketDay, prior);
        }
      }
    }
  }
  for (const event of history.values()) {
    schedule.delete(event.marketDay);
    // A forecast may be a few days off. The company announcement wins.
    for (const [date, expected] of schedule) {
      if (expected.status === "estimated" && Math.abs(Date.parse(date) - Date.parse(event.marketDay)) < 21 * 86400000)
        schedule.delete(date);
    }
  }
  return { fetchedAt, stale: !!result.partial, events: [...history.values(), ...schedule.values()] };
}

function sample(company, today) {
  const month = today.slice(0, 7);
  const isUS = company.market === "US";
  const day = month + (isUS ? "-19" : "-08");
  const instant = isUS ? day + "T21:30:00Z" : null;
  const past = day < today;
  const events = [{ marketDay: day, instant, status: past ? "reported" : isUS ? "confirmed" : "estimated",
    session: isUS ? "after" : "before", period: isUS ? null : "half" }];
  if (past) events.push({ marketDay: shiftMonth(month, isUS ? 3 : 6) + "-12", status: "estimated", session: "unknown" });
  return { events };
}

function cache(db, key) {
  const raw = preference(db, scope, key);
  try {
    const value = json(raw, null);
    return Array.isArray(value?.events) && value.events.every(e => typeof e?.marketDay === "string" &&
      (!e.instant || Number.isFinite(Date.parse(e.instant)))) ? value : null;
  } catch {
    // A damaged cache must be replaceable on the next refresh.
    return null;
  }
}

// Re-entering during the same network request shares the fetch. A different
// ledger or account never inherits the other ledger's holdings or cached rows.
function refreshCompany(db, company, provider, now) {
  if (!inflight.has(db)) inflight.set(db, new Map());
  const pending = inflight.get(db);
  const key = company.id;
  if (!pending.has(key)) {
    const request = provider(company).then(result => {
      const next = reconcileReleases(cache(db, key), result, now);
      putPref(db, scope, key, JSON.stringify(next));
    }).finally(() => pending.delete(key));
    pending.set(key, request);
  }
  return pending.get(key);
}

export async function earningsCalendar(db, { ids, demo = false, refresh = false, fetch, now = Date.now() }) {
  const today = localDay(now);
  const companies = heldCompanies(await directStocks(db, Array.isArray(ids) ? ids : [], today));
  const autoUpdate = preference(db, "app", "market.autoUpdate") !== "0";
  const failed = new Set();
  if (refresh && !demo) {
    const provider = earningsSources(fetch, today);
    const queue = companies.filter(item => item.market);
    const worker = async () => {
      while (queue.length) {
        const company = queue.shift();
        try {
          await refreshCompany(db, company, provider, now);
        } catch {
          failed.add(company.id);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(queue.length, 3) }, worker));
  }
  const { start, end } = windowFor(today);
  const events = [], pending = [], timestamps = [];
  let stale = failed.size > 0;
  for (const item of companies) {
    const { id, market, tickers, company } = item;
    const record = market && (demo ? sample(item, today) : cache(db, id));
    const identity = { company, tickers, market };
    if (record?.fetchedAt) timestamps.push(record.fetchedAt);
    if (record?.stale) stale = true;
    let scheduled = false;
    for (const event of record?.events ?? []) {
      const date = displayDay(event);
      if (date < start || date >= end) continue;
      let status = event.status;
      if (status !== "reported") {
        const currentDay = event.instant ? today : localDay(now, exchangeZones[market]);
        if (date < currentDay) {
          if (date < shiftDay(currentDay, -1)) continue;
          status = "unverified";
        } else scheduled = true;
      }
      events.push({ ...event, ...identity, status });
    }
    if (!scheduled) pending.push({ ...identity, fetchedAt: record?.fetchedAt });
  }
  events.sort((a, b) => displayDay(a).localeCompare(displayDay(b)) ||
    (a.instant ?? "~").localeCompare(b.instant ?? "~") || a.tickers[0].localeCompare(b.tickers[0]));
  return { events, pending, demo, autoUpdate, count: companies.length, stale, updatedAt: timestamps.sort()[0] ?? null };
}
