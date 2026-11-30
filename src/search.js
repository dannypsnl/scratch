import { serializeMath } from "./latex.js";
import { compileFilter, filterKey } from "./filter.js";
import { isWord, fuzzyHits, fuzzyRanges } from "./fuzzy.js";

function entry(block, page, pageTitle) {
  const line = block.firstChild;
  let text = "", plain = "";
  const tex = [], links = [];
  if (line.type.name === "codeblock") text = line.textContent.replace(/\s*\n\s*/g, " ");
  else line.forEach((n) => {
    switch (n.type.name) {
      case "text": text += n.text; break;
      case "link":
        links.push(n.attrs.page);
        text += pageTitle(n.attrs.page);
        break;
      case "math": {
        const src = serializeMath(n.content);
        tex.push([text.length, text.length + src.length]);
        text += src;
        plain += " " + n.textContent;
        break;
      }
      case "image": text += n.attrs.alt; break;
    }
  });
  const { id, task, deadline, tags } = block.attrs;
  for (const p of tags) {
    links.push(p);
    text += (text ? " #" : "#") + pageTitle(p);
  }
  const hay = text + plain;
  const item = { text: hay.toLowerCase(), links: links.map(pageTitle), task, deadline, date: isDate(page) ? page : null };
  return { id, text, tex, hay, item };
}

function indexDoc(doc, page, pageTitle) {
  const out = [];
  const walk = (b) => {
    out.push(entry(b, page, pageTitle));
    b.forEach((c, _, i) => { if (i > 0) walk(c); });
  };
  doc.forEach(walk);
  return out;
}

const isDate = (id) => /^\d{4}-\d\d-\d\d$/.test(id);

function parse(q) {
  const toks = q.trim().split(/\s+/).filter(Boolean);
  const words = toks.filter(isWord);
  const rest = toks.filter((w) => !isWord(w));
  const literal = rest.filter((w) => !w.startsWith("-")).flatMap((w) => {
    const f = filterKey(w);
    if (!f) return [w.toLowerCase()];
    return f.key === "tag" || f.key === "link" ? [f.value.toLowerCase()] : [];
  });
  return { words, literal, match: compileFilter(rest.join(" ")) };
}

function merge(ranges) {
  ranges.sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const r of ranges) {
    const last = merged[merged.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else merged.push([...r]);
  }
  return merged;
}

function hitRanges(text, literal, fuzzyFound) {
  const low = text.toLowerCase(), out = [];
  for (const w of literal) for (let i = low.indexOf(w); i >= 0; i = low.indexOf(w, i + w.length)) out.push([i, i + w.length]);
  for (const [a, b] of fuzzyFound) if (a < text.length) out.push([a, Math.min(b, text.length)]);
  return merge(out);
}

export function createSearch({ pages, title }) {
  const cache = new Map();
  let titles = "";

  function refresh() {
    const list = [...pages()];
    const sig = list.map(([id]) => id + "\u0000" + title(id)).join("\u0001");
    if (sig !== titles) { cache.clear(); titles = sig; }
    const seen = new Set();
    for (const [id, doc] of list) {
      seen.add(id);
      if (cache.get(id)?.doc !== doc) cache.set(id, { doc, blocks: indexDoc(doc, id, title) });
    }
    for (const id of cache.keys()) if (!seen.has(id)) cache.delete(id);
  }

  function query(q, { limit = 200 } = {}) {
    const terms = q.trim().split(/\s+/).filter(Boolean);
    if (!terms.some((w) => !w.startsWith("-"))) return { groups: [], total: 0, more: 0 };
    refresh();
    const { words, literal, match } = parse(q);

    const pagesList = [...cache.keys()];
    const names = pagesList.map(title);
    const titleHay = pagesList.map((p, k) => isDate(p) ? `${names[k]} ${p}` : names[k]);
    const titleFound = new Set(fuzzyHits(titleHay, words)
      .filter((i) => match({ text: titleHay[i].toLowerCase(), links: [] })));

    const blocks = [], owner = [];
    pagesList.forEach((p, k) => { for (const b of cache.get(p).blocks) if (b.item.text) { blocks.push(b); owner.push(k); } });
    const hay = blocks.map((b) => b.hay);
    const found = fuzzyHits(hay, words).filter((i) => match(blocks[i].item));

    const groups = pagesList.map((page, k) => ({ page, title: names[k], k, titleHit: titleFound.has(k), hits: [] }));
    for (const i of found) groups[owner[i]].hits.push(i);
    const hitGroups = groups.filter((g) => g.titleHit || g.hits.length);
    hitGroups.sort((a, b) => b.titleHit - a.titleHit || b.hits.length - a.hits.length ||
      (isDate(a.page) && isDate(b.page) ? b.page.localeCompare(a.page) : isDate(a.page) - isDate(b.page) || a.title.localeCompare(b.title)));

    let room = limit, total = 0;
    const shown = hitGroups.map((g) => {
      total += g.hits.length;
      const s = g.hits.slice(0, Math.max(room, 0));
      room -= s.length;
      return s;
    });
    const blockRanges = fuzzyRanges(hay, shown.flat(), words);
    const titleRanges = fuzzyRanges(titleHay, [...titleFound], words);
    const out = hitGroups.map((g, n) => ({
      page: g.page, title: g.title, titleHit: g.titleHit,
      titleHits: hitRanges(g.title, literal, titleRanges.get(g.k) ?? []),
      blocks: shown[n].map((i) => {
        const b = blocks[i];
        return { id: b.id, text: b.text, tex: b.tex, hits: hitRanges(b.text, literal, blockRanges.get(i)) };
      }),
    })).filter((g) => g.titleHit || g.blocks.length);
    return { groups: out, total, more: Math.max(total - limit, 0) };
  }

  return { query };
}
