import { shiftDay } from "./marketDays.js";

export const brisbane = "Australia/Brisbane";
export const exchangeZones = { US: "America/New_York", ASX: "Australia/Sydney" };

export function localDay(instant, timeZone = brisbane) {
  return new Intl.DateTimeFormat("en-CA", { timeZone }).format(new Date(instant));
}

export function shiftMonth(month, offset) {
  const date = new Date(month + "-01T00:00:00Z");
  date.setUTCMonth(date.getUTCMonth() + offset);
  return date.toISOString().slice(0, 7);
}

// Monday first. Pad only the weeks that actually intersect the month.
export function monthDays(month) {
  const first = month + "-01";
  const offset = (new Date(first).getUTCDay() + 6) % 7;
  const last = shiftDay(shiftMonth(month, 1) + "-01", -1);
  const count = Math.ceil((offset + Number(last.slice(8))) / 7) * 7;
  return Array.from({ length: count }, (_, i) => shiftDay(first, i - offset));
}

// A market date or a trading session cannot be converted like a timestamp.
export function displayDay(event) {
  return event.instant ? localDay(event.instant) : event.marketDay;
}
