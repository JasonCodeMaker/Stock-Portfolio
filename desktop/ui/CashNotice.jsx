import React from "react";
import { useI18n } from "./i18n.jsx";
import "./cashNotice.css";

export function CashNotice({ account, onReview, onRecordFx }) {
  const { t } = useI18n();
  const comparison = account.cashComparison;
  const debits = account.rows.filter(r => r.type === "cash" && Number(r.rawQuantity) < 0);
  if (!comparison && !debits.length && !account.reviewCount) return null;
  if (account.reviewCount && onReview) return (
    <aside className="cash-notice compact">
      <div><b>{t("rec.notice",{ name:account.name,n:account.reviewCount })}</b>
        {comparison?.differences.map(r => <span key={r.currency}>{r.currency} {r.delta}</span>)}
      </div>
      <button type="button" className="btn sm" onClick={onReview}>{t(comparison ? "cash.review" : "rec.go")}</button>
    </aside>
  );
  const fx = comparison?.differences.filter(r => ["USD", "AUD"].includes(r.currency));
  const opposite = fx?.length === 2 && Math.sign(Number(fx[0].delta)) !== Math.sign(Number(fx[1].delta));
  return (
    <aside className="cash-notice">
      <div>
        <b>{comparison
          ? t("cash.gap", { account: account.name, source: comparison.source, date: comparison.date })
          : account.reviewCount ? t("rec.notice",{ name:account.name,n:account.reviewCount }) : t("cash.negative", { account: account.name })}</b>
        {comparison
          ? comparison.differences.map(r => <span key={r.currency}>{t("cash.values", r)}</span>)
          : debits.map(r => <span key={r.id}>{r.localCurrency} {r.rawQuantity}</span>)}
        {comparison && <small>{t(comparison.source === "Webull AU" && !onRecordFx ? "cash.webullSync" : "cash.evidence")}</small>}
      </div>
      {onReview && <button type="button" className="btn sm" onClick={onReview}>{t("cash.review")}</button>}
      {onRecordFx && opposite && (
        <button type="button" className="btn sm" onClick={() => onRecordFx(fx.find(r => Number(r.delta) < 0).currency)}>
          {t("cash.enterFx")}
        </button>
      )}
    </aside>
  );
}
