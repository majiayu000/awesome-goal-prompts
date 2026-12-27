const langStorageKey = "agp-lang";
const supportedLangs = ["en", "zh"];

const docs = [
  {
    id: "how-to-write",
    glyph: "01",
    path: "how-to-write-goals.md",
    path_zh: "how-to-write-goals.zh.md",
    title: "How To Write A Good /goal",
    title_zh: "怎么写好 /goal",
    summary: "A practical guide to turning a request into a verifiable task contract.",
    summary_zh: "把模糊需求写成可执行、可验收任务的实用指南。",
    kicker: "Guide · /goal writing",
    kicker_zh: "指南 · /goal 写作",
  },
];

const state = {
  lang: detectInitialLang(),
  current: "",
  selectionGeneration: 0,
  cache: new Map(),
};

const els = {
  count: document.querySelector("#docs-count"),
  list: document.querySelector("#doc-list"),
  kicker: document.querySelector("#doc-kicker"),
  title: document.querySelector("#doc-title"),
  summary: document.querySelector("#doc-summary"),
  content: document.querySelector("#doc-content"),
  langButtons: Array.from(document.querySelectorAll("[data-lang-option]")),
};

function normalize(value) {
  return String(value || "").toLowerCase();
}

function storedLang() {
  try {
    return window.localStorage.getItem(langStorageKey);
  } catch (error) {
    console.warn("Unable to read language preference", error);
    return "";
  }
}

function storeLang(lang) {
  try {
    window.localStorage.setItem(langStorageKey, lang);
  } catch (error) {
    console.warn("Unable to store language preference", error);
  }
}

function detectInitialLang() {
  const requested = new URLSearchParams(window.location.search).get("lang");
  if (supportedLangs.includes(requested)) {
    return requested;
  }
  const saved = storedLang();
  if (supportedLangs.includes(saved)) {
    return saved;
  }
  return normalize(navigator.language).startsWith("zh") ? "zh" : "en";
}

function docTitle(doc) {
  return state.lang === "zh" ? doc.title_zh || doc.title : doc.title;
}

function docSummary(doc) {
  return state.lang === "zh" ? doc.summary_zh || doc.summary : doc.summary;
}

function docKicker(doc) {
  return state.lang === "zh" ? doc.kicker_zh || doc.kicker : doc.kicker;
}

function docPath(doc) {
  return state.lang === "zh" ? doc.path_zh || doc.path : doc.path;
}

function setText(el, value) {
  if (el) {
    el.textContent = value;
  }
}

function clearAndAppend(el, children) {
  el.replaceChildren(...children);
}

function applyStaticCopy() {
  document.documentElement.lang = state.lang === "zh" ? "zh-CN" : "en";
  document.body.dataset.lang = state.lang;
  document.title = t("docsPageTitle");

  const description = document.querySelector('meta[name="description"]');
  if (description) {
    description.content = t("docsMetaDescription");
  }

  for (const el of document.querySelectorAll("[data-i18n]")) {
    setText(el, t(el.dataset.i18n));
  }
  for (const el of document.querySelectorAll("[data-i18n-aria]")) {
    el.setAttribute("aria-label", t(el.dataset.i18nAria));
  }
  for (const button of els.langButtons) {
    const active = button.dataset.langOption === state.lang;
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", active ? "true" : "false");
  }
  setText(els.count, String(docs.length));
}

function setLanguage(lang) {
  if (!supportedLangs.includes(lang) || lang === state.lang) {
    return;
  }
  state.lang = lang;
  storeLang(lang);
  applyStaticCopy();
  renderDocList();
  selectDoc(state.current, false);
}

