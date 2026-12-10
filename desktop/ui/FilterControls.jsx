// Global filter controls (spec §2.3): account scope and valuation date for the page head, the
// 「正在查看」 chip beside the title, and the period control the overview and review place in-page.
// The filter rules themselves live in filters.js.
import React, { useEffect, useId, useRef, useState } from "react";
import { Check, ChevronDown, LayoutDashboard } from "lucide-react";
import { Modal, shortDay } from "./common";
import { daysBetween, periodPresets } from "../periods.js";
import { accountScope, choosePreset, chooseRange, clearRange, isCustom, periodLabel, setValuationDate } from "./filters.js";
import { useI18n } from "./i18n.jsx";

// The local calendar date, which the valuation date returns to.
export const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "Australia/Brisbane" });

export function OverviewLayoutPicker({ value, onChange }) {
  const { t } = useI18n();
  return (
    <label className="btn overview-layout-picker" title={t("overview.layout.label")}>
      <LayoutDashboard size={15} aria-hidden="true" />
      <span aria-hidden="true">{t("overview.layout." + value)}</span>
      <ChevronDown size={13} aria-hidden="true" />
      <select aria-label={t("overview.layout.label")} value={value} onChange={event => onChange(event.target.value)}>
        <option value="classic">{t("overview.layout.classic")}</option>
        <option value="daily">{t("overview.layout.daily")}</option>
      </select>
    </label>
  );
}

