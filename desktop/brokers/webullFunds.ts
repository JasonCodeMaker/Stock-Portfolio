import { createHash } from "node:crypto";
import { parseWebullCashActivities } from "./webullOpenApi";
import type { BrokerActivity } from "./types";

export const WEBULL_FUNDS_URL = "https://www.webull.com.au/center/fund-list";
export const WEBULL_FUNDS_ID_PREFIX = "funds:";

interface DepositRow {
  submitted: string;
  method: string;
  amount: string;
  completed: string;
}

interface ExchangeRow {
  id: string;
  pair: string;
  submitted: string;
  amount: string;
  sold: string;
  bought: string;
  rate: string;
  completed: string;
}

const currencies: Record<string, string> = {
  "AU$": "AUD", "A$": "AUD", AUD: "AUD",
  "US$": "USD", USD: "USD", "HK$": "HKD", HKD: "HKD",
};

function portalDate(value: string) {
  const match = /^(\d{2})\/(\d{2})\/(\d{4}) (\d{2}:\d{2}:\d{2}) (AEST|AEDT)$/.exec(value);
  if (!match) throw Error("Webull Funds Records returned an unrecognized date.");
  const [, day, month, year, time, zone] = match;
  const date = [year, month, day].join("-");
  const stamp = date + "T" + time + (zone === "AEDT" ? "+11:00" : "+10:00");
  if (!Number.isFinite(Date.parse(stamp)) || new Date(date).toISOString().slice(0, 10) !== date) {
    throw Error("Webull Funds Records returned an invalid date.");
  }
  return { date, stamp };
}

function portalMoney(value: string) {
  const parts = /^([A-Z]{1,3}\$?)\s*(\d{1,3}(?:,\d{3})+|\d+)\.(\d{2})$/.exec(value);
  const currency = parts && currencies[parts[1]];
  const cents = parts && Number(parts[2].replaceAll(",", "") + parts[3]);
  if (!currency || !cents || !Number.isSafeInteger(cents)) throw Error("Invalid Webull Funds Records amount.");
  return { currency, cents };
}

export function parseWebullFundsDeposits(rows: DepositRow[]): BrokerActivity[] {
  const duplicates = new Set<string>();
  return rows.map((row) => {
    const { stamp: submitted } = portalDate(row.submitted);
    const completed = portalDate(row.completed);
    const { currency, cents: amount } = portalMoney(row.amount);
    if (!row.method || Date.parse(completed.stamp) < Date.parse(submitted)) {
      throw Error("Webull Funds Records returned an invalid completed deposit.");
    }
    const id = createHash("sha256")
      .update(JSON.stringify([submitted, row.method, currency, amount]))
      .digest("hex");
    if (duplicates.has(id)) throw Error("Webull Funds Records returned indistinguishable deposits.");
    duplicates.add(id);
    return {
      broker: "webull",
      brokerRecordId: WEBULL_FUNDS_ID_PREFIX + id,
      activityType: "DEPOSIT",
      // The ledger groups cash flows by their Australian calendar day.
      date: completed.date + "T12:00:00Z",
      symbol: "",
      amount: amount / 100,
      currency,
      metadata: { webullFunds: { submitted, completed: completed.stamp, method: row.method } },
    };
  });
}

export function parseWebullFundsExchanges(rows: ExchangeRow[]): BrokerActivity[] {
  const seen = new Set<string>();
  return rows.flatMap(row => {
    const submitted = portalDate(row.submitted), completed = portalDate(row.completed);
    const listed = portalMoney(row.amount), sold = portalMoney(row.sold), bought = portalMoney(row.bought);
    if (typeof row.id !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(row.id) || seen.has(row.id) ||
        Date.parse(completed.stamp) < Date.parse(submitted.stamp) ||
        sold.currency === bought.currency || row.pair !== sold.currency + " for " + bought.currency ||
        listed.currency !== sold.currency || listed.cents !== sold.cents) {
      throw Error("Webull Funds Records returned inconsistent currency exchange details.");
    }
    seen.add(row.id);
    // The displayed rate is rounded. Only Convert and To are the actual cash movements.
    const legs = parseWebullCashActivities([{
      activity_id: row.id, date: completed.date, activity_type: "CURRENCY_EXCHANGE", status: "Completed",
      from_currency: sold.currency, from_amount: sold.cents / 100,
      to_currency: bought.currency, to_amount: bought.cents / 100,
    }]);
    if (legs.length !== 2) throw Error("Incomplete Webull currency exchange.");
    const webullExchange = { submitted: submitted.stamp, completed: completed.stamp, rate: row.rate };
    return legs.map(leg => ({ ...leg, metadata: { ...leg.metadata, webullExchange } }));
  });
}

// Runs in the sandboxed Webull window.
export function webullFundsPageStatus() {
  const text = document.body?.innerText || "";
  if (/please enter (?:the )?trading password|请输入交易密码|請輸入交易密碼/i.test(text)) {
    return "verification";
  }
  return Array.from(document.querySelectorAll("h2")).some((heading) => heading.textContent?.trim() === "Funds Records")
    ? "ready"
    : "waiting";
}

