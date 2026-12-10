import React, { useId, useLayoutEffect, useRef, useState } from "react";
import { aud, Delta, Empty, pct, shortDay, signedAud, signedPct } from "./common";
import { Detail, useMainChartHeight, useRowKeys, useShell } from "./Shell";
import { SecurityDetail, selectedSecurity } from "./Cockpit";
import { HoldingEditor } from "./HoldingEditor";
import { LineChart, seriesColor } from "./charts";
import { PeriodControl, today } from "./FilterControls";
import { FxCard, FxPanel, RecentCloseDates } from "./MarketQuotes";
import { isCustom, periodLabel } from "./filters.js";
import { periodPresets } from "../periods.js";
import { valuationLag } from "../marketDays.js";
import { useI18n } from "./i18n.jsx";
import { Icon } from "./icons";
import { ClassicOverviewLayout, DailyOverviewLayout } from "./OverviewLayouts";
import { Labelled, TermDetail, TermInfo } from "./Terms";
import { assetMix, closeAttribution, ImpactBar, OtherCloseMoves } from "./DailyOverviewDetails";
import "./overview.css";
import "./overview-daily.css";

// A standalone AUD figure always carries A$ and its cents.
const amount = (n) => aud(n, 2);
// Axis amounts in the locale's own compact form (zh 12.7万, en 127k); the top tick carries the unit once.
const axisFormats = new Map();
export function axisAmount(v, intlLocale, { signed = false, unit = false } = {}) {
  if (!axisFormats.has(intlLocale))
    axisFormats.set(intlLocale, new Intl.NumberFormat(intlLocale, { notation: "compact", maximumFractionDigits: 2 }));
  const text = axisFormats.get(intlLocale).format(Math.abs(v)).replace(/K$/, "k");
  return (v < 0 ? "−" : signed && v > 0 ? "+" : "") + (unit ? "A$" : "") + text;
}
const breakdownKeys = ["unrealised", "realised", "income", "fees", "fx"];

function Metric({ label, info, value, caption }) {
  return (
    <div className="card kpi">
      <div className="k"><Labelled label={label} info={info} /></div>
      <div className="v">{value}</div>
      {caption && <div className="d cap">{caption}</div>}
    </div>
  );
}

