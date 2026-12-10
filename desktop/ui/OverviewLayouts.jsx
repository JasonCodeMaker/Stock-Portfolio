import React from "react";
import { useI18n } from "./i18n";
import { Icon } from "./icons";
import { HoldingsGainGaps, LedgerStatus } from "./DailyOverviewDetails";

export function ClassicOverviewLayout({ wide, panels }) {
  const { t } = useI18n();
  const returnDetails = <>{panels.breakdown}{panels.fx}</>;
  return (
    <div className="overview-layout">
      <div className="overview-main">
        <section className="kpis" aria-label={t("overview.kpisAria")}>
          {panels.total}
          {panels.holdingsGain}
          {panels.periodGain}
          {panels.returnRate}
          {panels.netFlow}
        </section>
        <div className="overview-primary">
          {panels.trend}
          {!wide && returnDetails}
          {panels.holdings}
        </div>
      </div>
      <div className="overview-rail">
        {panels.accounts}
        {wide && returnDetails}
      </div>
    </div>
  );
}

// The first screen answers the three daily questions: today's change (in the hero), this period's
// gain and return (in the period strip beside it, with the control that sets the period), and
// whether the ledger can be trusted (the status line under both). Detail follows below.
export function DailyOverviewLayout({ d, wide, panels, openImports, openHolding, gainInfo }) {
  const { t } = useI18n();
  return (
    <div className={wide ? "daily-groups overview-layout" : "daily-groups"}>
      <div className="overview-main">
        <section className="card daily-group daily-assets" aria-label={t("overview.daily.assets")}>
          <div className="daily-balance-summary">
            <div className="daily-native-part">
              {panels.total}
            </div>
            <section className="daily-period-strip" aria-label={t("overview.daily.period")}>
              {panels.periodControl}
              <div className="daily-strip-metrics">
                <div className="daily-native-part daily-period-gain">{panels.periodGain}</div>
                <div className="daily-native-part daily-period-twr">{panels.returnRate}</div>
              </div>
            </section>
          </div>
          <LedgerStatus d={d} onOpen={openImports}/>
          <div className="daily-native-part">
            {panels.trend}
          </div>
          {!wide && <div className="daily-native-part daily-account-band">{panels.accounts}</div>}
        </section>
        <section className="card daily-group daily-positions" aria-label={t("overview.daily.positions")}>
          <header className="daily-group-head">
            <h2 className="overview-icon-heading"><Icon name="holdings" />{t("overview.daily.positions")}</h2>
            <div className="daily-native-part">
              {d.holdings.openGain == null ? <HoldingsGainGaps d={d} openHolding={openHolding} info={gainInfo}/> : panels.holdingsGain}
            </div>
          </header>
          <div className="daily-native-part">
            {panels.holdings}
            {panels.closeOthers}
          </div>
        </section>
      </div>
      <div className="overview-rail">
        {wide && <div className="card daily-group daily-wide-accounts"><div className="daily-native-part">{panels.accounts}</div></div>}
        <section className="card daily-group daily-period" aria-label={t("overview.daily.periodDetails")}>
          <header className="daily-group-head">
            <h2 className="overview-icon-heading"><Icon name="periodReturn" />{t("overview.daily.periodDetails")}</h2>
            {panels.periodCaption && <span className="cap">{panels.periodCaption}</span>}
          </header>
          <div className="daily-period-metrics">
            <div className="daily-native-part">
              {panels.netFlow}
            </div>
          </div>
          <div className="daily-period-details">
            <div className="daily-native-part">{panels.breakdown}</div>
            <div className="daily-native-part">
              {panels.fx}
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
