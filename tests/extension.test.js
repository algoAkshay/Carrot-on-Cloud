import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");

class MockClassList {
    constructor(initial = []) {
        this._set = new Set(initial);
    }
    add(...names) {
        for (const n of names) {
            if (n) this._set.add(n);
        }
    }
    remove(...names) {
        for (const n of names) {
            this._set.delete(n);
        }
    }
    contains(name) {
        return this._set.has(name);
    }
    toArray() {
        return [...this._set];
    }
}

class MockElement {
    constructor(tagName, { classes = [], textContent = "", attrs = {} } = {}) {
        this.tagName = tagName.toUpperCase();
        this.classList = new MockClassList(classes);
        this.children = [];
        this.parentNode = null;
        this.style = {};
        this.title = "";
        this._ownText = textContent;
        this.attrs = { ...attrs };
    }

    get className() {
        return [...this.classList._set].join(" ");
    }

    set className(value) {
        this.classList._set = new Set(
            String(value ?? "")
                .trim()
                .split(/\s+/)
                .filter(Boolean)
        );
    }

    get textContent() {
        if (this.children.length === 0) {
            return this._ownText;
        }
        return this._ownText + this.children.map(c => c.textContent).join("");
    }

    set textContent(value) {
        this.children = [];
        this._ownText = value == null ? "" : String(value);
    }

    get lastElementChild() {
        return this.children.length > 0 ? this.children[this.children.length - 1] : null;
    }

    append(...nodes) {
        for (const node of nodes) {
            node.parentNode = this;
            this.children.push(node);
        }
    }

    appendChild(node) {
        this.append(node);
        return node;
    }

    insertBefore(newNode, referenceNode) {
        newNode.parentNode = this;
        if (!referenceNode) {
            this.children.push(newNode);
            return newNode;
        }
        const index = this.children.indexOf(referenceNode);
        if (index === -1) {
            this.children.push(newNode);
        } else {
            this.children.splice(index, 0, newNode);
        }
        return newNode;
    }

    remove() {
        if (!this.parentNode) {
            return;
        }
        const index = this.parentNode.children.indexOf(this);
        if (index !== -1) {
            this.parentNode.children.splice(index, 1);
        }
        this.parentNode = null;
    }

    matches(selector) {
        const parts = selector.trim().split(/\s+/);
        return this._matchesDescendant(parts);
    }

    _matchesSimple(simple) {
        let rest = simple;
        const tagMatch = rest.match(/^[a-zA-Z0-9_-]+/);
        if (tagMatch) {
            if (this.tagName.toLowerCase() !== tagMatch[0].toLowerCase()) {
                return false;
            }
            rest = rest.slice(tagMatch[0].length);
        }
        const classMatches = rest.match(/\.[a-zA-Z0-9_-]+/g) || [];
        for (const cls of classMatches) {
            if (!this.classList.contains(cls.slice(1))) {
                return false;
            }
        }
        return rest.replace(/\.[a-zA-Z0-9_-]+/g, "") === "";
    }

    _matchesDescendant(parts) {
        if (!this._matchesSimple(parts[parts.length - 1])) {
            return false;
        }
        if (parts.length === 1) {
            return true;
        }
        let cursor = this.parentNode;
        let idx = parts.length - 2;
        while (cursor && idx >= 0) {
            if (cursor._matchesSimple(parts[idx])) {
                idx--;
            }
            cursor = cursor.parentNode;
        }
        return idx < 0;
    }

    querySelector(selector) {
        return this.querySelectorAll(selector)[0] ?? null;
    }

    querySelectorAll(selector) {
        const selectors = selector.split(",").map(s => s.trim()).filter(Boolean);
        const results = [];
        const walk = (node) => {
            for (const child of node.children) {
                if (selectors.some(sel => child._matchesInScope(this, sel))) {
                    results.push(child);
                }
                walk(child);
            }
        };
        walk(this);
        return results;
    }

    _matchesInScope(scopeRoot, selector) {
        const parts = selector.trim().split(/\s+/);
        if (!this._matchesSimple(parts[parts.length - 1])) {
            return false;
        }
        if (parts.length === 1) {
            return true;
        }
        let cursor = this.parentNode;
        let idx = parts.length - 2;
        while (cursor && cursor !== scopeRoot && idx >= 0) {
            if (cursor._matchesSimple(parts[idx])) {
                idx--;
            }
            cursor = cursor.parentNode;
        }
        if (idx >= 0 && cursor === scopeRoot && cursor._matchesSimple(parts[idx])) {
            idx--;
        }
        return idx < 0;
    }
}

