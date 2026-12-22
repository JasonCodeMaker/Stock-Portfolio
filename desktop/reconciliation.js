import Decimal from "decimal.js";
import { createHash, randomUUID } from "node:crypto";
import { accountSnapshot, last, live, loadBook, positions, posting } from "./flows.js";
import { BROKER, hasTable, json, preference, putPref, resolveAsset, saveEvent, transaction } from "./ledger.js";
import { importedKeysStorageKey } from "./brokers/syncEngine";
import { marketTime, shiftDay } from "./marketDays.js";
import { tMain } from "./i18n/index.js";

const D = n => new Decimal(n ?? 0);
const hash = data => createHash("sha256").update(JSON.stringify(data)).digest("hex");
const cents = c => c === "AUD" || c === "USD";
export const cashMatches = (currency, delta) => D(delta).abs().lt(cents(currency) ? "0.01" : "0.005");
const today = () => marketTime(Date.now()).date;
const check = condition => { if (!condition) throw Error(tMain("rec.stale")); };
const raw = row => ({ ...JSON.parse(row.data), id: row.id, created: row.created, undone: row.undone, account: row.account });

export function readDecisions(db) {
  return hasTable(db, "sp_reconciliations")
    ? db.prepare("SELECT * FROM sp_reconciliations ORDER BY created DESC,rowid DESC").all().map(raw) : [];
}

function activity(e) {
  return { date: e.date.slice(0, 10), type: e.activityType, symbol: e.assetSymbol, currency: e.currency,
    quantity: e.quantity, amount: posting(e)?.cash.toFixed(), ref: e.sourceSystem === "MANUAL" ? undefined : e.sourceRecordId };
}

function holdings(book, pos, broker) {
  const rows = [], used = new Set(), reported = broker.positions || [];
  for (const p of reported) {
    const matches = [...book.assets.values()].filter(a => a.symbol.toUpperCase() === p.symbol &&
      a.currency === p.currency && (!p.mic || p.mic === a.mic));
    const held = matches.filter(a => !D(pos.holdings.get(a.id)).isZero());
    const asset = held.length === 1 ? held[0] : matches.length === 1 ? matches[0] : null;
    const ambiguous = (!asset && matches.length > 1) || reported.some(q => q !== p && q.symbol === p.symbol &&
      q.currency === p.currency && (!p.mic || !q.mic || q.mic === p.mic));
    if (ambiguous) matches.forEach(a => used.add(a.id));
    if (asset) used.add(asset.id);
    rows.push({ symbol: p.symbol, currency: p.currency, mic: p.mic, asset: asset?.id,
      ledger: ambiguous ? null : D(pos.holdings.get(asset?.id)).toFixed(), broker: p.quantity, ambiguous });
  }
  for (const [asset, qty] of pos.holdings) {
    if (qty.isZero() || used.has(asset)) continue;
    const a = book.assets.get(asset);
    if (a) rows.push({ asset, symbol: a.symbol, currency: a.currency, mic: a.mic, ledger: qty.toFixed(), broker: "0" });
  }
  return rows;
}