// accounts: the active accounts [{id, name}]; selected: the ids the page shows.
export function AccountScope({ filters, accounts, selected, onChange }) {
  const { t } = useI18n();
  const [editing, setEditing] = useState(null);
  const label =
    filters.ids == null || selected.length === accounts.length
      ? t("app.allAccounts")
      : selected.length === 1
        ? accounts.find((a) => a.id === selected[0])?.name
        : t("app.accountsSelected", { count: selected.length });
  return (
    <>
      <button type="button" className="btn account-scope" aria-label={t("app.accountScopeAria", { label })}
        title={label} onClick={() => setEditing([...selected])}>
        <span>{label}</span>
        <ChevronDown size={13} aria-hidden="true" />
      </button>
      {editing && (
        <Modal title={t("app.accountScope")} close={() => setEditing(null)}>
          {accounts.map((a) => (
            <label className="check" key={a.id}>
              <input
                type="checkbox"
                checked={editing.includes(a.id)}
                onChange={(e) => setEditing(e.target.checked ? [...editing, a.id] : editing.filter((id) => id !== a.id))}
              />
              {a.name}
            </label>
          ))}
          <div className="actions">
            <button type="button" onClick={() => setEditing(accounts.map((a) => a.id))}>
              {t("app.allAccounts")}
            </button>
            <button
              type="button"
              className="primary"
              disabled={!editing.length}
              onClick={() => {
                onChange({ ...filters, ids: accountScope(editing, accounts.map((a) => a.id)) });
                setEditing(null);
              }}
            >
              {t("app.apply")}
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}

// Names the valuation date itself, never "Today": the latest records can end before the calendar day.
// The native date picker opens on click; its own Today button returns to the latest valuation.
export function ValuationDate({ filters, value, onChange }) {
  const { t } = useI18n();
  const now = today();
  const date = value || filters.date;
  return (
    <label className="btn date-pick" title={date || undefined}>
      <span>{date ? t("app.valuationDateLabel", { date: shortDay(date, now) }) : t("app.today")}</span>
      <ChevronDown size={13} aria-hidden="true" />
      <input
        type="date"
        aria-label={t("app.valuationDateAria")}
        max={now}
        value={value}
        onClick={(e) => e.currentTarget.showPicker?.()}
        onChange={(e) => e.target.value && onChange(setValuationDate(filters, e.target.value, now))}
      />
    </label>
  );
}

// Beside the page title while a past valuation date is shown.
export function AsOf({ filters, onChange }) {
  const { t } = useI18n();
  if (!filters.date) return null;
  return (
    <span className="asof" role="status">
      {t("app.viewingAsOf", { date: filters.date })}
      <button type="button" onClick={() => onChange(setValuationDate(filters, "", today()))}>
        {t("app.backToToday")}
      </button>
    </span>
  );
}

// The presets a reader picks most stay on the control; the rest, and a custom range, sit under 更多.
export const mainPresets = ["mtd", "ytd", "1y", "all"];
const morePresets = periodPresets.filter((k) => !mainPresets.includes(k));

// 更多: a menu button that shows the chosen period when the menu holds it. ↑/↓, Home and End move
// through the menu; Escape or Tab closes it; a choice closes it and returns focus to the button.
function MorePeriods({ filters, custom, ranged, tabIndex, onPick }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const button = useRef(null);
  const menu = useRef(null);
  const menuId = useId();
  const items = [
    ...morePresets.map((k) => ({ key: k, label: periodLabel(k, t), on: !ranged && filters.period === k })),
    ...(custom ? [{ key: "custom", label: t("period.customBtn"), on: ranged }] : []),
  ];
  const chosen = items.find((item) => item.on);
  const close = (focus) => {
    setOpen(false);
    if (focus) button.current?.focus();
  };
  useEffect(() => {
    if (!open) return;
    const entries = [...menu.current.querySelectorAll("[role=menuitemradio]")];
    (entries.find((item) => item.getAttribute("aria-checked") === "true") ?? entries[0])?.focus();
    const outside = (e) => !menu.current?.contains(e.target) && !button.current?.contains(e.target) && close(false);
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);
  const keys = (e) => {
    const entries = [...menu.current.querySelectorAll("[role=menuitemradio]")];
    const at = entries.indexOf(document.activeElement);
    const next = { ArrowUp: at - 1, ArrowDown: at + 1, Home: 0, End: entries.length - 1 }[e.key];
    // The menu keeps its keys to itself: ←/→ do not rove the presets behind it.
    if (["ArrowLeft", "ArrowRight", "Home", "End", "ArrowUp", "ArrowDown", "Escape"].includes(e.key)) e.stopPropagation();
    if (e.key === "Escape") {
      e.preventDefault();
      close(true);
    } else if (e.key === "Tab") close(false);
    else if (next !== undefined) {
      e.preventDefault();
      entries[(next + entries.length) % entries.length].focus();
    }
  };
  return (
    <span className="period-more">
      <button
        ref={button}
        type="button"
        tabIndex={tabIndex}
        className={chosen ? "on" : ""}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={chosen ? t("period.moreChosenAria", { period: chosen.key === "custom" ? t("period.customLabel") : chosen.label }) : t("period.moreAria")}
        onClick={() => setOpen(!open)}
        onKeyDown={(e) => {
          if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
          e.preventDefault();
          setOpen(true);
        }}
      >
        {chosen ? (chosen.key === "custom" ? t("period.customLabel") : chosen.label) : t("period.more")}
        <ChevronDown size={13} aria-hidden="true" />
      </button>
      {open && (
        <span className="period-menu" role="menu" id={menuId} ref={menu} aria-label={t("period.moreAria")} onKeyDown={keys}>
          {items.map((item) => (
            <button
              type="button"
              key={item.key}
              role="menuitemradio"
              aria-checked={item.on}
              tabIndex={-1}
              onClick={() => {
                close(true);
                onPick(item.key);
              }}
            >
              <Check size={14} aria-hidden="true" />
              {item.label}
            </button>
          ))}
        </span>
      )}
    </span>
  );
}

// The period presets end on the valuation date. With `custom` the control also enters a custom
// range; elsewhere a custom range shows as `from to to ✕` with no preset selected.
// range = {from, to, clipped}: the period as measured, for the caption; clipped says the preset
// started before the first record and was moved to it, and the caption marks that start as the
// records' start. days adds " · N days".
export function PeriodControl({ filters, range, valuationDate, custom = false, days = false, onChange, children }) {
  const { t } = useI18n();
  const ranged = isCustom(filters);
  // One tab stop for the set: the chosen preset, or 更多 when its menu holds the choice.
  // ←/→, Home and End move between them.
  const main = mainPresets.indexOf(filters.period);
  const stop = ranged && custom ? mainPresets.length : main >= 0 ? main : ranged ? 0 : mainPresets.length;
  const rove = (e) => {
    const buttons = [...e.currentTarget.querySelectorAll(":scope > button, :scope > .period-more > button")];
    const at = buttons.indexOf(e.target);
    if (at < 0) return;
    const next = { ArrowLeft: at - 1, ArrowRight: at + 1, Home: 0, End: buttons.length - 1 }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    buttons[(next + buttons.length) % buttons.length].focus();
  };
  const pick = (key) =>
    key === "custom"
      ? !ranged && range && onChange(chooseRange(filters, range.from, range.to, valuationDate))
      : onChange(choosePreset(filters, key));
  return (
    <div className="row m0 period-row" role="group" aria-label={t("period.groupAria")}>
      <span className="seg" onKeyDown={rove}>
        {mainPresets.map((k, i) => (
          <button
            type="button"
            key={k}
            tabIndex={i === stop ? 0 : -1}
            className={!ranged && filters.period === k ? "on" : ""}
            aria-pressed={!ranged && filters.period === k}
            onClick={() => pick(k)}
          >
            {periodLabel(k, t)}
          </button>
        ))}
        <MorePeriods filters={filters} custom={custom} ranged={ranged}
          tabIndex={stop === mainPresets.length ? 0 : -1} onPick={pick} />
      </span>
      {ranged && custom ? (
        <span className="period-range">
          <input
            className="btn"
            type="date"
            aria-label={t("period.fromAria")}
            value={filters.from}
            max={filters.to}
            onChange={(e) => onChange(chooseRange(filters, e.target.value, filters.to, valuationDate))}
          />
          <span className="cap">{t("period.toWord")}</span>
          <input
            className="btn"
            type="date"
            aria-label={t("period.toAria")}
            value={filters.to}
            min={filters.from}
            max={valuationDate}
            onChange={(e) => onChange(chooseRange(filters, filters.from, e.target.value, valuationDate))}
          />
        </span>
      ) : ranged ? (
        <span className="range-chip">
          {filters.from} {t("period.toWord")} {filters.to > valuationDate ? valuationDate : filters.to}
          <button type="button" aria-label={t("period.resetPresetAria")} onClick={() => onChange(clearRange(filters))}>
            ✕
          </button>
        </span>
      ) : (
        range && (
          <span className="cap">
            {/* A preset cut short by the first record names that record as its real start. */}
            {range.from === range.to ? range.to : `${range.clipped ? t("period.recordsStartFrom", { date: range.from }) : range.from} ${t("period.toWord")} ${range.to}`}
            {days && t("period.daysCount", { days: daysBetween(range.from, range.to) + 1 })}
          </span>
        )
      )}
      {children}
    </div>
  );
}
