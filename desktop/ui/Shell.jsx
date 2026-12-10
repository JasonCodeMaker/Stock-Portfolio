// Adaptive app shell (spec §2.2, §3): sidebar, fixed page head, scrolling content area, content grid,
// inspector (docked or a sheet over the page), and the main chart height. Layout rules live in layout.js.
import React, { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Gauge, X } from "lucide-react";
import { Icon } from "./icons";
import { arrangeGrid, inspectorMode, mainChartHeight, shellTier, stepRow } from "./layout.js";
import { tMain, useI18n } from "./i18n.jsx";

// Keep the analysis pages above the maintenance pages in the sidebar.
export const pageGroups = [
  [
    ["overview", "总览"],
    ["performance", "收益复盘"],
    ["allocation", "配置分析"],
    ["holdings", "持仓"],
    ["macro", "宏观分析"],
  ],
  [
    ["imports", "导入与对账"],
    ["settings", "设置"],
  ],
];
export const pageTitles = Object.fromEntries(pageGroups.flat());

const pageIds = [
  ["overview", "performance", "allocation", "holdings", "macro"],
  ["imports", "settings"],
];

const ShellContext = createContext({ aspect: "16:9", tier: "regular", short: false, inspector: "sheet", cols: 1, shell: null });
export const useShell = () => useContext(ShellContext);

const viewport = () => ({ ...shellTier(innerWidth, innerHeight), width: innerWidth });

function useViewportTier(aspect) {
  const [view, setView] = useState(viewport);
  const tier = aspect === "21:9" ? "wide" : view.tier === "compact" ? "compact" : "regular";
  // 21:9 always has room to dock; 16:9 docks when the page keeps its minimum width beside the inspector.
  const inspector = aspect === "21:9" ? "dock" : inspectorMode(view.width, tier);
  useLayoutEffect(() => {
    const update = () =>
      setView((old) => {
        const next = viewport();
        const same = next.tier === old.tier && next.short === old.short &&
          inspectorMode(next.width, next.tier) === inspectorMode(old.width, old.tier);
        return same ? old : next;
      });
    addEventListener("resize", update);
    return () => removeEventListener("resize", update);
  }, []);
  useLayoutEffect(() => {
    // On the root so tokens such as the card padding also reach dialogs.
    document.documentElement.dataset.tier = tier;
    document.documentElement.dataset.short = view.short ? "1" : "0";
  }, [tier, view.short]);
  return { tier, short: view.short, inspector };
}

export function Shell({ aspect, page, onPage, ledger, onLedger, sideExtra, titleExtra, filters, children }) {
  const { t } = useI18n();
  const view = useViewportTier(aspect);
  const cols = aspect === "21:9" ? 2 : 1;
  const [shell, setShell] = useState(null),
    pane = useRef(null);
  // Each page opens at the top.
  useLayoutEffect(() => {
    pane.current.scrollTo(0, 0);
  }, [page]);
  const nav = (id) => {
    const label = t(`nav.${id}`);
    return (
      <button
        key={id}
        type="button"
        className={"nav-item" + (page === id ? " on" : "")}
        aria-label={label}
        aria-current={page === id ? "page" : undefined}
        onClick={() => onPage(id)}
      >
        {id === "macro" ? <Gauge size={18} aria-hidden="true" /> : <Icon name={id} />}
        <span>{label}</span>
      </button>
    );
  };
  const book = ledger.demo ? t("app.demoBook") : t("app.realBook");
  return (
    <ShellContext.Provider value={{ ...view, aspect, cols, shell }}>
      <div className="shell" ref={setShell}>
        <nav className="side" aria-label={t("nav.groupLabel")}>
          <div className="brand">
            <Mark />
            <div>
              Stock<small>Portfolio</small>
            </div>
          </div>
          {pageIds[0].map(nav)}
          <hr />
          {pageIds[1].map(nav)}
          {sideExtra}
          <button
            type="button"
            className="ledger"
            aria-label={t("app.switchBookAria", { book })}
            onClick={onLedger}
          >
            <span className="av">
              <Icon name="ledger" size={16} />
            </span>
            <span className="tx">
              {book}
              <small>{t("app.accountsCount", { count: ledger.accounts })}</small>
            </span>
            {ledger.demo && <span className="demo">{t("app.demoBadge")}</span>}
          </button>
        </nav>
        <div className="work">
          <header className="head">
            <h1>{t(`nav.${page}`)}</h1>
            {titleExtra}
            <span className="sp" />
            {filters && <div className="header-tools">{filters}</div>}
          </header>
          <main className="pane" ref={pane} data-cols={cols}>
            <div className="page" data-page={page}>{children}</div>
          </main>
        </div>
      </div>
    </ShellContext.Provider>
  );
}

export function Mark() {
  return (
    <span className="mark" aria-hidden="true">
      <i />
      <i />
      <i />
    </span>
  );
}