function AssetTrend({ points, view, onViewChange, daily }) {
  const { t, intlLocale } = useI18n();
  const { aspect } = useShell();
  const wideHeight = daily ? { min: 235, max: 360, below: 370 } : { min: 220, max: 235 };
  const [fit, height] = useMainChartHeight(aspect === "21:9" ? wideHeight : { max: 360 });
  const gain = view === "gain";
  const series = gain
    ? [{ name: t("overview.series.gain"), values: points.map((p) => p.gain), color: seriesColor(0), width: 2, area: "sign" }]
    : [
        { name: t("overview.series.invested"), values: points.map((p) => p.invested), color: "var(--l3)", step: true, dash: "4 3" },
        { name: t("overview.series.value"), values: points.map((p) => p.value), color: seriesColor(0), width: 2 },
      ];
  return (
    <section className="card overview-trend" aria-label={t("overview.trendTitle")}>
      <div className="row">
        <h2 className="overview-icon-heading"><Icon name="performance" />{t("overview.trendTitle")}</h2>
        <div className="seg" role="group" aria-label={t("overview.trendViewAria")}>
          {[["value", t("overview.trendValueLabel")], ["gain", t("overview.trendGainLabel")]].map(([key, label]) => (
            <button
              key={key}
              type="button"
              className={view === key ? "on" : ""}
              aria-pressed={view === key}
              onClick={() => onViewChange(key)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      <div className="chart overview-chart" ref={fit} style={{ height }}>
        {series.some((s) => s.values.some(Number.isFinite)) ? (
          <LineChart
            ariaLabel={gain ? t("overview.trendGainLabel") : t("overview.trendValueLabel")}
            dates={points.map((p) => p.date)}
            series={series}
            height={height}
            zero={gain}
            between={gain ? undefined : [1, 0]}
            formatAxis={(v, tick) => axisAmount(v, intlLocale, { signed: gain, unit: tick?.top })}
            formatValue={(v) => (gain ? signedAud(v) : aud(v, 2))}
          />
        ) : (
          <Empty>{t("common.noData")}</Empty>
        )}
      </div>
    </section>
  );
}

function AssetDetails({ d, onClose }) {
  const { t } = useI18n();
  const { cash, total } = d.valuation;
  return (
    <Detail title={t("overview.assetDetailsTitle")} onClose={onClose}>
      <div className="dl">
        <div><span className="cap">{t("overview.securitiesValue")}</span><b>{amount(d.securities)}</b></div>
        <div><span className="cap">{t("overview.cashValue")}</span><b>{amount(cash)}</b></div>
      </div>
      <div className="overview-table">
        <table>
          <thead><tr><th>{t("overview.col.account")}</th><th>{t("overview.col.securities")}</th><th>{t("overview.col.cash")}</th><th>{t("overview.col.total")}</th></tr></thead>
          <tbody>
            {d.byAccount.map((a) => (
              <tr key={a.id}>
                <td title={a.name}><b>{a.name}</b></td>
                <td>{amount(a.securities)}</td>
                <td>{amount(a.valuation.cash)}</td>
                <td>{amount(a.valuation.total)}</td>
              </tr>
            ))}
            <tr>
              <td><b>{t("overview.col.total")}</b></td>
              <td>{amount(d.securities)}</td>
              <td>{amount(cash)}</td>
              <td><b>{amount(total)}</b></td>
            </tr>
          </tbody>
        </table>
      </div>
    </Detail>
  );
}

// Series 1 is "my portfolio"; holdings take the rest of the fixed order, largest first.
const holdingColor = (i) => seriesColor(i + 1);

function TopHoldings({ top, total, unpriced, canStack, live, selected, openHolding, viewAll, attribution, closeRange }) {
  const { t } = useI18n();
  const share = total > 0 ? top.reduce((sum, s) => sum + s.value, 0) / total : null;
  // Name the holdings actually listed: "top 5" only when five are shown.
  const n = unpriced ? 0 : top.length;
  const title = n === 0 ? t("overview.topTitle") : n === 1 ? t("overview.top1Title") : t("overview.topNTitle", { n });
  return (
    <section className="card top-holdings" aria-label={title}>
      <div className="row"><h2>{title}</h2><span className="sp" />
        <button type="button" className="overview-all" onClick={viewAll}>{t("overview.viewAll")} <span aria-hidden="true">›</span></button>
      </div>
      {unpriced || !top.length ? <Empty>{unpriced ? t("overview.topUnpricedEmpty") : t("overview.topEmpty")}</Empty> : <>
        {canStack && share != null && share <= 1 + 1e-12 && <div className="concentration">
          <div className="split cap"><span>{n === 1 ? t("overview.top1Share") : t("overview.topNShare", { n })} <b>{pct(share)}</b></span>
            <span>{t("overview.restAndCashShare", { pct: pct(Math.max(0, 1 - share)) })}</span></div>
          <div className="concentration-track">{top.map((s, i) =>
            <i key={s.key} title={s.ticker + " " + pct(s.value / total)}
              style={{ width: Math.max(0, s.value / total) * 100 + "%", "--holding-color": holdingColor(i) }} />
          )}</div>
        </div>}
        {/* Each figure sits under a visible column label; weight changes and detail live in the inspector. */}
        <table aria-label={t("overview.topTableAria", { title })} className="holding-list">
          <thead><tr>
            <th scope="col">{t("overview.col.holding")}</th>
            <th scope="col">{t("overview.col.value")}</th>
            <th scope="col" title={closeRange}>{live ? t("overview.recentCloseChange") : t("overview.closeChange")}</th>
            {/* The same unrealised gain the head states for all holdings (GLOSSARY Unrealised gain). */}
            <th scope="col">{t("overview.holdingsGain")}</th>
          </tr></thead>
          <tbody>
            {top.map((s, i) => (
              <tr key={s.key} data-row={s.key} className={selected === s.key ? "click sel" : "click"} onClick={() => openHolding(s.key)}>
                <td className="holding-id"><span className="holding-line">
                  <span className="holding-dot" style={{ "--holding-color": holdingColor(i) }} />
                  <button type="button" className="ticker">{s.ticker}</button>
                  <span className="holding-name cap" title={s.name}>{s.name}</span>
                  <span className="holding-weight cap">{pct(total > 0 ? s.value / total : null)}</span>
                </span></td>
                <td className="holding-value">{aud(s.value, 2)}</td>
                {/* Daily: the bar is this holding's share of the close, only when every share adds up to it. */}
                <td className={attribution ? "holding-close" : undefined}>
                  {attribution ? <span className="holding-close-line">
                    <ImpactBar change={attribution.table.get(s.key)} attribution={attribution} />
                    <Delta amount={live ? s.recentCloseChange : s.today?.change} />
                  </span> : <Delta amount={live ? s.recentCloseChange : s.today?.change} />}
                </td>
                <td className="holding-gain">{s.gain == null
                  ? <span className="cap">{t("common.pending")}</span> : <Delta amount={s.gain} />}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </>}
    </section>
  );
}

function Accounts({ accounts, total, live, date }) {
  const { t } = useI18n();
  const { aspect } = useShell();
  return (
    <section className="card overview-accounts" aria-label={t("overview.accountsTitle")}>
      <div className="row"><h2 className="overview-icon-heading"><Icon name="wallet" />{t("overview.accountsTitle")}</h2><span className="cap">{live ? t("overview.recentCloseChange") : t("overview.closeChange")}</span></div>
      {!accounts.length && <Empty>{t("overview.accountsEmpty")}</Empty>}
      {!!accounts.length && (
        <div className="overview-account-list" role="group" aria-label={t("overview.accountListAria")}
          tabIndex={aspect === "21:9" && accounts.length > 2 ? 0 : undefined}>
        {accounts.map((a) => {
        const value = a.valuation.total;
        const share = value != null && total > 0 ? value / total : null;
        const change = a.recentCloseChange;
        const audOnly = a.rows.every((r) => r.localCurrency === "AUD") && !a.cashUnverified;
        return (
          <article className="account-block" key={a.id} aria-label={a.name}>
            <div className="split">
              <div className="account-name"><b>{a.name}</b>{live ? <RecentCloseDates closes={change.closes} /> :
                // An account's close date is news only when it differs from the valuation date.
                a.today?.date && a.today.date !== date && <time className="close-badge">{a.today.date}</time>}</div>
              <div className="account-balance"><b>{aud(value, 2)}</b><span className="cap">{pct(share)}</span></div>
            </div>
            <div className="account-share"><i style={{ width: Math.max(0, Math.min(1, share ?? 0)) * 100 + "%" }} /></div>
            <div className="split account-change">
              <b><Delta amount={live ? change.total : a.today?.change} rate={live ? null : a.today?.twr} /></b>
              {live && <span className="attribution"><span>{t("overview.stockMove")} <Delta amount={change.price} /></span>
                {audOnly ? <small className="cap">{t("overview.pureAud")}</small> :
                  <span>{t("overview.fxGain")} <Delta amount={change.fx} /></span>}</span>}
            </div>
          </article>
        );
        })}
        </div>
      )}
    </section>
  );
}

export function Overview({ d, onPage, filters, onFilters, run, layout = "classic" }) {
  const { t } = useI18n();
  const [detail, setDetail] = useState(null);
  const [repair, setRepair] = useState(null);
  const [view, setView] = useState("value");
  const { aspect } = useShell();
  const root = useRef(null);
  const lastHolding = useRef(null);
  const dailyId = useId();
  const lastTrigger = useRef(null);
  const period = d.summary;
  // The opening calculation baseline can precede the first recorded valuation.
  const preset = period?.period.preset ?? (isCustom(filters) ? "custom" : filters.period);
  const points = period?.earliest ? d.points.filter((point) => point.date >= period.earliest) : d.points;
  // Daily: a preset cut short by the first record is named by where it really starts, never by the
  // preset. The classic layout, due to be removed, keeps the preset name.
  const clipped = layout === "daily" && Boolean(period?.period.clipped && d.start);
  const span = clipped ? t("period.sinceRecords", { date: shortDay(d.start, d.end ?? d.date) })
    : periodPresets.includes(preset) ? periodLabel(preset, t) : t("period.fallback");
  // Every period figure stands as of one close. Say so once, beside the range, when it falls short of it.
  const periodEnd = d.end ?? d.date;
  const stale = Boolean(period?.valuedThrough && periodEnd && period.valuedThrough < periodEnd);
  const market = d.currentMarket;
  const { total } = d.valuation;
  const daily = layout === "daily";
  const incomplete = daily ? total == null : market?.incomplete;
  // Daily names a partial sum for what it is; it is never the total assets.
  const partial = daily && incomplete;
  const valueLabel = partial ? t("overview.daily.pricedSubtotal")
    : market ? t("overview.currentValuation") : t("overview.totalAssets");
  const openTerms = (terms, trigger) => {
    lastHolding.current = null;
    lastTrigger.current = trigger;
    setDetail({ kind: "terms", terms });
  };
  // Daily labels each figure with a way to its definition; classic is left as it was.
  const info = (terms, label, className) => daily &&
    <TermInfo label={label} className={className} onOpen={(trigger) => openTerms(terms, trigger)} />;
  const valueTerm = partial ? "pricedSubtotal" : market ? "currentValuation" : "totalAssets";
  const heroTerms = partial ? ["pricedSubtotal", "totalAssets"]
    : [valueTerm, market ? "recentCloseChange" : "closeChange"];
  const periodFx = d.breakdown?.parts.fx;
  const items = d.breakdown?.items ?? breakdownKeys.map((key) => ({ key, label: t(`overview.breakdown.${key}`), value: null }));
  const maxPart = Math.max(1, ...items.map((item) => Math.abs(item.value)));
  // The FX row is the page's one statement of the period FX gain; it leads to the FX card for exposure.
  const showFx = () => {
    const card = root.current?.querySelector(".overview-fx");
    card?.scrollIntoView({ block: "nearest" });
    card?.focus({ preventScroll: true });
  };
  const breakdown = (
    <section className="card overview-breakdown" aria-label={t("overview.breakdownTitle")}>
      <div className="row"><span className="term-head"><h2>{t("overview.breakdownTitle")}</h2>
        {info(["breakdown", "currencyEffect"], t("overview.breakdownTitle"))}</span></div>
      <dl>
        {items.map(({ key, label, value }) => (
          <div key={key}>
            <dt className="cap">{key === "fx" ? <button type="button" className="overview-all breakdown-fx-link" onClick={showFx}
              aria-label={t("overview.breakdown.fxLink", { label })}>{label} <span aria-hidden="true">›</span></button> : label}</dt>
            <dd><Delta amount={value} /></dd>
            <span aria-hidden="true" className="breakdown-track"><i style={{
              width: Math.abs(value ?? 0) / maxPart * 100 + "%",
              background: value < 0 ? "var(--down)" : "var(--up)",
            }} /></span>
          </div>
        ))}
      </dl>
    </section>
  );
  const balance = aud(incomplete ? d.known : total, 2);
  const asOf = daily ? d.date : !market && d.today?.date;
  // Daily: the header names the valuation date. When it trails the closes the markets have completed,
  // the hero says by how much, in amber. A date the reader chose is announced by the header instead.
  const lag = daily && !filters.date && asOf ? valuationLag(asOf, Date.now()) : null;
  const behind = Boolean(lag?.behind);
  const missingQuotes = daily && incomplete ? [...new Set(d.rows
    .filter(row => row.type !== "cash" && row.price == null)
    .map(row => row.ticker || row.symbol).filter(Boolean))] : [];
  const top = d.holdings.securities.filter((s) => s.value != null).slice(0, 5);
  const group = d.holdings.securities.find((s) => s.key === detail?.key);
  // The listing is shared across accounts. Use its largest position for account-specific repairs.
  const largestPosition = (s) => s && d.rows
    .filter((r) => s.rowIds.includes(r.id))
    .sort((a, b) => (b.audValue ?? -Infinity) - (a.audValue ?? -Infinity))[0];
  const position = largestPosition(group);
  const security = position && selectedSecurity(d, { assetId: position.assetId, rowId: position.id });
  // A holding opens from its row, or from the daily holdings-gain gap that names it (`gap`).
  const holdingButton = ({ key, gap }) => root.current?.querySelector(gap
    ? `[data-gain-gap="${CSS.escape(key)}"]` : `[data-row="${CSS.escape(key)}"] .ticker`);
  const openHolding = (key, gap = false) => {
    lastHolding.current = { key, gap };
    holdingButton(lastHolding.current)?.focus({ preventScroll: true });
    setDetail({ kind: "holding", key });
  };
  const holdingKeys = useRowKeys(top.map((s) => s.key), group?.key, security ? (key) => openHolding(key) : undefined);
  const closeDetail = () => {
    // A definition or the FX detail returns focus to the control it was opened from.
    if (detail?.kind === "terms" || detail?.kind === "fx") requestAnimationFrame(() => lastTrigger.current?.isConnected && lastTrigger.current.focus({ preventScroll: true }));
    setDetail(null);
  };

  useLayoutEffect(() => {
    // Docking or closing the inspector can rebuild the grid and unmount the focused ticker.
    if (lastHolding.current && document.activeElement === document.body) {
      holdingButton(lastHolding.current)?.focus({ preventScroll: true });
    }
  }, [aspect, detail, repair]);

  function viewAllHoldings() {
    const first = largestPosition(top[0]);
    onPage("holdings", first && { assetId: first.assetId, symbol: top[0].ticker });
  }

  const openAssets = () => {
    lastHolding.current = null;
    setDetail({ kind: "assets" });
  };
  const hero = (
    <button
      type="button"
      className={"card kpi hero overview-total" + (partial ? " is-partial" : "")}
      aria-label={t("overview.totalAssetsAria", { label: valueLabel, value: incomplete && !partial ? t("overview.incompleteSubtotal") + " " + balance : balance })}
      aria-describedby={[dailyId, asOf && dailyId + "-date", daily && dailyId + "-mix"].filter(Boolean).join(" ")}
      onClick={openAssets}
    >
      <span className="k overview-total-label">
        <span>{valueLabel}</span>
        {/* Daily: the header already shows the valuation date, so the hero states it to screen readers only,
            unless it is behind the markets. */}
        {asOf && <time dateTime={asOf} id={dailyId + "-date"}
          className={daily ? (behind ? "asof daily-behind" : "visually-hidden") : undefined}>
          {!daily ? asOf : behind ? t("overview.daily.behind", { date: shortDay(asOf, today()), days: lag.days })
            : t("overview.daily.asOf", { date: asOf })}</time>}
      </span>
      <span className="v">{balance}</span>
      <span className={daily ? "d daily-close-change" : "d"} id={dailyId}>
        {partial ? <span className="asof daily-partial-notice">{t("overview.daily.incomplete")}
          {missingQuotes.length > 0 && t("common.middot") + t("overview.daily.missingQuotes", { symbols: missingQuotes.join(", ") })}</span>
          : incomplete ? <span>{t("overview.incompleteSubtotal")}</span> : market ?
          <><Delta amount={market.recentCloseChange.total} /> <span className="cap">{t("overview.recentCloseChange")}</span></> :
          <><Delta amount={d.today?.change} rate={d.today?.twr} /> <span className="cap">{t("overview.closeChange")}</span></>}
      </span>
      {daily && <span className="daily-mix" id={dailyId + "-mix"}>{assetMix(d, t)}</span>}
    </button>
  );
  // Daily states the period once, in the group's caption; each figure keeps its own name.
  const periodName = (key, dailyKey) => daily ? t(dailyKey) : t(key, { period: span });
  const periodControl = (
    <PeriodControl
      filters={filters}
      range={d.start && { from: d.start, to: periodEnd, clipped: period?.period.clipped }}
      valuationDate={d.date}
      custom={daily}
      onChange={onFilters}
    >
      {stale && (
        <span className="asof period-asof" role="note"
          title={t("overview.periodAsOfHint", { date: period.valuedThrough, valuation: periodEnd })}>
          {t("overview.periodAsOf", { date: period.valuedThrough })}
        </span>
      )}
    </PeriodControl>
  );
  const attribution = daily ? closeAttribution(d, top.map((s) => s.key), t) : null;
  const closeRange = daily && d.today?.previous && d.today?.date ? d.today.previous + " " + t("period.toWord") + " " + d.today.date : undefined;
  const panels = {
    breakdown,
    periodControl,
    periodCaption: d.start && t("overview.daily.periodCaption", {
      period: isCustom(filters) ? t("period.customLabel") : span,
      range: d.start === periodEnd ? periodEnd : d.start + " " + t("period.toWord") + " " + periodEnd,
    }),
    closeOthers: <OtherCloseMoves attribution={attribution} holdings={top.length > 0} />,
    // The hero is one button; its definition sits beside it, never inside it.
    total: daily ? <>{hero}{info(heroTerms, valueLabel, "hero-term")}</> : hero,
    holdingsGain: (
      <Metric label={t("overview.holdingsGain")} info={info(["holdingsGain"], t("overview.holdingsGain"))}
        value={d.holdings.openGain == null ? t("common.pending") : <Delta amount={d.holdings.openGain} />}
        caption={d.holdings.cost == null ? t("overview.costPending") : t("overview.costCaption", { cost: aud(d.holdings.cost, 2) })}
      />
    ),
    periodGain: (
      <Metric
        label={periodName("overview.periodGain", "overview.daily.gain")}
        info={info(["investmentGain"], periodName("overview.periodGain", "overview.daily.gain"))}
        value={<Delta amount={period?.gain} />}
        caption={t("overview.openingCaption", { value: amount(period?.startValue) })}
      />
    ),
    returnRate: (
      <Metric label={periodName("overview.twr", "overview.daily.twr")} info={info(["twr", "annualised"], periodName("overview.twr", "overview.daily.twr"))}
        value={<Delta rate={period?.twr} />}
        caption={period?.annualised != null && t("overview.annualisedCaption", { rate: signedPct(period.annualised) })} />
    ),
    netFlow: (
      <Metric
        label={periodName("overview.periodNetFlow", "overview.daily.netFlow")}
        info={info(["netFlow"], periodName("overview.periodNetFlow", "overview.daily.netFlow"))}
        value={amount(period?.netFlow)}
        caption={t("overview.cumulativeCaption", { value: amount(period?.cumulativeNetFlow) })}
      />
    ),
    trend: (
      <AssetTrend daily={daily} points={points} view={view} onViewChange={setView} />
    ),
    holdings: (
      <TopHoldings top={top} total={d.portfolio.totalAud} live={Boolean(market)} selected={group?.key}
        unpriced={d.holdings.securities.some((s) => s.value == null)}
        canStack={d.rows.every((r) => r.audValue != null && r.audValue >= 0)}
        openHolding={openHolding} viewAll={viewAllHoldings} attribution={attribution} closeRange={closeRange} />
    ),
    accounts: (
      <Accounts accounts={d.byAccount} total={total} live={Boolean(market)} date={d.date} />
    ),
    fx: (
      <FxCard fx={d.fx} span={span}
        info={info(["fxTranslation"], t("fx.recentMove"))}
        open={(event) => { lastHolding.current = null; lastTrigger.current = event.currentTarget; setDetail({ kind: "fx" }); }} />
    ),
  };

  return (
    <div className="overview" ref={root} onKeyDown={(e) => {
      if (!repair && e.target.closest("[data-row], .insp, dialog")) holdingKeys(e);
    }}>
      {!daily && periodControl}
      {daily
        ? <DailyOverviewLayout d={d} wide={aspect === "21:9"} panels={panels}
          openImports={(init) => onPage("imports", init)} openHolding={openHolding}
          gainInfo={info(["holdingsGain"], t("overview.holdingsGain"))} />
        : <ClassicOverviewLayout wide={aspect === "21:9"} panels={panels} />}
      {detail?.kind === "assets" && <AssetDetails d={d} onClose={closeDetail} />}
      {detail?.kind === "fx" && <FxPanel fx={d.fx} periodGain={periodFx} close={closeDetail} />}
      {detail?.kind === "terms" && <TermDetail terms={detail.terms} onClose={closeDetail} />}
      {security && <SecurityDetail d={d} security={security} onClose={closeDetail} openRepair={setRepair} />}
      {repair && (
        <HoldingEditor d={d} run={run} action={repair.action} row={repair.row} close={(saved) => {
          if (saved) closeDetail();
          setRepair(null);
        }} />
      )}
    </div>
  );
}
