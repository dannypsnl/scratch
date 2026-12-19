import { createServer } from "vite";
import { webkit } from "playwright-core";

const server = await createServer({ logLevel: "error", server: { port: 5185, hmr: false, watch: null } });
await server.listen();
const browser = await webkit.launch();
const ctx = await browser.newContext({ viewport: { width: 1000, height: 900 } });
const pg = await ctx.newPage();
const pageErrors = [];
pg.on("pageerror", (e) => pageErrors.push(String(e)));
await pg.goto(server.resolvedUrls.local[0]);
await pg.waitForFunction(() => window.view);
await pg.evaluate(async () => {
  const store = await import("/src/store.js");
  const IO = await import("/src/outline-io.js");
  const D = await import("/src/dates.js");
  store.savePage(D.today(), IO.parseOutline("- TODO first\n- TODO second\n- plain"));
  store.savePage(D.addDays(D.today(), -3), IO.parseOutline("- DOING elsewhere"));
  store.flush();
  window.__task = (text) => {
    const b = [...store.pagesAll()].flatMap(([, d]) => { const out = []; d.descendants((n) => { if (n.type.name === "block") out.push(n); }); return out; }).find((n) => n.firstChild.textContent.trim() === text);
    return { task: b.attrs.task, log: b.attrs.log.length };
  };
});
await pg.click(".today-btn");
await pg.waitForSelector(".doing-here .task-item");

const fails = [];
const check = (ok, what, detail) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) { fails.push(what); console.log("     " + JSON.stringify(detail)); } };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const task = (text) => pg.evaluate((text) => window.__task(text), text);
const icon = (text) => pg.locator(".pm-block", { hasText: text }).locator(".task-icon").first();
const menu = () => pg.evaluate(() => [...document.querySelectorAll(".menu button")].map((b) => b.textContent + (b.classList.contains("current") ? "*" : "")));
const pick = (k) => pg.locator(".menu button").nth(k).click();

await icon("second").click();
check(same(await menu(), ["無", "TODO*", "DOING", "DONE"]), "clicking the icon offers the four states, the current one marked", await menu());
check(same(await task("second"), { task: "todo", log: 0 }), "and changes nothing yet", await task("second"));
if (process.env.SHOT) await pg.screenshot({ path: process.env.SHOT });

await pg.keyboard.press("Escape");
check(!(await menu()).length && (await task("second")).task === "todo", "Escape closes it with nothing changed", await menu());

await icon("second").click();
await icon("second").click();
check(!(await menu()).length, "a second click on the icon closes it", await menu());

await icon("second").click();
await pg.locator(".day-head").click();
check(!(await menu()).length, "a click elsewhere closes it", await menu());

await icon("second").click();
await pick(1);
check(same(await task("second"), { task: "todo", log: 0 }), "picking the state it has logs nothing", await task("second"));

await icon("second").click();
await pick(3);
check(same(await task("second"), { task: "done", log: 1 }), "TODO goes straight to DONE, logged once", await task("second"));
check((await task("first")).task === "todo", "the task beside it is left alone", await task("first"));

await icon("first").click();
await pick(0);
check((await task("first")).task === null, "None takes the state off", await task("first"));

await pg.locator(".doing-here .task-icon").click();
await pick(1);
await pg.waitForTimeout(150);
check((await task("elsewhere")).task === "todo" && !(await pg.locator(".doing-here").count()), "from a card on today's DOING list, back to TODO: it leaves the list", await task("elsewhere"));

console.log(`\n${fails.length} failures`);
for (const e of new Set(pageErrors)) console.log(`page error: ${e}`);
await ctx.close();
await browser.close();
await server.close();
if (fails.length || pageErrors.length) process.exitCode = 1;
else console.log("all passed");