// Derive discrepancies from the actual dated ledger, never from today's holdings or a broker NAV override.
export function compareSnapshot(book, account, broker, decisions = [], asOf = today()) {
  const id = account.id, date = broker.day, pos = positions(book, account, date);
  const entries = (book.byAccount.get(id) || []).filter(e => e.day <= date && live(e.current));
  const records = decisions.filter(r => r.account === id && !r.undone && r.date <= date);
  const rows = [];
  function add(kind, data) {
    const { ledger, broker: expected, currency, asset, symbol, ambiguous } = data;
    const delta = ledger == null ? null : D(expected).minus(ledger).toFixed();
    const key = hash([id, broker.source, kind, currency, symbol, data.mic || book.assets.get(asset)?.mic, ambiguous && rows.length]);
    const related = entries.filter(({ current: e }) => kind === "holding" ? e.assetId === asset :
      kind === "cash" ? e.currency === currency : false);
    const evidence = hash(related.map(e => e.current));
    const token = hash([key, date, ledger, expected, evidence, records[0]?.id]);
    const r = { account: id, date, source: broker.source, kind, ...data, key, delta, token, evidence,
      activities: related.slice(-5).reverse().map(e => activity(e.current)) };
    const matched = delta != null && (kind === "holding" ? D(delta).abs().lte("1e-8") : cashMatches(currency, delta));
    r.status = matched ? (D(delta).isZero() ? "ok" : "tiny") : "manual";
    r.reason = ambiguous ? "ambiguous" : ledger == null ? "unpriced" : kind === "nav" ? "valuation" :
      kind === "holding" ? "quantity" : "unknown";
    r.canAdopt = !matched && ledger != null && !pos.warnings.length &&
      (kind === "holding" ? !!(asset || data.mic) && !D(expected).isNegative() : kind === "cash" ?
        date > (preference(book.db, "opening-date", id) || "") : true);
    const prior = records.find(x => x.key === key);
    if (matched && prior && ["adjust", "holding", "replace"].includes(prior.action)) r.status = "fixed";
    if (!matched && prior && prior.delta === delta && prior.date <= date && !prior.closed &&
        (!prior.until || prior.until > asOf) && ["ignore","local","nav"].includes(prior.action)) {
      // Ignore ordinary later trades that preserve the discrepancy, but reopen for backfilled or amended evidence.
      const unchanged = prior.evidence === hash(related.filter(e => e.day <= prior.date).map(e => e.current));
      if (unchanged && (prior.action === "ignore" || (prior.date === date && prior.broker === expected))) {
        r.status = prior.action === "ignore" ? "ignored" : "fixed";
        r.until = prior.until;
      }
    }
    if (kind === "cash" && !matched && delta != null) {
      const candidates = records.filter(x => x.key === key && x.action === "adjust" && D(x.delta).neg().eq(delta) &&
        !records.some(other => other.action === "replace" && other.event === x.event));
      const old = candidates.length === 1 && candidates[0];
      const adjustment = old && related.find(e => e.current.id === old.event);
      if (adjustment && hash(adjustment.current) === old.eventHash) {
        const real = related.filter(({ current: e, day }) => day <= old.date && e.metadata?.brokerSync &&
          !old.existing.includes(e.id) && posting(e)?.cash.eq(old.delta));
        if (real.length === 1) {
          r.status = "auto";
          r.reason = "replace";
          r.replaces = old.event;
          r.activities = [activity(real[0].current), activity(adjustment.current)];
          r.canAdopt = false;
        }
      }
      if (r.status === "manual") {
        const possible = related.filter(e => !e.current.metadata?.reconciliation &&
          posting(e.current)?.cash.neg().eq(delta));
        if (possible.length) {
          r.reason = "possibleDuplicate";
          r.activities = possible.slice(-5).reverse().map(e => activity(e.current));
        } else if (D(delta).abs().lt(1)) r.reason = "charges";
      }
      if (cents(currency) && D(delta).abs().lt(1)) r.minor = true;
    }
    rows.push(r);
  }
  for (const currency of [...new Set([...pos.cash.keys(), ...Object.keys(broker.cash)])].sort()) {
    add("cash", { currency, ledger: D(pos.cash.get(currency)).toFixed(), broker: D(broker.cash[currency]).toFixed() });
  }
  const cash = rows.slice();
  for (const r of cash) {
    if (r.status === "manual" && cash.some(o => o !== r && o.status === "manual" && D(o.delta).mul(r.delta).lt(0)))
      r.reason = "exchange";
  }
  for (const item of holdings(book, pos, broker)) add("holding", item);
  // NAV is a secondary check. Missing prices and unresolved components must not create an extra cash issue.
  if (broker.nav != null && rows.every(r => ["ok","tiny","fixed"].includes(r.status))) {
    const local = accountSnapshot({ ...book, live: null, brokerValues: new Map(), portfolioRates: null }, account, date, {}, pos);
    const value = local.valuation.total;
    add("nav", { currency: "AUD", ledger: value == null ? null : D(value).toFixed(), broker: D(broker.nav).toFixed() });
    const nav = rows.at(-1);
    if (value == null) nav.status = "unavailable";
    else if (nav.status === "manual") {
      // Different per-currency precision can add up to a whole cent after conversion.
      const residual = cash.reduce((sum,r) => {
        const rate = local.rows.find(v => v.type === "cash" && v.localCurrency === r.currency)?.fx;
        return rate && r.status === "tiny" ? sum.minus(D(r.delta).mul(rate)) : sum;
      }, D(nav.delta));
      if (cashMatches("AUD", residual)) nav.status = "tiny";
    }
    if (local.rows.some(r => r.priceUpdatedAt && r.priceUpdatedAt !== date && r.type !== "cash" ||
        r.localCurrency !== "AUD" && r.fxDate !== date)) nav.reason = "timing";
  }
  return rows;
}

