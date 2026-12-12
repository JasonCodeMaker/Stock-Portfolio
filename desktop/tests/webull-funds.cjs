// Exercise the production, serialized history reader against a local Webull-shaped page.
// Nothing leaves the isolated Electron session and the fixture contains no real account data.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { createHash } = require("node:crypto");

if (!process.versions.electron) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sp-history-"));
  try {
    require("esbuild").buildSync({
      entryPoints: [path.join(__dirname, "../webullFundsWindow.cjs")],
      platform: "node", bundle: true, external: ["electron"], outfile: path.join(dir, "reader.cjs"),
    });
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const child = require("node:child_process").spawnSync(require("electron"), [__filename, dir],
      { env, stdio: "inherit", windowsHide: true, timeout: 40000 });
    assert.equal(child.status, 0, "Webull history flow failed");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
} else {
  const { app, session } = require("electron");
  const dir = process.argv[2];
  app.setPath("userData", dir);
  app.disableHardwareAcceleration();
  app.on("window-all-closed", () => {});
  app.whenReady().then(async () => {
    const { fetchWebullFunds } = require(path.join(dir, "reader.cjs"));
    const account = "example", key = createHash("sha256").update(account).digest("hex");
    const isolated = session.fromPartition("persist:webull-funds-" + key);
    let variant = "normal";
    isolated.protocol.handle("https", request => {
      if (request.url !== "https://www.webull.com.au/center/fund-list") return new Response("", { status: 404 });
      const html = '<main><header><h2>Funds Records</h2></header><section></section></main>' +
        '<script>(' + renderHistory.toString() + ')(' + JSON.stringify(variant) + ')</script>';
      return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8" } });
    });
    const result = await fetchWebullFunds(account);
    assert.equal(result.status, "loaded");
    assert.deepEqual(result.activities.map(r => [r.activityType, r.amount, r.currency]), [
      ["TRANSFER_OUT", 15, "AUD"], ["TRANSFER_IN", 9.73, "USD"],
      ["TRANSFER_OUT", 6, "USD"], ["TRANSFER_IN", 9.21, "AUD"],
      ["DEPOSIT", 500, "AUD"],
    ]);
    variant = "empty";
    const empty = await fetchWebullFunds(account);
    assert.equal(empty.status, "loaded");
    assert.deepEqual(empty.activities.map(r => r.activityType), ["DEPOSIT"]);
    variant = "mismatch";
    const partial = await fetchWebullFunds(account);
    assert.equal(partial.status, "partial");
    assert.deepEqual(partial.missing, ["exchanges"]);
    assert.deepEqual(partial.activities.map(r => r.activityType), ["DEPOSIT"]);
    console.log("Verified completed exchanges, both directions, empty history, pending rows and deposit fallback.");
    app.exit(0);
  }).catch(error => { console.error(error); app.exit(1); });
}

// Re-create the visible list, detail and return navigation. The side link is never a history control.
function renderHistory(variant) {
  const body = document.querySelector("section");
  const date = "14/09/2026 10:30:05 AEST", done = "14/09/2026 10:30:08 AEST";
  const items = [
    ["AUD for USD", date, "AU$ 15.00", "Completed"],
    ["USD for AUD", date, "US$ 3.00", "Pending"],
    ["USD for AUD", date, "US$ 6.00", "Completed"],
  ];
  function list(exchange) {
    history.replaceState(null, "", "/center/fund-list/" + (exchange ? "exchange" : "deposit"));
    const headers = exchange ? ["Type", "Initiated Time", "Amount", "Status"] :
      ["Submission Date/Time", "Transfer Method", "Deposit Currency", "Status"];
    const rows = exchange ? (variant === "empty" ? [] : items) : [[date, "PAYTO", "AU$ 500.00", "Completed"]];
    body.innerHTML = '<a href="/unexpected">Currency Exchange</a><div class="tabs-nav">' +
      ["Deposit", "Currency Exchange"].map((name, i) =>
        '<div class="tab-tabView' + (Boolean(i) === exchange ? ' active' : '') + '">' + name + '</div>').join("") + '</div>' +
      headers.map(h => '<span class="table-header-cell-name">' + h + '</span>').join("") +
      '<div class="table-body">' + (rows.map(row => '<div class="table-row">' +
        row.map(value => '<div class="table-cell"><p>' + value + '</p></div>').join("") + '</div>').join("") || "No records") + '</div>';
    body.querySelectorAll(".tab-tabView").forEach((el, i) => { el.onclick = () => list(Boolean(i)); });
    body.querySelectorAll(".table-row").forEach((el, i) => { el.onclick = () => detail(exchange, i); });
  }
  function detail(exchange, i) {
    const type = exchange ? "exchange" : "deposit";
    history.replaceState(null, "", "/center/fund-list/" + type + "/test" + i);
    const fields = exchange ? {
      Convert: items[i][2].replace(" ", ""),
      To: variant === "mismatch" ? "AU$2.50" : i ? "AU$9.21" : "US$9.73",
      "Exchange Rate": i ? "1USD ≈ 1.535AUD" : "1AUD ≈ 0.6487USD",
      Status: items[i][3], "Submitted By": date, "Completed By": done,
    } : { "Transfer Method": "PAYTO", Amount: "AU$500.00", Status: "Completed", "Updated By": done };
    body.innerHTML = '<nav><button>Funds Records</button><span>/</span><span>Currency Exchange</span></nav>' +
      Object.entries(fields).map(([name, value]) =>
        '<li><div><p>' + name + '</p></div><div><p>' + value + '</p></div></li>').join("");
    body.querySelector("button").onclick = () => list(exchange);
  }
  list(false);
}
