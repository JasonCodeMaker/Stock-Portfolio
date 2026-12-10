// Run after node build.mjs. Launches the built Electron renderer with an isolated demo ledger.
const { _electron: electron } = require("playwright-core");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { resizeContent } = require("./fixtures/display.cjs");
const { choosePeriod } = require("./fixtures/period.cjs");

const directory = fs.mkdtempSync(path.join(os.tmpdir(), "stack-portfolio-overview-"));
const env = {
  ...process.env,
  STACK_PORTFOLIO_HEADLESS: "1",
  STACK_PORTFOLIO_TEST_DIR: directory,
  STACK_PORTFOLIO_TEST_SOURCE: path.join(directory, "empty"),
};
delete env.ELECTRON_RUN_AS_NODE;

async function verifyEnglishLayout(app, page) {
  await page.evaluate(() => window.portfolio.setLanguage({ language: "en" }));
  await page.reload();
  const chart = page.locator(".overview-trend svg[role=img]");
  const picker = page.locator(".overview-layout-picker select");
  const errors = [];
  for (const [width, height] of [[1024, 650], [1920, 1080], [3440, 1440]]) {
    await resizeContent(app, page, width, height);
    for (const layout of ["classic", "daily"]) {
      await picker.selectOption(layout);
      for (const mode of ["Assets & Net Inflows", "Investment Gain"]) {
        await page.getByRole("button", { name: mode, exact: true }).click();
        await chart.locator(".ch-end").first().waitFor();
        const issue = await chart.evaluate((svg) => {
          const bounds = svg.getBoundingClientRect();
          const names = [...svg.querySelectorAll(".ch-end")];
          const plotRight = Math.max(...[...svg.querySelectorAll(".ch-grid")].map(line => line.getBoundingClientRect().right));
          const boxes = names.map(label => label.getBBox());
          // Line-end labels sit right of the plot, inside the chart, and never touch each other.
          return names.filter((label, i) => {
            const { left, right } = label.getBoundingClientRect();
            const touches = boxes.some((b, j) => j !== i && b.y < boxes[i].y + boxes[i].height - 1 && boxes[i].y < b.y + b.height - 1);
            return right > bounds.right || left < plotRight + 2 || touches;
          }).map(label => label.textContent).join(", ");
        });
        if (issue) errors.push(`${width} ${layout}: line labels overflow or overlap the scale (${issue})`);
      }
      const blocks = page.locator(".overview-account-list .account-block");
      const rows = await blocks.evaluateAll(cards => cards.map(card =>
        [card, ...[".account-name b", ".account-balance b", ".account-share", ".account-change > b"].map(s => card.querySelector(s))]
          .map(el => el.getBoundingClientRect().top)));
      if (layout === "daily" && width >= 1920) {
        assert.equal(rows.length, 2);
        assert.ok(Math.abs(rows[0][0] - rows[1][0]) < 1, "the two sample accounts are side by side");
        if (rows[0].some((v, i) => Math.abs(v - rows[1][i]) > 1))
          errors.push(`${width} ${layout}: account rows differ (${rows[0]} vs ${rows[1]})`);
      }
    }
  }
  assert.deepEqual(errors, []);
  await picker.selectOption("classic");
  await page.evaluate(() => window.portfolio.setLanguage({ language: "zh-CN" }));
  await page.reload();
}

