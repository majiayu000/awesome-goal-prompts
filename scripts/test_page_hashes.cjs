const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { test } = require("node:test");
const vm = require("node:vm");

const docsDir = path.join(__dirname, "../docs");
const entries = JSON.parse(readFileSync(path.join(docsDir, "examples.json"), "utf8"));
const recipes = JSON.parse(readFileSync(path.join(docsDir, "recipes.json"), "utf8"));
const markdown = readFileSync(path.join(docsDir, "how-to-write-goals.md"), "utf8");
const defaultEntry = entries.find((entry) => entry.origin === "source-backed");
const settle = () => new Promise((resolve) => setImmediate(resolve));

// Only the DOM operations used by the page scripts; rendering runs unmodified.
function element(tag = "div") {
  return {
    tagName: tag,
    textContent: "",
    value: "",
    dataset: {},
    children: [],
    attributes: {},
    classList: {
      classes: new Set(),
      add(name) { this.classes.add(name); },
      remove(name) { this.classes.delete(name); },
      toggle(name, force) { if (force) this.add(name); else this.remove(name); },
      contains(name) { return this.classes.has(name); },
    },
    appendChild(child) { this.children.push(child); },
    replaceChildren(...children) { this.children = children; },
    setAttribute(name, value) { this.attributes[name] = value; },
    removeAttribute(name) { delete this.attributes[name]; },
    listeners: new Map(),
    addEventListener(name, listener) { this.listeners.set(name, listener); },
    querySelectorAll() { return []; },
  };
}

function textOf(node) {
  return node.textContent + node.children.map(textOf).join("");
}

async function page(name, hash, fetchImpl, { initialLang, deferred = false } = {}) {
  const elements = new Map();
  const listeners = new Map();
  const requests = [];
  const pending = [];
  const langButtons = (initialLang ? ["en", "zh"] : []).map((lang) => {
    const button = element("button");
    button.dataset.langOption = lang;
    return button;
  });
  const document = {
    documentElement: element("html"),
    body: element("body"),
    querySelector(selector) {
      if (!elements.has(selector)) elements.set(selector, element());
      return elements.get(selector);
    },
    querySelectorAll(selector) { return selector === "[data-lang-option]" ? langButtons : []; },
    createElement: element,
    createDocumentFragment: () => element("fragment"),
    createTextNode(text) { return { textContent: text, children: [] }; },
  };
  const window = {
    location: { hash, search: initialLang ? "?lang=" + initialLang : "", href: `https://example.com/${name}${hash}` },
    localStorage: { getItem: () => null, setItem() {} },
    addEventListener(name, listener) { listeners.set(name, listener); },
  };
  const context = vm.createContext({
    document, window, navigator: { language: "en" }, URL, URLSearchParams, console,
    fetch: (url) => {
      requests.push(url);
      const response = fetchImpl ? fetchImpl(url) : Promise.resolve({
        ok: true,
        json: async () => url === "examples.json" ? entries : recipes,
        text: async () => markdown,
      });
      pending.push(response);
      return response;
    },
  });
  const html = readFileSync(path.join(docsDir, name), "utf8");
  for (const [, script] of html.matchAll(/<script src="([^"]+)" defer><\/script>/g)) {
    vm.runInContext(readFileSync(path.join(docsDir, script), "utf8"), context, { filename: script });
  }
  if (!deferred) {
    await Promise.allSettled(pending);
    await settle();
  }
  return { elements, listeners, window, context, requests, document, langButtons };
}

for (const hash of ["#%", "#%E0%A4%A", "#%FF", "#%C0%AF"]) {
  test(`catalog renders after malformed fragment ${hash}`, async () => {
    const { elements, requests } = await page("index.html", hash);
    assert.deepEqual(requests, ["examples.json", "recipes.json"]);
    assert.equal(elements.get("#detail-title").textContent, defaultEntry.title);
    assert.ok(elements.get("#results").children.length > 0);
    assert.equal(elements.get("#results").children[0].tagName, "a");
    assert.doesNotMatch(textOf(elements.get("#results")), /Failed to load/);
  });

  test(`docs renders after malformed startup fragment ${hash}`, async () => {
    const { elements, requests } = await page("docs.html", hash);
    assert.deepEqual(requests, ["how-to-write-goals.md"]);
    assert.match(textOf(elements.get("#doc-content")), /GOAL/);
    assert.equal(elements.get("#doc-content").attributes["aria-busy"], "false");
  });

  test(`docs renders after malformed hashchange ${hash}`, async () => {
    const { elements, listeners, window, context, requests } = await page("docs.html", "#how-to-write");
    vm.runInContext("state.cache.clear(); els.content.replaceChildren()", context);
    window.location.hash = hash;
    await listeners.get("hashchange")();
    await settle();
    assert.equal(requests.length, 2);
    assert.match(textOf(elements.get("#doc-content")), /GOAL/);
    assert.equal(elements.get("#doc-content").attributes["aria-busy"], "false");
  });
}

