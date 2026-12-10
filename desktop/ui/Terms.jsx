import React, { useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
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

// The figure a definition explains: the KPI or row that holds the icon, the KPI the icon sits beside
// (the hero), or else the card.
function figureOf(trigger) {
  return trigger.closest(".kpi, .split") ?? trigger.parentElement?.querySelector(":scope > .kpi")
    ?? trigger.closest(".card") ?? trigger;
}

// Places the popover next to its icon without covering the figure: below, above, right or left of the
// figure, whichever fits and sits nearest the icon. With no room anywhere it drops under the icon.
export function placeBeside(box, trigger, figure, viewport, margin = 8) {
  const { width: w, height: h } = box;
  const x = (left) => Math.max(margin, Math.min(viewport.width - w - margin, left));
  const y = (top) => Math.max(margin, Math.min(viewport.height - h - margin, top));
  const options = [
    { left: x(trigger.left), top: figure.bottom + margin, gap: figure.bottom - trigger.bottom },
    { left: x(trigger.left), top: figure.top - margin - h, gap: trigger.top - figure.top },
    { left: figure.right + margin, top: y(trigger.top), gap: figure.right - trigger.right },
    { left: figure.left - margin - w, top: y(trigger.top), gap: trigger.left - figure.left },
  ].filter((o) => o.left >= margin && o.top >= margin && o.left + w <= viewport.width - margin && o.top + h <= viewport.height - margin);
  const best = options.sort((a, b) => a.gap - b.gap)[0];
  return best ? { left: best.left, top: best.top, covers: false } : { left: x(trigger.left), top: y(trigger.bottom + margin), covers: true };
}

// A quiet icon after a figure's label. It opens the terms behind that figure in a small popover beside
// the icon: Esc or a click elsewhere closes it, and focus comes back to the icon.
export function TermInfo({ label, terms, className = "" }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const button = useRef(null),
    pop = useRef(null),
    id = useId();
  useLayoutEffect(() => {
    if (!open) return;
    const el = pop.current,
      trigger = button.current;
    el.showPopover({ source: trigger });
    const place = () => {
      const spot = placeBeside(el.getBoundingClientRect(), trigger.getBoundingClientRect(),
        figureOf(trigger).getBoundingClientRect(), { width: innerWidth, height: innerHeight });
      el.style.left = spot.left + "px";
      el.style.top = spot.top + "px";
      el.dataset.covers = spot.covers ? "1" : "0";
    };
    // Esc and a click elsewhere close the popover natively; focus then comes back to the icon.
    const toggle = (e) => {
      if (e.newState !== "closed") return;
      const at = document.activeElement;
      if (at === document.body || el.contains(at)) trigger.focus({ preventScroll: true });
      setOpen(false);
    };
    place();
    el.focus({ preventScroll: true });
    el.addEventListener("toggle", toggle);
    addEventListener("resize", place);
    addEventListener("scroll", place, true);
    return () => {
      el.removeEventListener("toggle", toggle);
      removeEventListener("resize", place);
      removeEventListener("scroll", place, true);
      if (el.matches(":popover-open")) el.hidePopover();
    };
  }, [open]);
  const name = t("term.open", { term: label });
  return (
    <>
      <button type="button" ref={button} className={"term-info " + className} aria-label={name} title={open ? undefined : name}
        aria-expanded={open} aria-controls={open ? id : undefined}
        onClick={(e) => { e.stopPropagation(); setOpen((o) => !o); }}>
        <Icon name="info" size={14} />
      </button>
      {open && createPortal(
        <div ref={pop} id={id} popover="auto" role="dialog" aria-label={label} tabIndex={-1} className="term-pop"
          onClick={(e) => e.stopPropagation()}
          onBlur={(e) => {
            // Tabbing on past the definition closes it.
            const next = e.relatedTarget;
            if (next && !pop.current?.contains(next) && next !== button.current) pop.current?.hidePopover();
          }}>
          {terms.map((termId) => {
            const k = keys(termId);
            return (
              <section key={termId}>
                <h3>{t(k.name)}</h3>
                <p>{t(k.def)}</p>
                <p className="term-calc"><b>{t("term.calcLabel")}</b>{t(k.calc)}</p>
              </section>
            );
          })}
        </div>,
        document.body,
      )}
    </>
  );
}