// Daily hierarchy: the first screen answers today, this period and trust; the hero is the biggest figure
// and today's change the next; holding rows read under column labels with each holding's share of the
// close in its own cell; dates show once, and the FX gain shows once.
async function verifyDailyHierarchy(app, page) {
  const hero = page.locator(".daily-assets .overview-total .v");
  for (const [width, height] of [[1024, 650], [1366, 768], [1920, 1080]]) {
    await resizeContent(app, page, width, height);
    await page.locator("main").evaluate((el) => el.scrollTo(0, 0));
    const sizes = await page.evaluate(() => {
      const size = (el) => parseFloat(getComputedStyle(el).fontSize);
      const hero = document.querySelector(".daily-assets .overview-total .v");
      const close = document.querySelector(".daily-close-change > .delta");
      const answers = [close, ...document.querySelectorAll(".daily-period-strip .kpi .v")];
      return { hero: size(hero), close: size(close), title: size(document.querySelector(".head h1")),
        others: Math.max(...[...document.querySelectorAll(".daily-groups .kpi .v, .daily-groups strong")].filter(el => el !== hero).map(size)),
        exposure: size(document.querySelector(".overview-fx .fx-head strong")),
        // Today's change, the period gain and the TWR all sit inside the first screen, unclipped.
        offscreen: answers.filter((el) => { const r = el.getBoundingClientRect(); return r.top < 0 || r.bottom > innerHeight || el.scrollWidth > el.clientWidth + 1; })
          .map((el) => el.textContent) };
    });
    assert.ok(sizes.hero >= 30 && sizes.hero > sizes.title && sizes.hero > sizes.others, width + " " + JSON.stringify(sizes));
    assert.ok(sizes.close >= 20 && sizes.close <= 22 && sizes.close >= sizes.others && sizes.exposure <= 16, width + " " + JSON.stringify(sizes));
    assert.deepEqual(sizes.offscreen, [], width + ": the three daily answers are on the first screen");
  }
  // The asset mix is one quiet line in the hero, not a panel.
  assert.equal(await page.locator(".daily-composition").count(), 0);
  assert.equal(await page.locator(".daily-assets .overview-total .daily-mix").innerText(), "现金 10.2% · 证券 89.8%");
  assert.ok(await hero.isVisible());

  // Every row figure sits under a visible column label; no caption, badge or bar to decode.
  const top = page.locator(".daily-positions .holding-list");
  // The gain column is the same unrealised 持仓盈亏 the group head totals.
  assert.deepEqual(await top.locator("thead th").allTextContents(), ["持仓", "市值", "收盘变动", "持仓盈亏"]);
  assert.equal(await page.locator(".daily-positions :is(.holding-caption, .weight-badge, .pnl-track, .holding-list em)").count(), 0);
  assert.doesNotMatch(await page.locator(".daily-positions").innerText(), /\bpp\b|个百分点/);
  assert.match((await top.locator("tbody tr").first().innerText()).replace(/\s+/g, " "),
    /^IVV iShares Core S&P 500 ETF 36\.5% A\$46,500\.00 ▲ ?\+A\$150\.00 ▼ ?−A\$1,500\.00$/);
  // The weight change moved to the inspector, labelled inline.
  await top.getByRole("button", { name: "IVV", exact: true }).click();
  const inspector = page.locator(':is(dialog[open], aside.insp)[aria-label="IVV"]');
  assert.match(await inspector.innerText(), /占组合 36\.5% · 较上个交易日 [+−]?[\d.]+ 个百分点/);
  await page.keyboard.press("Escape");
  await inspector.waitFor({ state: "detached" });

  // Each holding's share of the close sits in its 收盘变动 cell, on one scale; the sample's holdings make
  // up the whole close change, so there is no separate contributors block.
  assert.equal(await page.locator(".daily-close-drivers, .daily-close-others").count(), 0);
  const bars = await top.locator("td.holding-close").evaluateAll((cells) => cells.map((cell) =>
    Math.round(cell.querySelector(".daily-impact-track i")?.getBoundingClientRect().width ?? 0)));
  assert.ok(bars[0] > bars[2] && bars[2] > bars[1] && bars[1] > 0 && bars[3] === 0, bars.join());

  // The valuation date is in the header; account dates repeat it only when they differ. The sample's
  // valuation date is weeks behind the markets, so the hero says by how much, in amber.
  assert.equal(await page.locator(".daily-assets .account-block .close-badge").count(), 0);
  const behind = page.locator(".daily-assets .overview-total-label time.asof.daily-behind");
  assert.match(await behind.innerText(), /^估值日 (2026-)?10-30 · \d+ 天前$/);
  const chip = await behind.evaluate((el) => ({ color: getComputedStyle(el).color, warn: getComputedStyle(document.body).getPropertyValue("--warn"),
    width: el.getBoundingClientRect().width }));
  assert.ok(chip.width > 60, JSON.stringify(chip));
  assert.match(await page.locator(".daily-assets .overview-total").getAttribute("aria-describedby"), /-date \S+-mix$/);

  // The period FX gain is stated once, in the breakdown, whose FX row leads to the FX card.
  const fx = page.locator(".daily-period .overview-fx");
  assert.doesNotMatch(await fx.innerText(), /期间汇率盈亏|(?<!最近收盘)汇率盈亏/);
  assert.match(await fx.innerText(), /^美元资产[\s\S]*?美元资产净额/);
  // A rate move is a quote change in neutral ink; only the AUD amount takes a gain or loss colour.
  assert.deepEqual(await fx.locator(".rate-move").evaluateAll((moves) => [...new Set(moves.map((m) => getComputedStyle(m).color))]),
    [await fx.locator(".fx-head strong").evaluate((el) => getComputedStyle(el).color)]);
  await page.getByRole("button", { name: "汇率盈亏，查看美元资产" }).click();
  await page.waitForFunction(() => document.activeElement?.classList.contains("overview-fx"));
}

