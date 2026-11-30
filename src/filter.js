import { today, addDays } from "./dates.js";

const KEYS = new Set(["status", "link", "tag", "has", "no", "is", "deadline", "date", "completed"]);

export function filterKey(tok) {
  const m = /^(\w+):(.+)$/.exec(tok);
  return m && KEYS.has(m[1]) ? { key: m[1], value: m[2] } : null;
}

function resolveDate(v) {
  if (v === "today") return today();
  const rel = /^([+-]\d+)d$/.exec(v);
  return rel ? addDays(today(), Number(rel[1])) : v;
}

function compare(field, v) {
  const [, op = "=", raw] = /^(<=|>=|<|>)?(.*)$/.exec(v);
  const d = resolveDate(raw);
  const ops = { "=": (x) => x === d, "<": (x) => x < d, ">": (x) => x > d, "<=": (x) => x <= d, ">=": (x) => x >= d };
  return (t) => !!t[field] && ops[op](t[field]);
}

function term(tok) {
  const f = filterKey(tok);
  if (!f) {
    const w = tok.toLowerCase();
    return (t) => t.text.toLowerCase().includes(w);
  }
  const { key, value: v } = f;
  switch (key) {
    case "status": { const set = v.split(","); return (t) => set.includes(t.task); }
    case "link":
    case "tag": { const k = v.toLowerCase(); return (t) => t.links.some((l) => l.toLowerCase() === k); }
    case "has": return (t) => !!t[v];
    case "no": return (t) => !t[v];
    case "is": return v === "overdue" ? (t) => !!t.deadline && t.deadline < today() && t.task !== "done" : () => true;
    case "deadline":
    case "date":
    case "completed": return compare(key, v);
  }
}

export function compileFilter(q) {
  const preds = q.trim().split(/\s+/).filter(Boolean).map((tok) => {
    if (tok.startsWith("-") && tok.length > 1) { const p = term(tok.slice(1)); return (t) => !p(t); }
    return term(tok);
  });
  return (t) => preds.every((p) => p(t));
}