class MockDocument {
    constructor(root) {
        this.root = root;
    }
    createElement(tagName) {
        return new MockElement(tagName);
    }
    querySelector(selector) {
        return this.root.querySelector(selector);
    }
    querySelectorAll(selector) {
        return this.root.querySelectorAll(selector);
    }
}

function loadExtensionInVm(
    mockDocument,
    url = "https://codeforces.com/contest/2000/standings",
    overrides = {}
) {
    const configSrc = fs.readFileSync(path.join(ROOT_DIR, "frontend", "scripts", "config.js"), "utf8");
    const contentSrc = fs.readFileSync(path.join(ROOT_DIR, "frontend", "scripts", "content.js"), "utf8");

    const context = {
        document: mockDocument,
        location: { href: url },
        window: { location: { href: url } },
        console,
        setTimeout,
        clearTimeout,
        fetch: undefined,
        ...overrides
    };
    context.globalThis = context;
    vm.createContext(context);
    vm.runInContext(configSrc, context);
    vm.runInContext(contentSrc, context);
    return { context, contentSrc };
}

function toPlainObject(obj) {
    return Object.assign({}, obj);
}

function buildCodeforcesTableFixture() {
    const root = new MockElement("div");
    const table = new MockElement("table", { classes: ["standings"] });
    const tbody = new MockElement("tbody");

    // Header row inside tbody (matching Codeforces DOM structure)
    const headerTr = new MockElement("tr");
    headerTr.append(
        new MockElement("th", { classes: ["top", "left"], textContent: "#" }),
        new MockElement("th", { classes: ["top"], textContent: "Who" }),
        new MockElement("th", { classes: ["top", "right"], textContent: "=" })
    );
    tbody.append(headerTr);

    // Row 1: rated regular user (white row, no .dark)
    const r1 = new MockElement("tr");
    const c1 = new MockElement("td", { classes: ["contestant-cell"] });
    c1.append(new MockElement("a", { classes: ["rated-user", "user-gray"], textContent: "user_below" }));
    r1.append(
        new MockElement("td", { classes: ["left"], textContent: "1" }),
        c1,
        new MockElement("td", { classes: ["right"], textContent: "500" })
    );

    // Row 2: unrated user (.user-black, dark row)
    const r2 = new MockElement("tr");
    const c2 = new MockElement("td", { classes: ["contestant-cell", "dark"] });
    c2.append(new MockElement("a", { classes: ["rated-user", "user-black"], textContent: "rookie_cf" }));
    r2.append(
        new MockElement("td", { classes: ["left", "dark"], textContent: "2" }),
        c2,
        new MockElement("td", { classes: ["dark", "right"], textContent: "400" })
    );

    // Row 3: unofficial / missing user (white row)
    const r3 = new MockElement("tr");
    const c3 = new MockElement("td", { classes: ["contestant-cell"] });
    c3.append(new MockElement("a", { classes: ["rated-user", "user-blue"], textContent: "unofficial_user" }));
    c3._ownText = "* ";
    r3.append(
        new MockElement("td", { classes: ["left"], textContent: "" }),
        c3,
        new MockElement("td", { classes: ["right"], textContent: "300" })
    );

    // Row 4: trailing statistics rows ("Accepted" and "Tried" at bottom of Codeforces table)
    const statsAccepted = new MockElement("tr", { classes: ["standingsStatisticsRow"] });
    statsAccepted.append(
        new MockElement("td", { classes: ["dark"], textContent: "Accepted" }),
        new MockElement("td", { classes: ["dark", "right"], textContent: "120" })
    );

    const statsTried = new MockElement("tr", { classes: ["standingsStatisticsRow"] });
    statsTried.append(
        new MockElement("td", { classes: ["bottom"], textContent: "Tried" }),
        new MockElement("td", { classes: ["bottom", "right"], textContent: "300" })
    );

    tbody.append(r1, r2, r3, statsAccepted, statsTried);
    table.append(tbody);
    root.append(table);
    return {
        doc: new MockDocument(root),
        headerTr,
        r1,
        r2,
        r3,
        statsAccepted,
        statsTried
    };
}

