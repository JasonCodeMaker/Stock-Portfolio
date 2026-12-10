import React, { useState } from "react";
import { aud, Delta, pct, shortDay, signedAud } from "./common";

import { useI18n } from "./i18n";
import { RecentCloseDates } from "./MarketQuotes";

const digits = value => Math.round(value * 100) % 100 === 0 ? 0 : 2;
const amount = (value, t) => Number.isFinite(value) ? aud(value, digits(value)) : t("overview.daily.unpriced");

export function AssetComposition({ d, onDetails }) {
  const { t } = useI18n();
  const { cash, total } = d.valuation;
  const missingPrice = d.securities == null;
  const priced = d.rows.filter(row => row.type !== "cash" && Number.isFinite(row.audValue));
  const securities = missingPrice && priced.length ? priced.reduce((sum, row) => sum + row.audValue, 0) : d.securities;
  const reconciled = total > 0 && Number.isFinite(cash) && Number.isFinite(d.securities)
    && Math.abs(cash + d.securities - total) < 0.005;
  const cashShare = reconciled ? cash / total : null;
  const amounts = [
    { name: t("overview.cashValue"), value: cash, share: cashShare },
    { name: t(missingPrice ? "overview.daily.priced" : "overview.daily.securities"), value: securities,
      share: reconciled ? securities / total : null },
  ];
  return <section className="daily-composition" aria-label={t("overview.daily.mix")}>
    <header className="daily-composition-head"><h2>{t("overview.daily.mix")}</h2>
      <button type="button" className="overview-all" onClick={onDetails}>{t("overview.daily.details")} ›</button>
    </header>
    <dl>{amounts.map(row => <div key={row.name}>
      <dt>{row.name}</dt>
      <dd><strong>{amount(row.value, t)}</strong>{row.share != null && <small>{pct(row.share)}</small>}</dd>
    </div>)}</dl>
  </section>;
}

const gapShown = 3;

// Why a holding has no gain: no cost first, since a cost repair is what the inspector offers first.
const gapReason = s => s.cost == null ? "cost" : s.value == null ? "quote" : "other";

// The holdings gain cannot be stated while any holding lacks one. Say which holdings stop it, at
// body size, each linking to the inspector that repairs it, and give the part that is known.
export function HoldingsGainGaps({ d, openHolding, info }) {
  const { t } = useI18n();
  const { securities, gain, count } = d.holdings;
  const groups = Map.groupBy(securities.filter(s => s.gain == null), gapReason);
  return <div className="card kpi daily-gain-gaps">
    <div className="k">{t("overview.holdingsGain")}{info}</div>
    <p className="daily-gain-gap">
      {["cost", "quote", "other"].filter(reason => groups.has(reason)).map(reason => {
        const list = groups.get(reason);
        return <span key={reason}>
          {t(`overview.daily.gap.${reason}`, { count: list.length })}
          {list.slice(0, gapShown).map((s, i) => <React.Fragment key={s.key}>
            {i > 0 && t("common.comma")}
            <button type="button" className="overview-all" data-gain-gap={s.key}
              aria-label={t("overview.daily.gap.open", { ticker: s.ticker })}
              onClick={() => openHolding(s.key, true)}>{s.ticker}<span aria-hidden="true"> ›</span></button>
          </React.Fragment>)}
          {list.length > gapShown && " " + t("overview.daily.gap.more", { count: list.length - gapShown })}
        </span>;
      })}
    </p>
    {count > 0 && <span className="d">
      {t("overview.daily.gap.known", { known: count, total: securities.length })} <Delta amount={gain}/>
    </span>}
  </div>;
}

// The time of a sync or import in Brisbane time, as MM-DD HH:mm (with the year when it differs).
function stamp(iso, reference) {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return null;
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
    timeZone: "Australia/Brisbane", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(at).map(part => [part.type, part.value]));
  return shortDay(`${p.year}-${p.month}-${p.day}`, reference) + ` ${p.hour}:${p.minute}`;
}

