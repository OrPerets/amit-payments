// Defaults to a local instance. --production targets this project’s verified HTTPS origin. --live processes synthetic files.
import { chromium } from "@playwright/test";
import ExcelJS from "exceljs";
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { verifyBackgroundRecovery } from "./browser-background.mjs";

const production = process.argv.includes("--production");
const base = production
  ? new URL("https://amit-payment-reconciliation.vercel.app")
  : new URL(process.env.SMOKE_ORIGIN || "http://127.0.0.1:3000");
if (!production && !["localhost", "127.0.0.1", "[::1]"].includes(base.hostname))
  throw Error("Choose a loopback-only origin");
const live = process.argv.includes("--live");
const browser = await chromium.launch(
  process.env.SMOKE_BROWSER_CHANNEL
    ? { channel: process.env.SMOKE_BROWSER_CHANNEL }
    : {},
);
const screenshots = process.env.SMOKE_SCREENSHOTS;
if (screenshots) await mkdir(screenshots, { recursive: true });
const page = await browser.newPage({
  viewport: { width: 1440, height: 900 },
  locale: "he-IL",
});
const issues = [];
page.setDefaultTimeout(30000);
page.on("pageerror", (e) => issues.push(e.message));
const shot = (name) =>
  screenshots
    ? page.screenshot({
        path: join(screenshots, name + ".png"),
        fullPage: true,
      })
    : Promise.resolve();