test("Next Title thresholds cover exact boundary, just below, negative delta, 3000+, unrated, and missing data", () => {
    const { doc } = buildCodeforcesTableFixture();
    const { context } = loadExtensionInVm(doc, "https://codeforces.com/home");
    const { getNextTitleInfo, getRankClass } = context.CARROT_EXTENSION;

    // Just below threshold (1199 -> 1 rating to Pupil)
    assert.deepEqual(toPlainObject(getNextTitleInfo(1100, 99, false)), {
        text: "1 rating to Pupil",
        className: "pupil",
        tooltip: "1 rating to Pupil"
    });

    // Exact threshold (1200 -> next tier 1400 Specialist)
    assert.deepEqual(toPlainObject(getNextTitleInfo(1150, 50, false)), {
        text: "200 rating to Specialist",
        className: "specialist",
        tooltip: "200 rating to Specialist"
    });

    // Check remaining exact thresholds
    assert.equal(getNextTitleInfo(1400, 0, false).text, "200 rating to Expert");
    assert.equal(getNextTitleInfo(1600, 0, false).text, "300 rating to Candidate Master");
    assert.equal(getNextTitleInfo(1900, 0, false).text, "200 rating to Master");
    assert.equal(getNextTitleInfo(2100, 0, false).text, "200 rating to International Master");
    assert.equal(getNextTitleInfo(2300, 0, false).text, "100 rating to Grandmaster");
    assert.equal(getNextTitleInfo(2400, 0, false).text, "200 rating to International Grandmaster");
    assert.equal(getNextTitleInfo(2600, 0, false).text, "400 rating to Legendary Grandmaster");
    assert.deepEqual(toPlainObject(getNextTitleInfo(2999, 0, false)), {
        text: "1 rating to Legendary Grandmaster",
        className: "legendary-grandmaster",
        tooltip: "1 rating to Legendary Grandmaster"
    });

    // Negative delta (1650 - 80 = 1570 -> 30 rating to Expert)
    assert.deepEqual(toPlainObject(getNextTitleInfo(1650, -80, false)), {
        text: "30 rating to Expert",
        className: "expert",
        tooltip: "30 rating to Expert"
    });

    // 3000 and above
    assert.deepEqual(toPlainObject(getNextTitleInfo(2950, 50, false)), {
        text: "—",
        className: null,
        tooltip: null
    });
    assert.deepEqual(toPlainObject(getNextTitleInfo(3200, 80, false)), {
        text: "—",
        className: null,
        tooltip: null
    });

    // Unrated (backend assigns rating 1400)
    assert.deepEqual(toPlainObject(getNextTitleInfo(1400, 120, true)), {
        text: "—",
        className: null,
        tooltip: null
    });

    // Missing numeric rating/delta
    assert.deepEqual(toPlainObject(getNextTitleInfo(null, 50, false)), {
        text: "—",
        className: null,
        tooltip: null
    });
    assert.deepEqual(toPlainObject(getNextTitleInfo(1500, undefined, false)), {
        text: "—",
        className: null,
        tooltip: null
    });

    // Every tier class exists in content.css
    const css = fs.readFileSync(path.join(ROOT_DIR, "frontend", "scripts", "content.css"), "utf8");
    for (const tier of context.CARROT_EXTENSION.RANK_TIERS) {
        assert.match(css, new RegExp(`\\.${tier.className}\\b`));
    }

    // Reused RANK_TIERS drives performance colors identically
    assert.equal(getRankClass(1199), "newbie");
    assert.equal(getRankClass(1200), "pupil");
    assert.equal(getRankClass(1400), "specialist");
    assert.equal(getRankClass(1600), "expert");
    assert.equal(getRankClass(1900), "candidate-master");
    assert.equal(getRankClass(2100), "master");
    assert.equal(getRankClass(2300), "international-master");
    assert.equal(getRankClass(2400), "grandmaster");
    assert.equal(getRankClass(2600), "international-grandmaster");
    assert.equal(getRankClass(3000), "legendary-grandmaster");
});

test("formatPercentile formats numbers to 1 decimal and returns dash when missing", () => {
    const { doc } = buildCodeforcesTableFixture();
    const { context } = loadExtensionInVm(doc, "https://codeforces.com/home");
    const { formatPercentile } = context.CARROT_EXTENSION;

    assert.equal(formatPercentile(97.3), "97.3%");
    assert.equal(formatPercentile(0), "0.0%");
    assert.equal(formatPercentile(100), "100.0%");
    assert.equal(formatPercentile(null), "—");
    assert.equal(formatPercentile(undefined), "—");
});