// Daily copy names what it shows, and every figure's label leads to its definition.
// Daily consistency: AUD figures carry A$ and cents, the TWR keeps the KPI weight, colours follow the
// series order and the Two Greens Rule, FX detail opens in the inspector, and the period keys rove.
async function verifyDailyConsistency(app, page) {
  const money = /^[+−]?A\$\d{1,3}(,\d{3})*\.\d\d$/;
  const figure = (text) => text.replace(/^[▲▼]\s*/, "").replace(/\s*（.*$/, "").trim();
  const texts = async (selector) => (await page.locator(selector).allInnerTexts()).map(figure);
  const amounts = [
    ...(await texts(".daily-assets .overview-total .d .delta")),
    ...(await texts(".daily-period-strip .daily-period-gain .kpi .v")),
    ...(await texts(".daily-period .kpi .v")),
    ...(await texts(".daily-period .overview-breakdown dd")),
    ...(await texts(".daily-positions td.holding-close .delta")),
  ];
  assert.ok(amounts.length >= 12 && amounts.every((v) => money.test(v)), amounts.join(" | "));

  const style = await page.evaluate(() => {
    const css = (selector, prop) => getComputedStyle(document.querySelector(selector))[prop];
    const token = (name) => {
      const probe = document.createElement("i");
      probe.style.color = `var(${name})`;
      document.body.append(probe);
      const value = getComputedStyle(probe).color;
      probe.remove();
      return value;
    };
    const kpis = [...document.querySelectorAll(".daily-period-strip .kpi .v")];
    return {
      gainWeight: getComputedStyle(kpis[0]).fontWeight,
      twrWeight: getComputedStyle(kpis[1].querySelector("em")).fontWeight,
      firstDot: css(".daily-positions .holding-dot", "backgroundColor"),
      firstSegment: css(".daily-positions .concentration-track i", "backgroundColor"),
      share: css(".daily-assets .account-share i", "backgroundColor"),
      badge: [...document.querySelectorAll(".overview .close-badge")].map((b) => getComputedStyle(b).fontSize),
      links: [...document.querySelectorAll(".daily-groups .overview-all")].filter((b) => !b.closest(".daily-gain-gap"))
        .map((b) => b.getBoundingClientRect().height),
      s1: token("--s1"), s2: token("--s2"), accent: token("--accent"),
    };
  });
  assert.equal(style.twrWeight, style.gainWeight, "the TWR figure keeps the KPI weight");
  assert.equal(style.firstDot, style.s2, "the largest holding takes series 2; series 1 is the portfolio");
  assert.equal(style.firstSegment, style.s2, "holding hues are not greyed in the daily layout");
  assert.notEqual(style.share, style.accent, "the account share bar does not use Ledger Green");
  assert.ok(style.badge.every((size) => parseFloat(size) >= 12), style.badge.join());
  assert.ok(style.links.length >= 4 && style.links.every((h) => h >= 25.5), style.links.join());

  // The investment-gain line is the portfolio series, not ink.
  const trendSeg = page.locator(".daily-assets .overview-trend .seg button");
  await trendSeg.nth(1).click();
  const stroke = await page.locator(".overview-trend svg[role=img] path[stroke-width='2']").first()
    .evaluate((path) => getComputedStyle(path).stroke);
  assert.equal(stroke, style.s1);
  await trendSeg.nth(0).click();

  // FX by-account detail opens where the asset detail does: the inspector at 21:9, focus returns on close.
  await resizeContent(app, page, 3440, 1440);
  const byAccount = page.locator(".daily-period .overview-fx").getByRole("button", { name: /分账户明细/ });
  await byAccount.click();
  const inspector = page.locator('aside.insp[aria-label="美元资产"]');
  await inspector.getByRole("columnheader", { name: "期间汇率盈亏" }).waitFor();
  assert.equal(await page.locator("dialog[open]").count(), 0);
  await inspector.getByRole("button", { name: "关闭", exact: true }).click();
  await inspector.waitFor({ state: "detached" });
  await page.waitForFunction(() => document.activeElement?.closest(".overview-fx") && document.activeElement.tagName === "BUTTON");
  await resizeContent(app, page, 1366, 768);

  // Period presets sit in the period strip: four presets and 更多, one tab stop, ←/→/Home/End move focus
  // without choosing; ↓ opens 更多, whose items take ↑/↓/Home/End, Escape returns to the button, and
  // 自定义… opens a range. The group caption below names the period once.
  const period = page.locator(".daily-period-strip .period-row");
  const buttons = period.locator(".seg > button, .period-more > button");
  assert.deepEqual(await buttons.allInnerTexts(), ["本月", "今年以来", "近一年", "全部", "更多"]);
  assert.deepEqual(await buttons.evaluateAll((all) => all.map((b) => b.tabIndex)), [-1, 0, -1, -1, -1]);
  await period.getByRole("button", { name: "今年以来", exact: true }).focus();
  const focused = () => page.evaluate(() => document.activeElement.textContent);
  await page.keyboard.press("ArrowRight");
  assert.equal(await focused(), "近一年");
  await page.keyboard.press("End");
  assert.equal(await focused(), "更多");
  await page.keyboard.press("ArrowRight");
  assert.equal(await focused(), "本月");
  await page.keyboard.press("ArrowLeft");
  assert.equal(await focused(), "更多");
  await page.keyboard.press("ArrowDown");
  const menu = period.getByRole("menu", { name: "更多期间" });
  await menu.waitFor();
  assert.deepEqual(await menu.getByRole("menuitemradio").allInnerTexts(), ["本日", "本周", "近 3 月", "近 6 月", "自定义…"]);
  assert.equal(await focused(), "本日");
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "detached" });
  assert.equal(await focused(), "更多");
  assert.equal(await period.getByRole("button", { name: "今年以来", exact: true }).getAttribute("aria-pressed"), "true");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("End");
  assert.equal(await focused(), "自定义…");
  await page.keyboard.press("Enter");
  await period.getByLabel("期间起点").waitFor();
  assert.equal(await period.getByLabel("期间起点").inputValue(), "2026-09-30");
  assert.equal(await page.locator(".daily-period-strip .kpi .k").nth(1).innerText(), "时间加权收益率");
  assert.equal(await page.locator(".daily-period .daily-group-head .cap").innerText(), "自定义 · 2026-09-30 至 2026-10-30");
  assert.equal(await period.getByRole("button", { name: "更多期间，已选 自定义" }).getAttribute("tabindex"), "0");
  await choosePeriod(page.locator(".daily-period-strip"), "近 3 月");
  await period.getByLabel("期间起点").waitFor({ state: "detached" });
  assert.equal(await period.locator(".period-more > button").innerText(), "近 3 月");
  // The sample starts inside 近 3 月 too: the caption names the real start, not the preset.
  assert.equal(await page.locator(".daily-period .daily-group-head .cap").innerText(), "09-30 以来（记录起点） · 2026-09-30 至 2026-10-30");
  await period.getByRole("button", { name: "今年以来", exact: true }).click();
  await page.waitForFunction(() => document.querySelector(".period-more > button")?.textContent === "更多");
}

