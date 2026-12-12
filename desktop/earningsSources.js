import { exchangeZones, localDay } from "./earningsDates.js";
import { marketTime } from "./marketDays.js";

function validDay(value) {
  return typeof value === "string" && /^\d{4}-\d\d-\d\d$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
}

function sessionAt(ms, market) {
  const { minute } = marketTime(ms, market);
  if (minute < (market === "US" ? 570 : 600)) return "before";
  return minute >= 960 ? "after" : "during";
}

async function download(fetch, url) {
  const response = await fetch(url, {
    credentials: "omit", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(12_000),
  });
  if (!response.ok) throw Error("Earnings source unavailable");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let html = "", size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return html + decoder.decode();
    size += value.byteLength;
    if (size > 5_000_000) {
      await reader.cancel();
      throw Error("Earnings response too large");
    }
    html += decoder.decode(value, { stream: true });
  }
}

// The public quote page includes a JSON snapshot. Only accept the held listing's
// earnings data. Earnings calls have a separate timestamp and are never a release.
export function parseYahoo(html, listing) {
  const script = [...html.matchAll(/<script\b[^>]*data-sveltekit-fetched[^>]*>([\s\S]*?)<\/script>/gi)]
    .find(([tag]) => tag.includes("/finance/quoteSummary/") && tag.includes("calendarEvents"));
  if (!script) throw Error("Missing calendar");
  const q = JSON.parse(JSON.parse(script[1]).body).quoteSummary?.result?.[0];
  const price = q?.price;
  if (price?.symbol !== listing.symbol || !listing.exchanges.includes(price.exchange) ||
      price.currency !== "USD" || price.quoteType !== "EQUITY") throw Error("Earnings listing mismatch");
  const chart = q.earnings?.earningsChart;
  const upcoming = q.calendarEvents?.earnings;
  const events = [];
  for (const row of chart?.quarterly ?? []) {
    const date = row.reportedDate;
    if (!validDay(date?.fmt)) continue;
    const ms = date.raw * 1000;
    const timed = Number.isFinite(ms) && ms % 86_400_000 !== 0 && localDay(ms, exchangeZones.US) === date.fmt;
    events.push({
      marketDay: date.fmt, status: "reported", source: "Yahoo Finance",
      instant: timed ? new Date(ms).toISOString() : null, session: timed ? sessionAt(ms, "US") : "unknown",
      period: /^\dQ\d{4}$/.test(row.fiscalQuarter) ? row.fiscalQuarter : null,
      periodEnd: validDay(row.periodEndDate?.fmt) ? row.periodEndDate.fmt : null,
    });
  }
  // A date range is not a single release date. Whole-hour timestamps on
  // schedules are often session markers (e.g. 16:00), not appointment times.
  const next = upcoming?.earningsDate?.length === 1 && upcoming.earningsDate[0];
  if (validDay(next?.fmt) && !events.some(e => e.marketDay === next.fmt)) {
    const ms = next.raw * 1000;
    const sameDay = Number.isFinite(ms) && localDay(ms, exchangeZones.US) === next.fmt;
    const confirmed = upcoming.isEarningsDateEstimate === false;
    events.push({
      marketDay: next.fmt, status: confirmed ? "confirmed" : "estimated", source: "Yahoo Finance",
      instant: confirmed && sameDay && ms % 3_600_000 !== 0 ? new Date(ms).toISOString() : null,
      session: sameDay ? sessionAt(ms, "US") : "unknown",
      period: /^\dQ\d{4}$/.test(chart?.currentFiscalQuarter) ? chart.currentFiscalQuarter : null,
      periodEnd: validDay(chart?.currentPeriodEndDate?.fmt) ? chart.currentPeriodEndDate.fmt : null,
    });
  }
  if (!events.length && !Array.isArray(upcoming?.earningsDate)) throw Error("Missing earnings data");
  return events;
}

function englishDay(text) {
  const ms = Date.parse(text + " UTC");
  return Number.isFinite(ms) ? new Date(ms).toISOString().slice(0, 10) : null;
}