test("updatePage renders all 4 columns in order, handles unrated, missing, old API, bottom rows, and re-runs", () => {
    const fixture = buildCodeforcesTableFixture();
    const { doc, headerTr, r1, r2, r3, statsAccepted, statsTried } = fixture;
    const { context, contentSrc } = loadExtensionInVm(doc, "https://codeforces.com/home");
    const { updatePage } = context.CARROT_EXTENSION;

    // Simulate response with an old-API row missing `percentile` and an unrated user
    updatePage([
        { handle: "user_below", performance: 2150, delta: 99, rating: 1100, percentile: 97.3 },
        { handle: "rookie_cf", performance: 1500, delta: 65, rating: 1400 }
    ]);

    // Header order and right/top border classes
    const headers = headerTr.children.map(th => th.textContent);
    assert.deepEqual(headers, ["#", "Who", "=", "Performance", "Delta", "Percentile", "Next Title"]);
    assert.equal(headerTr.children[2].classList.contains("right"), false);
    assert.equal(headerTr.children[6].classList.contains("right"), true);
    assert.equal(headerTr.children[6].classList.contains("top"), true);

    // Row 1: rated user just below 1200, white row
    const r1Added = r1.children.slice(3);
    assert.equal(r1Added[0].textContent, "2150");
    assert.equal(r1Added[0].classList.contains("master"), true);
    assert.equal(r1Added[1].textContent, "+99");
    assert.equal(r1Added[1].title, "");
    assert.equal(r1Added[2].textContent, "97.3%");
    assert.equal(r1Added[3].textContent, "1 rating to Pupil");
    assert.equal(r1Added[3].title, "1 rating to Pupil");
    assert.equal(r1Added[3].classList.contains("pupil"), true);
    assert.equal(r1Added[3].classList.contains("dark"), false);
    assert.equal(r1Added[3].classList.contains("right"), true);

    // Row 2: unrated user (.user-black) + old API without percentile, dark row
    const r2Added = r2.children.slice(3);
    assert.equal(r2Added[0].textContent, "1500");
    assert.equal(r2Added[1].textContent, "+65*");
    assert.equal(r2Added[1].title, "Estimate for unrated user");
    assert.equal(r2Added[2].textContent, "—");
    assert.equal(r2Added[3].textContent, "—");
    assert.equal(r2Added[3].title, "");
    assert.equal(r2Added[3].classList.contains("dark"), true);
    assert.equal(r2Added[3].classList.contains("carrot-dark"), true);
    assert.equal(r2Added[3].classList.contains("right"), true);

    // Row 3: missing user -> empty aligned cells
    const r3Added = r3.children.slice(3);
    assert.deepEqual(r3Added.map(td => td.textContent), ["", "", "", ""]);
    assert.equal(r3Added[3].classList.contains("right"), true);

    // Bottom statistics rows also stay aligned with matching dark/bottom/right styling
    assert.equal(statsAccepted.children.length, 6);
    assert.equal(statsAccepted.children[5].classList.contains("dark"), true);
    assert.equal(statsAccepted.children[5].classList.contains("right"), true);

    assert.equal(statsTried.children.length, 6);
    assert.deepEqual(statsTried.children.slice(2).map(td => td.textContent), ["", "", "", ""]);
    for (const cell of statsTried.children.slice(2)) {
        assert.equal(cell.classList.contains("bottom"), true);
    }
    assert.equal(statsTried.children[1].classList.contains("right"), false);
    assert.equal(statsTried.children[5].classList.contains("right"), true);

    // Duplicate updatePage call and duplicate script execution do not add extra columns
    updatePage([{ handle: "user_below", performance: 2150, delta: 99, rating: 1100, percentile: 97.3 }]);
    vm.runInContext(contentSrc, context);
    assert.equal(headerTr.children.length, 7);
    assert.equal(r1.children.length, 7);
});

