import React from "react";
import { Detail } from "./Shell";
import { useI18n } from "./i18n.jsx";
import { Icon } from "./icons";

// Every overview figure traces back to its GLOSSARY.md term: what it means, then how it is
// calculated. Keys are i18n messages; two reuse the return review's method notes.
const TERMS = {
  totalAssets: {},
  currentValuation: {},
  pricedSubtotal: {},
  closeChange: {},
  recentCloseChange: {},
  holdingsGain: {},
  investmentGain: {},
  twr: { calc: "review.method.twrDesc" },
  annualised: { name: "review.method.annTitle", calc: "review.method.annDesc" },
  netFlow: {},
  breakdown: {},
  currencyEffect: {},
  fxTranslation: {},
};
const keys = (id) => ({
  name: TERMS[id].name ?? `term.${id}.name`,
  def: `term.${id}.def`,
  calc: TERMS[id].calc ?? `term.${id}.calc`,
});
export const termIds = Object.keys(TERMS);

// A label followed by its definition icon. The icon stays on the line of the label's last
// character, so a wrapped label never leaves it alone on a line.
export function Labelled({ label, info }) {
  if (!info) return label;
  const chars = Array.from(String(label));
  return <>{chars.slice(0, -1).join("")}<span className="term-nowrap">{chars.at(-1)}{info}</span></>;
}

// A quiet icon after a figure's label. It opens the terms behind that figure in the inspector.
export function TermInfo({ label, onOpen, className = "" }) {
  const { t } = useI18n();
  return (
    <button type="button" className={"term-info " + className} aria-label={t("term.open", { term: label })}
      title={t("term.open", { term: label })}
      onClick={(e) => { e.stopPropagation(); onOpen(e.currentTarget); }}>
      <Icon name="info" size={14} />
    </button>
  );
}

export function TermDetail({ terms, onClose }) {
  const { t } = useI18n();
  return (
    <Detail title={t("term.title")} onClose={onClose}>
      <div className="term-detail">
        {terms.map((id) => {
          const k = keys(id);
          return (
            <section key={id} aria-label={t(k.name)}>
              <h3>{t(k.name)}</h3>
              <p>{t(k.def)}</p>
              <p className="term-calc"><b>{t("term.calcLabel")}</b>{t(k.calc)}</p>
            </section>
          );
        })}
      </div>
    </Detail>
  );
}
