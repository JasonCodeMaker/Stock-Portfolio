import Decimal from "decimal.js";
import type { NetworkClient, NetworkRequest, NetworkResponse } from "../networkTypes";
import type { BrokerActivity } from "./types";

const FLEX_BASE = {
  global: "https://ndcdyn.interactivebrokers.com/AccountManagement/FlexWebService",
  australia: "https://www.interactivebrokers.com.au/AccountManagement/FlexWebService",
} as const;
const LOOKBACK_DAYS = 365;
export const IBKR_TRADE_DATE_REVISION = "ibkr-trade-date-v1";
const IBKR_HEADERS = {
  Accept: "application/xml,text/xml",
  "User-Agent": "StockPortfolio",
};

export interface IbkrFlexCredentials {
  queryId: string;
  token: string;
}

export class IbkrFlexAttemptsError extends Error {
  constructor() {
    super("IBKR Flex: Too many failed attempts (1025). Please try again later.");
  }
}

export interface IbkrFlexAudit {
  period?: { from: string; to: string };
  baseCurrency?: string;
  accountCapabilities?: string;
  endingCashByCurrency: Record<string, number>;
  openPositionValueByCurrency: Record<string, number>;
  reportedNavBase?: number;
  fxExecutions: number;
  conversionRates?: Array<{ day: string; from: string; to: string; rate: string }>;
  openPositions: number;
  statementPositions?: Array<{symbol: string; quantity: string; currency: string; mic?: string; price?: string; fxToBase?: string}>;
  warnings: string[];
}

export interface IbkrFlexReport {
  brokerAccountId?: string;
  activities: BrokerActivity[];
  audit: IbkrFlexAudit;
}

function decodeXml(value: string): string {
  return value.replaceAll("&quot;", '"').replaceAll("&apos;", "'").replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">").replaceAll("&amp;", "&");
}

