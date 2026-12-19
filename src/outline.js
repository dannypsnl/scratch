import { Plugin, TextSelection } from "prosemirror-state";
import { Decoration, DecorationSet } from "prosemirror-view";
import { Fragment } from "prosemirror-model";
import { schema, lookup } from "./schema.js";
import { hooks } from "./editor.js";
import { newId } from "./outline-io.js";
import { blockAfterCode } from "./code.js";
import { openDeadlinePicker } from "./deadline.js";
import { openMenu } from "./popover.js";
import { today, md } from "./dates.js";
import { fieldsForBlock, fieldsVersion } from "./store.js";
import { openValueEditor, displayValue } from "./fields.js";
import { t } from "./i18n.js";
import { BlockSelection } from "./blockselect.js";

const T = schema.nodes;
export const STATES = [null, "todo", "doing", "done"];
export const nextState = (s) => STATES[(STATES.indexOf(s) + 1) % STATES.length];

function blockDepth($p) {
  for (let d = $p.depth; d > 0; d--) if ($p.node(d).type === T.block) return d;
  return -1;
}

export const splitBlock = (state, dispatch) => split(state, dispatch, false);

export const splitRootAsChild = (state, dispatch) => {
  const { $from } = state.selection;
  const root = state.doc.firstChild;
  const unfolding = dispatch && root.attrs.folded
    ? (tr) => dispatch(tr.setNodeMarkup(0, null, { ...root.attrs, folded: false }))
    : dispatch;
  if ($from.parent.type === T.codeblock && $from.depth === 2) return split(state, unfolding, true);
  if ($from.parent.type !== T.line || $from.depth !== 2) return false;
  if ($from.parentOffset === 0 && $from.parent.content.size > 0) return true;
  return split(state, unfolding, true);
};

