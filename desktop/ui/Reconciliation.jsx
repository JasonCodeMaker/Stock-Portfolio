import React, { useState } from "react";
import { Check, CircleCheck, CircleHelp, Layers, ListChecks, ShieldCheck, SlidersHorizontal } from "lucide-react";
import { api, Modal } from "./common";
import { useI18n } from "./i18n.jsx";
import "./reconciliation.css";

export const pending = r => ["manual","auto"].includes(r.status);
export function reviewItems(data, reports) {
  const suggestions = Object.values(reports).filter(p => p.suggestion && p.token && !p.done)
    .map(p => ({ ...p.suggestion, preview: p.token }));
  const replaced = new Set(suggestions.flatMap(s => s.items.map(i => i.key)));
  return [...suggestions, ...(data?.rows || []).filter(r => !replaced.has(r.key))];
}
const matches = (r, status) => status === "all" || (status === "open" ? pending(r) :
  status === "passed" ? ["ok","tiny","fixed"].includes(r.status) : r.status === status);
const metrics = [["open",ListChecks],["auto",CircleCheck],["manual",CircleHelp],["passed",ShieldCheck]];
const statuses = ["open","auto","manual","passed","ignored","unavailable","all"];
const kinds = ["all","cash","holding","nav"];
const kindKey = kind => ["holding","nav"].includes(kind) ? kind + "Label" : kind;