// End a dismissal on the first changed snapshot, even when another sync overwrites that same day.
export function closeResolvedIgnores(db, id, date) {
  const pending = db.prepare(`SELECT * FROM sp_reconciliations WHERE account=? AND undone IS NULL
    AND json_extract(data,'$.action')='ignore' AND json_extract(data,'$.closed') IS NULL`).all(id).map(raw);
  if (!pending.length) return;
  const book = loadBook(db), a = book.accounts.find(x => x.id === id);
  const broker = book.brokerValues.get(id).at(-1);
  if (broker.day !== date) return;
  const rows = compareSnapshot(book, a, broker, book.decisions);
  for (const item of pending) {
    if (item.date <= date && !rows.some(r => r.key === item.key && r.status === "ignored"))
      db.prepare("UPDATE sp_reconciliations SET data=json_set(data,'$.closed',?) WHERE id=?").run(date,item.id);
  }
}

export function reconciliation(book, accounts, date) {
  const decisions = book.decisions || readDecisions(book.db);
  const rows = accounts.flatMap(a => {
    const broker = last(book.brokerValues.get(a.id), date);
    if (!broker) return [];
    return compareSnapshot(book, a, broker, decisions);
  });
  const history = decisions.filter(r => r.date <= date).map(({ existing, eventHash, event, imports, ...r }) => ({
    ...r, closed: r.closed || (r.action === "ignore" && r.until && r.until <= today()) ||
      (r.action === "adjust" && decisions.some(x => !x.undone && (x.action === "replace" && x.event === event || x.reversals?.some(v => v.event === event)))),
  }));
  return { rows, history };
}

function log(db, row, action, metadata) {
  const { key, delta, date, kind, currency, symbol, ledger, broker, source, evidence } = row;
  db.prepare("INSERT INTO sp_reconciliations(id,account,created,data) VALUES(?,?,?,?)").run(
    randomUUID(), row.account, new Date().toISOString(),
    JSON.stringify({ key, delta, date, kind, currency, symbol, ledger, broker, source, evidence, action, ...metadata }));
}

function undo(db, id) {
  const record = db.prepare("SELECT * FROM sp_reconciliations WHERE id=? AND undone IS NULL").get(id);
  check(record);
  const r = raw(record);
  check(!r.closed);
  if (r.event) {
    const e = db.prepare("SELECT data FROM sp_events WHERE account=? AND id=?").get(r.account, r.event);
    check(e && hash(json(e.data)) === r.eventHash);
    const current = json(e.data);
    saveEvent(db, { ...current, status: r.action === "replace" ? "POSTED" : "VOID" });
  }
  if (r.holding) {
    const latest = db.prepare("SELECT id FROM sp_holding_evidence WHERE account=? AND asset=? AND day=? ORDER BY id DESC LIMIT 1")
      .get(r.account, r.asset, r.date);
    check(latest?.id === r.holding);
    db.prepare("DELETE FROM sp_holding_evidence WHERE id=?").run(r.holding);
  }
  if (r.imports) undoImports(db, r);
  db.prepare("UPDATE sp_reconciliations SET undone=? WHERE id=?").run(new Date().toISOString(), id);
  return true;
}