test("alternating shading works on synthetic tables without Codeforces .dark classes and zero percentile renders as 0.0%", () => {
    const root = new MockElement("div");
    const table = new MockElement("table", { classes: ["standings"] });
    const thead = new MockElement("thead");
    const headerTr = new MockElement("tr");
    headerTr.append(new MockElement("th", { textContent: "#" }), new MockElement("th", { textContent: "Who" }));
    thead.append(headerTr);

    const tbody = new MockElement("tbody");
    const r1 = new MockElement("tr");
    const c1 = new MockElement("td", { classes: ["contestant-cell"] });
    c1.append(new MockElement("a", { classes: ["rated-user", "user-blue"], textContent: "alice" }));
    r1.append(new MockElement("td", { textContent: "1" }), c1);

    const r2 = new MockElement("tr");
    const c2 = new MockElement("td", { classes: ["contestant-cell"] });
    c2.append(new MockElement("a", { classes: ["rated-user", "user-red"], textContent: "bob" }));
    r2.append(new MockElement("td", { textContent: "2" }), c2);

    tbody.append(r1, r2);
    table.append(thead, tbody);
    root.append(table);

    const doc = new MockDocument(root);
    const { context } = loadExtensionInVm(doc, "https://codeforces.com/home");
    context.CARROT_EXTENSION.updatePage([
        { handle: "alice", performance: 2800, delta: 100, rating: 2950, percentile: 100 },
        { handle: "bob", performance: 900, delta: -40, rating: 1650, percentile: 0 }
    ]);

    assert.equal(r1.children[4].textContent, "100.0%");
    assert.equal(r1.children[5].textContent, "—");
    assert.equal(r1.children[5].classList.contains("carrot-dark"), false);

    assert.equal(r2.children[4].textContent, "0.0%");
    assert.equal(r2.children[5].textContent, "290 rating to Candidate Master");
    assert.equal(r2.children[5].title, "290 rating to Candidate Master");
    assert.equal(r2.children[5].classList.contains("carrot-dark"), true);
});

async function flushMicrotasks(ticks = 6) {
    for (let i = 0; i < ticks; i++) {
        await Promise.resolve();
    }
}

