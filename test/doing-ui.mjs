import { createServer } from "vite";
import { webkit } from "playwright-core";

const server = await createServer({ logLevel: "error", server: { port: 5189, hmr: false, watch: null } });
await server.listen();
const browser = await webkit.launch();
const ctx = await browser.newContext({ viewport: { width: 1000, height: 1100 } });
const pg = await ctx.newPage();
const pageErrors = [];
pg.on("pageerror", (e) => pageErrors.push(String(e)));
await pg.goto(server.resolvedUrls.local[0]);
await pg.waitForFunction(() => window.view);
const days = await pg.evaluate(async () => {
  const store = await import("/src/store.js");
  const IO = await import("/src/outline-io.js");
  const D = await import("/src/dates.js");
  const TODAY = D.today(), PAST = D.addDays(TODAY, -10), OLDER = D.addDays(TODAY, -20);
  store.savePage(TODAY, IO.parseOutline("- DOING own\n- plain"));
  store.savePage(PAST, IO.parseOutline(`- TODO waiting\n- DOING seen\n  - a note\n- DOING late DEADLINE: <${D.addDays(TODAY, -1)}>\n- DONE finished`));
  store.savePage(OLDER, IO.parseOutline(`- DOING due now DEADLINE: <${TODAY}>`));
  store.savePage(D.addDays(TODAY, -30), IO.parseOutline(`- DOING distant DEADLINE: <${D.addDays(TODAY, 9)}>\n- DOING soon DEADLINE: <${D.addDays(TODAY, 3)}>`));
  store.savePage(D.addDays(TODAY, 5), IO.parseOutline("- DOING planned"));
  store.savePage(store.createPage("notes"), IO.parseOutline("- DOING named"));
  store.flush();
  const textOf = (n) => n.firstChild.textContent.trim();
  const cards = (sel) => [...document.querySelectorAll(`${sel} .task-item`)].map((c) => c.querySelector(".pm-line").textContent.trim());
  window.__h = {
    doing: () => cards(".doing-here"),
    due: () => cards(".due-here"),
    count: () => document.querySelector(".doing-here .count")?.textContent ?? null,
    labels: () => [...document.querySelectorAll(".doing-here .tag.overdue")].length,
    below: () => document.querySelector(".doing-here").getBoundingClientRect().top >= document.querySelector(".page > .editor").getBoundingClientRect().bottom,
    task: (text) => { const t = store.allTasks().find((x) => textOf(x.node) === text); return t ? { page: t.page, task: t.task } : null; },
  };
  return { TODAY, PAST };
});

const H = (fn, ...args) => pg.evaluate(([fn, args]) => window.__h[fn](...args), [fn, args]);
const fails = [];
const check = (ok, what, detail) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) { fails.push({ what, detail }); console.log("     " + JSON.stringify(detail)); } };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const card = (text) => pg.locator(".doing-here .task-item", { hasText: text });

await pg.click(".today-btn");
await pg.waitForSelector(".doing-here .task-item");
{
  const doing = await H("doing");
  check(same(doing, ["soon", "planned", "distant", "late", "seen", "named"]), "today lists the DOING tasks of other pages: what is coming, the nearest first, then what is past, the latest first", doing);
  check((await H("count")) === "6" && (await H("labels")) === 1, "with their count, the late one marked", { count: await H("count"), labels: await H("labels") });
  check(same(await H("due"), ["due now"]), "a DOING task due today is listed once, under Due", await H("due"));
  check(await H("below"), "below the day's own outline");
}

{
  await card("seen").locator(".pm-line").first().click();
  await pg.keyboard.press("Meta+ArrowRight");
  await pg.keyboard.type(" more");
  const t = await H("task", "seen more");
  check(t?.page === days.PAST && t.task === "doing", "typing in a card edits the block on the day it was written", t);
}

{
  await pg.keyboard.press("Meta+Enter");
  await pg.waitForTimeout(150);
  const t = await H("task", "seen more"), doing = await H("doing");
  check(t?.page === days.PAST && t.task === "done", "marked done there, it stays on its day", t);
  check(same(doing, ["soon", "planned", "distant", "late", "named"]), "and leaves today's list", doing);
}

{
  const other = await browser.newContext();
  const far = await other.newPage();
  await far.goto(server.resolvedUrls.local[0]);
  await far.waitForFunction(() => window.view);
  const snapshot = await pg.evaluate(async () => {
    (await import("/src/store.js")).flush();
    return [...(await import("/src/loro.js")).doc.export({ mode: "snapshot" })];
  });
  const update = await far.evaluate(async (bytes) => {
    const store = await import("/src/store.js");
    store.importRemote(new Uint8Array(bytes));
    const find = (text) => store.allTasks().find((t) => t.node.firstChild.textContent.trim() === text);
    store.updateBlockAttrs(find("waiting").id, (a) => ({ ...a, task: "doing" }));
    store.updateBlockAttrs(find("named").id, (a) => ({ ...a, task: "todo" }));
    store.flush();
    return [...(await import("/src/loro.js")).doc.export({ mode: "snapshot" })];
  }, snapshot);
  await other.close();
  await pg.evaluate(async (bytes) => (await import("/src/store.js")).importRemote(new Uint8Array(bytes)), update);
  const doing = await H("doing");
  check(same(doing, ["soon", "planned", "distant", "late", "waiting"]), "a task started or put back on another device comes and goes in the open page", doing);
}

{
  await card("late").locator(".task-meta .chip").click();
  await pg.waitForFunction((day) => document.querySelector(".page").dataset.date === day, days.PAST);
  check(same(await H("doing"), []), "another day has no such list", await H("doing"));
}

{
  await pg.click('.tabs [data-tab="tasks"]');
  await pg.click(".view-tabs .vtab:nth-child(2) button");
  await pg.waitForSelector(".board .col-doing .task-item");
  const column = await pg.evaluate(() => [...document.querySelectorAll(".board .col-doing .pm-line:first-child, .board .col-doing .task-icon + .pm-line")].map((l) => l.textContent.trim()));
  const others = column.filter((text) => !["own", "due now"].includes(text));
  check(same(others, ["soon", "planned", "distant", "late", "waiting"]) && same(column.slice(0, 2).sort(), ["due now", "own"]), "the board's column has the same order, today's on top", column);
}

console.log(`\n${fails.length} failures`);
for (const e of new Set(pageErrors)) console.log(`page error: ${e}`);
await ctx.close();
await browser.close();
await server.close();
if (fails.length || pageErrors.length) process.exitCode = 1;
else console.log("all passed");