function attributes(source: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const match of source.matchAll(/([\w:-]+)\s*=\s*(["'])(.*?)\2/gs)) result[match[1]] = decodeXml(match[3]);
  return result;
}

function elements(xml: string, tag: string): Array<Record<string, string>> {
  const matcher = new RegExp(`<${tag}\\b([^>]*)/?>`, "gi");
  return [...xml.matchAll(matcher)].map((match) => attributes(match[1]));
}

function elementText(xml: string, tag: string): string | undefined {
  const match = xml.match(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, "i"));
  return match ? decodeXml(match[1].trim()) : undefined;
}

function numberValue(value?: string): number | undefined {
  if (!value) return undefined;
  const parsed = Number(value.replaceAll(",", ""));
  return Number.isFinite(parsed) ? Math.abs(parsed) : undefined;
}

function signedNumber(value?: string): number | undefined {
  if (!value) return undefined;
  const parsed = Number(value.replaceAll(",", ""));
  return Number.isFinite(parsed) ? parsed : undefined;
}

function firstNonZeroSigned(...values: Array<string | undefined>): number | undefined {
  for (const value of values) {
    const parsed = signedNumber(value);
    if (parsed !== undefined && parsed !== 0) return parsed;
  }
  return undefined;
}

function isExecution(row: Record<string, string>): boolean {
  return !row.levelOfDetail || row.levelOfDetail.toUpperCase() === "EXECUTION";
}

function positiveDecimal(value?: string): string | undefined {
  return value && Number.isFinite(Number(value)) && Number(value) > 0 ? value.trim() : undefined;
}

function executionEvidence(row: Record<string, string>, baseCurrency?: string) {
  const tradeDate = flexDay(row.tradeDate || row.dateTime);
  const reportDate = flexDay(row.reportDate);
  const currency = row.currency?.toUpperCase();
  const fxRateToBase = baseCurrency && positiveDecimal(row.fxRateToBase);
  const closePrice = row.assetCategory === "STK" && positiveDecimal(row.closePrice);
  const isFx = row.assetCategory === "CASH";
  if (!tradeDate || !currency || !(fxRateToBase || closePrice || isFx)) return {};
  return { ibkrExecution: {
    tradeDate, currency, ...(reportDate && { reportDate }),
    ...(fxRateToBase && { baseCurrency, fxRateToBase }), ...(closePrice && { closePrice }),
    ...(isFx && { pair: row.symbol, side: row.buySell, ...(positiveDecimal(row.tradePrice) && { tradePrice: row.tradePrice }),
      commissionCurrency: row.ibCommissionCurrency || row.currency,
      ...(/(?:^|[;,\s])AFx(?:$|[;,\s])/i.test(row.notes || "") && { autoFx: true }) }),
  } };
}

function fxConversion(row: Record<string, string>, accountBase?: string): BrokerActivity[] | undefined {
  if (row.assetCategory?.toUpperCase() !== "CASH") return undefined;
  if (!isExecution(row)) return [];
  const currencies = row.symbol?.trim().toUpperCase().split(/[./]/).filter(Boolean);
  const quantity = numberValue(row.quantity);
  // CASH netCash may be zero (AutoFX) or include commission/tax. Each fee is
  // posted below, so only a fee-free net figure can substitute for gross proceeds.
  const fee = numberValue(row.ibCommission);
  const tax = numberValue(row.taxes);
  const price = positiveDecimal(row.tradePrice);
  const quoteCash = firstNonZeroSigned(row.proceeds, row.tradeMoney)
    ?? (quantity && price ? new Decimal(quantity).mul(price).toNumber() : undefined)
    ?? (!fee && !tax ? firstNonZeroSigned(row.netCash) : undefined);
  if (!currencies || currencies.length !== 2 || currencies[0] === currencies[1] ||
      !quantity || !quoteCash || !/^(BUY|SELL|B|S)$/i.test(row.buySell || "")) {
    throw new Error("IBKR CASH execution is missing its currency pair, side, quantity, or proceeds. Add Trades → Executions with all fields to the Flex Query.");
  }

  const [baseCurrency, quoteCurrency] = currencies;
  const isBuy = row.buySell.toUpperCase().startsWith("B");
  const sourceCurrency = isBuy ? quoteCurrency : baseCurrency;
  const destinationCurrency = isBuy ? baseCurrency : quoteCurrency;
  const sourceAmount = isBuy ? Math.abs(quoteCash) : quantity;
  const destinationAmount = isBuy ? quantity : Math.abs(quoteCash);
  const recordId = row.ibExecID || row.tradeID || row.transactionID || stableFallback([
    row.accountId, row.dateTime, row.symbol, row.quantity, row.proceeds, row.tradePrice,
  ]);
  const sourceGroupId = `ibkr-fx:${recordId}`;
  const feeCurrency = (row.ibCommissionCurrency || row.currency)?.toUpperCase();
  const taxCurrency = (row.taxCurrency || row.currency)?.toUpperCase();
  const timing = executionTiming(row);
  const metadata = {
    ...timing.metadata,
    ...executionEvidence(row, accountBase),
    flow: { is_external: false },
    fx: {
      sourceCurrency,
      destinationCurrency,
      sourceAmount: String(sourceAmount),
      destinationAmount: String(destinationAmount),
      impliedRate: new Decimal(destinationAmount).div(sourceAmount).toFixed(),
      rateSource: "implied_from_ibkr_flex",
    },
  };
  const common = {
    broker: "ibkr" as const,
    ...timing,
    symbol: "",
    sourceGroupId,
    metadata,
    comment: "FX Conversion",
  };
  const activities: BrokerActivity[] = [
    {
      ...common,
      brokerRecordId: `${recordId}:in`,
      activityType: "TRANSFER_IN",
      amount: destinationAmount,
      currency: destinationCurrency,
      fee: feeCurrency === destinationCurrency ? fee : undefined,
      tax: taxCurrency === destinationCurrency ? tax : undefined,
    },
    {
      ...common,
      brokerRecordId: `${recordId}:out`,
      activityType: "TRANSFER_OUT",
      amount: sourceAmount,
      currency: sourceCurrency,
      fee: feeCurrency === sourceCurrency ? fee : undefined,
      tax: taxCurrency === sourceCurrency ? tax : undefined,
    },
  ];
  if (fee && feeCurrency && feeCurrency !== sourceCurrency && feeCurrency !== destinationCurrency) {
    activities.push({
      broker: "ibkr",
      brokerRecordId: `${recordId}:fee`,
      activityType: "FEE",
      ...timing,
      symbol: "",
      amount: fee,
      currency: feeCurrency,
      comment: "IBKR FX commission",
    });
  }
  if (tax && taxCurrency && taxCurrency !== sourceCurrency && taxCurrency !== destinationCurrency) {
    activities.push({
      broker: "ibkr",
      brokerRecordId: `${recordId}:tax`,
      activityType: "TAX",
      ...timing,
      symbol: "",
      amount: tax,
      currency: taxCurrency,
      comment: "IBKR FX tax",
    });
  }
  return activities;
}

function flexDate(value?: string): string {
  const digits = value?.replace(/\D/g, "") ?? "";
  if (digits.length < 8) throw new Error("IBKR record is missing a valid date.");
  const date = `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)}`;
  return digits.length >= 14 ? `${date}T${digits.slice(8, 10)}:${digits.slice(10, 12)}:${digits.slice(12, 14)}Z` : `${date}T12:00:00Z`;
}

function executionTiming(row: Record<string, string>): Pick<BrokerActivity, "date" | "metadata" | "importRevision"> {
  const date = flexDate(row.dateTime || row.tradeDate);
  const tradeDay = flexDay(row.tradeDate);
  if (!tradeDay || date.startsWith(tradeDay)) return { date };
  // Flex dateTime is a report-local clock. The broker supplies the trading day separately.
  return {
    date: flexDate(tradeDay),
    metadata: { ibkrReportedDateTime: date.slice(0, -1) },
    importRevision: IBKR_TRADE_DATE_REVISION,
  };
}

function stableFallback(parts: Array<string | undefined>): string {
  let hash = 2166136261;
  for (const char of parts.join("|").toLowerCase()) {
    hash ^= char.charCodeAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return `fallback-${(hash >>> 0).toString(16)}`;
}

function mic(exchange?: string): string | undefined {
  const normalized = exchange?.trim().toUpperCase();
  const known: Record<string, string> = {
    NASDAQ: "XNAS", ISLAND: "XNAS", NYSE: "XNYS", ARCA: "ARCX", AMEX: "XASE",
    LSE: "XLON", ASX: "XASX", TSE: "XTSE", TSX: "XTSE",
  };
  return normalized ? known[normalized] ?? (/^X[A-Z0-9]{3}$/.test(normalized) ? normalized : undefined) : undefined;
}

function instrumentType(category?: string): string | undefined {
  const known: Record<string, string> = { STK: "EQUITY", OPT: "OPTION", BOND: "BOND", FUT: "FUTURE", CASH: "FX", CFD: "EQUITY", FUND: "EQUITY" };
  return category ? known[category.toUpperCase()] : undefined;
}

function yahooProviderSymbol(symbol: string): string {
  return symbol.trim().toUpperCase().replace(/^([A-Z0-9]+)[ .]([A-Z])$/, "$1-$2");
}

function canonicalSecuritySymbol(symbol: string): string {
  return symbol.trim().toUpperCase().replace(/^([A-Z0-9]+) ([A-Z])$/, "$1.$2");
}

function cashType(row: Record<string, string>): BrokerActivity["activityType"] {
  const value = `${row.type ?? ""} ${row.description ?? ""}`.toLowerCase();
  const amount = Number(row.amount ?? "0");
  if (value.includes("withholding") || value.includes("tax")) return "TAX";
  if (value.includes("dividend")) return "DIVIDEND";
  if (value.includes("interest")) return amount < 0 ? "FEE" : "INTEREST";
  if (value.includes("fee") || value.includes("commission")) return "FEE";
  if (value.includes("disbursement")) return "WITHDRAWAL";
  if (value.includes("deposit") && value.includes("withdraw")) return amount >= 0 ? "DEPOSIT" : "WITHDRAWAL";
  if (value.includes("withdraw")) return "WITHDRAWAL";
  if (value.includes("deposit")) return "DEPOSIT";
  return amount >= 0 ? "DEPOSIT" : "WITHDRAWAL";
}

function cashImportRevision(row: Record<string, string>, type: BrokerActivity["activityType"]): string | undefined {
  const value = `${row.type ?? ""} ${row.description ?? ""}`.toLowerCase();
  const amount = signedNumber(row.amount) ?? 0;
  if (type === "TAX" && value.includes("dividend")) return "cash-semantics-v2";
  if (type === "FEE" && value.includes("interest") && amount < 0) return "cash-semantics-v2";
  if (type === "WITHDRAWAL" && value.includes("deposit") && value.includes("withdraw") && amount < 0) return "cash-semantics-v2";
  return undefined;
}

function singleBrokerAccount(xml: string): string | undefined {
  const accountIds = new Set([
    ...elements(xml, "FlexStatement"),
    ...elements(xml, "AccountInformation"),
    ...elements(xml, "Trade"),
    ...elements(xml, "CashTransaction"),
  ].map((row) => row.accountId).filter((id): id is string => Boolean(id)));
  if (accountIds.size > 1) {
    throw new Error("IBKR Flex response must contain exactly one broker account. Create a separate Query and mapping for each account.");
  }
  return [...accountIds][0];
}

function parseIbkrActivities(xml: string, baseCurrency?: string): BrokerActivity[] {
  if (!/<FlexStatement\b/i.test(xml)) throw new Error("IBKR response is not an Activity Flex XML statement.");
  const activities: BrokerActivity[] = [];
  const tradeRows = elements(xml, "Trade");
  const taxedTradeIds = new Set(tradeRows
    .filter((row) => Boolean(numberValue(row.taxes)))
    .map((row) => row.tradeID)
    .filter((id): id is string => Boolean(id)));

  for (const row of tradeRows) {
    if (!isExecution(row)) continue;
    const conversion = fxConversion(row, baseCurrency);
    if (conversion) {
      activities.push(...conversion);
      continue;
    }
    const rawSymbol = row.symbol?.trim();
    if (!rawSymbol || !row.buySell) continue;
    const symbol = canonicalSecuritySymbol(rawSymbol);
    const timing = executionTiming(row);
    activities.push({
      broker: "ibkr",
      brokerRecordId: row.ibExecID || row.tradeID || row.transactionID || stableFallback([row.accountId, row.dateTime, symbol, row.buySell, row.quantity, row.tradePrice]),
      activityType: row.buySell.toUpperCase().startsWith("B") ? "BUY" : "SELL",
      ...timing,
      metadata: { ...timing.metadata, ...executionEvidence(row, baseCurrency) },
      symbol,
      symbolName: row.description,
      exchangeMic: mic(row.listingExchange || row.exchange),
      quoteCcy: row.currency,
      instrumentType: instrumentType(row.assetCategory),
      quoteMode: "MARKET",
      providerId: "YAHOO",
      providerSymbol: yahooProviderSymbol(symbol),
      quantity: numberValue(row.quantity),
      unitPrice: numberValue(row.tradePrice),
      fee: numberValue(row.ibCommission),
      tax: numberValue(row.taxes),
      currency: row.currency || row.ibCommissionCurrency || "USD",
      comment: `IBKR Flex trade ${row.tradeID || row.ibExecID || ""}`.trim(),
    });
  }

  for (const row of elements(xml, "CashTransaction")) {
    const type = cashType(row);
    const symbol = row.symbol ? canonicalSecuritySymbol(row.symbol) : "";
    activities.push({
      broker: "ibkr",
      brokerRecordId: row.transactionID || stableFallback([row.accountId, row.dateTime, row.type, row.description, row.amount, row.currency, row.symbol]),
      activityType: type,
      date: flexDate(row.dateTime || row.date || row.settleDate),
      symbol: type === "DIVIDEND" ? symbol : "",
      symbolName: row.description,
      quoteCcy: row.currency,
      quoteMode: symbol ? "MARKET" : undefined,
      providerId: symbol ? "YAHOO" : undefined,
      providerSymbol: symbol ? yahooProviderSymbol(symbol) : undefined,
      amount: numberValue(row.amount),
      currency: row.currency || "USD",
      comment: row.description || `IBKR Flex ${type.toLowerCase()}`,
      importRevision: cashImportRevision(row, type),
    });
  }

  const transactionTaxRows = [
    ...elements(xml, "TransactionTax"),
    ...elements(xml, "TransactionTaxDetail"),
    // Compatibility with early Broker Sync fixtures; IBKR calls the XML
    // container TransactionTaxes and its records TransactionTax.
    ...elements(xml, "TransactionFee"),
  ];
  const summaryTaxes = transactionTaxRows.filter((row) => row.levelOfDetail?.toUpperCase() === "SUMMARY");
  const taxesToImport = summaryTaxes.length > 0 ? summaryTaxes : transactionTaxRows;
  for (const row of taxesToImport) {
    const relatedTradeId = row.tradeId || row.tradeID;
    if (relatedTradeId && taxedTradeIds.has(relatedTradeId)) continue;
    const recordId = row.transactionID
      ? `${row.transactionID}:tax`
      : stableFallback([
        row.accountId, relatedTradeId, row.reportDate, row.date, row.taxDescription, row.taxAmount, row.currency,
      ]);
    activities.push({
      broker: "ibkr",
      brokerRecordId: recordId,
      activityType: "TAX",
      date: flexDate(row.reportDate || row.date || row.dateTime),
      symbol: "",
      amount: numberValue(row.taxAmount || row.amount),
      currency: row.currency || "USD",
      comment: row.taxDescription || row.description || row.type || "IBKR transaction fee",
    });
  }

  return activities;
}

function flexDay(value?: string): string | undefined {
  const digits = value?.replace(/\D/g, "") ?? "";
  if (digits.length < 8) return undefined;
  const date = `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)}`;
  const stamp = Date.parse(date);
  return Number.isFinite(stamp) && new Date(stamp).toISOString().slice(0, 10) === date ? date : undefined;
}

export function parseIbkrFlexReport(xml: string): IbkrFlexReport {
  const brokerAccountId = singleBrokerAccount(xml);
  const statement = elements(xml, "FlexStatement")[0] ?? {};
  const account = elements(xml, "AccountInformation")[0] ?? {};
  const baseCurrency = (statement.baseCurrency || account.currency)?.toUpperCase() || undefined;
  const activities = parseIbkrActivities(xml, baseCurrency);
  const from = flexDay(statement.fromDate);
  const to = flexDay(statement.toDate);
  const atReportEnd = (row: Record<string, string>) => {
    const reported = row.reportDate || row.toDate;
    return !reported || !to || flexDay(reported) === to;
  };
  const endingCashByCurrency: Record<string, number> = {};
  for (const row of elements(xml, "CashReportCurrency").filter(atReportEnd)) {
    const currency = row.currency?.toUpperCase();
    const endingCash = signedNumber(row.endingCash);
    if (!currency || currency === "BASE_SUMMARY" || row.levelOfDetail?.toUpperCase() === "BASECURRENCY" || endingCash === undefined) continue;
    endingCashByCurrency[currency] = endingCash;
  }
  const openPositionValueByCurrency: Record<string, number> = {};
  const positionHistory = elements(xml, "OpenPosition");
  const allOpenPositionRows = positionHistory.filter(atReportEnd);
  const hasEndingPositions = /<OpenPositions\b/i.test(xml) && (!positionHistory.length || allOpenPositionRows.length > 0);
  const summaryOpenPositionRows = allOpenPositionRows.filter((row) => row.levelOfDetail?.toUpperCase() === "SUMMARY");
  const openPositionRows = summaryOpenPositionRows.length > 0 ? summaryOpenPositionRows : allOpenPositionRows;
  for (const row of openPositionRows) {
    const currency = row.currency?.toUpperCase();
    const positionValue = signedNumber(row.positionValue);
    if (!currency || positionValue === undefined) continue;
    openPositionValueByCurrency[currency] = (openPositionValueByCurrency[currency] ?? 0) + positionValue;
  }

  const navRows = elements(xml, "ChangeInNAV").filter(atReportEnd);
  const nav = navRows.find(row => row.currency?.toUpperCase() === baseCurrency)
    ?? navRows.find(row => !row.currency || row.currency.toUpperCase() === "BASE_SUMMARY");
  const equityRows = elements(xml, "EquitySummaryByReportDateInBase").filter(atReportEnd);
  const reportedNavBase = signedNumber(nav?.endingValue)
    ?? signedNumber(equityRows.at(-1)?.total);
  const warnings: string[] = [];
  if (!baseCurrency) warnings.push("IBKR Flex Query is missing Account Information currency.");
  if (Object.keys(endingCashByCurrency).length === 0) warnings.push("IBKR Flex Query is missing Cash Report currency balances; cash cannot be reconciled.");
  if (!hasEndingPositions) warnings.push("IBKR Flex Query is missing Open Positions at period end; broker marks cannot be compared with ledger quotes.");
  if (reportedNavBase === undefined) warnings.push("IBKR Flex Query is missing Change in NAV (or NAV in Base); total value cannot be reconciled.");

  return {
    activities,
    brokerAccountId,
    audit: {
      period: from && to ? { from, to } : undefined,
      baseCurrency,
      accountCapabilities: account.accountCapabilities || undefined,
      endingCashByCurrency,
      openPositionValueByCurrency,
      reportedNavBase,
      fxExecutions: elements(xml, "Trade").filter((row) => row.assetCategory?.toUpperCase() === "CASH" && isExecution(row)).length,
      conversionRates: elements(xml, "ConversionRate").flatMap(row => {
        const day = flexDay(row.reportDate || row.date || row.dateTime);
        const rate = positiveDecimal(row.rate);
        const from = row.fromCurrency?.toUpperCase(), to = row.toCurrency?.toUpperCase();
        return day && rate && from && to && /^[A-Z]{3}$/.test(from) && /^[A-Z]{3}$/.test(to) && from !== to
          ? [{ day, from, to, rate }] : [];
      }),
      openPositions: openPositionRows.length,
      statementPositions: hasEndingPositions ? openPositionRows
        .filter(row => row.symbol && row.position !== undefined && row.currency)
        .map(row => ({symbol: canonicalSecuritySymbol(row.symbol), quantity: row.position, currency: row.currency,
          mic: mic(row.listingExchange || row.exchange), price: row.markPrice, fxToBase: row.fxRateToBase})) : undefined,
      warnings,
    },
  };
}

function assertSuccess(response: NetworkResponse, step: string): void {
  if (response.status < 200 || response.status >= 300) {
    checkFlexErrorCode(response.body);
    throw new Error(`IBKR ${step} failed with HTTP ${response.status}.`);
  }
}

function checkFlexErrorCode(body: string): string | undefined {
  const code = elementText(body, "ErrorCode")?.match(/^\d{3,5}$/)?.[0];
  if (code === "1025") throw new IbkrFlexAttemptsError();
  return code;
}

async function safeNetworkRequest(
  network: NetworkClient,
  request: NetworkRequest,
  step: string,
): Promise<NetworkResponse> {
  try {
    return await network.request(request);
  } catch {
    // Host/network exceptions may echo the full URL, which contains the Flex
    // token and Query ID. Never propagate their message to the UI.
    throw new Error(`IBKR ${step} failed due to a network error.`);
  }
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

export async function fetchIbkrFlexReport(
  network: NetworkClient,
  credentials: IbkrFlexCredentials,
  region: keyof typeof FLEX_BASE = "global",
): Promise<IbkrFlexReport> {
  const base = FLEX_BASE[region];
  const query = encodeURIComponent(credentials.queryId.trim());
  const token = encodeURIComponent(credentials.token.trim());
  const requested = await safeNetworkRequest(network, {
    url: `${base}/SendRequest?t=${token}&q=${query}&v=3&p=${LOOKBACK_DAYS}`,
    method: "GET",
    headers: IBKR_HEADERS,
  }, "report request");
  assertSuccess(requested, "report request");
  if (elementText(requested.body, "Status")?.toLowerCase() !== "success") {
    const code = checkFlexErrorCode(requested.body) ?? "unknown";
    throw new Error(`IBKR rejected the Flex request (code ${code}). Check the Query ID and token.`);
  }
  const reference = elementText(requested.body, "ReferenceCode");
  if (!reference) throw new Error("IBKR did not return a Flex reference code.");

  for (let attempt = 0; attempt < 6; attempt += 1) {
    if (attempt > 0) await delay(1000 * attempt);
    const statement = await safeNetworkRequest(network, {
      url: `${base}/GetStatement?t=${token}&q=${encodeURIComponent(reference)}&v=3`,
      method: "GET",
      headers: IBKR_HEADERS,
    }, "statement download");
    assertSuccess(statement, "statement download");
    if (/<FlexStatement\b/i.test(statement.body)) return parseIbkrFlexReport(statement.body);
    const code = checkFlexErrorCode(statement.body);
    if (code !== "1019" && code !== "1003") throw new Error(`IBKR could not generate the statement (code ${code ?? "unknown"}).`);
  }
  throw new Error("IBKR statement is still being generated. Wait a minute and try again.");
}