test("zero delta uses neutral carrot-delta-zero class while positive and negative keep their classes", () => {
    const fixture = buildCodeforcesTableFixture();
    const { doc, r1, r2, r3 } = fixture;
    const { context } = loadExtensionInVm(doc, "https://codeforces.com/home");

    context.CARROT_EXTENSION.updatePage([
        { handle: "user_below", performance: 1500, delta: 0, rating: 1500, percentile: 50 },
        { handle: "rookie_cf", performance: 1600, delta: 15, rating: 1400, percentile: 75 },
        { handle: "unofficial_user", performance: 1200, delta: -20, rating: 1600, percentile: 25 }
    ]);

    const zeroDeltaCell = r1.children[4];
    assert.equal(zeroDeltaCell.textContent, "0");
    assert.equal(zeroDeltaCell.classList.contains("carrot-delta-zero"), true);
    assert.equal(zeroDeltaCell.classList.contains("carrot-delta-negative"), false);
    assert.equal(zeroDeltaCell.classList.contains("carrot-delta-positive"), false);

    const posDeltaCell = r2.children[4];
    assert.equal(posDeltaCell.textContent, "+15*");
    assert.equal(posDeltaCell.classList.contains("carrot-delta-positive"), true);

    const negDeltaCell = r3.children[4];
    assert.equal(negDeltaCell.textContent, "-20");
    assert.equal(negDeltaCell.classList.contains("carrot-delta-negative"), true);

    const css = fs.readFileSync(path.join(ROOT_DIR, "frontend", "scripts", "content.css"), "utf8");
    assert.match(css, /\.carrot-delta-zero\s*\{[^}]*color:\s*#808080/);
});

test("stale response renders results and shows subtle status banner without polling", async () => {
    const fixture = buildCodeforcesTableFixture();
    const { doc, r1 } = fixture;
    let fetchCalls = 0;
    const scheduledDelays = [];

    loadExtensionInVm(doc, "https://codeforces.com/contest/2000/standings", {
        fetch: async () => {
            fetchCalls++;
            return {
                ok: true,
                status: 200,
                async json() {
                    return {
                        data: [
                            { handle: "user_below", performance: 2150, delta: 99, rating: 1100, percentile: 97.3 }
                        ],
                        stale: true
                    };
                }
            };
        },
        setTimeout: (_fn, delay) => {
            scheduledDelays.push(delay);
            return 1;
        }
    });

    await flushMicrotasks();

    assert.equal(fetchCalls, 1);
    assert.deepEqual(scheduledDelays, []);
    assert.equal(r1.children[3].textContent, "2150");
    assert.equal(r1.children[4].textContent, "+99");

    const banner = doc.querySelector(".carrot-status-banner");
    assert.ok(banner);
    assert.equal(
        banner.textContent,
        "Showing cached predictions. Recalculating in the background; reload in a minute for the latest."
    );
});

test("HTTP error statuses and network failures display expected banners without retrying", async () => {
    const cases = [
        {
            name: "400",
            fetchImpl: async () => ({ ok: false, status: 400, async json() { return { error: "bad" }; } }),
            expectedBanner: "Could not request predictions for this page"
        },
        {
            name: "429",
            fetchImpl: async () => ({ ok: false, status: 429, async json() { return { error: "rate" }; } }),
            expectedBanner: "Too many requests, try again in a minute"
        },
        {
            name: "500",
            fetchImpl: async () => ({ ok: false, status: 500, async json() { return { error: "err" }; } }),
            expectedBanner: "Server error, try again later"
        },
        {
            name: "503",
            fetchImpl: async () => ({ ok: false, status: 503, async json() { return { status: "failed" }; } }),
            expectedBanner: "temporarily unavailable"
        },
        {
            name: "network failure",
            fetchImpl: async () => { throw new TypeError("Failed to fetch"); },
            expectedBanner: "Could not reach the prediction server"
        }
    ];

    const originalConsoleError = console.error;
    console.error = () => {};
    try {
        for (const testCase of cases) {
            const { doc, headerTr } = buildCodeforcesTableFixture();
            let fetchCalls = 0;
            const scheduledDelays = [];

            loadExtensionInVm(doc, "https://codeforces.com/contest/2000/standings", {
                fetch: async (...args) => {
                    fetchCalls++;
                    return testCase.fetchImpl(...args);
                },
                setTimeout: (_fn, delay) => {
                    scheduledDelays.push(delay);
                    return 1;
                }
            });

            await flushMicrotasks();

            assert.equal(fetchCalls, 1, `${testCase.name} should not retry`);
            assert.deepEqual(scheduledDelays, [], `${testCase.name} should not schedule timers`);
            assert.equal(headerTr.children.length, 3, `${testCase.name} should not append columns`);

            const banner = doc.querySelector(".carrot-status-banner");
            assert.ok(banner, `${testCase.name} should display a status banner`);
            assert.equal(banner.textContent, testCase.expectedBanner);
        }
    } finally {
        console.error = originalConsoleError;
    }
});

test("202 retry behaviour keeps 3s delay and max 10 retries", async () => {
    const { doc, headerTr, r1 } = buildCodeforcesTableFixture();
    let fetchCalls = 0;
    const timers = [];

    loadExtensionInVm(doc, "https://codeforces.com/contest/2000/standings", {
        fetch: async () => {
            fetchCalls++;
            return {
                ok: false,
                status: 202,
                async json() {
                    return { status: "computing" };
                }
            };
        },
        setTimeout: (fn, delay) => {
            timers.push({ fn, delay });
            return timers.length;
        }
    });

    await flushMicrotasks();
    assert.equal(fetchCalls, 1);
    assert.equal(doc.querySelector(".carrot-status-banner")?.textContent, "calculating...");
    assert.equal(timers.length, 1);
    assert.equal(timers[0].delay, 3000);

    for (let i = 0; i < 10; i++) {
        const nextTimer = timers[i];
        nextTimer.fn();
        await flushMicrotasks();
    }

    assert.equal(fetchCalls, 11);
    assert.equal(timers.length, 10);
    assert.ok(timers.every(t => t.delay === 3000));
    assert.equal(
        doc.querySelector(".carrot-status-banner")?.textContent,
        "still calculating, refresh the page in a minute"
    );
    assert.equal(headerTr.children.length, 3);

    // Also verify banner clears when 202 transitions to fresh 200 array
    const fixture2 = buildCodeforcesTableFixture();
    let calls2 = 0;
    const timers2 = [];
    loadExtensionInVm(fixture2.doc, "https://codeforces.com/contest/2000/standings", {
        fetch: async () => {
            calls2++;
            if (calls2 === 1) {
                return { ok: false, status: 202, async json() { return { status: "computing" }; } };
            }
            return {
                ok: true,
                status: 200,
                async json() {
                    return [{ handle: "user_below", performance: 2150, delta: 99, rating: 1100, percentile: 97.3 }];
                }
            };
        },
        setTimeout: (fn, delay) => {
            timers2.push({ fn, delay });
            return timers2.length;
        }
    });

    await flushMicrotasks();
    assert.equal(fixture2.doc.querySelector(".carrot-status-banner")?.textContent, "calculating...");
    timers2[0].fn();
    await flushMicrotasks();
    assert.equal(fixture2.doc.querySelector(".carrot-status-banner"), null);
    assert.equal(fixture2.r1.children[3].textContent, "2150");
});