function slugify(value) {
  return normalize(value)
    .replace(/`/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "") || "section";
}

function activeDoc() {
  return docs.find((doc) => doc.id === state.current) || docs[0];
}

function getRequestedDoc() {
  const hash = decodedHash();
  return docs.find((doc) => doc.id === hash) || docs[0];
}

function renderDocList() {
  const buttons = docs.map((doc) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = doc.id === state.current ? "doc-link active" : "doc-link";
    button.dataset.doc = doc.id;

    const glyph = document.createElement("span");
    glyph.className = "doc-link__glyph";
    glyph.textContent = doc.glyph;

    const content = document.createElement("span");
    const title = document.createElement("strong");
    title.textContent = docTitle(doc);
    const summary = document.createElement("small");
    summary.textContent = docSummary(doc);
    content.appendChild(title);
    content.appendChild(summary);

    button.appendChild(glyph);
    button.appendChild(content);
    button.addEventListener("click", () => selectDoc(doc.id, true));
    return button;
  });
  clearAndAppend(els.list, buttons);
}

function updateDocumentMeta(doc) {
  setText(els.kicker, docKicker(doc));
  setText(els.title, docTitle(doc));
  setText(els.summary, docSummary(doc));
}

async function selectDoc(id, updateHash) {
  // A new selection supersedes even a pending load of the same document and language.
  const generation = ++state.selectionGeneration;
  const doc = docs.find((item) => item.id === id) || docs[0];
  state.current = doc.id;
  renderDocList();
  updateDocumentMeta(doc);
  if (updateHash) {
    const target = `#${doc.id}`;
    if (window.location.hash === target) {
      history.replaceState(null, "", target);
    } else {
      history.pushState(null, "", target);
    }
  }

  els.content.setAttribute("aria-busy", "true");
  els.content.classList.add("is-loading");
  const loading = document.createElement("p");
  loading.className = "doc-loading";
  loading.textContent = t("docsLoading");
  clearAndAppend(els.content, [loading]);

  try {
    const markdown = await loadMarkdown(doc);
    if (generation === state.selectionGeneration) {
      clearAndAppend(els.content, [renderMarkdown(markdown)]);
    }
  } catch (error) {
    if (generation !== state.selectionGeneration) return;
    const message = document.createElement("p");
    message.className = "doc-error";
    message.textContent = `${t("docsFailed")} ${error.message}`;
    clearAndAppend(els.content, [message]);
  } finally {
    if (generation === state.selectionGeneration) {
      els.content.classList.remove("is-loading");
      els.content.setAttribute("aria-busy", "false");
    }
  }
}

async function loadMarkdown(doc) {
  const path = docPath(doc);
  const cached = state.cache.get(path);
  if (cached?.markdown !== undefined) {
    return cached.markdown;
  }
  // A later request for this path replaces the entry before either response arrives.
  const entry = {};
  state.cache.set(path, entry);
  const response = await fetch(path);
  if (!response.ok) {
    throw new Error(`${response.status} ${response.statusText}`);
  }
  entry.markdown = await response.text();
  return entry.markdown;
}