export function reconcile(db, { action, tokens, days = 0, id }, nested = false) {
  const apply = () => {
    if (action === "undo") return undo(db, id);
    check(Array.isArray(tokens) && tokens.length && new Set(tokens).size === tokens.length &&
      (tokens.length === 1 || action === "replace"));
    const book = loadBook(db);
    const { rows } = reconciliation(book, book.accounts.filter(a => a.active), book.latest);
    for (const token of tokens) {
      const r = rows.find(item => item.token === token);
      check(r && ["manual","auto"].includes(r.status));
      const { account, date, currency } = r;
      let details = {};
      if (action === "ignore") {
        check([0,1,7,30].includes(days));
        details.until = days ? shiftDay(today(), days) : null;
      } else if (action === "adjust") {
        check(r.kind === "cash" && r.canAdopt);
        const event = saveEvent(db, { id: randomUUID(), accountId: account, date, currency,
          activityType: D(r.delta).gt(0) ? "CREDIT" : "DEBIT", amount: D(r.delta).abs().toFixed(),
          sourceSystem: "MANUAL", status: "POSTED", isUserModified: true, metadata: { reconciliation: true },
          comment: tMain("rec.adjust") });
        details = { event: event.id, eventHash: hash(event),
          existing: (book.byAccount.get(account) || []).filter(e => e.day <= date && e.current.currency === currency)
            .map(e => e.current.id) };
      } else if (action === "replace") {
        check(r.status === "auto" && r.replaces);
        const before = json(db.prepare("SELECT data FROM sp_events WHERE id=?").get(r.replaces).data);
        const event = saveEvent(db, { ...before, status: "VOID" });
        details = { event: event.id, eventHash: hash(event) };
      } else if (action === "holding") {
        check(r.kind === "holding" && r.canAdopt);
        const asset = r.asset || resolveAsset(db, { symbol:r.symbol, exchangeMic:r.mic, requireMarketMatch:true }, currency);
        const added = db.prepare("INSERT INTO sp_holding_evidence(account,asset,day,quantity,reported,reference) VALUES(?,?,?,?,1,?)")
          .run(account, asset, date, r.broker, r.source);
        details = { holding: Number(added.lastInsertRowid), asset };
      } else {
        check(["local","nav"].includes(action) && r.kind === "nav" && r.canAdopt);
      }
      log(db, r, action, details);
    }
    return true;
  };
  return nested ? apply() : transaction(db, apply);
}

// A preview is one indivisible broker evidence group. Never split FX legs or import unchecked edits.
export function suggestImport(db, summary, valuation) {
  if (!valuation || !summary.rows.length || summary.choices.length || summary.repaired || summary.enriched ||
      summary.rows.some(r => r.status !== "new") || summary.invalid || summary.unknown.length) return null;
  const book = loadBook(db), account = book.accounts.find(a => a.id === summary.account && a.active);
  if (!account || book.brokerValues.get(account.id)?.at(-1)?.day > valuation.date) return null;
  const compared = compareSnapshot(book, account, { ...valuation, day: valuation.date }, book.decisions);
  const affected = new Map(), reversals = [];
  for (const entry of summary.rows) {
    if (entry.date.slice(0,10) > valuation.date) return null;
    const post = posting({ ...entry, activityType: entry.type, assetId: entry.symbol });
    if (!post) return null;
    for (const [kind, move] of [["cash", post.cash], ["holding", post.units]]) {
      if (!move || move.isZero()) continue;
      const matches = compared.filter(r => r.kind === kind && entry.currency === r.currency &&
        (kind === "cash" || r.symbol === entry.symbol && (!entry.mic || !r.mic || r.mic === entry.mic)));
      if (matches.length !== 1 || !matches[0].delta) return null;
      const r = matches[0];
      affected.set(r, (affected.get(r) || D(0)).plus(move));
    }
  }
  if (!affected.size) return null;
  for (const [r, move] of affected) {
    const remaining = move.minus(r.delta);
    if (r.kind === "cash" && cashMatches(r.currency, r.delta) && !move.isZero()) {
      // A balanced snapshot plus a late receipt should not silently post the same cash twice.
      const matches = book.decisions.filter(d => d.action === "adjust" && d.key === r.key && !d.undone &&
        move.eq(d.delta) && summary.rows.filter(e => e.currency === r.currency && e.date.slice(0,10) <= d.date &&
          posting({ ...e, activityType:e.type, assetId:e.symbol })?.cash.eq(move)).length === 1 &&
        book.byAccount.get(account.id)?.some(e => e.current.id === d.event && hash(e.current) === d.eventHash));
      if (matches.length !== 1) return null;
      const { event, date, delta } = matches[0];
      reversals.push({event, date, delta, currency:r.currency});
    } else if (r.status !== "manual" || !(r.kind === "cash" ? cashMatches(r.currency, remaining) : remaining.abs().lte("1e-8"))) {
      return null;
    }
  }
  const items = [...affected.keys()];
  return { ...items[0], token: hash([items, summary.rows, reversals]), items, reversals, status: "auto", reason: "import",
    canAdopt: false, activities: summary.rows.map(e => ({ ...e, amount: posting({ ...e, activityType:e.type, assetId:e.symbol }).cash.toFixed() })) };
}

