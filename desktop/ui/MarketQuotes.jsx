import React from "react";
import { aud, Delta, directedPct, fmt, pct } from "./common";
import { tMain, useI18n } from "./i18n.jsx";
import { Detail } from "./Shell";
import { Labelled } from "./Terms";

const formatters = new Map();
function brisbaneFormatter(intlLocale = "zh-CN") {
  if (!formatters.has(intlLocale)) {
    formatters.set(
      intlLocale,
      new Intl.DateTimeFormat(intlLocale, {
        timeZone: "Australia/Brisbane",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      }),
    );
  }
  return formatters.get(intlLocale);
}
export const closeTimeLabel = (at, day, intlLocale = "zh-CN") =>
  at == null ? day : brisbaneFormatter(intlLocale).format(at);

export function RecentCloseDates({ closes }) {
  const { t, intlLocale } = useI18n();
  return closes?.map(({ market, day, at }) => (
    <small className="close-badge" key={at} title={t("quote.closeTooltip", { day })}>
      {market === "ASX" ? t("quote.asx") : t("quote.us")} {closeTimeLabel(at, day, intlLocale)}
    </small>
  ));
}

export function quoteStatus(q, t = tMain, intlLocale = "zh-CN") {
  if (!q) return t("quote.none");
  if (q.status === "close") return t("quote.closed", { time: closeTimeLabel(q.closedAt, q.day, intlLocale) });
  if (q.status === "awaiting-close") return t("quote.awaitingClose");
  if (q.status === "uncovered") return t("quote.uncovered");
  if (q.status === "old") return t("quote.old", { time: closeTimeLabel(q.closedAt, q.day, intlLocale) });
  return t("quote.available");
}

export function quoteDetails(q, t = tMain, intlLocale = "zh-CN", sourceLabel = (s) => s) {
  if (!q) return t("quote.none");
  return [
    quoteStatus(q, t, intlLocale),
    q.closedAt != null && t("quote.exchangeDay", { day: q.day }),
    sourceLabel(q.source),
  ]
    .filter(Boolean)
    .join(t("common.middot"));
}

const rateText = (q, t) => (q ? t("fx.rateText", { price: fmt(q.price, 4) }) : t("fx.ratePending"));
// A rate move is a quote change, not a gain or loss: neutral ink with ▲▼, on a line of its own that
// names the pair. Only the AUD amounts it causes take the gain and loss colours.
function RateMove({ rate }) {
  return <span className="rate-move">{rate == null ? "—" : directedPct(rate)}</span>;
}
// The period FX gain is stated once, in the gain breakdown; this card leads with what is exposed to the rate.
export function FxCard({ fx, span, open, info }) {
  const { t } = useI18n();
  return (
    <section className="card overview-fx" aria-label={t("fx.cardTitle")} tabIndex={-1}>
      <div className="row"><h2>{t("fx.cardTitle")}</h2><span className="sp" />
        <button type="button" className="overview-all" onClick={open}>{t("fx.byAccountBtn")}</button>
      </div>
      <div className="fx-head">
        <div><span className="cap">{fx.exposureShare == null ? t("fx.netUsd") : t("fx.netUsdShare", { pct: pct(fx.exposureShare) })}</span>
          <strong>{fx.exposureUsd == null ? t("common.pending") : "US$ " + fmt(fx.exposureUsd, 2)}</strong>
          <span className="cap">{fx.sensitivity == null ? t("fx.sensitivityPending")
            : t("fx.sensitivity", { value: "±" + aud(fx.sensitivity, 0) })}</span></div>
        {/* The rate move is a quote change, not a return: name the pair and the period it covers. */}
        <div><span className="cap">{t("fx.periodRateChange", { span })}</span>
          <b><RateMove rate={fx.periodRateChange} /></b>
          <small className="cap" title={fx.periodEnd?.day}>{rateText(fx.periodEnd, t)}</small></div>
      </div>
      <div className="fx-recent">
        <div className="split">
          <span className="cap"><Labelled label={t("fx.recentMove")} info={info} /></span>
          <b><Delta amount={fx.impact} /></b>
        </div>
        <div className="split fx-rate-line">
          <span className="cap">{t("fx.recentRate")}</span>
          <RateMove rate={fx.rateChange} />
        </div>
      </div>
    </section>
  );
}

// Read-only detail read against the page, so it opens where the asset detail does (DESIGN Inspector-or-Dialog).
export function FxPanel({ fx, periodGain, close }) {
  const { t, sourceLabel } = useI18n();
  return (
    <Detail title={t("fx.cardTitle")} onClose={close}>
      <section className="fx-panel">
        <div className="row">
          <b>{rateText(fx.quote, t)}</b>
          <RateMove rate={fx.rateChange} />
          {fx.quote && <span className="cap">{t("fx.dayRate", { day: fx.quote.day, source: sourceLabel(fx.quote.source) })}</span>}
        </div>
        <h3>{t("fx.accountTranslation")}</h3>
        <p className="cap">{fx.baseline ?
          t("fx.priorRate", { day: fx.baseline.day, rate: rateText(fx.baseline, t) }) :
          t("fx.priorRatePending")}</p>
        <div className="fx-table">
          <table>
            <thead>
              <tr>
                <th>{t("fx.col.account")}</th>
                <th>{t("fx.col.usdHoldings")}</th>
                <th>{t("fx.col.usdCash")}</th>
                <th>{t("fx.col.recentImpact")}</th>
                <th>{t("fx.col.periodGain")}</th>
              </tr>
            </thead>
            <tbody>
              {fx.accounts.map((row) => (
                <tr key={row.id}>
                  <th scope="row">{row.name}</th>
                  <td>{row.holdings == null ? t("common.pending") : "US$ " + fmt(row.holdings, 2)}</td>
                  <td>{row.cash == null ? t("common.pending") : "US$ " + fmt(row.cash, 2)}</td>
                  <td><Delta amount={row.impact} /></td><td><Delta amount={row.periodGain} /></td>
                </tr>
              ))}
              {Math.abs(fx.periodDifference ?? 0) >= 0.005 && <tr>
                <th scope="row" colSpan={4} title={t("fx.transitDiffTitle")}>{t("fx.transitDiff")}</th>
                <td><Delta amount={fx.periodDifference} /></td>
              </tr>}
            </tbody>
            <tfoot><tr><th scope="row" colSpan={3}>{t("fx.selectedTotal")}</th><td><Delta amount={fx.impact} /></td><td><Delta amount={periodGain} /></td></tr></tfoot>
          </table>
        </div>
      </section>
    </Detail>
  );
}
