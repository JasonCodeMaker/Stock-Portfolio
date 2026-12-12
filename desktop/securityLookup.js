import { day } from "./ledger.js";
import { closingDay, marketFor, shiftDay } from "./marketDays.js";
import { publicListing } from "./reviewMarket.js";

const EXCHANGES = {
  ASX: { mic: "XASX", market: "ASX", currency: "AUD" },
  NMS: { mic: "XNAS", market: "US", currency: "USD" },
  NGM: { mic: "XNAS", market: "US", currency: "USD" },
  NCM: { mic: "XNAS", market: "US", currency: "USD" },
  NYQ: { mic: "XNYS", market: "US", currency: "USD" },
  PCX: { mic: "ARCX", market: "US", currency: "USD" },
  ASE: { mic: "XASE", market: "US", currency: "USD" },
  BTS: { mic: "BATS", market: "US", currency: "USD" },
};

const VALID_KINDS = new Set(["EQUITY", "ETF"]);

function localDates(timeZone) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
}

function toYahooSymbol(symbol, market) {
  return market === "ASX"
    ? symbol.replace(/\.AX$/i, "") + ".AX"
    : symbol.replace(/[./ ]/g, "-");
}

function cleanSymbolFor(rawSymbol, market) {
  return market === "ASX" ? String(rawSymbol).replace(/\.AX$/i, "") : String(rawSymbol);
}

function candidateKey(c) {
  return `${c.symbol.toUpperCase()}|${c.mic}|${c.currency}`;
}

async function fetchJson(request, url) {
  const response = await request({ method: "GET", url });
  if (!response || response.status !== 200) {
    const err = new Error(`HTTP ${response?.status ?? 0}`);
    err.status = response?.status ?? 0;
    throw err;
  }
  return JSON.parse(response.body);
}

function chartCandidate(meta) {
  if (!meta || !VALID_KINDS.has(meta.instrumentType)) return null;
  const info = EXCHANGES[meta.exchangeName];
  if (!info) return null;
  const currency = info.market === "ASX" ? meta.currency || "AUD" : meta.currency;
  if (info.market === "US" && currency !== "USD") return null;
  const cleanSymbol = cleanSymbolFor(meta.symbol, info.market);
  return {
    assetId: null,
    symbol: cleanSymbol,
    yahooSymbol: meta.symbol || toYahooSymbol(cleanSymbol, info.market),
    name: meta.longName || meta.shortName || cleanSymbol,
    currency,
    mic: info.mic,
    market: info.market,
    kind: meta.instrumentType,
    source: "remote",
  };
}

// Broker imports already know the currency. Never use a fuzzy search hit to
// change the security or to choose between same-symbol ASX and US listings.
export async function lookupUsListing(symbol, request) {
  const ticker = toYahooSymbol(symbol, "US");
  if (!/^[A-Z0-9][A-Z0-9-]{0,15}$/.test(ticker)) return null;
  const data = await fetchJson(request, `https://query1.finance.yahoo.com/v8/finance/chart/${ticker}?range=5d&interval=1d`);
  const meta = data?.chart?.result?.[0]?.meta;
  if (meta?.symbol !== ticker || meta.currency !== "USD") return null;
  const candidate = chartCandidate(meta);
  return candidate?.market === "US" ? candidate : null;
}

function searchCandidate(quote) {
  if (!quote || !VALID_KINDS.has(quote.quoteType)) return null;
  const info = EXCHANGES[quote.exchange];
  if (!info) return null;
  const currency = info.market === "ASX" ? quote.currency || "AUD" : quote.currency || "USD";
  if (info.market === "US" && currency !== "USD") return null;
  const cleanSymbol = cleanSymbolFor(quote.symbol, info.market);
  return {
    assetId: null,
    symbol: cleanSymbol,
    yahooSymbol: quote.symbol || toYahooSymbol(cleanSymbol, info.market),
    name: quote.longname || quote.shortname || quote.longName || quote.shortName || cleanSymbol,
    currency,
    mic: info.mic,
    market: info.market,
    kind: quote.quoteType,
    source: "remote",
  };
}

/**
 * Search local assets and Yahoo Finance for equity/ETF security candidates.
 */
