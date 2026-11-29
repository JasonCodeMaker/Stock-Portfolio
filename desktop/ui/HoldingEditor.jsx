import React, { useEffect, useRef, useState } from "react";
import { AccountSelect, api, Field, kind, Modal, num } from "./common";
import { useI18n } from "./i18n.jsx";

export const marketNames = {
  XASX: "澳大利亚 ASX",
  XNAS: "美国 Nasdaq",
  XNYS: "美国 NYSE",
  ARCX: "美国 NYSE Arca",
  BATS: "美国 Cboe",
};
export const listingLabel = (a, marketLabel, pending = "上市地待补") =>
  [a.name || a.symbol, (marketLabel ? marketLabel(a.mic) : marketNames[a.mic] || a.mic || pending), a.currency].join(" · ");

export function filterLocalCandidates(listings = [], query = "", { stockAndEtfOnly = false, existingOnly = false } = {}) {
  const q = query.trim().toUpperCase();
  if (!q) return [];
  const pool = stockAndEtfOnly && !existingOnly
    ? listings.filter((asset) => ["EQUITY", "ETF"].includes(asset.kind))
    : listings;
  const matches = pool.filter((a) =>
    (a.symbol || "").toUpperCase().includes(q) || (a.name || "").toUpperCase().includes(q),
  );
  const exact = matches.filter((a) => (a.symbol || "").toUpperCase() === q);
  const chosen = exact.length > 0 ? exact : matches;
  return chosen.map((a) => ({
    assetId: a.id,
    symbol: a.symbol,
    name: a.name,
    currency: a.currency,
    mic: a.mic,
    kind: a.kind,
    source: "local",
  }));
}

export function applyCandidateToForm(form, candidate, { stockAndEtfOnly = false } = {}) {
  const nextKind = stockAndEtfOnly
    ? (["EQUITY", "ETF"].includes(candidate.kind) ? candidate.kind : "EQUITY")
    : (candidate.kind || form.kind || "EQUITY");
  return {
    ...form,
    symbol: (candidate.symbol || "").toUpperCase(),
    assetId: candidate.assetId ?? "",
    mic: (candidate.mic || "").toUpperCase(),
    currency: (candidate.currency || form.currency || "AUD").toUpperCase(),
    name: candidate.name || "",
    kind: nextKind,
  };
}

// A typed ticker names a candidate whether or not it carries the feed spelling:
// "PMGOLD.AX" is the listing "PMGOLD", and "BRK.B" is "BRK-B".
const tickerKey = (value) => String(value || "").trim().toUpperCase().replace(/.AX$/, "").replace(/[./ ]/g, "-");
export const namesCandidate = (query, candidate) =>
  [candidate?.symbol, candidate?.yahooSymbol].some((s) => s && tickerKey(s) === tickerKey(query));

export const isSecurityResolved = (form) =>
  Boolean(form?.symbol?.trim() && form?.mic?.trim() && form?.currency?.trim());

export function PriceRangeHint({ symbol, mic, currency, date, price, initialRange = null }) {
  const { t } = useI18n();
  const [range, setRange] = useState(initialRange);

  useEffect(() => {
    if (!symbol || !mic || !currency || !date || !api?.dailyPriceRange) {
      if (!initialRange) setRange(null);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const res = await api.dailyPriceRange({ symbol, mic, currency, date });
        if (!cancelled) setRange(res || null);
      } catch {
        if (!cancelled) setRange({ status: "unavailable" });
      }
    }, 200);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [symbol, mic, currency, date]);

  if (!range || range.status === "unsupported") return null;
  if (range.status === "non-trading-day") {
    return <div className="range-hint muted" role="status">{t("editor.rangeNonTradingDay")}</div>;
  }
  if (range.status === "unavailable") {
    return <div className="range-hint muted" role="status">{t("editor.rangeUnavailable")}</div>;
  }
  if (range.status !== "ok" || range.low == null || range.high == null) return null;

  const p = Number(price);
  const outOfBounds = price !== "" && price != null && Number.isFinite(p) && p > 0
    && (p < Number(range.low) || p > Number(range.high));

  return (
    <div className={outOfBounds ? "range-hint warn" : "range-hint"} role="status">
      <span>
        {t("editor.rangeBounds", {
          low: num(Number(Number(range.low).toFixed(4))),
          high: num(Number(Number(range.high).toFixed(4))),
          currency: range.currency || currency,
        })}
      </span>
      {range.splitAdjusted && <span className="range-split">{t("editor.rangeSplitNote")}</span>}
      {outOfBounds && <span className="range-warn-msg">{t("editor.rangeOutOfBounds")}</span>}
    </div>
  );
}

