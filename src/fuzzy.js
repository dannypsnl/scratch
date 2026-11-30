import uFuzzy from "@leeoniya/ufuzzy";

const fuzzy = new uFuzzy({
  intraMode: 1,
  unicode: true,
  interSplit: "[^\\p{L}\\d']+",
  intraSplit: "\\p{Ll}\\p{Lu}",
  intraBound: "\\p{L}\\d|\\d\\p{L}|\\p{Ll}\\p{Lu}",
  intraChars: "[\\p{L}\\d']",
  intraContr: "'\\p{L}{1,2}\\b",
});

export const isWord = (tok) => /^[\p{L}\d']+$/u.test(tok);

export function fuzzyHits(hay, words, idxs = hay.map((_, i) => i)) {
  for (const w of words) {
    if (!idxs.length) break;
    idxs = fuzzy.filter(hay, w, idxs) ?? [];
  }
  return idxs;
}

export function fuzzyRanges(hay, idxs, words) {
  const out = new Map(idxs.map((i) => [i, []]));
  if (!idxs.length) return out;
  for (const w of words) {
    const info = fuzzy.info(idxs, hay, w);
    info.idx.forEach((i, k) => {
      const r = info.ranges[k];
      for (let j = 0; j < r.length; j += 2) out.get(i).push([r[j], r[j + 1]]);
    });
  }
  return out;
}

export function matchWords(hay, query) {
  const toks = query.trim().split(/\s+/).filter(Boolean);
  const literal = toks.filter((w) => !isWord(w)).map((w) => w.toLowerCase());
  const idxs = literal.length ? hay.flatMap((h, i) => literal.every((w) => h.toLowerCase().includes(w)) ? [i] : []) : undefined;
  return fuzzyHits(hay, toks.filter(isWord), idxs);
}
