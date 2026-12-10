// The period control shows four presets; the rest, and 自定义…, are items of its 更多 menu.
// Chooses a period by its label either way. scope: a page or a locator that holds one control.
async function choosePeriod(scope, label) {
  const group = scope.getByRole("group", { name: "期间" });
  const button = group.getByRole("button", { name: label, exact: true });
  if (await button.count()) return button.click();
  await group.locator(".period-more > button").click();
  await group.getByRole("menuitemradio", { name: label, exact: true }).click();
}

// The chosen period's label: a pressed preset, or the 更多 button that holds the choice.
async function chosenPeriods(scope) {
  return scope.getByRole("group", { name: "期间" })
    .locator(".seg > button[aria-pressed=true], .period-more > button.on").allInnerTexts();
}

module.exports = { choosePeriod, chosenPeriods };