async function verifyDailyCopy(page) {
  // The heading counts the holdings listed; the sample has four.
  await page.getByRole("region", { name: "前 4 大持仓", exact: true }).getByText("前 4 合计").waitFor();
  // The period is named once, in the controls and the group caption; each figure keeps its own name.
  const labels = page.locator(".daily-period-strip .kpi .k");
  assert.deepEqual(await labels.allInnerTexts(), ["投资盈亏", "时间加权收益率"]);
  // 今年以来 starts at the first record in the sample: the strip and the group caption name that start, never "今年以来".
  assert.equal(await page.locator(".daily-period-strip .period-row .cap").innerText(), "2026-09-30（记录起点） 至 2026-10-30");
  assert.equal(await page.locator(".daily-period .daily-group-head .cap").innerText(), "09-30 以来（记录起点） · 2026-09-30 至 2026-10-30");
  // The axis uses 万 and carries the unit once, on its top tick.
  const ticks = await page.locator(".overview-trend .ch-left-ticks text").allTextContents();
  assert.ok(ticks.every((tick) => /万$/.test(tick)) && ticks.filter((tick) => tick.includes("A$")).length === 1, ticks.join(" "));
  // FX terms are written out.
  const fx = await page.locator(".daily-period .overview-fx").innerText();
  assert.match(fx, /USD\/AUD · 09-30 以来（记录起点）/);
  assert.doesNotMatch(fx, /今年以来/);
  assert.match(fx, /美元资产净额（占组合 63\.3%）[\s\S]*美元兑澳元每变动 1%，组合约变动 ±A\$807/);
  assert.doesNotMatch(fx, /敞口|敏感度/);

  const info = page.locator(".daily-groups .term-info");
  assert.deepEqual(await info.evaluateAll((buttons) => buttons.map((b) => b.getAttribute("aria-label"))), [
    "总资产：查看定义和算法", "投资盈亏：查看定义和算法", "时间加权收益率：查看定义和算法", "持仓盈亏：查看定义和算法",
    "净投入：查看定义和算法", "盈亏构成：查看定义和算法", "最近收盘汇率盈亏：查看定义和算法",
  ]);
  // The icon is quieter than the figure it explains.
  const weights = await page.locator(".daily-period-strip .daily-period-twr .kpi").evaluate((kpi) => ({
    icon: kpi.querySelector(".term-info svg").getBoundingClientRect().height,
    figure: parseFloat(getComputedStyle(kpi.querySelector(".v")).fontSize),
  }));
  assert.ok(weights.icon < weights.figure, JSON.stringify(weights));
  // Keyboard: the TWR definition opens in a popover beside its icon, never a dialog or the inspector. Focus moves
  // into it, so a screen reader reads it; Esc closes it and focus comes back to the icon.
  const twr = info.nth(2);
  await twr.focus();
  await page.keyboard.press("Enter");
  const panel = page.getByRole("dialog", { name: "时间加权收益率", exact: true });
  await panel.getByRole("heading", { name: "时间加权收益率", exact: true }).waitFor();
  assert.ok(await panel.evaluate((el) => el.matches(".term-pop:popover-open") && el === document.activeElement));
  assert.equal(await page.locator("dialog[open], aside.insp").count(), 0);
  assert.equal(await twr.getAttribute("aria-expanded"), "true");
  assert.equal(await twr.getAttribute("aria-controls"), await panel.getAttribute("id"));
  assert.match(await panel.innerText(), /这是本应用显示的唯一收益率[\s\S]*算法：每日收盘估值按澳元计[\s\S]*年化收益/);
  await page.keyboard.press("Escape");
  await page.locator(".term-pop").waitFor({ state: "detached" });
  await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "时间加权收益率：查看定义和算法");
  assert.equal(await twr.getAttribute("aria-expanded"), "false");
  // The hero's icon sits beside the hero button, not inside it, and explains both of its figures.
  assert.equal(await page.locator(".overview-total .term-info").count(), 0);
  await info.first().click();
  const hero = page.getByRole("dialog", { name: "总资产", exact: true });
  assert.deepEqual(await hero.locator("h3").allTextContents(), ["总资产", "收盘变动"]);
  // A click elsewhere closes it.
  await page.locator(".overview-trend").click({ position: { x: 4, y: 4 } });
  // The popover hides at once; the icon's state follows when the page hears the toggle and removes it.
  await page.locator(".term-pop").waitFor({ state: "detached" });
  assert.equal(await info.first().getAttribute("aria-expanded"), "false");
}

// Not-Colour-Alone: every gain or loss on the daily page shows its ▲▼ (at least 9px) beside its sign, and
// outside the uncoloured hero the arrow carries the gain or loss colour, even where the amount is ink.
async function verifyNotColourAlone(app, page) {
  const marks = (root) => root.evaluate((root) => {
    const token = (name) => {
      const probe = document.createElement("i");
      probe.style.color = `var(${name})`;
      document.body.append(probe);
      const value = getComputedStyle(probe).color;
      probe.remove();
      return value;
    };
    const colour = { gain: token("--gain"), loss: token("--loss"), hero: token("--hero-text") };
    return [...root.querySelectorAll(".delta.gain, .delta.loss")].map((delta) => {
      const mark = delta.querySelector(":scope > i");
      const style = mark && getComputedStyle(mark);
      const direction = delta.classList.contains("gain") ? "gain" : "loss";
      const hero = Boolean(delta.closest(".overview-total"));
      return {
        where: (delta.closest("[class*=daily-], td, dd, .kpi")?.className || delta.parentElement.className) + " " + delta.textContent,
        text: mark?.textContent, shown: Boolean(style && style.display !== "none" && style.visibility !== "hidden"),
        size: style ? parseFloat(style.fontSize) : 0, signed: /^[▲▼][+−]/.test(delta.textContent),
        coloured: style?.color === (hero ? colour.hero : colour[direction]), direction, hero,
        cell: delta.closest(".holding-list td")?.className ?? null,
      };
    });
  });
  const check = (found, label) => {
    for (const m of found) {
      assert.equal(m.text, m.direction === "gain" ? "▲" : "▼", `${label}: ${m.where}`);
      assert.ok(m.shown && m.size >= 9, `${label}: arrow shown at ${m.size}px: ${m.where}`);
      assert.ok(m.signed, `${label}: signed: ${m.where}`);
      assert.ok(m.coloured, `${label}: arrow in its colour: ${m.where}`);
    }
  };
  for (const [width, height] of [[1024, 650], [1920, 1080]]) {
    await resizeContent(app, page, width, height);
    const found = await marks(page.locator(".daily-groups"));
    check(found, `${width}`);
    // The holdings table's close change and holdings gain keep coloured arrows on ink amounts.
    assert.ok(found.filter((m) => m.cell === "holding-gain").length >= 3, JSON.stringify(found));
    assert.ok(found.some((m) => m.cell !== null && m.cell !== "holding-gain"), "a close change in the table has its arrow");
    assert.ok(found.some((m) => m.hero), "the hero's change has its arrow");
    // The known part of a partly known holdings gain is a gain like any other.
    assert.ok(found.some((m) => /daily-gain-known/.test(m.where)), "the known holdings gain has its arrow");
  }
  // The FX by-account detail writes each 汇率盈亏 the same way (the sample's are A$0.00, so with no arrow).
  await resizeContent(app, page, 1366, 768);
  await page.locator(".daily-period .overview-fx").getByRole("button", { name: /分账户明细/ }).click();
  const fxDetail = page.getByRole("complementary", { name: "美元资产", exact: true });
  await fxDetail.getByRole("columnheader", { name: "期间汇率盈亏" }).waitFor();
  check(await marks(fxDetail), "FX detail");
  const fxCells = await fxDetail.locator(".fx-table td").evaluateAll((cells) => cells
    .filter((td) => td.textContent.includes("A$")).map((td) => Boolean(td.querySelector(":scope > .delta"))));
  assert.ok(fxCells.length >= 4 && fxCells.every(Boolean), "every FX gain cell is a Delta: " + fxCells);
  assert.ok(await fxDetail.locator(".fx-table").evaluate((t) => t.scrollWidth <= t.clientWidth + 1), "FX table fits");
  await page.keyboard.press("Escape");
  await fxDetail.waitFor({ state: "detached" });
}

