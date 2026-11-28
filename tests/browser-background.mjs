import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "@playwright/test";

// Playwright normally forces focused-page emulation, even on background tabs.
// Its unmodified default Chrome context gives us native visibility and freeze events.
export async function verifyBackgroundRecovery({ base, page, analysis }) {
  assert(["127.0.0.1", "localhost", "[::1]"].includes(base.hostname));
  const server = await chromium.launchServer({
    channel: process.env.SMOKE_BROWSER_CHANNEL || "chromium",
    args: ["--remote-debugging-address=127.0.0.1", "--remote-debugging-port=0"],
  });
  const heldRead = Promise.withResolvers();
  try {
    const profileOption = "--user-data-dir=";
    const profile = server
      .process()
      .spawnargs.find((arg) => arg.startsWith(profileOption));
    assert(profile, "Chrome must have a disposable profile");
    const portFile = join(
      profile.slice(profileOption.length),
      "DevToolsActivePort",
    );
    const [port] = (await readFile(portFile, "utf8")).split("\n");
    const browser = await chromium.connectOverCDP("http://127.0.0.1:" + port, {
      noDefaults: true,
    });
    const context = browser.contexts()[0];
    await context.addCookies(await page.context().cookies(base.href));
    const otherTab = await context.newPage();
    const tab = await context.newPage();
    const session = await context.newCDPSession(tab);
    let uploads = 0;
    let reads = 0;
    const handles = new Set();
    const endpoint = new URL("/api/analyze", base).href;
    await tab.route(endpoint, async (route) => {
      const request = route.request();
      handles.add(request.headers()["x-analysis-run"]);
      if (request.method() === "POST") {
        uploads++;
        return route.fulfill({
          status: 202,
          json: { type: "progress", stage: "extract", elapsedMs: 0 },
        });
      }
      if (request.method() === "DELETE") return route.fulfill({ status: 204 });
      assert.equal(request.method(), "GET");
      if (++reads === 1) {
        heldRead.resolve(route);
        return;
      }
      return route.fulfill({
        json: { type: "result", analysis, elapsedMs: 0 },
      });
    });
    await tab.bringToFront();
    await tab.goto(base.href);
    await tab.getByRole("heading", { name: "התאמה חדשה" }).waitFor();
    await tab.evaluate(() => {
      window.lifecycleEvents = [];
      for (const type of ["visibilitychange", "freeze", "resume"]) {
        document.addEventListener(type, () =>
          window.lifecycleEvents.push(type + "/" + document.visibilityState),
        );
      }
    });
    for (const [title, name] of [
      ["תדפיס תנועות הבנק", "bank.csv"],
      ["דוח דרישות תשלום / גבייה", "collection.csv"],
    ]) {
      await tab.getByLabel(title, { exact: true }).setInputFiles({
        name,
        mimeType: "text/csv",
        buffer: Buffer.from("synthetic,fixture"),
      });
    }
    const firstRead = tab.waitForRequest(
      (req) => req.url() === endpoint && req.method() === "GET",
    );
    await tab.getByRole("button", { name: "שליחת המסמכים לניתוח" }).click();
    await firstRead;
    await otherTab.bringToFront();
    assert.equal(await tab.evaluate(() => document.visibilityState), "hidden");
    await session.send("Page.setWebLifecycleState", { state: "frozen" });
    await (await heldRead.promise).abort("connectionreset");
    await session.send("Page.setWebLifecycleState", { state: "active" });
    await tab.bringToFront();
    await tab.getByRole("heading", { name: "סיכום הגבייה" }).waitFor();
    const events = await tab.evaluate(() => window.lifecycleEvents);
    for (const event of [
      "visibilitychange/hidden",
      "freeze/hidden",
      "resume/hidden",
      "visibilitychange/visible",
    ]) {
      assert(events.includes(event), "Expected native page event " + event);
    }
    assert.equal(uploads, 1);
    assert(reads >= 2);
    assert.equal(handles.size, 1);
    assert.match([...handles][0] || "", /^[a-f0-9]{64}$/);
  } finally {
    await server.close();
  }
}
