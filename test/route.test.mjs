import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import register from "../index.ts";
import { en, S, zh } from "../lib/i18n.ts";
import { readRoute, routeLines } from "../lib/route.ts";

const route = {
    id: 42,
    asked: "group/a",
    model: "alpha/item",
    done: true,
    status: 200,
};
function host(t, lookup) {
    const events = {};
    let command, footer;
    register({
        on(name, fn) {
            events[name] = fn;
        },
        registerCommand(_, def) {
            command = def;
        },
    });
    const ctx = {
        hasUI: true,
        model: {
            id: route.asked,
            provider: "magpie",
            baseUrl: `https://${crypto.randomUUID()}.invalid/v1`,
        },
        sessionManager: { getSessionId: () => "demo & session" },
        modelRegistry: {
            getProviderAuth: async () => ({ auth: { apiKey: "test" } }),
        },
        ui: {
            theme: { fg: (_, text) => text },
            setStatus(_, value) {
                footer = value;
            },
        },
    };
    const queries = [];
    t.mock.method(globalThis, "fetch", async (url, options) => {
        const { pathname, searchParams } = new URL(url);
        if (pathname === "/v1/magpie/quotas/cards")
            return Response.json({
                data: ["alpha", "beta"].map((provider) => ({
                    provider,
                    balance: "5",
                })),
            });
        queries.push({
            pathname,
            params: Object.fromEntries(searchParams),
            auth: options.headers.Authorization,
            signal: options.signal,
        });
        return lookup(searchParams);
    });
    return {
        ctx,
        queries,
        footer: () => footer,
        open: (args = "") => command.handler(args, ctx),
        emit: (name, event = {}) => events[name](event, ctx),
    };
}
const reply = (route, session = "demo & session") =>
    Response.json({ session, route });

test("keyboard enters cards and routes, goes back one level and retains focus", async (t) => {
    const h = host(t, () => reply(route));
    h.emit("session_start");
    await tick();
    let view;
    h.ctx.ui.custom = (factory) =>
        new Promise((resolve) => {
            view = factory(
                { requestRender() {} },
                h.ctx.ui.theme,
                {},
                (value) => {
                    view.dispose();
                    resolve(value);
                },
            );
        });
    const opened = h.open();
    await tick();
    const press = async (key) => {
        view.handleInput(`\x1b[${key}`);
        await tick();
    };
    const screen = () => view.render(100).join("\n");
    await press("B");
    const second = screen();
    await press("C");
    assert.ok(screen().includes(S.accountSection));
    await press("D");
    assert.equal(screen(), second);
    await press("A");
    await press("C");
    const routeIndex =
        view.render(100).findIndex((line) => line.includes(S.routeTitle)) - 1;
    assert.ok(routeIndex > 0);
    for (let i = 0; i < routeIndex; i++) await press("B");
    const card = screen();
    await press("C");
    assert.ok(view.render(100)[0].includes(S.routeTitle));
    await press("D");
    assert.equal(screen(), card);
    view.handleInput("\x1b");
    await opened;
    h.emit("session_shutdown");
});

test("restore only a successful main request from the same session and selection", async (t) => {
    let response;
    const h = host(t, () => response);
    for (const invalid of [
        { kind: "title" },
        { kind: "subagent" },
        { asked: "group/b" },
        { status: 500 },
        { done: false },
        { model: "" },
    ]) {
        response = reply({ ...route, ...invalid });
        h.emit("session_start");
        await tick();
        assert.equal(h.footer(), S.noCard);
    }
    response = reply(route, "another");
    h.emit("session_start");
    await tick();
    assert.equal(h.footer(), S.noCard);
    response = reply(route);
    h.emit("session_start");
    await tick();
    assert.ok(h.footer().includes("alpha") && h.footer().endsWith(" ↪"));
    assert.equal(h.queries.length, 8);
    assert.equal(h.queries[0].pathname, "/v1/magpie/route");
    assert.equal(h.queries[0].auth, "Bearer test");
    assert.deepEqual(h.queries[0].params, {
        session: "demo & session",
        redact: "1",
    });
});