test("valid encoded catalog fragment still selects its entry and origin", async () => {
  const entry = entries.find((entry) => entry.origin === "seed");
  const hash = `#${entry.slug.replace(/-/g, "%2D")}`;
  const { elements } = await page("index.html", hash);
  assert.equal(elements.get("#detail-title").textContent, entry.title);
  assert.ok(elements.get("#results").children.some((link) => link.dataset.entryId === String(entry.id)));
});

for (const hash of ["", "#unknown"]) {
  test(`catalog keeps its default selection for ${hash || "empty hash"}`, async () => {
    const { elements } = await page("index.html", hash);
    assert.equal(elements.get("#detail-title").textContent, defaultEntry.title);
    assert.equal(elements.get("#results").children[0].tagName, "a");
  });
}

for (const hash of ["", "#unknown", "#how%2Dto%2Dwrite"]) {
  test(`docs keeps its existing selection fallback for ${hash || "empty hash"}`, async () => {
    const { elements, requests } = await page("docs.html", hash);
    assert.deepEqual(requests, ["how-to-write-goals.md"]);
    assert.match(textOf(elements.get("#doc-content")), /GOAL/);
  });
}

async function withHttpFailure(run) {
  const server = http.createServer((_, response) => {
    response.writeHead(503, "Service Unavailable");
    response.end("unavailable");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const base = `http://127.0.0.1:${server.address().port}/`;
    await run((url) => fetch(new URL(url, base)));
  } finally {
    server.closeAllConnections();
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

test("catalog retains real HTTP fetch failure with a malformed fragment", async () => {
  await withHttpFailure(async (fetchImpl) => {
    const { elements } = await page("index.html", "#%", fetchImpl);
    assert.match(textOf(elements.get("#results")), /Failed to load examples: 503/);
  });
});

test("docs retains real HTTP fetch failure with a malformed fragment", async () => {
  await withHttpFailure(async (fetchImpl) => {
    const { elements } = await page("docs.html", "#%", fetchImpl);
    assert.equal(elements.get("#doc-content").children[0].className, "doc-error");
    assert.match(textOf(elements.get("#doc-content")), /503 Service Unavailable/);
  });
});

test("unexpected decoding errors still propagate", async () => {
  const { context } = await page("docs.html", "#how-to-write");
  vm.runInContext('decodeURIComponent = () => { throw new Error("unexpected decoder failure"); }', context);
  assert.throws(() => vm.runInContext("getRequestedDoc()", context), /unexpected decoder failure/);
});

// Exercise actual click/hash handlers and defer individual HTTP/body completions.
async function docsRace(initialLang) {
  const requests = [];
  const app = await page("docs.html", "#how-to-write", (url) => new Promise((resolve, reject) => {
    requests.push({ url, resolve, reject });
  }), { initialLang, deferred: true });
  const content = app.elements.get("#doc-content");
  const click = (lang) => app.langButtons.find((button) => button.dataset.langOption === lang).listeners.get("click")();
  const hashchange = () => app.listeners.get("hashchange")();
  const success = async (index) => {
    const request = requests[index];
    request.resolve({
      ok: true,
      text: async () => readFileSync(path.join(docsDir, request.url), "utf8") + "\n\nrequest-" + index,
    });
    await settle();
  };
  const failure = async (index) => {
    requests[index].reject(new Error("failure-" + index));
    await settle();
  };
  const expect = (lang, phase, marker) => {
    assert.equal(app.document.body.dataset.lang, lang);
    assert.equal(app.document.documentElement.lang, lang === "zh" ? "zh-CN" : "en");
    for (const button of app.langButtons) {
      assert.equal(button.attributes["aria-pressed"], String(button.dataset.langOption === lang));
    }
    assert.equal(content.attributes["aria-busy"], String(phase === "pending"));
    assert.equal(content.classList.contains("is-loading"), phase === "pending");
    assert.equal(content.children[0].className, phase === "pending" ? "doc-loading" : phase === "error" ? "doc-error" : undefined);
    if (marker) assert.ok(marker.test(textOf(content)), "Expected visible generation " + marker);
  };
  return { requests, click, hashchange, success, failure, expect };
}

for (const initial of ["en", "zh"]) {
  const other = initial === "en" ? "zh" : "en";
  for (const staleFails of [false, true]) {
    for (const newestFails of [false, true]) {
      for (const newestFirst of [false, true]) {
        test(`docs ${initial}→${other}, staleFails=${staleFails}, newestFails=${newestFails}, newestFirst=${newestFirst}`, async () => {
          const race = await docsRace(initial);
          race.click(other);
          assert.equal(race.requests.length, 2);
          const older = () => staleFails ? race.failure(0) : race.success(0);
          const newer = () => newestFails ? race.failure(1) : race.success(1);
          const final = () => race.expect(other, newestFails ? "error" : "done", newestFails ? /failure-1/ : /request-1/);
          if (newestFirst) {
            await newer();
            final();
            await older();
          } else {
            await older();
            race.expect(other, "pending");
            await newer();
          }
          final();
        });
      }
    }
  }

  test(`docs rapid ${initial}→${other}→${initial} uses newest generation even for same path`, async () => {
    const race = await docsRace(initial);
    race.click(other);
    race.click(initial);
    assert.equal(race.requests.length, 3);
    await race.success(2);
    race.expect(initial, "done", /request-2/);
    await race.success(0);
    await race.failure(1);
    race.expect(initial, "done", /request-2/);
    race.hashchange();
    await settle();
    assert.equal(race.requests.length, 3);
    race.expect(initial, "done", /request-2/);
  });

  test(`docs same-ID repeated hashchange and latest error for ${initial}`, async () => {
    const race = await docsRace(initial);
    race.hashchange();
    race.hashchange();
    assert.equal(race.requests.length, 3);
    await race.failure(2);
    race.expect(initial, "error", /failure-2/);
    await race.success(0);
    await race.success(1);
    race.expect(initial, "error", /failure-2/);
  });

  test(`docs cache hit for ${initial} while other language is pending`, async () => {
    const race = await docsRace(initial);
    await race.success(0);
    race.click(other);
    race.click(initial);
    await settle();
    assert.equal(race.requests.length, 2);
    race.expect(initial, "done", /request-0/);
    await race.success(1);
    race.expect(initial, "done", /request-0/);
    race.click(other);
    await settle();
    assert.equal(race.requests.length, 2);
    race.expect(other, "done", /request-1/);
  });
}

test("catalog search scores each scoped entry at most once with the same result order", async () => {
  const app = await page("index.html", "", undefined, { initialLang: "en" });
  const ctx = app.context;
  const run = (code) => vm.runInContext(code, ctx);
  run("const originalSearchScore = searchScore; let scoreCalls = 0; searchScore = (...args) => { scoreCalls++; return originalSearchScore(...args); };");
  const input = app.elements.get("#search-input");
  const queries = ["agent", "docs", "测试失败", "api migration", "...", "no-such-catalog-query", "", "  CI  "];
  const scopes = [
    ["all", "all", "all"],
    ["all", "all", "source-backed"],
    [entries[0].category, "all", "all"],
    ["all", entries[0].difficulty, "all"],
  ];
  for (const [category, difficulty, origin] of scopes) {
    for (const query of queries) {
      run(`Object.assign(state, ${JSON.stringify({category, difficulty, origin})})`);
      input.value = query;
      const expected = run(`
        (() => {
          const query = normalize(els.search.value.trim());
          const scoped = state.entries.filter(entry =>
            (state.category === "all" || entry.category === state.category)
            && (state.difficulty === "all" || entry.difficulty === state.difficulty)
            && (state.origin === "all" || entry.origin === state.origin));
          const ordered = scoped.filter(entry => !query || originalSearchScore(entry, query) > 0)
            .sort((a, b) => query ? originalSearchScore(b, query) - originalSearchScore(a, query) :
              state.entries.findIndex(entry => entry.id === a.id) - state.entries.findIndex(entry => entry.id === b.id));
          return JSON.stringify({ ids: ordered.map(entry => entry.id), count: query ? scoped.length : 0,
            selected: ordered.some(entry => state.selected && entry.id === state.selected.id)
              ? state.selected.id : ordered[0]?.id ?? null });
        })()
      `);
      run("scoreCalls = 0");
      input.listeners.get("compositionend")();
      const actual = run("JSON.stringify({ids: state.filtered.map(entry => entry.id), count: scoreCalls, selected: state.selected?.id ?? null})");
      const {count: calls, ...actualOutput} = JSON.parse(actual);
      const {count: expectedCalls, ...expectedOutput} = JSON.parse(expected);
      const name = JSON.stringify({category, difficulty, origin, query});
      assert.deepEqual(actualOutput, expectedOutput, name);
      assert.equal(calls, expectedCalls, name);
    }
  }
});
