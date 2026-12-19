import { allTasks, pageDates, getPage, onRemote } from "./store.js";
import { taskItem } from "./taskitem.js";
import { openCalendar, monthGrid } from "./calendar.js";
import { today, addDays, weekStart, longDate } from "./dates.js";
import { mountOutline } from "./page.js";
import { labelsFor, STATUS_NAME } from "./views.js";
import { t } from "./i18n.js";

const dow = (d) => new Date(d + "T00:00").getDay();

const hasContent = (doc) => {
  if (!doc) return false;
  let found = false;
  doc.descendants((n) => { if (found) return false; if ((n.isText && n.text.trim()) || (n.isInline && !n.isText)) found = true; return !found; });
  return found;
};

export function renderJournal(root, ctx) {
  const date = ctx.state.date ?? today();
  const now = today();
  const open = new Map();
  const rank = { todo: 0, overdue: 1 };
  const put = (day, m) => { if (!(rank[open.get(day)] >= rank[m])) open.set(day, m); };
  for (const t of allTasks()) {
    if (t.task === "done") continue;
    const late = !!t.deadline && t.deadline < now;
    if (t.date) put(t.date, late ? "overdue" : "todo");
    if (t.deadline && (!late || !t.date)) put(t.deadline, late ? "overdue" : "todo");
  }
  const written = new Set([...pageDates()].filter((day) => hasContent(getPage(day))));
  const mark = (day) => open.get(day) ?? (written.has(day) ? "written" : null);
  const start = weekStart(date);
  const days = Array.from({ length: 7 }, (_, i) => addDays(start, i));
  const [y, m, d] = date.split("-").map(Number);

  root.innerHTML = `
   <div class="journal-grid">
   <div class="journal-main">
    <div class="weekbar">
      <button class="wk-prev" title="${t("week.prev")}">‹</button>
      <div class="week">
        ${days.map((day) => `
          <button data-day="${day}" data-drop-day="${day}" class="${[day === date && "selected", day === now && "is-today", mark(day) && "has", mark(day) === "todo" && "todo", mark(day) === "overdue" && "overdue"].filter(Boolean).join(" ")}">
            <span class="dot"></span><span class="wd">${t("weekday.short")[dow(day)]}</span><span class="dn">${Number(day.slice(8))}</span>
          </button>`).join("")}
      </div>
      <button class="wk-next" title="${t("week.next")}">›</button>
      <div class="today-group">
        <button class="today-btn">${t("today")}</button><button class="cal-btn" title="${t("calendar")}">⌄</button>
      </div>
    </div>
    <div class="journal">
      <section class="page" data-date="${date}">
        <div class="day-head">
          <div class="day-name">${t("weekday.long")[dow(date)]}</div>
          <h1>${longDate(date)}</h1>
        </div>
        <div class="editor"></div>
        <div class="listed-here"></div>
        <section class="backlinks"></section>
      </section>
    </div>
   </div>
   <aside class="journal-side"></aside>
   </div>`;

  const go = (day) => ctx.openPage(day);
  root.querySelectorAll(".week [data-day]").forEach((b) => { b.onclick = () => go(b.dataset.day); });
  root.querySelector(".wk-prev").onclick = () => go(addDays(start, -1));
  root.querySelector(".wk-next").onclick = () => go(addDays(start, 7));
  root.querySelector(".today-btn").onclick = () => go(now);
  const calBtn = root.querySelector(".cal-btn");
  calBtn.onclick = () => openCalendar(calBtn, date, mark, go);
  monthGrid(root.querySelector(".journal-side"), { selected: date, mark, onPick: go });

  mountOutline(root, date, ctx);
  mountListed(root.querySelector(".listed-here"), date, ctx);
}

function upcomingFirst(tasks, now) {
  const when = (t) => t.deadline ?? t.date ?? "";
  const upcoming = tasks.filter((t) => when(t) >= now).sort((a, b) => when(a).localeCompare(when(b)));
  const past = tasks.filter((t) => when(t) < now).sort((a, b) => when(b).localeCompare(when(a)));
  return [...upcoming, ...past];
}

function listedOn(date) {
  const elsewhere = allTasks().filter((t) => t.page !== date && t.task !== "done");
  const due = elsewhere.filter((t) => t.deadline === date);
  const doing = date === today() ? upcomingFirst(elsewhere.filter((t) => t.task === "doing" && t.deadline !== date), date) : [];
  return { due, doing };
}

function listSection(cls, title, cards) {
  const sec = document.createElement("section");
  sec.className = cls;
  const h = document.createElement("h3");
  h.innerHTML = `${title}<span class="count">${cards.length}</span>`;
  sec.append(h, ...cards);
  return sec;
}

function mountListed(el, date, ctx) {
  let views = [], shown = null;
  const itemCtx = { ...ctx, track: (v) => views.push(v), rerender: () => ctx.render() };
  const destroy = () => { for (const v of views) v.destroy(); views = []; };
  const draw = () => {
    const { due, doing } = listedOn(date);
    const nodes = [...due, ...doing].map((t) => t.node);
    if (shown && nodes.length === shown.length && nodes.every((n, i) => n === shown[i])) return;
    shown = nodes;
    destroy();
    el.replaceChildren();
    if (due.length) el.append(listSection("due-here", t("due.title"), due.map((task) => taskItem(task, itemCtx))));
    if (doing.length) el.append(listSection("doing-here column", STATUS_NAME.doing, doing.map((task) => taskItem(task, itemCtx, labelsFor(task)))));
  };
  draw();
  const off = onRemote(() => { if (!el.contains(document.activeElement)) draw(); });
  ctx.track({ destroy: () => { off(); destroy(); } });
}
