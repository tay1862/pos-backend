import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";

const origin = process.env.POS_BROWSER_ORIGIN;
const password = process.env.POS_BROWSER_PASSWORD;
if (!origin || new URL(origin).hostname !== "127.0.0.1" || !password) {
  throw new Error("Use the isolated pilot script to run this browser test");
}
const moduleName = process.env.SUPSON_PLAYWRIGHT_MODULE || "playwright";
const { chromium } = await import(moduleName.startsWith("/") ? pathToFileURL(moduleName).href : moduleName);
const browser = await chromium.launch({
  ...(process.env.SUPSON_CHROMIUM_BIN ? { executablePath: process.env.SUPSON_CHROMIUM_BIN } : {}),
  headless: true,
});
const name = "ໂຕະທົດສອບເວັບ 21";
const captureDir = process.env.SUPSON_V2_SCREENSHOTS;
if (captureDir) await mkdir(captureDir, { recursive: true });
async function capture(page, name) {
  if (captureDir) await page.screenshot({ path: join(captureDir, name + ".png"), animations: "disabled" });
}
let waiter, kitchen, manager;
try {
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  const tablet = await browser.newContext({ viewport: { width: 1024, height: 768 }, hasTouch: true });
  const desktop = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  waiter = await phone.newPage();
  kitchen = await tablet.newPage();
  manager = await desktop.newPage();
  const errors = [];
  for (const page of [waiter, kitchen, manager]) page.setDefaultTimeout(8000);
  for (const page of [waiter, kitchen, manager]) page.on("pageerror", (err) => errors.push(err.message));
  async function login(page, id) {
    await page.goto(`${origin}/pos/`);
    await page.locator('[name=email]').fill(`${id}@supson-pilot.example`);
    await page.locator('[name=password]').fill(password);
    await page.locator('[data-form=login] [type=submit]').click();
    await page.locator("nav").waitFor({ timeout: 8000 });
  }
  await login(waiter, "waiter");
  assert.equal(await waiter.locator('[data-action=nav][data-id=cashier]').count(), 0);
  await waiter.locator('[data-action=new]').click();
  await waiter.locator('.product').filter({ hasText: 'ເຂົ້າຜັດ' }).click();
  await waiter.locator('[data-action=save-order]').click();
  const save = waiter.locator('[data-form=save-order]');
  await save.locator('[name=label]').fill(name);
  await save.locator('[type=submit]').click();
  await waiter.getByRole("heading", { name, exact: true }).waitFor({ timeout: 8000 });
  await capture(waiter, "01-waiter-phone");
  assert.ok(await waiter.getByText("ບັນທຶກແລະສົ່ງຄົວແລ້ວ").first().isVisible());

  await login(kitchen, "kitchen");
  const job = kitchen.locator(".kjob").filter({ hasText: name });
  await job.getByRole("heading", { name, exact: true }).waitFor({ timeout: 8000 });
  await capture(kitchen, "02-kitchen-tablet");
  await job.locator('[data-next=PREPARING]').click();
  await job.getByText("ກຳລັງເຮັດ", { exact: true }).waitFor({ timeout: 8000 });
  await job.locator('[data-next=READY]').click();
  await job.getByText("ພ້ອມເສີບ", { exact: true }).waitFor({ timeout: 8000 });
  await waiter.locator('[data-action=nav][data-id=ready]').click();
  const serve = waiter.locator(".kjob").filter({ hasText: name });
  await serve.locator('[data-next=SERVED]').click();
  await serve.waitFor({ state: "detached", timeout: 8000 });

  await login(manager, "manager");
  await manager.locator('[data-action=nav][data-id=cashier]').click();
  await manager.locator('[data-action=open]').filter({ hasText: name }).click();
  await manager.locator('[data-action=prepare-pay]').click();
  const pay = manager.locator('[data-form=pay]');
  assert.match(await pay.locator('.total').innerText(), /35,000/);
  await pay.locator('[type=submit]').click();
  const receipt = manager.locator('dialog[open] .receipt');
  assert.match(await receipt.innerText({ timeout: 8000 }), /35,000/);
  assert.match(await receipt.innerText(), new RegExp(name));
  await capture(manager, "03-manager-desktop");
  await manager.locator('dialog[open] [data-action=dialog-close]').click();
  await manager.locator('[data-action=close-paid]').click();
  await manager.getByText('CLOSED', { exact: true }).waitFor({ timeout: 8000 });
  assert.deepEqual(errors, []);
  console.info("Browser smoke passed: Chromium phone waiter login, role UI, Lao order and dispatch; tablet kitchen PREPARING/READY; waiter SERVED; desktop manager 35,000 LAK cash, receipt preview and close.");
} catch (error) {
  for (const [role, page] of [["waiter", waiter], ["kitchen", kitchen], ["manager", manager]]) {
    if (page) {
      const errors = await page.locator('[role=alert]:visible').allTextContents().catch(() => []);
      console.error(role, "visible errors:", errors);
    }
  }
  throw error;
} finally {
  await browser.close();
}