// Definitions stay clear of the figure they explain; read-only detail (金额明细, the FX by-account detail) is
// an inspector, docked when the page keeps the work area of the smallest window and a sheet over the right of
// the page otherwise, never a dialog. Focus moves to its heading and comes back to the opener on Esc.
async function verifyDetailPlacement(app, page) {
  const box = (locator) => locator.evaluate((el) => { const b = el.getBoundingClientRect(); return { l: b.left, t: b.top, r: b.right, b: b.bottom }; });
  const apart = (a, b) => a.r <= b.l || b.r <= a.l || a.b <= b.t || b.b <= a.t;
  const total = page.locator(".overview-total");
  const inspector = page.locator("aside.insp");
  for (const [width, height, mode] of [[1024, 650, "sheet"], [1366, 768, "sheet"], [1920, 1080, "dock"], [2560, 1080, "dock"]]) {
    await resizeContent(app, page, width, height);
    await page.locator(".pane").evaluate((pane) => { pane.scrollTop = 0; });
    for (const [n, figure] of [[0, ".overview-total"], [2, ".daily-period-twr .kpi"]]) {
      await page.locator(".daily-groups .term-info").nth(n).click();
      const pop = page.locator(".term-pop");
      await pop.waitFor();
      assert.ok(apart(await box(pop), await box(page.locator(figure))), `${width}: definition ${n} covers its figure`);
      await page.keyboard.press("Escape");
      await pop.waitFor({ state: "detached" });
    }
    await total.click();
    const assets = page.getByRole("complementary", { name: "总资产明细", exact: true });
    await assets.waitFor();
    assert.equal(await page.locator("dialog[open]").count(), 0, `${width}: no dialog`);
    assert.equal(await inspector.evaluate((el) => el.classList.contains("sheet") ? "sheet" : "dock"), mode, `${width}`);
    assert.ok(apart(await box(inspector), await box(total.locator(".v"))), `${width}: the total stays in view`);
    await page.waitForFunction(() => document.activeElement?.matches("aside.insp h2"));
    if (mode === "dock") assert.ok(await page.locator(".pane").evaluate((p) => p.getBoundingClientRect().width >= 960));
    await page.keyboard.press("Escape");
    await assets.waitFor({ state: "detached" });
    await page.waitForFunction(() => document.activeElement?.matches(".overview-total"));
  }
  // The FX detail fits its five columns in the narrowest inspector.
  await resizeContent(app, page, 1024, 650);
  const fx = page.locator(".daily-period .overview-fx");
  await fx.getByRole("button", { name: /分账户明细/ }).click();
  const fxDetail = page.getByRole("complementary", { name: "美元资产", exact: true });
  await fxDetail.getByRole("columnheader", { name: "期间汇率盈亏" }).waitFor();
  assert.ok(await fxDetail.locator(".fx-table").evaluate((t) => t.scrollWidth <= t.clientWidth + 1));
  await page.keyboard.press("Escape");
  await fxDetail.waitFor({ state: "detached" });
  await page.waitForFunction(() => document.activeElement?.closest(".overview-fx") && document.activeElement.tagName === "BUTTON");
  await resizeContent(app, page, 1366, 768);
}