export function Reconciliation({ rows, history, showingHistory, nameOf, accountName, date, run, navigate, committed }) {
  const { t, typeLabel, formatDateTime } = useI18n();
  const label = (key, p) => t("rec." + key, p);
  const [status, setStatus] = useState("open");
  const [kind, setKind] = useState("all");
  const [pick, setPick] = useState(null);
  const [excluded, setExcluded] = useState([]);
  const [dialog, setDialog] = useState(null);
  const [days, setDays] = useState(0);
  const [busy, setBusy] = useState(false);
  const [rules, setRules] = useState(false);
  const list = rows.filter(r => matches(r, status) && (kind === "all" || (r.items || [r]).some(i => i.kind === kind)));
  const row = list.find(r => r.token === pick) || list[0];
  const selected = list.filter(r => r.status === "auto" && !excluded.includes(r.token));
  const title = r => (r.symbol || r.currency) + " " + label(kindKey(r.kind));
  const unit = (r, v, sign = false) => {
    if (v == null) return "—";
    const [integer, fraction = ""] = String(v).split(".");
    const digits = r.kind === "holding" || /e/i.test(String(v)) ? String(v) : integer + "." + fraction.padEnd(2, "0");
    const n = (sign && Number(v) > 0 ? "+" : "") + digits.replace(/^-/, "−");
    return r.kind === "holding" ? label("shares", { n }) : n;
  };
  function mark(r) {
    const Icon = r.status === "manual" ? CircleHelp : r.status === "auto" ? CircleCheck : Check;
    return <span className={"rc-status " + (r.minor ? "minor" : r.status)}><Icon size={14} />
      {label(r.minor && r.status === "manual" ? "minor" : r.status)}</span>;
  }
  function values(r) {
    return <div className="rc-values">{["ledger","broker","gap"].map(key =>
      <div key={key}><small>{label(key)}</small><strong>{unit(r, key === "gap" ? r.delta : r[key], key === "gap")}</strong></div>)}</div>;
  }
  function receipts(r) {
    return r.activities?.length > 0 && <div className="rc-receipts">
      {r.reversals?.map(v => <div className="notice" key={v.event}>{label("replaceFirst")}
        <b> {v.date} · {v.currency} {v.delta}</b></div>)}
      <h3>{label("related")} {r.status !== "auto" && !r.action && <small>{label("lastFive")}</small>}</h3>
      {r.activities.map((v,i) => <div className="rc-line" key={i}>
        <span>{String(v.date).slice(0,10)} · {v.symbol} {typeLabel(v.type)}
          {v.ref && <small>{v.ref}</small>}</span>
        <b>{Number(v.quantity) ? label("shares", { n:v.quantity }) + " · " : ""}{v.currency} {v.amount}</b>
      </div>)}
    </div>;
  }
  function toggle(r) {
    setExcluded(old => old.includes(r.token) ? old.filter(k => k !== r.token) : [...old,r.token]);
  }
  const ask = (action, items) => {
    setDays(0);
    setDialog({ action, items });
  };
  const close = () => { if (!busy) setDialog(null); };
  async function submit() {
    const { action, items } = dialog;
    const chosen = action === "batch" ? items.filter(r => !excluded.includes(r.token)) : items;
    setBusy(true);
    try {
      await run(async () => {
        const requests = chosen.filter(r => r.preview).map(r => ({ token:r.token, preview:r.preview }));
        const tokens = chosen.filter(r => !r.preview).map(r => r.token);
        await api.reconcile({ action:action === "batch" ? "confirm" : action, tokens, requests, id:items[0].id, days });
        chosen.filter(r => r.preview).forEach(r => committed(r.account));
        setDialog(null);
      }, label("saved"));
    } finally { setBusy(false); }
  }
  function detail(r) {
    const auto = r.status === "auto";
    const action = r.kind === "cash" ? "adjust" : r.kind === "holding" ? "holding" : "nav";
    return <article className="rc-detail">
      <div className="rc-line"><h2>{title(r)}</h2>{mark(r)}</div>
      <small>{nameOf(r.account)} · {r.date} · {r.source}</small>
      {values(r)}
      {r.items?.slice(1).map(i => <React.Fragment key={i.key}><b>{title(i)}</b>{values(i)}</React.Fragment>)}
      <p>{label(auto ? r.reason + "Note" : ["ok","tiny","fixed","ignored"].includes(r.status) ? r.status : r.reason)}</p>
      {r.until && <p>{label("until", { date:r.until })}</p>}
      {receipts(r)}
      <div className="rc-actions">
        {auto && <button className="btn pri" onClick={() => ask(r.reason, [r])}>{label(r.reason)}</button>}
        {r.status === "manual" && <>
          {r.canAdopt && <button className="btn pri" onClick={() => ask(action,[r])}>{label(action)}</button>}
          {r.kind === "nav" ? <button className="btn" onClick={() => ask("local",[r])}>{label("local")}</button> : <>
            {r.reason === "exchange" && <button className="btn" onClick={() => navigate("fx",r)}>{t("cash.enterFx")}</button>}
            <button className="btn" onClick={() => navigate("add",r)}>{label("add")}</button>
            <button className="btn" onClick={() => navigate("edit",r)}>{label("edit")}</button>
          </>}
          <button className="btn" onClick={() => ask("ignore",[r])}>{label("ignore")}</button>
        </>}
        {["fixed","ignored"].includes(r.status) && <button className="btn" onClick={() => navigate("history")}>{label("history")}</button>}
      </div>
    </article>;
  }
  function modal() {
    const { action, items } = dialog, batch = action === "batch", undo = action === "undo";
    const chosen = batch ? items.filter(r => !excluded.includes(r.token)) : items;
    return <Modal title={label(undo && items[0].action === "ignore" ? "restore" : action)} close={close}>
      <div className="rc-modal">
        {items.map(r => {
          const op = batch ? r.reason : action;
          return <section key={r.id || r.token}>
            <label className="rc-entry">{batch && <input type="checkbox" checked={!excluded.includes(r.token)} onChange={() => toggle(r)} />}
              <b>{nameOf(r.account)} · {title(r)} · {r.date}</b></label>
            {values(r)}
            {r.items?.slice(1).map(i => <React.Fragment key={i.key}><b>{title(i)}</b>{values(i)}</React.Fragment>)}
            <p>{label(["nav","local"].includes(op) ? "valuation" : op + "Note")}</p>
            {(r.status === "auto" || undo) && receipts(r)}
            {!undo && action !== "ignore" && <div className="rc-line"><b>{label("after")}</b>
              <b>{unit(r, action === "local" ? r.ledger : r.broker)}</b></div>}
          </section>;
        })}
        {action === "ignore" && [0,1,7,30].map(n => <label key={n} className="rc-entry">
          <input type="radio" name="days" checked={days===n} onChange={() => setDays(n)} />
          {n ? label("later",{ n }) : label("persistent")}</label>)}
        <div className="rc-actions">
          <button className="btn" onClick={close} disabled={busy}>{label("cancel")}</button>
          <button className="btn pri" disabled={!chosen.length || busy} onClick={submit}>{label("confirm")}{batch && " ("+chosen.length+")"}</button>
        </div>
      </div>
    </Modal>;
  }
  if (showingHistory) return <section className="card rc">
    <h2>{label("history")}</h2>
    {!history.length && <p>{label("noHistory")}</p>}
    {history.map(r => <div key={r.id} className="rc-log rc-line">
      <div><b>{nameOf(r.account)} · {title(r)} · {label(r.action)}</b>
        <small>{formatDateTime(r.created)} · {r.source} · {r.date} · {label("gap")} {unit(r,r.delta,true)}</small>
        {r.until && <small>{label("until",{date:r.until})}</small>}
        <details><summary>{label("review")}</summary>{values(r)}{receipts(r)}</details></div>
      {r.undone || r.closed ? <small>{label(r.undone?"undone":"expired")}</small> :
        <button className="btn" onClick={() => ask("undo",[r])}>{label(r.action==="ignore"?"restore":"undo")}</button>}
    </div>)}
    {dialog && modal()}
  </section>;
  return <section className="card rc">
    <div className="rc-line">
      <div><h2 className="rc-entry"><Layers size={18}/>{label("heading",{account:accountName})}</h2>
        <small>{label("asof",{date})}</small></div>
      <button className="btn" aria-expanded={rules} onClick={() => setRules(!rules)}><SlidersHorizontal size={15}/>{label("rules")}</button>
    </div>
    {rules && <p>{label("ruleText")}</p>}
    <div className="rc-metrics">{metrics.map(([key,Icon]) => <button key={key} aria-pressed={status===key}
      onClick={() => {setStatus(key);setKind("all");}}>
      <span className="rc-entry"><Icon size={16}/>{label(key)}</span><b>{rows.filter(r => matches(r,key)).length}</b>
    </button>)}</div>
    <div className="rc-line">
      <div className="rc-kinds">{kinds.map(k => <button key={k} aria-pressed={kind===k} onClick={() => setKind(k)}>{label(kindKey(k))}</button>)}</div>
      <select className="btn" aria-label={label("scope")} value={status} onChange={e => setStatus(e.target.value)}>
        {statuses.map(s => <option key={s} value={s}>{label(s)}</option>)}
      </select>
    </div>
    {!row ? <div className="rc-empty"><ShieldCheck size={26}/>
      <p>{label(!rows.length?"noSnapshot":kind==="nav" && !rows.some(r=>r.kind==="nav")?"navWait":"empty")}</p>
      {rows.length > 0 && status!=="all" && <button className="btn" onClick={() => {setKind("all");setStatus("all");}}>{label("all")}</button>}
      <button className="btn" onClick={() => navigate("statement")}>{t("imports.tile.reconcile")}</button>
    </div> : <div className="rc-split">
      <div className="rc-list" onKeyDown={e => {
        if (!["ArrowDown","ArrowUp"].includes(e.key)) return;
        e.preventDefault();
        const next = list[list.indexOf(row)+(e.key==="ArrowDown"?1:-1)];
        if (next) { setPick(next.token); e.currentTarget.querySelector('[data-item="'+next.token+'"]')?.focus(); }
      }}>
        {list.map(r => <div key={r.token} className={"rc-item"+(r===row?" on":"")}>
          {r.status==="auto" && <input type="checkbox" aria-label={label("select")+" "+title(r)} checked={!excluded.includes(r.token)} onChange={() => toggle(r)} />}
          <button data-item={r.token} aria-pressed={r===row} onClick={() => setPick(r.token)}>
            <b>{title(r)}</b><small>{nameOf(r.account)} · {unit(r,r.delta,true)}</small>{mark(r)}
          </button>
        </div>)}
      </div>
      {detail(row)}
    </div>}
    {list.some(r => r.status==="auto") && <div className="rc-line rc-footer">
      <span>{label("selected",{ n:selected.length })}</span>
      <button className="btn pri" disabled={!selected.length} onClick={() => ask("batch",selected)}>{label("preview")}</button>
    </div>}
    {dialog && modal()}
  </section>;
}
