import React from "react";
import { createRequire } from "node:module";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

globalThis.window ??= {}; // common.jsx reads the preload bridge on import
const require = createRequire(import.meta.url);
const { Labelled, TermInfo, termIds } = await import("../../ui/Terms.jsx");
const { FxCard } = await import("../../ui/MarketQuotes.jsx");
const { axisAmount } = await import("../../ui/Overview.jsx");

const text = (node) => renderToStaticMarkup(node).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const noop = () => {};
const locales = Object.fromEntries(["en", "zh-CN", "zh-TW"].map((l) => [l, require(`../../i18n/locales/${l}.js`)]));
// Two terms reuse the return review's method notes.
const reused = { "term.twr.calc": "review.method.twrDesc", "term.annualised.calc": "review.method.annDesc",
  "term.annualised.name": "review.method.annTitle" };

describe("definitions behind the daily overview figures", () => {
  it("gives every term a name, a definition and a calculation in every language", () => {
    for (const [locale, messages] of Object.entries(locales)) {
      for (const id of termIds) {
        for (const part of ["name", "def", "calc"]) {
          const key = reused[`term.${id}.${part}`] ?? `term.${id}.${part}`;
          expect(messages[key], `${locale} ${key}`).toBeTruthy();
        }
      }
    }
  });

  it("names the figure it explains, so the icon has an accessible name", () => {
    const html = renderToStaticMarkup(<TermInfo label="今年以来时间加权收益率" onOpen={noop} />);
    expect(html).toContain('aria-label="今年以来时间加权收益率：查看定义和算法"');
    expect(html).toContain('type="button"');
  });

  it("keeps the icon on the line of the label's last character", () => {
    const html = renderToStaticMarkup(<Labelled label="时间加权收益率" info={<i>i</i>} />);
    expect(html).toBe('时间加权收益<span class="term-nowrap">率<i>i</i></span>');
    expect(renderToStaticMarkup(<Labelled label="持仓盈亏" info={false} />)).toBe("持仓盈亏");
  });
});

describe("FX card copy", () => {
  const fx = { periodEnd: { price: "1.5", day: "2026-10-30" }, periodRateChange: 0.012, impact: 0, rateChange: 0,
    exposureShare: 0.633, exposureUsd: 53800, sensitivity: 807.004 };

  it("writes exposure and sensitivity out instead of 敞口 and ±1% 敏感度", () => {
    const shown = text(<FxCard fx={fx} periodGain={0} span="今年以来" open={noop} />);
    expect(shown).toContain("美元资产净额（占组合 63.3%） US$ 53,800.00");
    expect(shown).toContain("美元兑澳元每变动 1%，组合约变动 ±A$807");
    expect(shown).not.toMatch(/敞口|敏感度/);
  });

  it("names the pair and period of the rate change", () => {
    const shown = text(<FxCard fx={fx} periodGain={0} span="今年以来" open={noop} />);
    expect(shown).toContain("美元兑澳元今年以来变动 ▲ +1.20% 1 USD = 1.5000 AUD");
    expect(shown).not.toContain("（今年以来）");
  });

  it("says what is pending when the exposure cannot be valued", () => {
    const shown = text(<FxCard fx={{ ...fx, exposureShare: null, exposureUsd: null, sensitivity: null }}
      periodGain={null} span="今年以来" open={noop} />);
    expect(shown).toContain("美元资产净额 待补 美元兑澳元每变动 1% 的影响待补");
  });
});

describe("trend chart axis", () => {
  it("uses the locale's compact form and states the unit once", () => {
    expect(axisAmount(127000, "zh-CN")).toBe("12.7万");
    expect(axisAmount(127000, "zh-CN", { unit: true })).toBe("A$12.7万");
    expect(axisAmount(127000, "zh-TW", { unit: true })).toBe("A$12.7萬");
    expect(axisAmount(127000, "en-AU", { unit: true })).toBe("A$127k");
    expect(axisAmount(3200, "zh-CN", { signed: true, unit: true })).toBe("+A$3200");
    expect(axisAmount(-1500, "en-AU", { signed: true })).toBe("−1.5k");
    expect(axisAmount(0, "zh-CN", { signed: true })).toBe("0");
  });
});
