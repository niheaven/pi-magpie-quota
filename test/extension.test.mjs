import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import register from "../index.ts";
import { lastActivity, readCards } from "../lib/cards.ts";
import { cardDetailLines, footerLabel } from "../lib/format.ts";
import { en, S } from "../lib/i18n.ts";

test("only the limiting window sets the footer reset", () => {
    const card = {
        provider: "plan",
        windows: [
            { used: 10, resetsAt: new Date(3600000).toISOString() },
            { used: 85, resetsAt: new Date(7200000).toISOString() },
        ],
    };
    assert.match(footerLabel(card, 0, en), /15% left · resets in 2h/);
    delete card.windows[1].resetsAt;
    assert.doesNotMatch(footerLabel(card, 0, en), /resets/);
});

test("text and unmetered wallets never show placeholder percentages", () => {
    const wallet = {
        provider: "p",
        windows: [
            { unit: "text", display: "Today", used: 0 },
            { balanceText: "12 credits", used: 0 },
        ],
    };
    assert.equal(footerLabel(wallet, 0, en), "p 12 credits");
    assert.doesNotMatch(cardDetailLines(wallet, 0, en).join(" "), /%|unknown/);
});

test("concurrent reads isolate credentials and late results cannot replace the current cache", async (t) => {
    const root = "https://one.invalid";
    const slow = Promise.withResolvers();
    const fetch = t.mock.method(globalThis, "fetch", async () =>
        Response.json({ data: [{ provider: "second" }] }),
    );
    fetch.mock.mockImplementationOnce(() => slow.promise);
    const first = readCards(root, "a");
    const second = readCards(root, "b");
    const same = readCards(root, "b");
    assert.equal(fetch.mock.callCount(), 2);
    const result = await second;
    assert.equal(await same, result);
    assert.equal(result.cards[0].provider, "second");
    assert.ok(!("key" in result));
    slow.resolve(Response.json({ data: [] }));
    await first;
    assert.equal(await readCards(root, "b"), result);
    fetch.mock.mockImplementation(() => new Response(null, { status: 503 }));
    const stale = await readCards(root, "b", true);
    assert.match(footerLabel(stale.cards[0], 0, en), /stale/);
    assert.equal(result.cards[0].error, undefined);
    assert.equal(
        (await readCards("https://two.invalid", "b")).cards,
        undefined,
    );
});

test("balance details keep the balance and daily spend without a missing-window warning", () => {
    for (const windows of [undefined, []]) {
        const card = {
            provider: "demo",
            kind: "balance",
            balance: "$5",
            perDay: 1,
            windows,
        };
        const lines = cardDetailLines(card, 0, en);
        assert.ok(lines.includes(`${en.balance}$5`));
        assert.ok(lines.includes(`${en.perDay} 1`));
        assert.ok(!lines.includes(en.noWindows));
    }
    assert.ok(
        cardDetailLines({ provider: "demo" }, 0, en).includes(en.noWindows),
    );
});

test("the browser hides empty duplicates but keeps every reading and one diagnostic per empty provider", async (t) => {
    const data = [
        { provider: "demo", name: "Empty", windows: [], error: "no data" },
        { provider: "demo", name: "Blank", windows: [{}] },
        { provider: "demo", name: "Plan", windows: [{ used: 100 }] },
        { provider: "demo", name: "Wallet", windows: [{ balance: 0 }] },
        { provider: "demo", name: "Credit", balance: "0 credits" },
        { provider: "other", error: "offline" },
        { provider: "other", windows: [] },
    ];
    t.mock.method(globalThis, "fetch", async () => Response.json({ data }));
    let command, footer, rows;
    register({
        on() {},
        registerCommand(_, def) {
            command = def;
        },
    });
    await command.handler("", {
        hasUI: true,
        model: {
            provider: "magpie",
            id: "demo/item",
            baseUrl: "https://cards.invalid",
        },
        modelRegistry: {
            getProviderAuth: async () => ({ auth: { apiKey: "test" } }),
        },
        ui: {
            theme: { fg: (_, text) => text },
            setStatus(_, value) {
                footer = value;
            },
            async select(_, options) {
                rows = options.slice(0, -2);
                return S.close;
            },
        },
    });
    assert.match(footer, /Plan ×3 ░░░░░░░░ 0%/);
    assert.equal(rows.length, 4);
    for (const [i, name] of ["Plan", "Wallet", "Credit", "other"].entries())
        assert.ok(rows[i].includes(name));
});