async function workbook() {
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "הורדת Excel" }).click();
  const file = await download;
  assert.match(file.suggestedFilename(), /\.xlsx$/);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(await file.path());
  assert.equal(wb.worksheets.length, 7);
  return wb;
}
try {
  await page.goto(base.href, { waitUntil: "networkidle" });
  assert.equal(new URL(page.url()).origin, base.origin);
  await page.getByRole("heading", { name: "התאמת תשלומי דיירים" }).waitFor();
  await page.evaluate(() => document.fonts.ready);
  await shot("login");
  assert.equal(await page.locator("html").getAttribute("dir"), "rtl");
  await page.setViewportSize({ width: 390, height: 844 });
  await shot("mobile-login");
  await page.setViewportSize({ width: 1440, height: 900 });
  const { SMOKE_USERNAME: username, SMOKE_PASSWORD: password } = process.env;
  if (!username || !password)
    throw Error(
      "Set SMOKE_USERNAME and SMOKE_PASSWORD for a configured local account",
    );
  const account = page.getByRole("combobox", { name: "שם משתמש" });
  const choices = await account
    .locator("option")
    .evaluateAll((options) =>
      options.map((option) => option.value).filter(Boolean),
    );
  assert.deepEqual(choices, ["amit", "service", "office", "or"]);
  assert.deepEqual(await account.locator("option:enabled").allTextContents(), [
    "עמית",
    "מאיה",
    "רבקה",
    "אור",
  ]);
  assert.ok(
    choices.includes(username),
    "SMOKE_USERNAME is not an available option",
  );
  const secret = page.getByLabel("סיסמת כניסה");
  await account.selectOption(choices.find((choice) => choice !== username));
  await secret.fill("temporary-test-input");
  await page.getByRole("button", { name: "הצגת הסיסמה" }).click();
  await account.selectOption(username);
  assert.equal(await secret.inputValue(), "");
  assert.equal(await secret.getAttribute("type"), "password");
  await secret.fill(password);
  await page.getByRole("button", { name: "כניסה לסביבת העבודה" }).click();
  await page.getByRole("heading", { name: "התאמה חדשה" }).waitFor();
  await shot("upload");
  const run = page.getByRole("button", { name: "שליחת המסמכים לניתוח" });
  assert.equal(await page.getByRole("checkbox").count(), 0);
  let analysisRequests = 0;
  page.on("request", (request) => {
    if (
      request.method() === "POST" &&
      new URL(request.url()).pathname === "/api/analyze"
    )
      analysisRequests++;
  });
  assert.ok(await run.isDisabled());
  const bank =
    "תקופת דוח 2026-03-01 עד 2026-03-31,תאריך חתך 2026-03-31,מטבע ILS\nתאריך,תיאור,זכות בשקלים,אסמכתה\n2026-03-12,דירת בדיקה 91 ועד מרץ 2026 מאת דייר הדגמה,125,DEMO91\n";
  const collection =
    "תקופת דוח 2026-03-01 עד 2026-03-31,תאריך חתך 2026-03-31,מטבע ILS\nדירה,שם דייר,חודש חיוב,מועד פירעון,חיוב בשקלים,תשלומים מדווחים בשקלים\n91,דייר הדגמה,2026-03,2026-03-10,200,125\n";
  await page.getByLabel("תדפיס תנועות הבנק", { exact: true }).setInputFiles({
    name: "synthetic-bank.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(bank),
  });
  assert.ok(await run.isDisabled());
  await page
    .getByLabel("דוח דרישות תשלום / גבייה", { exact: true })
    .setInputFiles({
      name: "synthetic-collection.csv",
      mimeType: "text/csv",
      buffer: Buffer.from(collection),
    });
  assert.equal(analysisRequests, 0);
  const aiUnavailable = await page
    .getByText("חיבור OpenAI טרם הוגדר בשרת.", { exact: false })
    .isVisible();
  assert.equal(await run.isEnabled(), !aiUnavailable);
  if (live) {
    assert.ok(await run.isEnabled());
    const start = page.waitForResponse(
      (r) =>
        new URL(r.url()).pathname === "/api/analyze" &&
        r.request().method() === "POST",
    );
    const terminal = page.waitForResponse(
      (r) =>
        new URL(r.url()).pathname === "/api/analyze" &&
        r.request().method() === "GET" &&
        r.status() === 200,
      { timeout: 330_000 },
    );
    await run.click();
    assert.equal((await start).status(), 202);
    const final = await (await terminal).json();
    assert.equal(analysisRequests, 1);
    assert.equal(final.type, "result", final.message);
    await page.getByRole("heading", { name: "סיכום הגבייה" }).waitFor();
    const output = await workbook();
    const row = output.worksheets[1].getRow(2);
    if (row.getCell(15).value !== 125) {
      const review = output.worksheets[4].getRow(2);
      console.log(
        "Synthetic fixture review",
        JSON.stringify({
          reason: review.getCell(10).value,
          proposal: final.analysis.transactions[0]?.proposals,
          residents: final.analysis.residents.map((r) => ({
            id: r.id,
            evidence: r.evidence,
            chargeEvidence: r.charges.map((c) => c.evidence),
          })),
          source: final.analysis.transactions[0]?.evidence,
          metadata: final.analysis.metadata,
        }),
      );
    }
    assert.equal(row.getCell(7).value, 200);
    assert.equal(row.getCell(15).value, 125);
    assert.equal(row.getCell(16).value, 75);
    console.log(
      "Live Hebrew CSV browser flow",
      JSON.stringify({
        model: final.usage.model,
        calls: final.usage.calls,
        inputTokens: final.usage.inputTokens,
        outputTokens: final.usage.outputTokens,
        estimatedCostUsd: final.usage.estimatedCostUsd,
        elapsedMs: final.elapsedMs,
        charged: 200,
        paid: 125,
        balance: 75,
      }),
    );
  }
  if (!live && !aiUnavailable) {
    const { tsImport } = await import("tsx/esm/api");
    const { demoAnalysis } = await tsImport(
      "../src/domain/demo.ts",
      import.meta.url,
    );
    let submittedKey;
    let statusReads = 0;
    await page.route("**/api/analyze", (route) => {
      const req = route.request();
      const key = req.headers()["x-analysis-run"];
      if (req.method() === "POST") {
        assert.match(key, /^[a-f0-9]{64}$/);
        submittedKey = key;
        // The server accepted the upload; the browser lost its acknowledgement.
        return route.abort("connectionreset");
      }
      assert.equal(key, submittedKey);
      if (req.method() === "DELETE") return route.fulfill({ status: 204 });
      assert.equal(req.method(), "GET");
      if (++statusReads === 1) return route.abort("connectionreset");
      return route.fulfill({
        json: { type: "result", analysis: demoAnalysis },
      });
    });
    await run.click();
    await page.getByRole("heading", { name: "סיכום הגבייה" }).waitFor();
    assert.equal(analysisRequests, 1);
    assert.ok(statusReads >= 2);
    await page.getByRole("img", { name: /חוב לפי דירה/ }).waitFor();
    const coverage = page.locator("details.coverage");
    assert.equal(await coverage.evaluate((details) => details.open), false);
    await shot("report");
    await page
      .getByRole("button", { name: "פירוט דירה 1", exact: true })
      .click();
    await page.getByRole("table", { name: "פירוט חודשי" }).waitFor();
    await page.getByRole("button", { name: "סגירה", exact: true }).click();
    await page.getByRole("button", { name: /תנועות לבדיקה/ }).click();
    await page.locator("tbody tr").first().getByRole("button").click();
    await page
      .getByRole("combobox", { name: "פעולה", exact: true })
      .selectOption("exclude");
    await page.getByLabel("נימוק להחלטה").fill("החלטת בדיקה על נתוני הדגמה");
    await page.getByRole("button", { name: "שמירת החלטה ועדכון הדוח" }).click();
    await page
      .getByRole("button", { name: "החלטות ידניות", exact: true })
      .click();
    await page
      .getByText("החלטת בדיקה על נתוני הדגמה", { exact: true })
      .waitFor();
    const sample = await workbook();
    assert.equal(
      sample.worksheets[6].getCell("E2").value,
      "החלטת בדיקה על נתוני הדגמה",
    );
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("button", { name: "דירות", exact: true }).click();
    await page.evaluate(() => window.scrollTo(0, 0));
    const visibleRooms = await page
      .getByRole("button", { name: /^פירוט דירה / })
      .evaluateAll(
        (buttons) =>
          buttons.filter((button) => {
            const row = button.closest("tr").getBoundingClientRect();
            return row.top >= 0 && row.bottom <= window.innerHeight;
          }).length,
      );
    assert.ok(visibleRooms >= 5, "Five sample apartments fit at 390 × 844");
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth + 1,
      ),
    );
    await shot("mobile-report");
    if (!production)
      await verifyBackgroundRecovery({ base, page, analysis: demoAnalysis });
  }
  assert.deepEqual(issues, []);
  console.log(
    "Passed Hebrew login, explicit file submission, RTL desktop/mobile, evidence, manual review, audit and XLSX download.",
  );
} finally {
  await browser.close();
}