async function verifyLayoutChoice(app, page) {
  const picker = page.getByRole("combobox", { name: "总览布局" });
  const scope = page.locator(".header-tools .account-scope");
  const date = page.getByLabel("估值日");
  const period = page.locator(".overview .period-row");
  const total = page.locator(".overview-total .v");
  const gain = page.locator(".overview-trend .seg button").nth(1);
  assert.equal(await picker.inputValue(), "classic");
  await scope.click();
  await page.getByRole("checkbox", { name: "Webull Australia" }).uncheck();
  await page.locator("dialog .primary").click();
  await date.fill("2026-10-29");
  await period.getByRole("button", { name: "本月", exact: true }).click();
  await gain.click();
  await page.waitForFunction(() => document.querySelector(".overview-total-label time")?.dateTime === "2026-10-29");
  const prior = await total.textContent();

  for (const [width, height] of [[1024, 650], [1920, 1080], [3440, 1440]]) {
    await resizeContent(app, page, width, height);
    for (const choice of ["daily", "classic"]) {
      await picker.selectOption(choice);
      assert.equal(await page.locator(".daily-assets").count(), choice === "daily" ? 1 : 0);
      const breakdown = await page.locator(".overview-breakdown").boundingBox();
      const fx = await page.locator(".overview-fx").boundingBox();
      const gap = fx.y - (breakdown.y + breakdown.height);
      assert.ok(Math.abs(fx.x - breakdown.x) < 1 && gap >= 0 && gap <= 26,
        `FX follows the breakdown in the same column at ${width}×${height} (${choice})`);
      assert.equal(await total.textContent(), prior);
      assert.equal(await date.inputValue(), "2026-10-29");
      assert.equal(await scope.innerText(), "IBKR");
      assert.equal(await gain.getAttribute("aria-pressed"), "true");
      assert.equal(await period.getByRole("button", { name: "本月", exact: true }).getAttribute("aria-pressed"), "true");
      assert.equal(await page.getByText("先看资产与走势", { exact: true }).count(), 0);
      // Classic keeps the control above the page; daily puts it beside the hero, over what it sets.
      assert.equal(await period.count(), 1);
      assert.ok(await page.locator(".overview").evaluate((root, daily) => {
        const row = root.querySelector(".period-row");
        return daily ? row.parentElement.classList.contains("daily-period-strip") : row === root.firstElementChild &&
          Math.abs(row.firstElementChild.getBoundingClientRect().left - root.getBoundingClientRect().left) < 1;
      }, choice === "daily"));
    }
  }

  await picker.selectOption("daily");
  await page.getByRole("navigation", { name: "页面" }).getByRole("button", { name: "持仓", exact: true }).click();
  assert.equal(await picker.count(), 0);
  await page.reload();
  await page.locator(".daily-assets").waitFor();
  assert.equal(await picker.inputValue(), "daily");
  await picker.selectOption("classic");
  await scope.click();
  await page.getByRole("dialog").getByRole("button", { name: "全部账户" }).click();
  await page.locator("dialog .primary").click();
  await period.getByRole("button", { name: "今年以来", exact: true }).click();
  // Trust signals: the head names the valuation date, the range says why 今年以来 starts on the first
  // record, the period figures carry no per-figure date, and the daily hero states each account's reconciliation.
  await page.waitForFunction(() => document.querySelector(".header-tools .date-pick span")?.textContent.startsWith("估值日"));
  assert.match(await page.locator(".header-tools .date-pick span").innerText(), /^估值日 (2026-)?10-30$/);
  assert.equal(await period.locator(".cap").innerText(), "2026-09-30（记录起点） 至 2026-10-30");
  assert.equal(await period.locator(".period-asof").count(), 0, "the sample is valued through the valuation date");
  await picker.selectOption("daily");
  const status = page.locator(".daily-ledger-status");
  assert.equal(await status.locator(".daily-ledger-account").count(), 2);
  assert.match(await status.innerText(), /IBKR\s+未对账[\s\S]*Webull Australia\s+1 项待核对\s*›/);
  assert.equal(await page.locator(".daily-period .close-badge").count(), 0);
  await verifyDailyCopy(page);
  await verifyDailyHierarchy(app, page);
  await verifyDailyConsistency(app, page);
  await verifyNotColourAlone(app, page);
  await verifyDetailPlacement(app, page);
  // A missing holdings gain names the holding, at body weight, and opens its inspector for repair.
  const gaps = page.locator(".daily-gain-gaps");
  // One line: the known part, then (after a " · ") the holding that stops the total and why.
  const parts = gaps.locator(".daily-gain-gap > span");
  assert.deepEqual((await parts.allInnerTexts()).map((s) => s.replace(/\s+/g, " ").trim()), ["已知 3/4 项持仓盈亏 ▲+A$5,900.00", "BHP 缺成本 ›"]);
  assert.equal(await parts.nth(1).evaluate((el) => getComputedStyle(el, "::before").content), '" · "');
  assert.equal(await gaps.locator(".k").innerText(), "持仓盈亏");
  assert.equal(await gaps.locator(".daily-gain-gap").evaluate(p => getComputedStyle(p).fontWeight), "400");
  // The line has the head's full width, under the heading.
  const head = await page.locator(".daily-positions .daily-group-head").evaluate((el) => ({
    heading: el.querySelector("h2").getBoundingClientRect().bottom, gaps: el.querySelector(".daily-gain-gaps").getBoundingClientRect().top }));
  assert.ok(head.gaps >= head.heading - 1, JSON.stringify(head));
  await gaps.getByRole("button", { name: "BHP 缺成本，打开持仓详情补录" }).click();
  await page.getByRole("button", { name: "补成本", exact: true }).waitFor();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "补成本", exact: true }).waitFor({ state: "detached" });
  await status.getByRole("button", { name: "导入与对账 ›" }).click();
  await page.getByRole("heading", { name: "导入与对账", exact: true }).waitFor();
  await page.getByRole("navigation", { name: "页面" }).getByRole("button", { name: "总览", exact: true }).click();
  // The open check leads straight to that account's statement reconciliation.
  await status.getByRole("button", { name: "Webull Australia 1 项待核对，打开对账" }).click();
  await page.getByText("券商结单对账 · Webull Australia").waitFor();
  await page.getByRole("navigation", { name: "页面" }).getByRole("button", { name: "总览", exact: true }).click();
  await picker.selectOption("classic");
  await page.reload();
  await page.locator(".overview-main > .kpis").waitFor();
  assert.equal(await picker.inputValue(), "classic");
  await resizeContent(app, page, 1024, 650);
}