test("account comparison fetches activity only on selection and skips ambiguous matches", async (t) => {
    const data = ["one", "two"].map((user, i) => ({
        provider: "multi",
        user,
        windows: [{ used: 10 + i }],
    }));
    const lastServedAt = new Date(Date.now() - 60000).toISOString();
    const fetch = t.mock.method(globalThis, "fetch", async (url) =>
        url.endsWith("/cards")
            ? Response.json({ data })
            : Response.json({
                  accounts: [{ ...data[1], lastServedAt }, data[0]],
              }),
    );
    let command, detail;
    register({
        on() {},
        registerCommand(_, def) {
            command = def;
        },
    });
    await command.handler("", {
        hasUI: true,
        model: {
            provider: "magpie",
            id: "multi/item",
            baseUrl: "https://accounts.invalid",
        },
        modelRegistry: {
            getProviderAuth: async () => ({ auth: { apiKey: "test" } }),
        },
        ui: {
            theme: { fg: (_, text) => text },
            setStatus() {},
            async select(title, rows) {
                if (title === S.cardListTitle) {
                    assert.equal(fetch.mock.callCount(), 1);
                    return rows[1];
                }
                if (rows.includes(S.lookupActivity)) {
                    assert.equal(fetch.mock.callCount(), 1);
                    return S.lookupActivity;
                }
                detail = rows.join(" ");
                return S.close;
            },
        },
    });
    for (const text of [S.peers, "90%", "89%", S.activity])
        assert.ok(detail.includes(text));
    assert.equal(fetch.mock.callCount(), 2);
    const scope = {
        root: "https://accounts.invalid",
        key: "test",
        signal: new AbortController().signal,
    };
    assert.equal(
        await lastActivity(data[1], [data[1], data[1]], scope),
        undefined,
    );
    assert.equal(fetch.mock.callCount(), 2);
});

test("terminal resize repaints cached data without fetching and detaches on shutdown", async (t) => {
    const events = {};
    let footer;
    const out = process.stdout;
    const original = Object.getOwnPropertyDescriptors(out);
    t.after(() => {
        events.session_shutdown();
        for (const key of ["isTTY", "columns"]) {
            if (original[key]) Object.defineProperty(out, key, original[key]);
            else Reflect.deleteProperty(out, key);
        }
    });
    Object.defineProperty(out, "isTTY", { value: true, configurable: true });
    Object.defineProperty(out, "columns", { value: 100, configurable: true });
    const before = out.listenerCount("resize");
    const fetch = t.mock.method(globalThis, "fetch", async () =>
        Response.json({
            data: [{ provider: "demo", windows: [{ remaining: 50 }] }],
        }),
    );
    register({
        on(name, fn) {
            events[name] = fn;
        },
        registerCommand() {},
    });
    events.session_start(
        {},
        {
            hasUI: true,
            model: {
                provider: "magpie",
                id: "demo/item",
                baseUrl: "https://resize.invalid",
            },
            modelRegistry: {
                getProviderAuth: async () => ({ auth: { apiKey: "test" } }),
            },
            ui: {
                theme: { fg: (_, text) => text },
                setStatus(_, value) {
                    footer = value;
                },
            },
        },
    );
    await tick();
    assert.match(footer, /████░░░░/);
    Object.defineProperty(out, "columns", { value: 45 });
    out.emit("resize");
    assert.equal(footer, "● demo 50%");
    assert.equal(fetch.mock.callCount(), 1);
    events.session_shutdown();
    assert.equal(out.listenerCount("resize"), before);
});

test("routing, menu selection and model changes agree even with delayed responses", async (t) => {
    const events = {};
    let command, status;
    register({
        on(name, fn) {
            events[name] = fn;
        },
        registerCommand(_, def) {
            command = def;
        },
    });
    const data = ["alpha", "beta", "gamma"].map((provider) => ({
        provider,
        name: "Demo",
        balance: "10 credits",
    }));
    const fetch = t.mock.method(globalThis, "fetch", async () =>
        Response.json({ data }),
    );
    const ctx = {
        hasUI: true,
        model: {
            provider: "magpie",
            id: "group/a",
            baseUrl: "https://demo.invalid/v1",
        },
        modelRegistry: {
            getProviderAuth: async () => ({ auth: { apiKey: "test" } }),
        },
        ui: {
            theme: { fg: (_, text) => text },
            setStatus(_, value) {
                status = value;
            },
        },
    };
    const emit = (name, event = {}) => events[name](event, ctx);
    const response = {
        status: 200,
        headers: { "x-magpie-model": "gamma/item" },
    };
    emit("session_start");
    emit("before_provider_request");
    emit("after_provider_response", { ...response, status: 500 });
    await tick();
    assert.equal(status, S.noCard);
    emit("after_provider_response", response);
    await tick();
    assert.ok(status.endsWith(" ↪"));
    let dialogs = 0;
    ctx.ui.select = async (_, rows) => {
        if (++dialogs === 1) {
            assert.match(rows[0], /^▸/);
            assert.ok(rows[0].endsWith(S.lastRoute));
            return rows[2];
        }
        assert.ok(rows.includes(`${S.channel}beta`));
        return S.close;
    };
    await command.handler("", ctx);
    assert.equal(dialogs, 2);
    ctx.model.id = "group/b";
    emit("model_select");
    emit("after_provider_response", response);
    await tick();
    assert.equal(status, S.noCard);
    const slow = Promise.withResolvers();
    fetch.mock.mockImplementationOnce(() => slow.promise);
    ctx.model = {
        provider: "magpie",
        id: "alpha/item",
        baseUrl: "https://slow.invalid",
    };
    emit("model_select");
    await tick();
    assert.equal(fetch.mock.callCount(), 3);
    ctx.model = { provider: "other", id: "other/item" };
    emit("model_select");
    slow.resolve(Response.json({ data }));
    await tick();
    assert.equal(status, undefined);
    assert.equal(fetch.mock.callCount(), 3);
});
