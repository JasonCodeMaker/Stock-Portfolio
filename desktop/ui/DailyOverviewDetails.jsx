import React from "react";
import { aud, Delta, pct, shortDay } from "./common";

import { useI18n } from "./i18n";

// The asset mix as one quiet line under the hero figure: the shares of cash and securities when
// they add up to the total, otherwise the amounts that are known. 金额明细 has the rest.
export function assetMix(d, t) {
  const { cash, total } = d.valuation;
  const missingPrice = d.securities == null;
  const priced = d.rows.filter(row => row.type !== "cash" && Number.isFinite(row.audValue));
  const securities = missingPrice && priced.length ? priced.reduce((sum, row) => sum + row.audValue, 0) : d.securities;
  const reconciled = total > 0 && Number.isFinite(cash) && Number.isFinite(d.securities)
    && Math.abs(cash + d.securities - total) < 0.005;
  const amount = (value) => Number.isFinite(value) ? aud(value, 2) : t("overview.daily.unpriced");
  if (reconciled) return t("overview.daily.mixShares", { cash: pct(cash / total), securities: pct(d.securities / total) });
  return t(missingPrice ? "overview.daily.mixPriced" : "overview.daily.mixAmounts", { cash: amount(cash), securities: amount(securities) });
}

const gapShown = 3;

// Why a holding has no gain: no cost first, since a cost repair is what the inspector offers first.
const gapReason = s => s.cost == null ? "cost" : s.value == null ? "quote" : "other";