// One quiet line under the daily hero: how far each account is reconciled against a broker
// statement, and when its records last changed through a sync or import. Facts only; no account
// claims more than the ledger records.
export function LedgerStatus({ d, onOpen }) {
  const { t } = useI18n();
  if (!d.byAccount?.length) return null;
  return <p className="daily-ledger-status">
    {d.byAccount.map(a => <span key={a.id} className="daily-ledger-account">
      <b>{a.name}</b>{" "}
      {a.reconciledThrough && <span>{t("overview.daily.reconciledThrough", { date: shortDay(a.reconciledThrough, d.date) })}</span>}
      {a.checkPending ? <span className="warn">{t("overview.daily.checkPending")}</span>
        : !a.reconciledThrough && <span>{t("overview.daily.notReconciled")}</span>}
      {a.recordsUpdated && stamp(a.recordsUpdated, d.date) &&
        <span>{t("overview.daily.recordsUpdated", { time: stamp(a.recordsUpdated, d.date) })}</span>}
    </span>)}
    <button type="button" className="overview-all" onClick={onOpen}>{t("nav.imports")} ›</button>
  </p>;
}

// Match the entire close before naming its contributors, including non-security items.
function rankedContributions(today, smallLabel) {
  const rows = today?.securities;
  if (!Number.isFinite(today?.change) || !rows?.length ||
      rows.some(row => !Number.isFinite(row.change) || row.key === "unreconciled")) return null;
  const sum = rows.reduce((value, row) => value + row.change, 0);
  if (Math.abs(sum - today.change) >= 0.005) return null;
  const visible = rows.filter(row => Math.abs(row.change) >= 0.005);
  const smallTotal = rows.reduce((total, row) =>
    total + (Math.abs(row.change) < 0.005 ? row.change : 0), 0);
  if (Math.abs(smallTotal) >= 0.005) visible.push({ key: "small-movements", label: smallLabel, change: smallTotal });
  return visible.sort((a, b) => Math.abs(b.change) - Math.abs(a.change));
}

function closeData(d) {
  if (!d.currentMarket) return d.today;
  const securities = d.holdings.securities.map(s => ({ key: s.key, label: s.ticker, change: s.recentCloseChange }));
  const cash = d.byAccount.flatMap(a => a.rows.filter(r => r.type === "cash").map(r => ({
    key: r.id, label: a.name + " · " + r.localCurrency, change: r.recentCloseChange,
  })));
  return { change: d.currentMarket.recentCloseChange.total, securities: [...securities, ...cash] };
}

// Open unless the reader closed it; remembered across pages and restarts on this device.
const driversKey = "stock-portfolio.close-drivers.v1";
function savedDriversOpen() {
  try { return localStorage.getItem(driversKey) !== "closed"; } catch { return true; }
}

export function CloseDrivers({ d }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(savedDriversOpen);
  const toggle = (event) => {
    const next = event.currentTarget.open;
    if (next === open) return;
    setOpen(next);
    try { localStorage.setItem(driversKey, next ? "open" : "closed"); } catch {}
  };
  const today = closeData(d);
  const closes = d.currentMarket && Array.from(new Map(d.byAccount.flatMap(a =>
    a.recentCloseChange.closes.map(c => [c.at, c]))).values());
  const rows = rankedContributions(today, t("overview.daily.smallGroup"));
  const zeroLabel = today?.securities?.some(row => row.change !== 0) ? "overview.daily.small" : "overview.daily.zero";
  const peak = Math.abs(rows?.[0]?.change ?? 0);
  const losses = rows?.some(row => row.change < 0);
  const net = Number.isFinite(today?.change) ? signedAud(today.change, digits(today.change)) : t("overview.daily.unverified");
  return <details className="daily-close-drivers" open={open} onToggle={toggle}>
    <summary><span>{t("overview.daily.drivers")}</span><strong>{net}</strong></summary>
    {closes && <RecentCloseDates closes={closes}/>}
    {today?.previous && today?.date && <small>{today.previous} – {today.date}</small>}
    {rows?.length ? <table aria-label={t("overview.daily.drivers")}><tbody>
      {rows.map(row => <tr key={row.key}>
        <th scope="row">{row.label}</th>
        <td className="daily-impact-cell" aria-hidden="true"><span className={"daily-impact-track" + (losses ? " split-axis" : "")}>
          <i className={row.change < 0 ? "fall" : "rise"} style={{width:(losses ? 50 : 100) * Math.abs(row.change) / peak + "%"}}/>
        </span></td>
        <td className={"daily-impact-amount " + (row.change < 0 ? "loss" : "gain")}>{signedAud(row.change, digits(row.change))}</td>
      </tr>)}
    </tbody></table> : <p className="cap">{t(rows ? zeroLabel : "overview.daily.noClose")}</p>}
  </details>;
}