// Serialized into the sandbox. Interact only with history tabs and detail breadcrumbs.
export async function readWebullFundsPage(section: "deposits" | "exchanges") {
  const exchange = section === "exchanges";
  const label = exchange ? "Currency Exchange" : "Deposit";
  const columns = exchange ? "Type|Initiated Time|Amount|Status" : "Submission Date/Time|Transfer Method|Deposit Currency|Status";
  function waitFor<T>(read: () => T | undefined): Promise<T> {
    return new Promise((resolve, reject) => {
      const end = Date.now() + 5_000;
      function readAgain() {
        const value = read();
        if (value !== undefined) resolve(value);
        else if (Date.now() < end) setTimeout(readAgain, 50);
        else reject(Error("Webull Funds Records changed or did not load."));
      }
      readAgain();
    });
  }

  function exactLeaf(root: ParentNode, selector: string, label: string) {
    return Array.from(root.querySelectorAll<HTMLElement>(selector))
      .find((node) => !node.children.length && node.textContent?.trim() === label);
  }

  function fundsRoot() {
    return exactLeaf(document, "h2", "Funds Records")?.parentElement?.parentElement ?? undefined;
  }

  function currentList() {
    const root = fundsRoot();
    if (!root || !exactLeaf(root, ".tabs-nav .tab-tabView.active", label)) return;
    const header = Array.from(root.querySelectorAll(".table-header-cell-name"), (cell) => cell.textContent?.trim());
    if (header.join("|") !== columns) return;
    if (root.querySelector(".table-body > .table-row") ||
        /\b(?:no (?:funds? )?(?:data|records|transactions|history|results)|nothing to display)\b/i.test(root.innerText)) return root;
  }

  const items = (root: HTMLElement) => Array.from(root.querySelectorAll<HTMLElement>(".table-body > .table-row"));
  const tab = await waitFor(() => {
    const root = fundsRoot();
    return root && exactLeaf(root, ".tabs-nav .tab-tabView", label);
  });
  if (tab.closest("a")) throw Error("Unexpected Webull history tab.");
  if (!tab.classList.contains("active")) tab.click();
  let list = await waitFor(currentList);
  if (list.querySelector(".pagination, [class*='pagination'], [aria-label='Next page']")) {
    throw Error("Webull Funds Records requires unrecognized pagination.");
  }
  const rows = items(list).map((row) =>
    Array.from(row.querySelectorAll<HTMLElement>(":scope > .table-cell"), (cell) => cell.innerText.trim()));
  const deposits: DepositRow[] = [], exchanges: ExchangeRow[] = [];
  for (const [index, row] of rows.entries()) {
    const [first, second, amount, status] = row;
    if (row.length !== 4 || !first || !second || !amount || !status) throw Error("Webull Funds Records has an unrecognized row.");
    if (status !== "Completed") continue;

    const item = items(list)[index];
    if (!item || Array.from(item.children, (cell) => (cell as HTMLElement).innerText.trim()).join("|") !== row.join("|")) {
      throw Error("Webull Funds Records changed while reading deposits.");
    }
    item.click();
    function detailValue(label: string) {
      const root = fundsRoot();
      return root && exactLeaf(root, "p", label)?.parentElement?.nextElementSibling?.textContent?.trim();
    }
    const normalizeAmount = (text: string | undefined) => text?.replace(/[\s,]+/g, "");
    if (exchange) {
      const detail = await waitFor(() => {
        const root = fundsRoot();
        const id = /^\/center\/fund-list\/exchange\/([A-Za-z0-9_-]+)\/?$/.exec(location.pathname)?.[1];
        if (!root || !id || !exactLeaf(root, "nav span", "Currency Exchange") ||
            detailValue("Status") !== "Completed" || detailValue("Submitted By") !== second) return;
        const sold = detailValue("Convert"), bought = detailValue("To"), completed = detailValue("Completed By");
        const back = exactLeaf(root, "nav button", "Funds Records");
        if (sold && bought && completed && back && normalizeAmount(sold) === normalizeAmount(amount)) {
          return { back, row: { id, pair: first, submitted: second, amount, sold, bought, completed,
            rate: detailValue("Exchange Rate") || "" } };
        }
      });
      exchanges.push(detail.row);
      detail.back.click();
      list = await waitFor(currentList);
      continue;
    }
    const [submitted, method] = row;
    const completed = await waitFor(() => {
      if (detailValue("Status") === "Completed" && detailValue("Transfer Method") === method &&
          normalizeAmount(detailValue("Amount")) === normalizeAmount(amount)) {
        return detailValue("Updated By") || undefined;
      }
    });
    deposits.push({ submitted, method, amount, completed });
    if (index < rows.length - 1) {
      const detail = exactLeaf(document, "span", "Deposit Details");
      const back = detail?.parentElement?.firstElementChild;
      if (!(back instanceof HTMLElement) || back.textContent?.trim() !== "Deposit") {
        throw Error("Webull Funds Records has an unrecognized detail view.");
      }
      back.click();
      list = await waitFor(currentList);
    }
  }
  return exchange ? exchanges : deposits;
}