// layout = { 1: [col], 2: [col, col], 3: [col, col, col] }, panels = { key: <Panel /> }.
// A col lists panel keys; a nested list is a side-by-side pair. See arrangeGrid in layout.js.
export function Grid({ layout, panels }) {
  const { cols } = useShell(),
    { template, columns } = arrangeGrid(layout, cols);
  const panel = (key) => <React.Fragment key={key}>{panels[key]}</React.Fragment>;
  return (
    <div className="cols" style={{ gridTemplateColumns: template }}>
      {columns.map((items, i) => (
        <div className="col" key={i}>
          {items.map((item) =>
            Array.isArray(item) ? (
              <div className="pair" key={item.join("+")}>
                {item.map(panel)}
              </div>
            ) : (
              panel(item)
            ),
          )}
        </div>
      ))}
    </div>
  );
}

// Read-only detail you read against the page goes in the inspector (DESIGN Inspector-or-Dialog): docked
// beside the page when the page keeps its minimum width, otherwise a sheet over the right of the page that
// leaves the figure in view. Forms and confirmations use Modal directly at every tier.
// `dock` is a page's own inspector slot at 21:9 (null until it mounts). `follow` keeps focus in the list
// whose selection the inspector follows; otherwise focus moves to the inspector and comes back on close.
export function Detail({ title, onClose, dock, follow = false, children }) {
  const { aspect, shell, inspector } = useShell();
  const own = aspect === "21:9" && dock !== undefined;
  if (own && dock === null) return null;
  const target = own ? dock : shell;
  if (!target) return null;
  return createPortal(
    <Inspector title={title} onClose={onClose} sheet={!own && inspector === "sheet"} follow={follow}>
      {children}
    </Inspector>,
    target,
  );
}

function Inspector({ title, onClose, sheet, follow, children }) {
  const close = useRef(onClose),
    ref = useRef(null),
    heading = useRef(null);
  close.current = onClose;
  useEffect(() => {
    const onKey = (e) => {
      // A dialog or a definition popover above the inspector takes Esc first.
      if (e.key === "Escape" && !e.defaultPrevented && !document.querySelector("dialog[open], :popover-open")) close.current();
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, []);
  useLayoutEffect(() => {
    const opener = document.activeElement;
    if (!follow) heading.current.focus({ preventScroll: true });
    return () => {
      // Closing hands focus back to whatever opened the inspector, unless the reader has moved on.
      const lost = document.activeElement === document.body || ref.current?.contains(document.activeElement);
      if (lost && opener?.isConnected && opener !== document.body) opener.focus({ preventScroll: true });
    };
  }, []);
  return (
    <aside className={"insp" + (sheet ? " sheet" : "")} aria-label={title} ref={ref}>
      <header>
        <h2 tabIndex={-1} ref={heading}>{title}</h2>
        <button type="button" className="btn" aria-label={tMain("app.close")} onClick={onClose}>
          <X size={16} aria-hidden="true" />
        </button>
      </header>
      {children}
    </aside>
  );
}

// Arrow keys move focus through rows marked with data-row. Supply onSelect when
// the rows select details within the page.
export function useRowKeys(ids, selected, onSelect) {
  return useCallback(
    (e) => {
      if (e.target.closest("input, select, textarea")) return;
      const focused = e.target.closest("[data-row]")?.dataset.row;
      const current = ids.includes(focused) ? focused : ids.includes(selected) ? selected : null;
      if (current == null) return;
      const next = stepRow(ids, current, e.key);
      if (next === undefined) return;
      e.preventDefault();
      if (next !== selected) onSelect?.(next);
      const row = e.currentTarget.querySelector(`[data-row="${CSS.escape(next)}"]`);
      const controls = "button, a[href], [tabindex]";
      const target = row?.matches(controls) ? row : row?.querySelector(controls);
      target?.focus();
    },
    [ids, selected, onSelect],
  );
}

// Main chart height: fills the rest of the first screen, 240–560 unless min/max are given (the treemap uses
// 320/700); `below` keeps room for content under the chart inside the same card.
// const [ref, height] = useMainChartHeight(); <div ref={ref} className="chart" style={{ height }}>…</div>
export function useMainChartHeight({ min, max, below } = {}) {
  const ref = useRef(null),
    [height, setHeight] = useState(min ?? 240);
  useLayoutEffect(() => {
    const el = ref.current,
      host = el?.closest(".pane, .insp, dialog");
    if (!host) return;
    const measure = () => {
      const card = el.closest(".card") || el,
        next = card.nextElementSibling;
      setHeight(
        mainChartHeight({
          paneHeight: host.clientHeight,
          chartTop: el.getBoundingClientRect().top - host.getBoundingClientRect().top + host.scrollTop,
          cardPaddingBottom: parseFloat(getComputedStyle(card).paddingBottom) || 0,
          nextHeight: next ? next.getBoundingClientRect().height : undefined,
          below,
          min,
          max,
        }),
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(host);
    observer.observe(el.closest(".col, .page") || host.firstElementChild || host);
    return () => observer.disconnect();
  }, [min, max, below]);
  return [ref, height];
}