export function SecurityFields({ d, form, setForm, stockAndEtfOnly = false, existingOnly = false, error }) {
  const { t, marketLabel } = useI18n();
  const [candidates, setCandidates] = useState([]);
  const [lookupStatus, setLookupStatus] = useState("idle");
  const [detailsOpen, setDetailsOpen] = useState(false);
  const skipLookupRef = useRef(false);
  const formRef = useRef(form);
  formRef.current = form;

  const query = (form.symbol || "").trim();
  const resolved = isSecurityResolved(form);
  const hasDetailError = ["currency", "mic", "name", "asset_kind"].includes(error?.field);
  const showManualDetails = (!existingOnly || !stockAndEtfOnly) && (!resolved ? (detailsOpen || hasDetailError) : (detailsOpen || hasDetailError));

  useEffect(() => {
    if (skipLookupRef.current) {
      skipLookupRef.current = false;
      return;
    }
    if (!query) {
      setCandidates([]);
      setLookupStatus("idle");
      return;
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      if (api?.lookupSecurity) {
        setLookupStatus("loading");
        try {
          const res = await api.lookupSecurity({ query });
          if (cancelled) return;
          if (res?.error === "offline") {
            setLookupStatus("offline");
            setCandidates([]);
            setDetailsOpen(true);
            return;
          }
          let list = Array.isArray(res?.candidates) ? res.candidates : [];
          if (existingOnly) {
            const listingIds = new Set((d?.listings || []).map((l) => l.id));
            list = list.filter((c) => c.assetId != null && (listingIds.size === 0 || listingIds.has(c.assetId)));
          } else if (stockAndEtfOnly) {
            list = list.filter((c) => !c.kind || ["EQUITY", "ETF"].includes(c.kind));
          }
          setLookupStatus("done");
          if (list.length === 1 && namesCandidate(query, list[0])) {
            skipLookupRef.current = true;
            setCandidates([]);
            setForm(applyCandidateToForm(formRef.current, list[0], { stockAndEtfOnly }));
          } else {
            setCandidates(list);
            if (list.length === 0) setDetailsOpen(true);
          }
        } catch {
          if (cancelled) return;
          setLookupStatus("offline");
          setCandidates([]);
          setDetailsOpen(true);
        }
        return;
      }

      const local = filterLocalCandidates(d?.listings || [], query, { stockAndEtfOnly, existingOnly });
      if (cancelled) return;
      setLookupStatus("done");
      if (local.length === 1 && namesCandidate(query, local[0])) {
        skipLookupRef.current = true;
        setCandidates([]);
        setForm(applyCandidateToForm(formRef.current, local[0], { stockAndEtfOnly }));
      } else {
        setCandidates(local);
        if (local.length === 0) setDetailsOpen(true);
      }
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query, existingOnly, stockAndEtfOnly]);

  const errorFor = (field) => error?.field === field && (
    <small className="error-text" role="alert">{error.message}</small>
  );

  const selectCandidate = (c) => {
    skipLookupRef.current = true;
    setCandidates([]);
    setDetailsOpen(false);
    setForm(applyCandidateToForm(form, c, { stockAndEtfOnly }));
  };

  const candidateLabel = (c) => [
    c.symbol,
    c.name,
    c.market || marketLabel(c.mic) || c.mic,
    c.currency,
    c.kind ? t(`editor.type.${c.kind}`) : "",
  ].filter(Boolean).join(" · ");

  const pillSummary = [
    form.symbol,
    form.name && form.name.toUpperCase() !== (form.symbol || "").toUpperCase() ? form.name : "",
    marketLabel(form.mic) || form.mic,
    form.currency,
    t(`editor.type.${form.kind || "EQUITY"}`),
  ].filter(Boolean).join(" · ");

  return (
    <>
      <Field label={t("editor.symbol")}>
        <input
          required
          aria-label={t("editor.symbol")}
          placeholder={t("editor.symbolPlaceholder")}
          value={form.symbol}
          onChange={(e) => {
            skipLookupRef.current = false;
            const symbol = e.target.value.toUpperCase();
            setForm({
              ...form,
              symbol,
              assetId: "",
              mic: "",
              name: "",
            });
          }}
        />
        {errorFor("symbol")}
      </Field>
      {lookupStatus === "loading" && (
        <small className="muted" role="status">{t("editor.lookupLoading")}</small>
      )}
      {lookupStatus === "offline" && (
        <small className="muted" role="status">{t("editor.lookupOffline")}</small>
      )}
      {lookupStatus === "done" && candidates.length === 0 && !resolved && query && (
        <small className="muted" role="status">{t("editor.lookupNoMatch")}</small>
      )}
      {candidates.length > 0 && (
        <div className="security-candidates" role="group" aria-label={t("editor.chooseCandidate")}>
          <span className="security-candidates-label">{t("editor.chooseCandidate")}</span>
          <div className="security-candidates-list">
            {candidates.map((c, idx) => (
              <button
                key={`${c.assetId || "new"}-${c.symbol}-${c.mic || idx}`}
                type="button"
                className="security-candidate"
                onClick={() => selectCandidate(c)}
              >
                {candidateLabel(c)}
              </button>
            ))}
          </div>
        </div>
      )}
      {resolved && (
        <div className="security-pill">
          <span className="security-pill-summary">{pillSummary}</span>
          {(!existingOnly || !stockAndEtfOnly) && (
            <button
              type="button"
              className="lnk"
              onClick={() => setDetailsOpen((open) => !open)}
            >
              {t(detailsOpen ? "editor.hideSecurityDetails" : "editor.editSecurityDetails")}
            </button>
          )}
        </div>
      )}
      {errorFor("asset_kind")}
      {showManualDetails && (
        <>
          <Field label={t("editor.tradeCurrency")}>
            <input
              required
              maxLength={3}
              aria-label={t("editor.tradeCurrency")}
              value={form.currency}
              onChange={(e) => setForm({ ...form, currency: e.target.value.toUpperCase() })}
            />
            {errorFor("currency")}
          </Field>
          <Field label={t("editor.exchangeMarket")}>
            <input
              list="holding-markets"
              aria-label={t("editor.exchangeMarket")}
              placeholder={t("editor.exchangePlaceholder")}
              value={form.mic}
              required={stockAndEtfOnly || form.assetId === "new" || !resolved}
              onChange={(e) => setForm({ ...form, mic: e.target.value.toUpperCase() })}
            />
            <datalist id="holding-markets">
              {Object.keys(marketNames).map((mic) => (
                <option key={mic} value={mic}>
                  {marketLabel(mic)}
                </option>
              ))}
            </datalist>
            {errorFor("mic")}
          </Field>
          <Field label={t("editor.securityNameOpt")}>
            <input aria-label={t("editor.securityNameOpt")} maxLength={stockAndEtfOnly ? 120 : undefined}
              value={form.name || ""} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            {errorFor("name")}
          </Field>
          <Field label={t("editor.securityType")}>
            <select
              aria-label={t("editor.securityType")}
              value={form.kind || "EQUITY"}
              onChange={(e) => setForm({ ...form, kind: e.target.value })}
            >
              <option value="EQUITY">{t("editor.type.EQUITY")}</option>
              <option value="ETF">{t("editor.type.ETF")}</option>
              {!stockAndEtfOnly && <>
                <option value="BOND">{t("editor.type.BOND")}</option>
                <option value="UNKNOWN">{t("editor.type.UNKNOWN")}</option>
              </>}
            </select>
          </Field>
        </>
      )}
    </>
  );
}

export function HoldingEditor({ d, run, action, row, account, close }) {
  const { t, kindLabel } = useI18n();
  const [form, setForm] = useState({
    account: row?.accountId || account || d.selected[0] || d.accounts.find((a) => a.active)?.id || "",
    date: d.date,
    quantity: row?.rawQuantity || "",
    symbol: row?.ticker || "",
    assetId: row?.assetId || "",
    currency: row?.localCurrency || "AUD",
    mic: row?.mic || "",
    reference: "",
    price: "",
    localCost: "",
    audCost: "",
    type: row?.type || "stock",
  });
  const [saving, setSaving] = useState(false);
  const field = (key, label, type = "text", required = true) => (
    <Field label={label}>
      <input
        type={type}
        step="any"
        min={type === "number" ? 0 : undefined}
        required={required}
        value={form[key]}
        onChange={(e) => setForm({ ...form, [key]: e.target.value })}
      />
    </Field>
  );
  async function save(e) {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    const ok = await run(async () => {
      if (action === "price")
        await api.savePrice({ assetId: row.assetId, date: form.date, price: form.price });
      else if (action === "fx")
        await api.savePrice({ from: row.localCurrency, date: form.date, price: form.price });
      else if (action === "type")
        await api.allocationSettings({
          ...d.settings,
          typeOverrides: { ...d.settings.typeOverrides, [row.assetId]: form.type },
        });
      else await api.recordHolding({
        ...form,
        audCost: form.currency === "AUD" ? "" : form.audCost,
        costOnly: action === "cost",
      });
      return true;
    }, t("app.saved"));
    setSaving(false);
    if (ok) close(true);
  }
  return (
    <Modal title={t(`editor.title.${action}`) + (row ? " · " + row.ticker : "")} close={() => close(false)}>
      {row && (
        <p className="muted">
          {t("editor.summaryMeta", { account: row.accountName, name: row.name, qty: num(row.quantity) })}
        </p>
      )}
      <form onSubmit={save}>
        <div className="form-grid">
          {!row && (
            <Field label={t("editor.recordAccount")}>
              <AccountSelect data={d} value={form.account} set={(account) => setForm({ ...form, account })} />
            </Field>
          )}
          {action !== "type" &&
            (action === "cost" ? (
              <Field label={t("editor.costReceiptDate")}>
                <input type="date" readOnly value={form.date} />
              </Field>
            ) : (
              field("date", t("editor.recordDate"), "date")
            ))}
          {action === "position" && (
            <>
              <SecurityFields d={d} form={form} setForm={setForm} />
              {field("quantity", t("editor.qtyAsOfDate"), "number")}
            </>
          )}
          {action === "price" && (
            <>
              {field("price", t("editor.unitPrice", { currency: row.localCurrency }), "number")}
              <PriceRangeHint
                symbol={form.symbol}
                mic={form.mic}
                currency={form.currency}
                date={form.date}
                price={form.price}
              />
            </>
          )}
          {action === "fx" && field("price", t("editor.fxUnits", { currency: row.localCurrency }), "number")}
          {action === "type" && (
            <Field label={t("editor.securityType")}>
              <select value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })}>
                {Object.keys(kind)
                  .filter((k) => k !== "cash")
                  .map((k) => (
                    <option key={k} value={k}>
                      {kindLabel(k)}
                    </option>
                  ))}
              </select>
            </Field>
          )}
          {["position", "cost"].includes(action) && (
            <>
              {field(
                "localCost",
                t("editor.totalCostLocal", {
                  currency: form.currency,
                  optional: action === "position" ? t("editor.optionalComma") : "",
                }),
                "number",
                action === "cost" && (form.currency === "AUD" || !form.audCost),
              )}
              {action === "position" && (
                <PriceRangeHint
                  symbol={form.symbol}
                  mic={form.mic}
                  currency={form.currency}
                  date={form.date}
                  price={Number(form.localCost) > 0 && Number(form.quantity) > 0
                    ? Number(form.localCost) / Number(form.quantity)
                    : ""}
                />
              )}
              {form.currency !== "AUD" && (
                <details>
                  <summary>{t("editor.recordHistoricalAud")}</summary>
                  {field("audCost", t("editor.historicalAudAmount"), "number", false)}
                  <small>{t("editor.historicalAudHint", { currency: form.currency })}</small>
                </details>
              )}
              {field("reference", t("editor.evidenceRefOpt"), "text", false)}
            </>
          )}
        </div>
        <div className="actions">
          <button className="primary" disabled={saving}>
            {action === "position" ? t("editor.saveHolding") : t("app.save")}
          </button>
        </div>
      </form>
    </Modal>
  );
}