export function parseStatistics(html, url) {
  if (!html.includes('rel="canonical" href="' + url + '"')) throw Error("Unexpected listing");
  const match = html.match(/dates:\{text:"The next (estimated|confirmed) earnings date is [^"]{1,160}",data:\[\{id:"earningsdate",title:"Earnings Date",value:"([A-Za-z]{3} \d{1,2}, \d{4})"/);
  if (!match || !englishDay(match[2])) throw Error("No earnings schedule");
  const session = /after market close/i.test(match[0]) ? "after" : /before market open/i.test(match[0]) ? "before" : "unknown";
  return [{ marketDay: englishDay(match[2]), status: match[1], session, source: "Stock Analysis" }];
}

const text = html => html.replace(/<[^>]*>/g, " ").replace(/&nbsp;|\s+/g, " ").trim();

// ASX announcement timestamps use Sydney's clock, including daylight saving.
// Keep the first results notice, not the slides, dividend, AGM or later corrections.
export function parseAsx(html, symbol) {
  if (!html.includes("(" + symbol + ")")) throw Error("Unexpected announcement listing");
  const byDate = new Map();
  for (const [row] of html.matchAll(/<tr\b[^>]*>[\s\S]*?<\/tr>/gi)) {
    const heading = text(row.match(/displayAnnouncement\.do[^>]*>([\s\S]*?)<br/i)?.[1] ?? "");
    if (!/\b(?:appendix\s*4[de]|(?:half[- ]year(?:ly)?|full[- ]year|preliminary final|interim) (?:financial )?(?:report|results)|(?:HY|FY|[12]H)\s*\d{2,4} results)\b/i.test(heading) ||
        /presentation|transcript|slides|correction|amended|webcast|notice of|date of|briefing|invitation|update|calendar/i.test(heading)) continue;
    const match = text(row).match(/^(\d\d)\/(\d\d)\/(\d{4})\s+(\d{1,2}):(\d\d)\s*(am|pm|上午|下午)/i);
    if (!match) continue;
    const [, day, month, year, hour, minute, part] = match;
    const marketDay = [year, month, day].join("-");
    if (!validDay(marketDay) || +hour < 1 || +hour > 12 || +minute >= 60) continue;
    const clock = (+hour % 12 + (/pm|下午/i.test(part) ? 12 : 0)) * 60 + Number(minute);
    const noon = Date.parse(marketDay + "T12:00:00Z");
    const ms = noon + (clock - marketTime(noon, "ASX").minute) * 60_000;
    const instant = new Date(ms).toISOString();
    if (byDate.has(marketDay) && byDate.get(marketDay).instant <= instant) continue;
    byDate.set(marketDay, { marketDay, instant, session: sessionAt(ms, "ASX"), status: "reported",
      source: "ASX", period: /4d|half|interim|HY|1H/i.test(heading) ? "half" : "year" });
  }
  return [...byDate.values()];
}

// A single public Australian calendar request serves every selected ASX stock.
// Exclude operational quarterly updates, AGMs and later annual-report filings.
export function parseAustralianDates(html) {
  const dates = new Map();
  let marketDay;
  for (const [row, date] of html.matchAll(/<h2 class="calendar-date">([^<]+)<\/h2>|<tr\b[^>]*>[\s\S]*?<\/tr>/gi)) {
    if (date) {
      marketDay = englishDay(date);
      continue;
    }
    if (!marketDay) continue;
    const kind = row.match(/<td>(Half-year|Preliminary) report<\/td>/i)?.[1];
    const code = row.match(/class="section-tag">(?:<a [^>]+>)?([A-Z0-9]{2,6})</)?.[1];
    if (!kind || !code) continue;
    if (!dates.has(code)) dates.set(code, []);
    dates.get(code).push({ marketDay, period: /^half/i.test(kind) ? "half" : "year",
      source: "Bell Wire", session: "unknown", status: "estimated" });
  }
  if (!dates.size) throw Error("Missing Australian reporting calendar");
  return dates;
}

export function earningsSources(fetch, today) {
  let australianCalendar;
  return async ({ market, listing }) => {
    const { symbol } = listing;
    if (market === "US") {
      try {
        const quote = await download(fetch, "https://finance.yahoo.com/quote/" + encodeURIComponent(symbol) + "/");
        return { events: parseYahoo(quote, listing) };
      } catch {
        const url = "https://stockanalysis.com/stocks/" + symbol.toLowerCase() + "/statistics/";
        return { events: parseStatistics(await download(fetch, url), url), partial: true };
      }
    }
    const code = symbol.replace(/\.AX$/, "");
    australianCalendar ??= download(fetch, "https://bellwire.news/calendar/reporting/").then(parseAustralianDates);
    const year = +today.slice(0, 4);
    const results = await Promise.allSettled([
      australianCalendar.then(dates => dates.get(code) ?? []),
      ...[year, year - 1].map(async y => {
        const url = "https://www.asx.com.au/asx/v2/statistics/announcements.do?by=asxCode&asxCode=" +
          encodeURIComponent(code) + "&timeframe=Y&year=" + y;
        return parseAsx(await download(fetch, url), code);
      }),
    ]);
    const events = results.flatMap(r => r.status === "fulfilled" ? r.value : []);
    if (!events.length && results.some(r => r.status === "rejected")) throw Error("ASX data unavailable");
    return { events, partial: results.some(r => r.status === "rejected"), scheduleFailed: results[0].status === "rejected" };
  };
}