test("empty routes wait, missing headers trigger one lookup at settlement, direct models skip lookup", async (t) => {
    let latest = null;
    const h = host(t, () => reply(latest));
    h.emit("session_start");
    await tick();
    assert.equal(h.footer(), S.waiting);
    latest = route;
    for (let i = 0; i < 2; i++) {
        h.emit("before_provider_request");
        h.emit("after_provider_response", { status: 200, headers: {} });
    }
    assert.equal(h.queries.length, 1);
    h.emit("agent_settled");
    await tick();
    assert.match(h.footer(), /alpha/);
    h.ctx.model.id = "beta/item";
    h.emit("model_select");
    await tick();
    assert.match(h.footer(), /beta/);
    assert.equal(h.queries.length, 2);
});

test("a new header wins over late history even when the turn immediately settles", async (t) => {
    const slow = Promise.withResolvers();
    const h = host(t, () => slow.promise);
    h.emit("session_start");
    await tick();
    h.emit("before_agent_start", { messageType: "user" });
    h.emit("before_provider_request");
    h.emit("after_provider_response", {
        status: 200,
        headers: { "x-magpie-model": "beta/item" },
    });
    h.emit("agent_settled");
    await tick();
    slow.resolve(reply(route));
    await tick();
    assert.match(h.footer(), /beta/);
    assert.equal(h.queries.length, 1);
});

test("route detail is on demand, redacted and limited to safe fields", async (t) => {
    const direct = { ...route, asked: "alpha/item" };
    const h = host(t, (params) =>
        params.has("route")
            ? Response.json({
                  rows: [
                      { cost: 0.0035665, in: 5002, out: 1158 },
                      { cost: 0.0004, in: 10, out: 5 },
                  ],
              })
            : params.has("id")
              ? Response.json({
                    route: {
                        ...direct,
                        routing: "weighted",
                        ms: 650,
                        ttft_ms: 80,
                        error: "secret",
                        tries: [
                            {
                                model: "beta/item",
                                status: 429,
                                fail: "rate",
                                account: "secret",
                                who: "secret",
                            },
                            {
                                model: "alpha/item",
                                status: 200,
                                error: "secret",
                                fail: "secret",
                            },
                        ],
                    },
                })
              : reply(direct),
    );
    h.ctx.model.id = direct.asked;
    let detail;
    h.ctx.ui.select = async (title, rows) => {
        if (title === S.routeTitle) {
            detail = rows.join(" ");
            return S.close;
        }
        assert.ok(rows.includes(S.routeTitle));
        assert.equal(h.queries.length, 0);
        return S.routeTitle;
    };
    await h.open();
    assert.equal(h.queries.length, 3);
    assert.deepEqual(h.queries[1].params, { id: "42", redact: "1" });
    assert.deepEqual(h.queries[2].params, { route: "42", limit: "50" });
    assert.ok(detail.includes(`${S.turnCost}${S.sepName}$0.003966`));
    assert.ok(detail.includes("5,012→1,163"));
    for (const text of [
        "alpha/item",
        "beta/item",
        "429",
        S.failures.rate,
        "weighted",
        "650 ms",
        "80 ms",
    ])
        assert.ok(detail.includes(text));
    assert.ok(detail.includes(`${S.failed}${S.sepName}${S.failures.rate} ×1`));
    assert.doesNotMatch(detail, /secret/);
});

test("a credential change clears the previous route even for the same selected model", async (t) => {
    let latest = route;
    const h = host(t, () => reply(latest));
    h.emit("session_start");
    await tick();
    assert.match(h.footer(), /alpha/);
    latest = null;
    h.ctx.modelRegistry.getProviderAuth = async () => ({
        auth: { apiKey: "other" },
    });
    h.ctx.ui.select = async () => S.close;
    await h.open();
    assert.equal(h.queries[1].auth, "Bearer other");
    assert.equal(h.footer(), S.waiting);
});

