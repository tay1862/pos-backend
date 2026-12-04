import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";

const { POS_BROWSER_ORIGIN: origin, POS_BROWSER_PASSWORD: password, SUPSON_V2_BRANCH_ID: branch } = process.env;
if (!origin || new URL(origin).hostname !== "127.0.0.1" || !password || !branch) {
  throw Error("Run this browser smoke via the isolated V2 acceptance harness.");
}
const moduleName = process.env.SUPSON_PLAYWRIGHT_MODULE || "playwright";
const { chromium } = await import(moduleName.startsWith("/") ? pathToFileURL(moduleName).href : moduleName);
const browser = await chromium.launch({
  ...(process.env.SUPSON_CHROMIUM_BIN ? { executablePath: process.env.SUPSON_CHROMIUM_BIN } : {}),
  headless: true,
});
const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
const errors = [];
page.on("pageerror", (err) => errors.push(err.message));
page.setDefaultTimeout(8000);
const action = (name) => page.locator(`[data-action="${name}"]`);
const form = (name) => page.locator(`[data-form="${name}"]`);
const dialog = page.locator("dialog[open]");
try {
  await page.goto(`${origin}/pos/`);
  await form("login").locator('[name=email]').fill("manager@supson-v2.example");
  await form("login").locator('[name=password]').fill(password);
  await form("login").locator('[type=submit]').click();
  await page.locator("#venue-location").selectOption(branch);
  await page.locator('[data-action=nav][data-id=cashier]').click();
  await action("open").filter({ hasText: "ກັບບ້ານ QA 03" }).click();
  await action("split-bill").click();
  await form("split-bill").locator('[name^="line:"]').fill("1");
  await form("split-bill").locator('[type=submit]').click();
  await action("prepare-pay").nth(1).waitFor();

  await action("prepare-pay").first().click();
  assert.match(await form("pay").locator(".total").innerText(), /115,000/);
  await form("pay").locator("#pay-method").selectOption("MIXED");
  await form("pay").locator('[name=cashAmount]').fill("50000");
  assert.match(await form("pay").locator("#mixed-balance").innerText(), /65,000/);
  await form("pay").locator('[name=transferConfirmed]').check();
  await form("pay").locator('[type=submit]').click();
  const receipt = dialog.locator(".receipt");
  assert.match(await receipt.innerText(), /50,000/);
  assert.match(await receipt.innerText(), /65,000/);
  await dialog.locator('[data-action=dialog-close]').click();
  assert.equal(await action("prepare-pay").count(), 1, "first settlement must leave only one eligible bill");
  await action("prepare-pay").click();
  await form("pay").locator('[type=submit]').click();
  assert.match(await receipt.innerText(), /115,000/);
  await dialog.locator('[data-action=dialog-close]').click();
  await action("close-paid").click();
  await page.getByText("CLOSED", { exact: true }).waitFor();
  await action("detail-back").click();

  await action("day-close").click();
  await form("day-date").waitFor();
  const dayText = await dialog.innerText();
  assert.match(dayText, /165,000/);
  assert.match(dayText, /65,000/);
  await dialog.locator('[data-action=close-form]').click();
  await form("close-form").locator('[name=actualCash]').fill("165000");
  await form("close-form").locator('[name=actualTransfer]').fill("65000");
  await form("close-form").locator('[name=confirmed]').check();
  await form("close-form").locator('[type=submit]').click();
  await dialog.getByRole("button", { name: "ແກ້ຍອດ", exact: true }).waitFor();
  await dialog.locator('[data-action=dialog-close]').click();

  await action("reports").click();
  await form("reports").waitFor();
  const sales = dialog.locator("details").filter({ hasText: "ຍອດຂາຍຕາມມື້" });
  await sales.locator("summary").click();
  assert.match(await sales.innerText(), /2 ບິນ · .*230,000/);
  assert.deepEqual(errors, []);
  console.info("V2 browser smoke passed: compact phone Manager split → LAK mixed+cash receipts → day close → two-bill sales report.");
} catch (error) {
  console.error("V2 browser visible errors:", await page.locator('[role=alert]:visible').allTextContents().catch(() => []));
  throw error;
} finally {
  await browser.close();
}