(async () => {
  let app;
  try {
    const packaged = process.argv[2];
    app = await electron.launch({ executablePath: packaged || require("electron"), args: packaged ? [] : [path.join(__dirname, "..")], env });
    assert.equal(await app.evaluate(({ app }) => app.getPath("userData")), directory);
    const page = await app.firstWindow();
    page.setDefaultTimeout(5000);
    await resizeContent(app, page, 1024, 650);
    const home = await page.evaluate(() => window.portfolio.home());
    if (!home.mode && !home.hasReal && !home.onboardingSeen) await page.getByRole("button", { name: "暂时跳过" }).click();
    await page.getByRole("button", { name: "打开示例账本" }).click();
    await page.locator(".overview").waitFor();
    await verifyLayoutChoice(app, page);
    const chart = page.getByRole("img", { name: "总资产与净投入" });
    await chart.waitFor();
    assert.equal(await page.getByRole("main").getAttribute("data-cols"), "1");
    assert.ok((await chart.boundingBox()).height >= 239);
    const presets = await page.getByRole("group", { name: "期间" }).boundingBox();
    const metrics = await page.getByRole("region", { name: "关键数字" }).boundingBox();
    assert.ok(Math.abs(metrics.y - presets.y - presets.height - 12) < 1);
    await chart.scrollIntoViewIfNeeded();
    const box = await chart.boundingBox();
    await page.mouse.move(box.x + 1, box.y + box.height / 2);
    const first = page.locator(".ch-tip");
    await first.waitFor();
    assert.match(await first.innerText(), /2026-09-30/);
    assert.match(await first.innerText(), /总资产\s+A\$124,200\.00/);
    // TWR is the only rate of return: the trend plots amounts on one scale, no rate line or % axis.
    assert.match(await first.innerText(), /净投入\s+A\$[\d,.]+/);
    assert.doesNotMatch(await first.innerText(), /%/);
    assert.equal(await chart.locator(".ch-axis").filter({ hasText: /%$/ }).count(), 0);
    await page.mouse.move(0, 0);
    await chart.focus();
    await page.keyboard.press("Home");
    assert.match(await first.innerText(), /2026-09-30/);
    await page.keyboard.press("End");
    assert.match(await first.innerText(), /2026-10-30/);
    await page.keyboard.press("Escape");
    await first.waitFor({ state: "hidden" });

    const overview = page.locator(".overview");
    const kpis = overview.getByRole("region", { name: "关键数字" });
    assert.equal(await kpis.locator(".kpi").count(), 5);
    await kpis.getByText("持仓盈亏", { exact: true }).waitFor();
    const fx = overview.getByRole("region", { name: "美元资产" });
    for (const theme of ["light", "dark"]) {
      await page.evaluate((theme) => window.portfolio.setTheme({ theme }), theme);
      // Electron offscreen windows need the corresponding renderer media preference.
      await page.emulateMedia({ colorScheme: theme });
      await page.waitForFunction((theme) => matchMedia("(prefers-color-scheme: " + theme + ")").matches, theme);
      for (const [w, h] of [[1024, 650], [1280, 720], [1920, 1080], [3440, 1440]]) {
        const state = await resizeContent(app, page, w, h);
        const layout = await overview.evaluate((root) => ({
          fits: root.scrollWidth <= root.clientWidth && [...root.querySelectorAll(".card")].every((c) => c.scrollWidth <= c.clientWidth),
          rail: [...root.querySelectorAll(".overview-rail h2")].map((heading) => heading.textContent),
          singleScreen: root.closest(".pane").scrollHeight <= root.closest(".pane").clientHeight + 1,
          chartToBreakdown: root.querySelector(".overview-breakdown").getBoundingClientRect().top -
            root.querySelector(".overview-trend").getBoundingClientRect().bottom,
        }));
        assert.ok(layout.fits, theme + " " + w);
        if (state.aspect === "21:9") {
          assert.deepEqual(layout.rail, ["账户", "盈亏构成", "美元资产"]);
          assert.ok(layout.singleScreen, "the sample Overview fits on one ultrawide screen");
        } else {
          assert.deepEqual(layout.rail, ["账户"]);
          assert.ok(layout.chartToBreakdown > 0 && layout.chartToBreakdown <= 16, "the breakdown follows the chart");
        }
        if (process.env.STACK_PORTFOLIO_SCREENSHOTS) {
          await page.locator("main").evaluate((el) => el.scrollTo(0, 0));
          await page.screenshot({ path: path.join(process.env.STACK_PORTFOLIO_SCREENSHOTS, theme + "-" + w + ".png") });
        }
      }
    }
    for (const [label, start] of [["本日", "2026-10-29"], ["本周", "2026-10-23"]]) {
      await choosePeriod(overview, label);
      await kpis.getByText(label + "投资盈亏", { exact: true }).waitFor();
      await chart.focus();
      await chart.press("Home");
      assert.match(await first.innerText(), new RegExp(start));
      await chart.press("End");
      assert.match(await first.innerText(), /2026-10-30/);
      await chart.press("Escape");
    }

    await page.evaluate(async () => {
      const api = window.portfolio;
      const account = await api.account({ name: "Large balances", currency: "AUD" });
      await api.opening({ account, date: "2026-10-29", cash: { AUD: "653421000000.01" }, positions: [] });
      await api.manual({
        account, date: "2026-10-30", type: "INTEREST", amount: "475123987.12", currency: "AUD", reference: "UI layout test",
      });
    });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1743, 910));
    await page.reload();
    await page.getByText("A$653,896,251,387.13", { exact: true }).waitFor();
    await chart.waitFor();
    assert.ok(await page.locator(".kpi").evaluateAll((cards) => cards.every((card) => card.scrollWidth <= card.clientWidth)));
    assert.ok(await chart.locator('text.ch-axis[text-anchor="end"]').evaluateAll((ticks) =>
      ticks.every((tick) => tick.getBBox().x >= 0)), "Large values must fit inside the y-axis margin");

    await page.evaluate(async () => {
      for (let i = 1; i <= 8; i++)
        await window.portfolio.account({ name: "Additional account " + i, currency: "AUD" });
    });
    await page.reload();
    await resizeContent(app, page, 3440, 1440);
    await overview.getByRole("article", { name: "Additional account 8" }).waitFor();
    assert.ok(await overview.locator(".overview-account-list").evaluate((list) => list.scrollHeight > list.clientHeight));
    assert.ok(await fx.evaluate((card) => card.getBoundingClientRect().bottom <= innerHeight),
      "The FX card stays in view when the account list overflows");

    await app.evaluate(() => { Date.now = () => Date.parse("2026-11-24T11:09Z"); });
    await page.evaluate(async () => {
      const api = window.portfolio;
      await api.newBook();
      await api.marketSettings({ autoUpdate: false });
      const au = await api.account({ name: "Australian holdings", currency: "AUD" });
      const us = await api.account({ name: "US holdings", currency: "USD" });
      await api.opening({ account: au, date: "2026-11-23", positions: [
        { symbol: "IVV", mic: "XASX", currency: "AUD", quantity: "50", price: "70.89" },
      ] });
      await api.opening({ account: us, date: "2026-11-20", cash: { USD: "200" }, positions: [
        { symbol: "AAPL", mic: "XNAS", currency: "USD", quantity: "10", price: "100" },
      ] });
      const { rows } = await api.dashboard({ ids: "all", date: "2026-11-23" });
      const ivv = rows.find((row) => row.ticker === "IVV").assetId;
      const apple = rows.find((row) => row.ticker === "AAPL").assetId;
      await api.savePrice({ assetId: ivv, date: "2026-11-24", price: "72" });
      await api.savePrice({ assetId: apple, date: "2026-11-23", price: "104" });
      await api.savePrice({ from: "USD", date: "2026-11-20", price: "1.50" });
      await api.savePrice({ from: "USD", date: "2026-11-23", price: "1.52" });
    });
    await page.reload();
    const accounts = page.getByRole("region", { name: "账户", exact: true });
    const australia = accounts.getByRole("article", { name: "Australian holdings" });
    const america = accounts.getByRole("article", { name: "US holdings" });
    await australia.getByText("澳股 11/24 15:11").waitFor();
    assert.match(await australia.innerText(), /\+A\$55\.50.*股价.*纯澳元 · 无汇兑/s);
    assert.equal(await accounts.locator(".account-change em").count(), 0, "a recent-close change is not a TWR");
    assert.match(await america.innerText(), /美股 11\/24 07:00.*\+A\$84\.80.*股价.*\+A\$60\.00.*汇率盈亏.*\+A\$24\.80/s);
    assert.equal(await america.locator(".close-badge").evaluate((b) => getComputedStyle(b).fontSize), "12px");
    await verifyEnglishLayout(app, page);
    assert.match(await america.locator(".close-badge").getAttribute("title"), /布里斯班时间 · 按当前持仓和现金计算/);
    assert.match(await fx.innerText(), /US\$ 1,240\.00.*组合约变动 ±A\$19.*最近收盘汇率盈亏.*\+A\$24\.80.*USD\/AUD 最近收盘.*▲ \+1\.33%/s);
    await fx.getByRole("button", { name: /分账户明细/ }).click();
    const fxDetail = page.locator(':is(dialog[open], aside.insp)[aria-label="美元资产"]');
    await fxDetail.getByText(/上一笔日汇率 2026-11-20.*1\.5000/).waitFor();
    await page.getByRole("columnheader", { name: "期间汇率盈亏" }).waitFor();
    await page.getByRole("button", { name: "关闭", exact: true }).click();
    await page.getByLabel("估值日").fill("2026-11-23");
    await accounts.getByText("收盘变动", { exact: true }).waitFor();
    await fx.getByRole("button", { name: /分账户明细/ }).click();
    await fxDetail.getByRole("row", { name: /US holdings.*US\$ 1,040\.00.*US\$ 200\.00/ }).waitFor();
    await page.getByRole("button", { name: "关闭", exact: true }).click();
    await page.evaluate(async () => {
      const account = await window.portfolio.account({ name: "Unvalued position", currency: "AUD" });
      await window.portfolio.opening({ account, date: "2026-11-20", positions: [
        { symbol: "NOPRICE", mic: "XASX", currency: "AUD", quantity: "100" },
      ] });
    });
    await page.reload();
    // With a holding unvalued the ranking is unknown, so the heading claims no count.
    const top = page.getByRole("region", { name: "主要持仓" });
    await top.getByText("持仓估值待补，暂无法确定前五大持仓").waitFor();
    assert.equal(await top.locator(".concentration").count(), 0);
    // An incomplete valuation is labelled as a subtotal, never as total assets, with an amber notice.
    await page.locator(".overview-layout-picker select").selectOption("daily");
    const hero = page.locator(".overview-total.is-partial");
    assert.equal(await hero.locator(".overview-total-label > span").innerText(), "可估值小计");
    assert.match(await hero.locator(".daily-partial-notice").innerText(), /^估值不完整 · 缺报价：.*NOPRICE/);
    assert.equal(await hero.locator(".v").evaluate(v => getComputedStyle(v).fontWeight), "400");
    assert.match(await hero.getAttribute("aria-label"), /^可估值小计 A\$/);
    await page.locator(".overview-layout-picker select").selectOption("classic");
  } finally {
    if (app) await app.close();
    fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
