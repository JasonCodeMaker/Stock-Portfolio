import type { BrokerActivity } from "./types";

export const WEBULL_ASX_REVISION = "webull-listing-v2";
export const WEBULL_US_REVISION = "webull-us-v3";

type Row = Record<string, unknown>;
const text = (v: unknown) => typeof v === "string" ? v.trim() : "";
const upper = (v: unknown) => text(v).toUpperCase();

const venues = new Map<string, string>([
  ["ASX", "XASX"], ["XASX", "XASX"],
  ["NASDAQ", "XNAS"], ["NSQ", "XNAS"], ["XNAS", "XNAS"],
  ["NYSE", "XNYS"], ["NYS", "XNYS"], ["XNYS", "XNYS"],
  ["NYSEARCA", "ARCX"], ["ARCA", "ARCX"], ["ARCX", "ARCX"],
  ["NYSEAMERICAN", "XASE"], ["AMEX", "XASE"], ["XASE", "XASE"],
  ["BATS", "BATS"], ["CBOEBZX", "BATS"],
]);

// Webull assigns 20:00–23:59 ET to the following trade date. Shift the New York
// day boundary by four hours, including the winter hour when 19:00 ET is already UTC midnight.
const easternDate = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" });
export function usTradeDate(timestamp: string, reported = "") {
  const explicit = /^\d{4}-\d{2}-\d{2}$/.test(reported) ? reported : null;
  const instant = Date.parse(timestamp);
  const tradingDay = explicit ?? (Number.isFinite(instant) && /(?:Z|[+-]\d\d:?\d\d)$/i.test(timestamp)
    ? easternDate.format(instant + 4 * 3600000) : null);
  return tradingDay && !timestamp.startsWith(tradingDay) ? tradingDay + "T12:00:00Z" : timestamp;
}

export function webullSymbol(raw: string) {
  return upper(raw).replace(/\.(AX|AU|US)$/, "");
}

export function webullKind(row: Row) {
  const category = upper(row.sub_category ?? row.subCategory ?? row.security_type ?? row.securityType);
  if (category === "ETF" || upper(row.instrument_type ?? row.instrumentType) === "ETF") return "ETF";
  if (category === "COMMON_STOCK" || category === "PREFERRED_STOCK") return "EQUITY";
  if (/\bETF\b|EXCHANGE[- ]TRADED FUND/i.test(text(row.name ?? row.symbol_name ?? row.symbolName))) return "ETF";
  // EQUITY/STOCK is the order family, which also includes ETFs.
  return undefined;
}

// Only the fill, its detail and position evidence can establish the market.
// A US catalog hit alone says nothing about which IVV the customer bought.
export function webullSecurity(raw: string, rows: Row[]) {
  const currencies = new Set<string>(), mics = new Set<string>();
  const addMarket = (value: unknown) => {
    const market = upper(value).replace(/[\s_-]/g, "");
    const mic = venues.get(market);
    if (mic) mics.add(mic);
    if (mic === "XASX" || ["AU", "AUS", "AUSTRALIA", "AUSTOCK"].includes(market)) currencies.add("AUD");
    else if (mic || ["US", "USA", "UNITEDSTATES", "USSTOCK"].includes(market)) currencies.add("USD");
  };
  if (/\.(AU|AX)$/i.test(raw)) currencies.add("AUD");
  if (/\.US$/i.test(raw)) currencies.add("USD");
  for (const r of rows) {
    for (const code of [r.trade_currency, r.tradeCurrency, r.currency, r.currency_code, r.currencyCode]) {
      if (upper(code)) currencies.add(upper(code));
    }
    for (const field of [r.exchange_code, r.exchangeCode, r.exchange, r.mic, r.market, r.market_code, r.marketCode, r.category, r.instrument_type, r.instrumentType]) addMarket(field);
  }
  const symbol = webullSymbol(raw);
  if (!symbol || currencies.size !== 1 || mics.size > 1) return null;
  const [currency] = currencies;
  if (!["AUD", "USD"].includes(currency)) return null;
  const exchangeMic = currency === "AUD" ? "XASX" : mics.values().next().value;
  const symbolName = rows.map(r => text(r.name ?? r.symbol_name ?? r.symbolName)).find(Boolean);
  const instrumentType = rows.map(webullKind).find(Boolean);
  return {
    symbol, symbolName, currency, quoteCcy: currency, exchangeMic, instrumentType,
    providerId: "YAHOO", providerSymbol: currency === "AUD" ? symbol + ".AX" : symbol.replace(/[./ ]/g, "-"),
    quoteMode: "MARKET" as const,
  };
}

export function applyWebullProfile(activity: BrokerActivity, profile: Row) {
  const listing = webullSecurity(String(profile.symbol ?? ""), [profile]);
  if (!listing || listing.symbol !== activity.symbol || listing.currency !== activity.currency ||
      (activity.exchangeMic && listing.exchangeMic && activity.exchangeMic !== listing.exchangeMic)) return;
  activity.exchangeMic ??= listing.exchangeMic;
  if (webullKind(profile)) activity.instrumentType = listing.instrumentType;
  if (!activity.symbolName || activity.symbolName === activity.symbol) activity.symbolName = listing.symbolName;
}