function split(state, dispatch, asChild) {
  const { $from, $to } = state.selection;
  if ($from.parent.type === T.codeblock) return codeEnter(state, dispatch, asChild);
  if ($from.parent.type !== T.line || !$from.sameParent($to)) return false;
  const fence = /^```(\S*)$/.exec($from.parent.textContent);
  if (fence && $from.parent.childCount === 1 && $from.parent.firstChild.isText) {
    if (dispatch) {
      const tr = state.tr.replaceWith($from.before(), $from.after(), T.codeblock.create({ lang: fence[1] }));
      dispatch(tr.setSelection(TextSelection.create(tr.doc, $from.before() + 1)).scrollIntoView());
    }
    return true;
  }
  const d = $from.depth - 1;
  const block = $from.node(d);
  if (!asChild && $from.parent.content.size === 0 && block.childCount === 1 && d > 1) return outdent(state, dispatch);
  if (!dispatch) return true;
  const tr = state.tr.deleteSelection();
  const $p = tr.selection.$from;
  if (!asChild && $p.parentOffset === 0 && $p.parent.content.size > 0) {
    tr.insert($p.before(d), T.block.create({ id: newId() }, T.line.create()));
    dispatch(tr.scrollIntoView());
    return true;
  }
  const rest = $p.parent.content.cut($p.parentOffset);
  const cut = $p.end() - $p.pos;
  const intoChildren = asChild || ($p.node(d).childCount > 1 && !$p.node(d).attrs.folded);
  const at = (intoChildren ? $p.after() : $p.after(d)) - cut;
  tr.delete($p.pos, $p.end());
  tr.insert(at, T.block.create({ id: newId() }, T.line.create(null, rest)));
  dispatch(tr.setSelection(TextSelection.create(tr.doc, at + 2)).scrollIntoView());
  return true;
}

function codeEnter(state, dispatch, asChild) {
  const { $from, $to } = state.selection;
  const atEnd = $to.pos === $from.end() && $from.parent.textContent.endsWith("\n") && $from.sameParent($to) && $from.pos === $to.pos;
  if (!atEnd) {
    if (dispatch) dispatch(state.tr.insertText("\n").scrollIntoView());
    return true;
  }
  if (!dispatch) return true;
  const tr = state.tr.delete($from.pos - 1, $from.pos);
  dispatch(blockAfterCode(tr, tr.doc.resolve($from.pos - 1), asChild));
  return true;
}

export const singleRoot = new Plugin({
  filterTransaction: (tr) => !tr.docChanged || tr.doc.childCount === 1,
});

export const indent = (state, dispatch) => {
  const { $from, from } = state.selection;
  const d = blockDepth($from);
  if (d < 0) return false;
  const i = $from.index(d - 1);
  if (i === 0 || $from.node(d - 1).child(i - 1).type !== T.block) return true;
  if (dispatch) {
    const start = $from.before(d), end = $from.after(d);
    const tr = state.tr.delete(start, end).insert(start - 1, $from.node(d));
    dispatch(tr.setSelection(TextSelection.create(tr.doc, from - 1)).scrollIntoView());
  }
  return true;
};

export const outdent = (state, dispatch) => {
  const { $from, from } = state.selection;
  const d = blockDepth($from);
  if (d < 2) return d > 0;
  if (dispatch) {
    const start = $from.before(d), end = $from.after(d);
    const at = $from.after(d - 1) - (end - start);
    const tr = state.tr.delete(start, end).insert(at, $from.node(d));
    dispatch(tr.setSelection(TextSelection.create(tr.doc, at + (from - start))).scrollIntoView());
  }
  return true;
};

export const newTopBlock = (state, dispatch) => {
  const { $from } = state.selection;
  if (blockDepth($from) < 1) return false;
  if (dispatch) {
    const at = $from.after(1);
    const tr = state.tr.insert(at, T.block.create({ id: newId() }, T.line.create()));
    dispatch(tr.setSelection(TextSelection.create(tr.doc, at + 2)).scrollIntoView());
  }
  return true;
};

export function addTags(tr, pos, pages) {
  const $p = tr.doc.resolve(pos);
  const d = blockDepth($p);
  if (d < 0) return tr;
  const block = $p.node(d), tags = [...block.attrs.tags];
  for (const p of pages) if (!tags.includes(p)) tags.push(p);
  return tags.length === block.attrs.tags.length ? tr : tr.setNodeMarkup($p.before(d), null, { ...block.attrs, tags });
}

export const joinBackward = (state, dispatch) => {
  const sel = state.selection;
  if (sel.empty && sel.$from.parent.type === T.codeblock && sel.$from.parentOffset === 0) {
    if (dispatch && !sel.$from.parent.content.size) {
      const $p = sel.$from;
      const tr = state.tr.replaceWith($p.before(), $p.after(), T.line.create());
      dispatch(tr.setSelection(TextSelection.create(tr.doc, $p.before() + 1)));
    }
    return true;
  }
  if (!sel.empty || sel.$from.parent.type !== T.line || sel.$from.parentOffset !== 0) return false;
  const $p = sel.$from;
  const d = $p.depth - 1;
  const start = $p.before(d), end = $p.after(d);
  const prev = TextSelection.findFrom(state.doc.resolve(start), -1, true);
  if (!prev) return true;
  const $q = prev.$from, above = $q.node($q.depth - 1);
  if ($q.parent.type === T.line && !$q.parent.content.size && above.type === T.block && above.childCount === 1 && !above.attrs.task && !above.attrs.deadline) {
    if (dispatch) dispatch(state.tr.delete($q.before($q.depth - 1), $q.after($q.depth - 1)).scrollIntoView());
    return true;
  }
  if (dispatch) {
    const block = $p.node(d);
    const children = block.content.cut(block.firstChild.nodeSize);
    const tr = state.tr.replaceWith(start, end, children).insert(prev.from, $p.parent.content);
    addTags(tr, prev.from, block.attrs.tags);
    dispatch(tr.setSelection(TextSelection.create(tr.doc, prev.from)).scrollIntoView());
  }
  return true;
};

function caretBlock($p) {
  for (let d = $p.depth; d > 0; d--) if ($p.node(d).type === T.block) return { pos: $p.before(d), node: $p.node(d) };
  return null;
}
export const setFold = (folded) => (state, dispatch) => {
  const b = caretBlock(state.selection.$from);
  if (!b || b.node.childCount < 2 || b.node.attrs.folded === folded) return !!b;
  if (dispatch) dispatch(state.tr.setNodeMarkup(b.pos, null, { ...b.node.attrs, folded }));
  return true;
};
export function toggleFoldAt(view, pos) {
  const node = view.state.doc.nodeAt(pos);
  if (!node || node.type !== T.block || node.childCount < 2) return;
  let tr = view.state.tr.setNodeMarkup(pos, null, { ...node.attrs, folded: !node.attrs.folded });
  const { from } = tr.selection;
  const childrenStart = pos + 1 + node.firstChild.nodeSize, end = pos + node.nodeSize;
  if (!node.attrs.folded && from > childrenStart && from < end) {
    tr = tr.setSelection(TextSelection.create(tr.doc, childrenStart - 1));
  }
  view.dispatch(tr);
}

export const selectAll = (state, dispatch) => {
  const { $from, from, to } = state.selection;
  let d = $from.depth;
  while (d > 0 && $from.node(d).type !== T.line && $from.node(d).type !== T.codeblock) d--;
  if (d > 0) {
    const start = $from.start(d), end = $from.end(d);
    if (from !== start || to !== end) {
      if (dispatch) dispatch(state.tr.setSelection(TextSelection.create(state.doc, start, end)));
      return true;
    }
  }
  if (dispatch) dispatch(state.tr.setSelection(TextSelection.between(state.doc.resolve(0), state.doc.resolve(state.doc.content.size))));
  return true;
};

export function selectedBlocks(state) {
  if (state.selection instanceof BlockSelection) return state.selection.rows.map((p) => [p, state.doc.nodeAt(p)]);
  const { from, to } = state.selection;
  const out = [];
  state.doc.nodesBetween(from, to, (node, pos) => {
    if (node.type !== T.block) return true;
    const lineEnd = pos + 1 + node.firstChild.nodeSize;
    if (lineEnd > from && pos + 1 <= to) out.push([pos, node]);
    return true;
  });
  return out;
}

export function withTask(attrs, task) {
  return { ...attrs, task, log: [...attrs.log, { state: task ?? "none", at: new Date().toISOString() }] };
}

function setTask(state, dispatch, targets, task) {
  if (dispatch) {
    const tr = state.tr;
    for (const [pos, node] of targets) tr.setNodeMarkup(pos, null, withTask(node.attrs, task));
    dispatch(tr);
  }
  return true;
}

export const cycleTask = (state, dispatch) => {
  const targets = selectedBlocks(state);
  if (!targets.length) return false;
  return setTask(state, dispatch, targets, nextState(targets[0][1].attrs.task));
};

export function setDeadline(view, positions, deadline) {
  const tr = view.state.tr;
  for (const pos of positions) {
    const node = tr.doc.nodeAt(pos);
    tr.setNodeMarkup(pos, null, { ...node.attrs, deadline });
  }
  view.dispatch(tr);
}

export const blockIds = new Plugin({
  appendTransaction(trs, _old, state) {
    if (!trs.some((tr) => tr.docChanged)) return null;
    const seen = new Set();
    let tr = null;
    state.doc.descendants((node, pos) => {
      if (node.type !== T.block) return false;
      if (!node.attrs.id || seen.has(node.attrs.id)) {
        tr ??= state.tr;
        tr.setNodeMarkup(pos, null, { ...node.attrs, id: newId() });
      } else seen.add(node.attrs.id);
      return true;
    });
    return tr;
  },
});

const LABEL = { todo: "TODO", doing: "DOING", done: "DONE" };
const RING = '<circle cx="8" cy="8" r="6.4" fill="none" stroke="currentColor" stroke-width="1.6"/>';
const ICON = {
  todo: RING,
  doing: RING + '<path d="M8 4.3a3.7 3.7 0 0 1 0 7.4z" fill="currentColor"/>',
  done: '<circle cx="8" cy="8" r="7.2" fill="currentColor"/><path d="M5 8.2l2.1 2.1L11 6.3" fill="none" stroke="#fff" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>',
};
const iconSVG = (task) => `<svg viewBox="0 0 16 16" aria-hidden="true">${ICON[task]}</svg>`;
export const taskIconHTML = (task) => `<span class="task-icon task-${task}">${iconSVG(task)}</span>`;

function openTaskMenu(view, anchor, id, current) {
  openMenu(anchor, STATES.map((task) => ({
    label: task ? LABEL[task] : t("task.none"),
    icon: task ? taskIconHTML(task) : "",
    cls: task === current ? "current" : "",
    onPick: () => {
      if (task === current) return;
      view.state.doc.descendants((node, pos) => {
        if (node.attrs.id === id) setTask(view.state, view.dispatch, [[pos, node]], task);
        return node.type === T.block;
      });
    },
  })));
}

// Widgets sit outside the line: WebKit has no place for the caret next to a
// non-editable element inside it, and typing there just beeps.
export const outlineDecorations = new Plugin({
  state: {
    init: (_, state) => ({ set: outlineDecos(state.doc), fields: fieldsVersion() }),
    apply(tr, old) {
      const fields = fieldsVersion();
      if (!tr.docChanged && fields === old.fields) return old;
      return { set: outlineDecos(tr.doc), fields };
    },
  },
  props: {
    decorations(state) {
      const { set, fields } = this.getState(state);
      return fields === fieldsVersion() ? set : outlineDecos(state.doc);
    },
  },
});

function outlineDecos(doc) {
  const decos = [];
  doc.descendants((node, pos) => {
    if (node.type !== T.block) return false;
    const { task, deadline } = node.attrs;
    const beforeLine = pos + 1, afterLine = pos + 1 + node.firstChild.nodeSize;
    const blockAt = (view, getPos) => view.state.doc.resolve(getPos()).before();
    if (task) {
      decos.push(Decoration.widget(beforeLine, (view, getPos) => {
        const el = document.createElement("span");
        el.className = `task-icon task-${task}`;
        el.innerHTML = iconSVG(task);
        el.title = t("task.toggle", LABEL[task]);
        el.addEventListener("mousedown", (e) => {
          e.preventDefault();
          openTaskMenu(view, el, node.attrs.id, task);
        });
        return el;
      }, { side: -1, key: `task-${task}-${node.attrs.id}`, ignoreSelection: true }));
    }
    if (deadline) {
      decos.push(Decoration.widget(afterLine, (view, getPos) => {
        const el = document.createElement("span");
        const overdue = deadline < today() && task !== "done";
        el.className = "deadline" + (overdue ? " overdue" : "");
        el.textContent = t("deadline.badge", md(deadline));
        el.addEventListener("mousedown", (e) => {
          e.preventDefault();
          openDeadlinePicker(view, [blockAt(view, getPos)]);
        });
        return el;
      }, { side: 1, key: `dl-${deadline}-${task}`, ignoreSelection: true }));
    }
    const { tags } = node.attrs;
    if (tags.length) {
      decos.push(Decoration.widget(afterLine, (view, getPos) => tagRow(tags, view, getPos), { side: 0, key: `tags-${tags.join("|")}`, ignoreSelection: true, stopEvent: () => true }));
    }
    const fields = fieldsForBlock(node);
    if (fields.length) {
      const key = `props-${fields.map((f) => f.id + f.name + f.type).join("|")}-${JSON.stringify(node.attrs.props)}`;
      decos.push(Decoration.widget(afterLine, (view, getPos) => propRow(fields, node.attrs.props, view, getPos), { side: 1.5, key, ignoreSelection: true, stopEvent: () => true }));
    }
    const video = youtubeId(node.firstChild.textContent);
    if (video) decos.push(Decoration.widget(afterLine, () => youtubePreview(video), { side: 2, key: `yt-${video}`, ignoreSelection: true, stopEvent: () => true }));
    return true;
  });
  return DecorationSet.create(doc, decos);
}

function propRow(fields, props, view, getPos) {
  const row = document.createElement("span");
  row.className = "prop-row";
  row.contentEditable = "false";
  for (const f of fields) {
    const chip = document.createElement("button");
    chip.type = "button";
    const shown = displayValue(f, props?.[f.id]);
    chip.className = "prop" + (shown === null ? " empty" : "");
    chip.innerHTML = `<span class="pname"></span><span class="pval"></span>`;
    chip.firstChild.textContent = f.name;
    chip.lastChild.textContent = shown ?? t("fields.empty");
    chip.addEventListener("mousedown", (e) => {
      e.preventDefault();
      openValueEditor(chip, f, props?.[f.id], (v) => {
        const blockPos = view.state.doc.resolve(getPos()).before();
        const node = view.state.doc.nodeAt(blockPos);
        const next = { ...node.attrs.props };
        if (v === null || v === "") delete next[f.id];
        else next[f.id] = v;
        view.dispatch(view.state.tr.setNodeMarkup(blockPos, null, { ...node.attrs, props: next }));
      });
    });
    row.append(chip);
  }
  return row;
}

function tagRow(pages, view, getPos) {
  const row = document.createElement("span");
  row.className = "tag-row";
  row.contentEditable = "false";
  pages.forEach((page, i) => {
    const chip = document.createElement("span");
    chip.className = "chip";
    const name = document.createElement("a");
    name.textContent = "#" + lookup.title(page);
    name.addEventListener("mousedown", (e) => { e.preventDefault(); hooks.openPage(page); });
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "chip-x";
    remove.textContent = "×";
    remove.addEventListener("mousedown", (e) => {
      e.preventDefault();
      const blockPos = view.state.doc.resolve(getPos()).before();
      const node = view.state.doc.nodeAt(blockPos);
      view.dispatch(view.state.tr.setNodeMarkup(blockPos, null, { ...node.attrs, tags: node.attrs.tags.filter((_, k) => k !== i) }));
    });
    chip.append(name, remove);
    row.append(chip);
  });
  return row;
}

export function youtubeId(text) {
  const m = /https?:\/\/(?:www\.|m\.)?(?:youtube\.com\/(?:watch\?(?:[^\s]*&)?v=|shorts\/|embed\/|live\/)|youtu\.be\/)([\w-]{11})/.exec(text);
  return m ? m[1] : null;
}

function youtubePreview(id) {
  const box = document.createElement("div");
  box.className = "yt-preview";
  box.contentEditable = "false";
  const frame = document.createElement("iframe");
  frame.src = `https://www.youtube-nocookie.com/embed/${id}`;
  frame.loading = "lazy";
  frame.allow = "autoplay; encrypted-media; picture-in-picture; fullscreen";
  frame.allowFullscreen = true;
  frame.title = "YouTube";
  box.append(frame);
  return box;
}