const syncKeys = db => new Set(json(preference(db, BROKER, importedKeysStorageKey()), []));
function undoImports(db, r) {
  const keys = syncKeys(db);
  for (const { event, fingerprint } of r.imports.reversals || []) {
    const e = db.prepare("SELECT data FROM sp_events WHERE account=? AND id=?").get(r.account, event);
    check(e && hash(json(e.data)) === fingerprint);
    saveEvent(db, { ...json(e.data), status: "POSTED" });
  }
  for (const key of r.imports.keys) check(keys.delete(key));
  for (const [id, fingerprint] of r.imports.events) {
    const event = db.prepare("SELECT data FROM sp_events WHERE account=? AND id=?").get(r.account, id);
    check(event && hash(json(event.data)) === fingerprint);
    db.prepare("DELETE FROM sp_events WHERE account=? AND id=?").run(r.account, id);
  }
  putPref(db, BROKER, importedKeysStorageKey(), JSON.stringify([...keys].sort()));
}

// The renderer only supplies preview tokens. Repeat validation on the main process's original reports.
export async function confirmImports(db, requests, previews, batch, replacements = []) {
  check(Array.isArray(requests) && requests.length > 0);
  const used = new Set();
  db.exec("BEGIN IMMEDIATE");
  try {
    for (const { preview, token } of requests) {
      const p = previews.get(preview);
      check(p && !used.has(p.account));
      used.add(p.account);
      const args = [db, p.account, p.broker, p.report, p.source];
      const current = suggestImport(db, await batch(...args), p.report.valuation);
      check(current && current.token === token);
      const before = new Set(db.prepare("SELECT id FROM sp_events WHERE account=?").all(p.account).map(e => e.id));
      const priorKeys = syncKeys(db);
      const result = await batch(...args, "nested");
      check(!result.updated && result.imported === current.activities.length);
      const events = db.prepare("SELECT id,data FROM sp_events WHERE account=?").all(p.account)
        .filter(e => !before.has(e.id)).map(e => [e.id, hash(json(e.data))]);
      check(events.length === result.imported);
      const keys = [...syncKeys(db)].filter(k => !priorKeys.has(k));
      const reversals = current.reversals.map(({event}) => {
        const prior = json(db.prepare("SELECT data FROM sp_events WHERE account=? AND id=?").get(p.account,event).data);
        const reversed = saveEvent(db, { ...prior, status:"VOID" });
        return {event, fingerprint:hash(reversed)};
      });
      const book = loadBook(db), a = book.accounts.find(a => a.id === p.account);
      const after = compareSnapshot(book, a, book.brokerValues.get(a.id).at(-1));
      check(current.items.every(item => after.some(r => r.kind === item.kind && r.currency === item.currency &&
        r.symbol === item.symbol && (!item.mic || item.mic === r.mic) && ["ok","tiny"].includes(r.status))));
      log(db, current, "import", { imports: { events, keys, reversals }, activities: current.activities, reversals:current.reversals });
    }
    if (replacements.length) reconcile(db, { action: "replace", tokens: replacements }, true);
    db.exec("COMMIT");
    for (const { preview } of requests) previews.delete(preview);
    return true;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