test("route without a quota card and unavailable history have distinct labels", async (t) => {
    const h = host(t, () => reply({ ...route, model: "unlisted/item" }));
    h.emit("session_start");
    await tick();
    assert.equal(h.footer(), S.noQuota);
});

test("details fall back to the session summary if the returned ID differs", async (t) => {
    const scope = {
        root: "https://demo.invalid",
        key: "test",
        session: "demo & session",
        asked: route.asked,
        signal: new AbortController().signal,
    };
    t.mock.method(globalThis, "fetch", async (url) =>
        new URL(url).searchParams.has("id")
            ? Response.json({ route: { ...route, id: 43, routing: "wrong" } })
            : reply({ ...route, routing: "weighted" }),
    );
    for (const strings of [en, zh]) {
        const lines = await routeLines(scope, strings);
        assert.ok(
            lines.includes(`${strings.strategy}${strings.sepName}weighted`),
        );
        assert.ok(
            lines.includes(strings.actual + strings.sepName + route.model),
        );
    }
});

test("session denial expires, is isolated by credentials and never caches a missing route ID", async (t) => {
    const scope = {
        root: "https://denied.invalid",
        key: "test",
        session: "s",
        asked: route.asked,
        signal: new AbortController().signal,
    };
    let now = 1;
    t.mock.method(Date, "now", () => now);
    const fetch = t.mock.method(
        globalThis,
        "fetch",
        async () => new Response(null, { status: 404 }),
    );
    await readRoute(scope, 42);
    await readRoute(scope);
    await readRoute(scope);
    assert.equal(fetch.mock.callCount(), 2);
    now += 60000;
    await readRoute(scope);
    await readRoute({ ...scope, key: "second" });
    assert.equal(fetch.mock.callCount(), 4);
});

test("current skips the list and route recovery respects TTL, headers and missing responses", async (t) => {
    let now = Date.now();
    t.mock.method(Date, "now", () => now);
    const h = host(t, () => reply(route));
    h.emit("session_start");
    await tick();
    async function switchBack() {
        h.ctx.model.id = "beta/item";
        h.emit("model_select");
        await tick();
        h.ctx.model.id = route.asked;
        h.emit("model_select");
        await tick();
    }
    await switchBack();
    assert.equal(h.queries.length, 1);
    assert.match(h.footer(), /alpha/);
    h.emit("before_provider_request");
    h.emit("after_provider_response", {
        status: 200,
        headers: { "x-magpie-model": "beta/item" },
    });
    await tick();
    await switchBack();
    assert.match(h.footer(), /beta/);
    let dialogs = 0;
    h.ctx.ui.select = async (title) => {
        assert.equal(title, S.cardTitle("beta"));
        dialogs++;
        return S.close;
    };
    await h.open("current");
    assert.equal(dialogs, 1);
    h.emit("before_provider_request");
    h.emit("after_provider_response", { status: 200, headers: {} });
    h.emit("agent_settled");
    await tick();
    assert.equal(h.queries.length, 2);
    now += 60000;
    await switchBack();
    assert.equal(h.queries.length, 3);
});

test("model changes abort history and denied lookups degrade silently", async (t) => {
    const slow = Promise.withResolvers();
    const h = host(t, (params) =>
        params.get("session") === "other"
            ? new Response(null, { status: 403 })
            : slow.promise,
    );
    h.emit("session_start");
    await tick();
    h.ctx.sessionManager.getSessionId = () => "other";
    h.ctx.model.id = "group/b";
    h.emit("model_select");
    await tick();
    assert.ok(h.queries[0].signal.aborted);
    slow.resolve(reply(route));
    await tick();
    assert.equal(h.footer(), S.noCard);
});
