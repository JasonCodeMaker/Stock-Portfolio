import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronLeft, ChevronRight, RefreshCw } from "lucide-react";
import { api } from "./common";
import { Inspector, useShell } from "./Shell";
import { useI18n } from "./i18n";
import { brisbane, displayDay, exchangeZones, localDay, monthDays, shiftMonth } from "../earningsDates";
import { shiftDay } from "../marketDays";
import "./earningsCalendar.css";

function useCalendar(accounts, today) {
  const [snapshot, setSnapshot] = useState(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [request, setRequest] = useState(0);
  const scope = JSON.stringify(accounts);
  useEffect(() => {
    let active = true;
    setLoading(true);
    setFailed(false);
    async function read() {
      const ids = JSON.parse(scope);
      try {
        if (!request) {
          const cached = await api.earningsCalendar({ ids });
          if (!active) return;
          setSnapshot(cached);
          if (!cached.autoUpdate || !cached.count || cached.demo) return;
        }
        const fresh = await api.refreshEarnings({ ids });
        if (active) setSnapshot(fresh);
      } catch {
        if (active) setFailed(true);
      } finally {
        if (active) setLoading(false);
      }
    }
    read();
    return () => { active = false; };
  }, [scope, today, request]);
  return { snapshot, loading, failed, refresh: () => setRequest(n => n + 1) };
}

function useFormats() {
  const { t, intlLocale } = useI18n();
  const format = (options, timeZone = "UTC") => {
    const f = new Intl.DateTimeFormat(intlLocale, { timeZone, ...options });
    return value => f.format(new Date(value));
  };
  const clock = { hour: "2-digit", minute: "2-digit", hourCycle: "h23" };
  const stamp = { ...clock, day: "numeric", month: "short" };
  return {
    t,
    month: format({ year: "numeric", month: "long" }),
    date: format({ dateStyle: "medium" }),
    full: format({ dateStyle: "full" }),
    weekday: format({ weekday: "short" }),
    time: format(clock, brisbane),
    timestamp: format(stamp, brisbane),
    marketTime: { US: format(stamp, exchangeZones.US), ASX: format(stamp, exchangeZones.ASX) },
  };
}

function ReleaseDetail({ event, fmt }) {
  const { t } = fmt;
  const { company, tickers, period, periodEnd, instant, market, marketDay, status, session, source, fetchedAt } = event;
  const periodLabel = period === "year" || period === "half" ? t("earnings." + period) :
    period ? period.slice(2) + " Q" + period[0] : null;
  return (
    <article className="ec-detail">
      <div><strong>{tickers.join(" / ")}</strong>
        {status && <span className={"tag ec-" + status}>{t("earnings." + status)}</span>}
      </div>
      <p>{company}</p>
      {!marketDay ? <p>{t(market ? "earnings.unknownDate" : "earnings.noCoverage")}</p> : (
        <>
          <dl>
            <dt>{t("earnings.period")}</dt>
            <dd>{periodLabel ?? (periodEnd ? t("earnings.periodEnd", { date: fmt.date(periodEnd) }) : t("earnings.unknown"))}</dd>
            <dt>{t("earnings.time")}</dt><dd>{t("earnings.session." + session)}</dd>
            {instant && <><dt>{t("earnings.zone")}</dt><dd>{fmt.timestamp(instant)}</dd></>}
            <dt>{t("earnings.marketTime." + market)}</dt>
            <dd>{instant ? fmt.marketTime[market](instant) : fmt.date(marketDay)}</dd>
            <dt>{t("earnings.source")}</dt><dd>{source || t("earnings.demo")}</dd>
          </dl>
          {!instant && <small>{t("earnings.dateOnly")}</small>}
        </>
      )}
      {fetchedAt && <small>{t("earnings.updated", { time: fmt.timestamp(fetchedAt) })}</small>}
    </article>
  );
}

function releaseText(event, fmt) {
  const timing = event.instant ? fmt.time(event.instant) : [
    event.session !== "unknown" && fmt.t("earnings.session." + event.session),
    fmt.t("earnings.market." + event.market),
  ].filter(Boolean).join(" · ");
  const label = ["estimated", "unverified"].includes(event.status) ? fmt.t("earnings." + event.status) : "";
  return { timing, label, code: event.tickers.join("/"), dated: !event.instant };
}

function CalendarGrid({ month, today, byDay, selected, onSelect, fmt }) {
  const grid = useRef(null);
  const [space, setSpace] = useState(40);
  const [cursor, setCursor] = useState(null);
  const days = monthDays(month);
  const focusDay = cursor?.startsWith(month) ? cursor : today.startsWith(month) ? today : month + "-01";
  useLayoutEffect(() => {
    const cell = grid.current.querySelector("button");
    const observer = new ResizeObserver(([entry]) => {
      setSpace(entry.contentRect.height - 24);
    });
    observer.observe(cell);
    return () => observer.disconnect();
  }, [month]);
  function move(e, day) {
    const delta = { ArrowUp: -7, ArrowDown: 7, ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (!delta) return;
    e.preventDefault();
    const next = shiftDay(day, delta);
    if (!next.startsWith(month)) return;
    setCursor(next);
    grid.current.querySelector('[data-day="' + next + '"]').focus();
    if (selected && selected !== "pending") onSelect(next);
  }
  return (
    <div className="ec-grid" ref={grid} style={{ "--weeks": days.length / 7 }}>
      {days.slice(0, 7).map(d => <div className="ec-weekday" key={d}>{fmt.weekday(d)}</div>)}
      {days.map(day => {
        const number = Number(day.slice(8));
        if (!day.startsWith(month)) return <div key={day} className="ec-outside">{number}</div>;
        const events = byDay.get(day) ?? [];
        const visible = [];
        let available = space;
        for (const event of events) {
          const line = releaseText(event, fmt);
          available -= line.dated ? 42 : 26;
          if (available < 0 && visible.length) break;
          visible.push(line);
        }
        const more = events.length - visible.length;
        const label = [fmt.full(day), ...events.map(event => {
          const { code, timing, label } = releaseText(event, fmt);
          return [code, timing, label].filter(Boolean).join(" ");
        })].join(", ");
        return (
          <button type="button" key={day} data-day={day} aria-label={label}
            aria-current={day === today ? "date" : undefined} aria-pressed={day === selected}
            className="ec-day" tabIndex={day === focusDay ? 0 : -1}
            onKeyDown={e => move(e, day)} onFocus={() => setCursor(day)} onClick={() => onSelect(day)}>
            <span className="ec-date"><b>{number}</b>
              {more > 0 && <span>{fmt.t("earnings.more", { count: more })}</span>}
            </span>
            {visible.map(({ code, label, timing, dated }, i) => (
              <span key={i} className={"ec-event ec-" + events[i].status + (dated ? " ec-market" : "")}
                title={[code, label, timing].filter(Boolean).join(" · ")}>
                <strong>{code}</strong>{label && <em>{label}</em>}<span>{timing}</span>
              </span>
            ))}
          </button>
        );
      })}
    </div>
  );
}

export function EarningsCalendar({ accounts, month, onMonth }) {
  const fmt = useFormats();
  const { t } = fmt;
  const { shell } = useShell();
  const [today, setToday] = useState(() => localDay(Date.now()));
  useEffect(() => {
    const timer = setInterval(() => setToday(localDay(Date.now())), 60000);
    return () => clearInterval(timer);
  }, []);
  const current = today.slice(0, 7);
  const min = shiftMonth(current, -12), max = shiftMonth(current, 6);
  const shown = !month || month < min || month > max ? current : month;
  const { snapshot, loading, failed, refresh } = useCalendar(accounts, today);
  const [selected, setSelected] = useState(null);
  const trigger = useRef(null);
  const byDay = new Map();
  for (const event of snapshot?.events ?? []) {
    const day = displayDay(event);
    if (!day.startsWith(shown)) continue;
    if (!byDay.has(day)) byDay.set(day, []);
    byDay.get(day).push(event);
  }
  const pending = snapshot?.pending ?? [];
  const pendingLabel = t("earnings.pending", { count: pending.length });
  const items = selected === "pending" ? pending : byDay.get(selected) ?? [];
  function navigate(value) {
    setSelected(null);
    onMonth(value);
  }
  function select(value) {
    trigger.current = document.activeElement;
    setSelected(value);
  }
  function close() {
    setSelected(null);
    trigger.current?.focus();
  }
  const updated = snapshot?.updatedAt;
  const stale = failed || snapshot?.stale;
  const status = loading ? t("earnings.loading") : failed ? t("earnings.failed") :
    snapshot?.stale ? t("earnings.stale") : !snapshot?.count ? t("earnings.noStocks") :
    !byDay.size ? t("earnings.emptyMonth") : "";
  return (
    <section className="ec" aria-label={t("nav.earnings")}>
      <div className="ec-toolbar">
        <h2 aria-live="polite">{fmt.month(shown + "-01")}</h2>
        <div className="ec-paging">
          <button type="button" className="btn" disabled={shown === min} aria-label={t("earnings.previous")}
            onClick={() => navigate(shiftMonth(shown, -1))}><ChevronLeft size={16} /></button>
          <button type="button" className="btn" onClick={() => navigate(null)}>{t("earnings.today")}</button>
          <button type="button" className="btn" disabled={shown === max} aria-label={t("earnings.next")}
            onClick={() => navigate(shiftMonth(shown, 1))}><ChevronRight size={16} /></button>
        </div>
        <span className="ec-zone">{t("earnings.zone")}</span>
        <span className="sp" />
        <button type="button" className="btn" disabled={!pending.length} aria-pressed={selected === "pending"}
          onClick={() => select("pending")}>{pendingLabel}</button>
        <button type="button" className="btn" disabled={loading || snapshot?.count === 0} onClick={refresh}>
          <RefreshCw size={14} />{t("earnings.refresh")}
        </button>
      </div>
      <CalendarGrid {...{ today, byDay, selected, fmt }} month={shown} onSelect={select} />
      <div className="ec-footer" role="status">
        <span className={stale ? "ec-warning" : ""}>{status}</span>
        <span className="sp" />
        {snapshot?.demo ? t("earnings.demo") : <>
          {snapshot && !snapshot.autoUpdate && <span>{t("earnings.manual")}</span>}
          {updated && <span>{t(stale ? "earnings.cache" : "earnings.updated", { time: fmt.timestamp(updated) })}</span>}
        </>}
      </div>
      {selected && shell && createPortal(
        <Inspector title={selected === "pending" ? pendingLabel : fmt.full(selected)} onClose={close}>
          {items.length ? items.map((event, i) => <ReleaseDetail key={i} event={event} fmt={fmt} />)
            : <p className="muted">{t("earnings.emptyDay")}</p>}
        </Inspector>, shell)}
    </section>
  );
}