export async function lookupSecurity(db, query, request) {
  const trimmed = String(query || "").trim();
  if (!trimmed) return { candidates: [], error: null };

  const q = trimmed.toUpperCase();
  const like = `%${q}%`;
  const localRows = db
    ? db
        .prepare(
          `SELECT id, symbol, name, currency, mic, kind
           FROM sp_assets
           WHERE kind IN ('EQUITY', 'ETF')
             AND (upper(symbol) LIKE ? OR upper(name) LIKE ?)
           ORDER BY CASE WHEN upper(symbol) = ? THEN 0 ELSE 1 END, symbol ASC
           LIMIT 20`,
        )
        .all(like, like, q)
    : [];

  const localCandidates = localRows.map((row) => {
    const market = marketFor(row);
    return {
      assetId: row.id,
      symbol: row.symbol,
      yahooSymbol: toYahooSymbol(row.symbol, market),
      name: row.name,
      currency: row.currency,
      mic: row.mic,
      market,
      kind: row.kind,
      source: "local",
    };
  });

  const remoteCandidates = [];
  let hadFailure = false;

  if (typeof request === "function") {
    const chartUrls = [];
    if (q.endsWith(".AX")) {
      chartUrls.push(
        `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(q)}?range=5d&interval=1d`,
      );
    } else if (/^[A-Z0-9][A-Z0-9.\-/ ]{0,11}$/.test(q)) {
      const usSym = q.replace(/[./ ]/g, "-");
      const asxSym = `${q}.AX`;
      chartUrls.push(
        `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(usSym)}?range=5d&interval=1d`,
        `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(asxSym)}?range=5d&interval=1d`,
      );
    }

    if (chartUrls.length) {
      const settled = await Promise.allSettled(chartUrls.map((url) => fetchJson(request, url)));
      for (const res of settled) {
        if (res.status === "fulfilled") {
          const cand = chartCandidate(res.value?.chart?.result?.[0]?.meta);
          if (cand) remoteCandidates.push(cand);
        } else if (res.reason?.status !== 404) {
          hadFailure = true;
        }
      }
    }

    if (remoteCandidates.length === 0 && q.length >= 2) {
      try {
        const searchUrl = `https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(trimmed)}&quotesCount=8&newsCount=0`;
        const data = await fetchJson(request, searchUrl);
        for (const quote of data?.quotes || []) {
          const cand = searchCandidate(quote);
          if (cand) remoteCandidates.push(cand);
        }
      } catch {
        hadFailure = true;
      }
    }
  }

  const seen = new Set();
  const candidates = [];
  for (const cand of [...localCandidates, ...remoteCandidates]) {
    const key = candidateKey(cand);
    if (seen.has(key)) continue;
    seen.add(key);
    candidates.push(cand);
  }

  const error = remoteCandidates.length === 0 && hadFailure ? "offline" : null;
  return { candidates, error };
}

/**
 * Fetch the split-adjusted daily OHLC range for an asset on a given trading date.
 */
export async function dailyPriceRange(asset, date, request, { now } = {}) {
  const validDate = day(date);
  const market = marketFor(asset);
  const listing = publicListing(asset);
  if (!listing) return { status: "unsupported", date: validDate };
  if (closingDay(validDate, market) !== validDate) {
    return { status: "non-trading-day", date: validDate };
  }

  const today = new Date(now ?? Date.now()).toISOString().slice(0, 10);
  const url = new URL(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(listing.symbol)}`);
  url.search = new URLSearchParams({
    period1: String(Date.parse(shiftDay(validDate, -3)) / 1000),
    period2: String(Date.parse(shiftDay(today, 1)) / 1000),
    interval: "1d",
    events: "splits",
  }).toString();

  let data;
  try {
    const parsed = await fetchJson(request, url.toString());
    data = parsed?.chart?.result?.[0];
  } catch {
    return { status: "unavailable", date: validDate, reason: "offline" };
  }

  const meta = data?.meta;
  const currencyOk =
    meta?.currency === asset.currency ||
    (meta?.exchangeName === "ASX" && asset.currency === "AUD" && meta?.currency == null);
  if (
    meta?.symbol !== listing.symbol ||
    !listing.exchanges.includes(meta?.exchangeName) ||
    !VALID_KINDS.has(meta?.instrumentType) ||
    !meta?.exchangeTimezoneName ||
    !currencyOk
  ) {
    return { status: "unavailable", date: validDate, reason: "listing-mismatch" };
  }

  const timestamps = data?.timestamp;
  if (!Array.isArray(timestamps) || !timestamps.length) {
    return { status: "unavailable", date: validDate, reason: "missing-ohlc" };
  }

  const dates = localDates(meta.exchangeTimezoneName);
  const idx = timestamps.findIndex((stamp) => dates.format(stamp * 1000) === validDate);
  if (idx === -1) {
    return { status: "unavailable", date: validDate, reason: "missing-ohlc" };
  }

  const quote = data.indicators?.quote?.[0];
  const rawLow = quote?.low?.[idx];
  const rawHigh = quote?.high?.[idx];
  const rawOpen = quote?.open?.[idx];
  const rawClose = quote?.close?.[idx];
  if (rawLow == null || rawHigh == null || rawLow <= 0 || rawHigh <= 0) {
    return { status: "unavailable", date: validDate, reason: "missing-ohlc" };
  }

  let factor = 1;
  for (const s of Object.values(data.events?.splits || {})) {
    const splitDate = dates.format(s.date * 1000);
    if (splitDate > validDate) {
      factor *= Number(s.numerator) / Number(s.denominator);
    }
  }

  const low = rawLow * factor;
  const high = rawHigh * factor;
  const open = rawOpen != null ? rawOpen * factor : null;
  const close = rawClose != null ? rawClose * factor : null;

  return {
    status: "ok",
    date: validDate,
    low,
    high,
    open,
    close,
    currency: asset.currency || (meta.exchangeName === "ASX" ? "AUD" : "USD"),
    splitAdjusted: factor !== 1,
    splitFactor: factor,
  };
}