// The holdings gain cannot be stated while any holding lacks one. One line under the label gives
// the part that is known and for how many holdings, then names each holding that stops the total
// with its reason, as a link to the inspector that repairs it.
export function HoldingsGainGaps({ d, openHolding, info }) {
  const { t } = useI18n();
  const { securities, gain, count } = d.holdings;
  const groups = Map.groupBy(securities.filter(s => s.gain == null), gapReason);
  return <div className="card kpi daily-gain-gaps">
    <div className="k">{t("overview.holdingsGain")}{info}</div>
    <p className="daily-gain-gap">
      {count > 0 && <span className="daily-gain-known">
        {t("overview.daily.gap.known", { known: count, total: securities.length })} <Delta amount={gain}/>
      </span>}
      {["cost", "quote", "other"].filter(reason => groups.has(reason)).map(reason => {
        const list = groups.get(reason);
        return <span key={reason}>
          {list.slice(0, gapShown).map((s, i) => {
            const label = t(`overview.daily.gap.${reason}`, { ticker: s.ticker });
            return <React.Fragment key={s.key}>
              {i > 0 && t("common.comma")}
              <button type="button" className="overview-all" data-gain-gap={s.key}
                aria-label={t("overview.daily.gap.open", { gap: label })}
                onClick={() => openHolding(s.key, true)}>{label}<span aria-hidden="true"> ›</span></button>
            </React.Fragment>;
          })}
          {list.length > gapShown && " " + t("overview.daily.gap.more", { count: list.length - gapShown })}
        </span>;
      })}
    </p>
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
// statement, how many checks are open (linking to that account's reconciliation), and when its
// records last changed through a sync or import, or that they never have. Facts only; no account
// claims more than the ledger records. onOpen(init) opens 导入与对账, at `init` when given.
export function LedgerStatus({ d, onOpen }) {
  const { t } = useI18n();
  if (!d.byAccount?.length) return null;
  return <p className="daily-ledger-status">
    {d.byAccount.map(a => <span key={a.id} className="daily-ledger-account">
      <b>{a.name}</b>{" "}
      {a.reconciledThrough && <span>{t("overview.daily.reconciledThrough", { date: shortDay(a.reconciledThrough, d.date) })}</span>}
      {a.checkPending ? <span><button type="button" className="overview-all warn daily-check-link"
        aria-label={t("overview.daily.checksOpen", { account: a.name, count: a.checkCount || 1 })}
        onClick={() => onOpen({ account: a.id, tab: "check" })}>
        {t("overview.daily.checks", { count: a.checkCount || 1 })} <span aria-hidden="true">›</span></button></span>
        : !a.reconciledThrough && <span>{t("overview.daily.notReconciled")}</span>}
      <span>{a.recordsUpdated && stamp(a.recordsUpdated, d.date)
        ? t("overview.daily.recordsUpdated", { time: stamp(a.recordsUpdated, d.date) })
        : t("overview.daily.neverUpdated")}</span>
    </span>)}
    <button type="button" className="overview-all" onClick={() => onOpen()}>{t("nav.imports")} ›</button>
  </p>;
}

// Each item's share of the close change: holdings, then cash and account items such as cash FX.
function closeData(d) {
  if (!d.currentMarket) return d.today;
  const securities = d.holdings.securities.map(s => ({ key: s.key, label: s.ticker, kind: "security", change: s.recentCloseChange }));
  const cash = d.byAccount.flatMap(a => a.rows.filter(r => r.type === "cash").map(r => ({
    key: r.id, label: a.name + " · " + r.localCurrency, kind: "account", change: r.recentCloseChange,
  })));
  return { change: d.currentMarket.recentCloseChange.total, securities: [...securities, ...cash] };
}

const cent = 0.005;

// Who moved the close. Contributors are named only when every item is known and they add up to the
// whole close change; otherwise there is no attribution at all (null). `shown` are the holdings the
// table lists: their share goes on their own row. The rest of the close (holdings off the table as
// one line, cash and account items, sub-cent moves as one group) is `others`, largest first.
// peak is the largest share, so every bar on the page shares one scale.
export function closeAttribution(d, shown, t) {
  const today = closeData(d);
  const rows = today?.securities;
  if (!Number.isFinite(today?.change) || !rows?.length ||
      rows.some(row => !Number.isFinite(row.change) || row.key === "unreconciled")) return null;
  const sum = rows.reduce((value, row) => value + row.change, 0);
  if (Math.abs(sum - today.change) >= cent) return null;
  const listed = new Set(shown);
  const table = new Map(rows.filter(row => listed.has(row.key)).map(row => [row.key, row.change]));
  const unlisted = rows.filter(row => row.kind === "security" && !listed.has(row.key));
  const items = rows.filter(row => row.kind !== "security");
  if (unlisted.length) items.push({ key: "other-holdings", label: t("overview.daily.restHoldings", { count: unlisted.length }),
    change: unlisted.reduce((value, row) => value + row.change, 0) });
  const others = items.filter(row => Math.abs(row.change) >= cent);
  const small = items.reduce((total, row) => total + (Math.abs(row.change) < cent ? row.change : 0), 0);
  if (Math.abs(small) >= cent) others.push({ key: "small-movements", label: t("overview.daily.smallGroup"), change: small });
  others.sort((a, b) => Math.abs(b.change) - Math.abs(a.change));
  const changes = [...table.values(), ...others.map(row => row.change)];
  return { table, others, peak: Math.max(0, ...changes.map(Math.abs)), losses: changes.some(change => change < 0) };
}

// A bar for one item's share of the close change, on the scale every bar shares. With any loss
// the axis sits in the middle, rises to the right and falls to the left.
export function ImpactBar({ change, attribution }) {
  const { peak, losses } = attribution;
  if (!Number.isFinite(change) || !(peak > 0)) return null;
  return <span aria-hidden="true" className={"daily-impact-track" + (losses ? " split-axis" : "")}>
    <i className={change < 0 ? "fall" : "rise"} style={{ width: (losses ? 50 : 100) * Math.abs(change) / peak + "%" }}/>
  </span>;
}

// The part of the close change the holdings table does not show, or why the table has no bars.
export function OtherCloseMoves({ attribution, holdings }) {
  const { t } = useI18n();
  if (!attribution) return holdings ? <p className="cap daily-close-note">{t("overview.daily.noClose")}</p> : null;
  if (!attribution.others.length) return null;
  return <section className="daily-close-others" aria-label={t("overview.daily.otherMoves")}>
    <h3>{t("overview.daily.otherMoves")}</h3>
    <table aria-label={t("overview.daily.otherMoves")}><tbody>
      {attribution.others.map(row => <tr key={row.key}>
        <th scope="row">{row.label}</th>
        <td className="daily-impact-cell"><ImpactBar change={row.change} attribution={attribution}/></td>
        <td className="daily-impact-amount"><Delta amount={row.change}/></td>
      </tr>)}
    </tbody></table>
  </section>;
}
