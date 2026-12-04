// Run against a disposable Supson server, never a production POS.
// Install Playwright separately, or set PLAYWRIGHT_MODULE to its absolute module path.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const origin = new URL(process.env.SUPSON_SMOKE_ORIGIN || "http://127.0.0.1:8123");
assert(["localhost", "127.0.0.1"].includes(origin.hostname));
const screenshotDir = process.env.SUPSON_SCREENSHOTS;
if (screenshotDir) await mkdir(screenshotDir, { recursive: true });
const root = await fetch(new URL("/", origin)).then((res) => res.json());
assert.equal(root.data.service, "pos-backend");
const redirect = await fetch(new URL("/pos", origin), { redirect: "manual" });
assert.equal(redirect.status, 308);
assert.equal(redirect.headers.get("location"), "/pos/");
const legacy = await fetch(new URL("/invitations?token=synthetic_link_value", origin), { redirect: "manual" });
assert.equal(legacy.status, 302);
assert.equal(legacy.headers.get("location"), "/pos/#token=synthetic_link_value");
assert.equal(legacy.headers.get("referrer-policy"), "no-referrer");
const manifest = await fetch(new URL("/pos/manifest.webmanifest", origin)).then((res) => res.json());
assert.equal(manifest.scope, "./");
assert.equal(manifest.display, "standalone");
assert.equal((await fetch(new URL("/pos/non-public.txt", origin))).status, 404);

const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_EXECUTABLE || undefined,
  args: ["--no-sandbox"]
});
try {
  for (const width of [390, 820, 1440]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    const errors = [];
    const apiWrites = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("request", (request) => {
      if (request.url().includes("/api/") && request.method() !== "GET") apiWrites.push(request.url());
    });
    page.setDefaultTimeout(5000);
    const a = (key) => page.locator('[data-action="' + key + '"]');
    await page.goto(new URL("/pos/", origin).href);
    await a("demo").click();
    await a("new").click();
    await page.locator('.product[data-action="add"]').first().click();
    await page.locator('.product[data-action="add"]').first().click();
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    if (screenshotDir) await page.screenshot({ path: screenshotDir + "/Supson-" + width + ".png" });
    await page.waitForFunction(() => navigator.serviceWorker.controller !== null, { timeout: 5000 });
    const sw = await page.evaluate(async () => (await navigator.serviceWorker.ready).scope);
    assert.equal(sw, new URL("/pos/", origin).href);
    await a("save-order").click();
    await page.locator('form[data-form="save-order"] input[name="label"]').fill("ໂຕະ 07");
    await page.locator('form[data-form="save-order"] button[type="submit"]').click();
    await page.getByRole("heading", { name: "ໂຕະ 07" }).waitFor();
    await a("rename").click();
    await page.locator('form[data-form="rename"] input[name="label"]').fill("ໂຕະ 12");
    await page.locator('form[data-form="rename"] button[type="submit"]').click();
    await page.getByRole("heading", { name: "ໂຕະ 12" }).waitFor();
    await page.locator('[data-action="nav"][data-id="kitchen"]').click();
    await page.getByRole("heading", { name: "ໂຕະ 12" }).waitFor();
    await page.locator('[data-next="PREPARING"][data-qty="1"]').click();
    await page.locator('[data-next="READY"]').first().click();
    await page.locator('[data-next="SERVED"]').first().waitFor();
    assert.equal(await page.locator('[data-next="PREPARING"]').count(), 1);
    await page.locator('[data-next="SERVED"]').first().click();
    await page.locator('[data-next="PREPARING"]').first().click();
    await page.locator('[data-next="READY"]').first().click();
    await page.locator('[data-next="SERVED"]').first().click();
    await page.locator('[data-action="nav"][data-id="cashier"]').click();
    await page.locator('[data-action="open"]').filter({ hasText: "ໂຕະ 12" }).click();
    await a("prepare-pay").click();
    await page.locator('form[data-form="pay"] button[type="submit"]').click();
    const receipt = page.locator("dialog[open] .receipt");
    assert.match(await receipt.textContent(), /56,000 ₭/);
    assert.equal(await a("share").count(), 0, "demo must not send a receipt to Android");
    await page.locator('dialog[open] [data-action="dialog-close"]').click();
    await a("close-paid").click();
    await page.getByText("CLOSED", { exact: true }).waitFor();
    assert.deepEqual(errors, []);
    assert.deepEqual(apiWrites, []);
    console.log(width + " px browser demo: Open Ticket, rename, individual kitchen portions, LAK cash, close and safe no-export passed");
    await page.close();
  }
} finally {
  await browser.close();
}