function renderMarkdown(markdown) {
  const fragment = document.createDocumentFragment();
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  let index = 0;
  if (/^#\s+/.test(lines[0] || "")) {
    index = 1;
  }

  while (index < lines.length) {
    const line = lines[index];
    if (!line.trim()) {
      index += 1;
      continue;
    }

    if (/^```/.test(line)) {
      const result = parseCodeBlock(lines, index);
      fragment.appendChild(result.node);
      index = result.next;
      continue;
    }

    if (/^\s*\|/.test(line) && isTableSeparator(lines[index + 1] || "")) {
      const result = parseTable(lines, index);
      fragment.appendChild(result.node);
      index = result.next;
      continue;
    }

    const heading = line.match(/^(#{1,6})\s+(.+)$/);
    if (heading) {
      const level = heading[1].length;
      const el = document.createElement(`h${level}`);
      el.id = slugify(heading[2]);
      appendInline(el, heading[2]);
      fragment.appendChild(el);
      index += 1;
      continue;
    }

    if (/^\s*[-*]\s+/.test(line)) {
      const result = parseList(lines, index, "ul", /^\s*[-*]\s+(.+)$/);
      fragment.appendChild(result.node);
      index = result.next;
      continue;
    }

    if (/^\s*\d+\.\s+/.test(line)) {
      const result = parseList(lines, index, "ol", /^\s*\d+\.\s+(.+)$/);
      fragment.appendChild(result.node);
      index = result.next;
      continue;
    }

    if (/^\s*>\s?/.test(line)) {
      const quote = document.createElement("blockquote");
      appendInline(quote, line.replace(/^\s*>\s?/, ""));
      fragment.appendChild(quote);
      index += 1;
      continue;
    }

    const result = parseParagraph(lines, index);
    fragment.appendChild(result.node);
    index = result.next;
  }

  return fragment;
}

function parseCodeBlock(lines, start) {
  const language = lines[start].replace(/^```/, "").trim();
  const codeLines = [];
  let index = start + 1;
  while (index < lines.length && !/^```/.test(lines[index])) {
    codeLines.push(lines[index]);
    index += 1;
  }

  const pre = document.createElement("pre");
  const code = document.createElement("code");
  if (language) {
    code.dataset.language = language;
  }
  code.textContent = codeLines.join("\n");
  pre.appendChild(code);
  return { node: pre, next: Math.min(index + 1, lines.length) };
}

function isTableSeparator(line) {
  return /^\s*\|?[\s:|-]+\|[\s:|-]+\|?\s*$/.test(line) && line.includes("-");
}

function splitTableRow(line) {
  return line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((cell) => cell.trim());
}

function parseTable(lines, start) {
  const table = document.createElement("table");
  const thead = document.createElement("thead");
  const tbody = document.createElement("tbody");
  const headers = splitTableRow(lines[start]);
  const headerRow = document.createElement("tr");
  for (const header of headers) {
    const th = document.createElement("th");
    appendInline(th, header);
    headerRow.appendChild(th);
  }
  thead.appendChild(headerRow);

  let index = start + 2;
  while (index < lines.length && /^\s*\|/.test(lines[index])) {
    const row = document.createElement("tr");
    for (const cell of splitTableRow(lines[index])) {
      const td = document.createElement("td");
      appendInline(td, cell);
      row.appendChild(td);
    }
    tbody.appendChild(row);
    index += 1;
  }

  table.appendChild(thead);
  table.appendChild(tbody);
  return { node: table, next: index };
}

function parseList(lines, start, type, pattern) {
  const list = document.createElement(type);
  let index = start;
  while (index < lines.length) {
    const match = lines[index].match(pattern);
    if (!match) {
      break;
    }
    const li = document.createElement("li");
    appendInline(li, match[1]);
    list.appendChild(li);
    index += 1;
  }
  return { node: list, next: index };
}

function parseParagraph(lines, start) {
  const parts = [];
  let index = start;
  while (index < lines.length && lines[index].trim()) {
    const line = lines[index];
    if (
      /^```/.test(line)
      || /^(#{1,4})\s+/.test(line)
      || /^\s*[-*]\s+/.test(line)
      || /^\s*\d+\.\s+/.test(line)
      || (/^\s*\|/.test(line) && isTableSeparator(lines[index + 1] || ""))
    ) {
      break;
    }
    parts.push(line.trim());
    index += 1;
  }

  const paragraph = document.createElement("p");
  appendInline(paragraph, parts.join(" "));
  return { node: paragraph, next: index };
}

function appendInline(parent, text) {
  const codePattern = /`([^`]+)`/g;
  let last = 0;
  let match = codePattern.exec(text);
  while (match) {
    appendRichText(parent, text.slice(last, match.index));
    const code = document.createElement("code");
    code.textContent = match[1];
    parent.appendChild(code);
    last = match.index + match[0].length;
    match = codePattern.exec(text);
  }
  appendRichText(parent, text.slice(last));
}

function appendRichText(parent, text) {
  const pattern = /(\*\*([^*]+)\*\*)|\[([^\]]+)\]\(([^)]+)\)/g;
  let last = 0;
  let match = pattern.exec(text);
  while (match) {
    appendPlainText(parent, text.slice(last, match.index));
    if (match[2]) {
      const strong = document.createElement("strong");
      strong.textContent = match[2];
      parent.appendChild(strong);
    } else if (isSafeLinkUrl(match[4])) {
      const link = document.createElement("a");
      link.href = match[4];
      link.textContent = match[3];
      if (/^https?:\/\//.test(match[4])) {
        link.target = "_blank";
        link.rel = "noreferrer";
      }
      parent.appendChild(link);
    } else {
      appendPlainText(parent, match[3]);
    }
    last = match.index + match[0].length;
    match = pattern.exec(text);
  }
  appendPlainText(parent, text.slice(last));
}

function isSafeLinkUrl(value) {
  if (typeof value !== "string" || value.length === 0) {
    return false;
  }
  try {
    const url = new URL(value, window.location.href);
    return url.protocol === "https:" || url.protocol === "http:" || url.protocol === "mailto:";
  } catch (_) {
    return false;
  }
}

function appendPlainText(parent, text) {
  const urlPattern = /(https?:\/\/[^\s)]+)/g;
  let last = 0;
  let match = urlPattern.exec(text);
  while (match) {
    parent.appendChild(document.createTextNode(text.slice(last, match.index)));
    const link = document.createElement("a");
    link.href = match[1];
    link.textContent = match[1];
    link.target = "_blank";
    link.rel = "noreferrer";
    parent.appendChild(link);
    last = match.index + match[0].length;
    match = urlPattern.exec(text);
  }
  parent.appendChild(document.createTextNode(text.slice(last)));
}

function bindEvents() {
  for (const button of els.langButtons) {
    button.addEventListener("click", () => setLanguage(button.dataset.langOption));
  }
  window.addEventListener("hashchange", () => selectDoc(getRequestedDoc().id, false));
}

bindEvents();
applyStaticCopy();
state.current = getRequestedDoc().id;
renderDocList();
selectDoc(state.current, false);
