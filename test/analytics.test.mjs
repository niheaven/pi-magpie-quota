import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import register from "../index.ts";
import { parseCards } from "../lib/cards.ts";
import { selectDetails } from "../lib/details.ts";
import { cardDetailLines, footerLabel } from "../lib/format.ts";
import { en, S, zh } from "../lib/i18n.ts";

const now = Date.parse("2026-02-02T12:00:00Z");
const iso = (minutes) => new Date(now + minutes * 60000).toISOString();

test("wallet splits, shared marker, remaining duration and balance history", () => {
    const [card] = parseCards({
        data: [
            {
                provider: "demo",
                kind: "balance",
                balance: "$10",
                sharedBalance: "private",
                balanceSplit: [
                    { label: "Granted", text: "$2" },
                    { label: "Topped up", text: "$8" },
                ],
                balanceParts: [{ text: "skip" }],
                balanceTrend: {
                    runsOut: iso(18000),
                    points: [{ amount: 20 }, { amount: 10 }],
                },
            },
        ],
    });
    const lines = cardDetailLines(card, now, zh).join(" ");
    assert.match(lines, /赠送余额：\$2.*充值余额：\$8.*剩余趋势 █▁.*12.5 天/);
    assert.ok(lines.includes(zh.shared));
    assert.doesNotMatch(lines, /private|skip/);
});

function host(t) {
    let command;
    const events = {},
        notices = [];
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
            provider: "magpie",
            id: "demo/item",
            baseUrl: `https://${crypto.randomUUID()}.invalid`,
        },
        modelRegistry: {
            getProviderAuth: async () => ({ auth: { apiKey: "test" } }),
        },
        ui: {
            setStatus() {},
            theme: { fg: (_, text) => text },
            notify: (msg) => notices.push(msg),
        },
    };
    t.after(() => events.session_shutdown());
    return {
        notices,
        start: () => events.session_start({}, ctx),
        open: (select) => {
            ctx.ui.select = select;
            return command.handler("current", ctx);
        },
    };
}

test("startup restores only matching history, detects fast usage and never polls", async (t) => {
    t.mock.method(Date, "now", () => now);
    const h = host(t);
    const resetsAt = iso(60);
    const points = [
        { at: iso(-20), left: 99, resetsAt: iso(30) },
        { at: iso(-10), left: 50, resetsAt, start: iso(-60) },
        { at: iso(-5), left: 45, resetsAt },
    ];
    const fetch = t.mock.method(globalThis, "fetch", async (url) => {
        if (url.endsWith("/cards"))
            return Response.json({
                data: [
                    {
                        provider: "demo",
                        user: "One",
                        readAt: iso(0),
                        windows: [{ name: "test", remaining: 40, resetsAt }],
                    },
                ],
            });
        assert.equal(new URL(url).searchParams.get("user"), "one");
        return Response.json({
            data: [
                { provider: "demo", user: "other", lines: [] },
                {
                    provider: "demo",
                    user: "one",
                    lines: [{ name: "test", points }],
                },
            ],
        });
    });
    h.start();
    await tick();
    let result;
    await h.open(async (_, rows) => {
        result = rows.join(" ");
        return S.close;
    });
    assert.ok(result.includes(S.ahead));
    assert.ok(result.includes(`${S.rate} 60 ${S.points}/`));
    assert.ok(result.includes(S.projected));
    const compact = cardDetailLines(
        {
            provider: "test",
            windows: [
                {
                    name: "2h",
                    remaining: 40,
                    resetsAt,
                    samples: [
                        ...points.slice(1).map((p) => ({
                            at: Date.parse(p.at),
                            left: p.left,
                        })),
                        { at: now, left: 40 },
                    ],
                },
            ],
        },
        now,
        S,
    );
    const usage = compact.slice(
        compact.findIndex((line) => line.includes(S.elapsed)),
    );
    assert.equal(usage.length, 3);
    assert.ok(usage[0].includes(S.consumed));
    assert.ok(usage[1].includes("↓5"));
    assert.ok(usage[2].includes(S.projected));
    assert.match(result, /█[▄▅]▁/);
    assert.equal(fetch.mock.callCount(), 2);
});

test("manual refresh distinguishes unchanged, new and failed snapshots", async (t) => {
    const h = host(t);
    let i = 0;
    t.mock.method(globalThis, "fetch", async () => {
        if (++i === 4) return new Response(null, { status: 503 });
        return Response.json({
            data: [
                { provider: "demo", balance: i > 2 ? "$4" : "$5" },
                { provider: "other", balance: `$${i}` },
            ],
        });
    });
    await h.open(async () => (i < 4 ? S.refresh : S.close));
    assert.deepEqual(h.notices.slice(0, 2), [S.unchanged, S.updated]);
    assert.ok(h.notices[2].includes(S.refreshFailed));
});

test("failed history retries on refresh even after the next sample", async (t) => {
    t.mock.method(Date, "now", () => now);
    const h = host(t);
    let reads = 0,
        attempts = 0;
    const resetsAt = iso(60);
    t.mock.method(globalThis, "fetch", async (url) => {
        if (url.endsWith("/cards"))
            return Response.json({
                data: [
                    {
                        provider: "demo",
                        user: "one",
                        readAt: iso(++reads - 2),
                        windows: [{ name: "test", remaining: 40, resetsAt }],
                    },
                ],
            });
        if (++attempts === 1) throw new DOMException("timeout", "TimeoutError");
        const points = [{ at: iso(-10), left: 80, resetsAt }];
        return Response.json({
            data: [
                {
                    provider: "demo",
                    user: "one",
                    lines: [{ name: "test", points }],
                },
            ],
        });
    });
    await h.open(async () => {
        await tick();
        return reads === 1 ? S.refresh : S.close;
    });
    await h.open(async (_, rows) => {
        assert.match(rows.join(" "), /80% → 40%/);
        return S.close;
    });
    assert.equal(attempts, 2);
});

test("late history redraw keeps the selected action and abort closes the live selector", async () => {
    const controller = new AbortController();
    const pending = Promise.withResolvers();
    const rows = ["One", "Refresh"];
    let component,
        renders = 0;
    const ui = {
        custom: (factory) =>
            new Promise((done) => {
                component = factory(
                    {
                        requestRender() {
                            renders++;
                        },
                    },
                    { fg: (_, text) => text },
                    {},
                    done,
                );
            }),
    };
    const result = selectDetails(
        { ui },
        "Test",
        () => rows,
        controller.signal,
        pending.promise,
    );
    component.handleInput("\x1b[B");
    rows.splice(1, 0, "Trend");
    pending.resolve(true);
    await tick();
    assert.equal(renders, 1);
    assert.match(component.render(80).join("\n"), /Trend/);
    component.handleInput("\r");
    assert.equal(await result, "Refresh");
    component.dispose();
    const next = selectDetails(
        { ui },
        "Test",
        () => rows,
        controller.signal,
        Promise.resolve(false),
    );
    controller.abort();
    assert.equal(await next, undefined);
    component.dispose();
});

test("group label identifies the group over its own threshold", () => {
    const windows = [
        { name: "Low", group: true, aside: true, remaining: 10, alertAt: 95 },
        { name: "Warn", group: true, aside: true, remaining: 30, alertAt: 70 },
    ];
    assert.match(
        footerLabel({ provider: "demo", windows }, now, en),
        /Warn.*30%/,
    );
});

test("localized pace boundaries, trend span, delta tones and precise amounts", () => {
    for (const s of [en, zh]) {
        for (const [left, grade, color] of [
            [46, s.onPace, "success"],
            [45, s.slight, "muted"],
            [40, s.ahead, "error"],
        ]) {
            const w = {
                name: "test",
                startsAt: iso(-60),
                resetsAt: iso(60),
                remaining: left,
                amount: 1234.56789,
                limit: 10000,
                samples: [
                    { at: now - 3600000, left: 45 },
                    { at: now, left },
                ],
            };
            const text = cardDetailLines(
                { provider: "demo", windows: [w] },
                now,
                s,
                (tone, line) => `${tone}:${line}`,
            ).join(" ");
            assert.ok(text.includes(grade));
            assert.ok(text.includes(`45% → ${left}% (1${s.hour})`));
            assert.match(text, new RegExp(`${color}:[↑↓→]`));
            assert.ok(text.includes("1,234.56789 / 10,000"));
        }
    }
});

test("only one fresh sample shows a muted hint until the trend is available", () => {
    const first = { at: now - 60000, left: 60 };
    for (const s of [zh, en]) {
        const hint = `muted:${s.collecting} (1/2)`;
        const render = (samples, error) =>
            cardDetailLines(
                {
                    provider: "demo",
                    error,
                    windows: [
                        {
                            name: "test",
                            remaining: samples.at(-1)?.left,
                            resetsAt: iso(60),
                            samples,
                        },
                    ],
                },
                now,
                s,
                (tone, text) => `${tone}:${text}`,
            ).join(" ");
        assert.ok(!render([]).includes(hint));
        assert.ok(render([first]).includes(hint));
        assert.ok(!render([first], "offline").includes(hint));
        const ready = render([first, { at: now, left: 50 }]);
        assert.ok(!ready.includes(hint));
        assert.ok(ready.includes(s.trend));
    }
});

test("rolling and stale windows suppress pace and rates", () => {
    const w = {
        name: "5h",
        rolls: true,
        remaining: 40,
        resetsAt: iso(60),
        samples: [
            { at: now - 600000, left: 80 },
            { at: now, left: 40 },
        ],
    };
    for (const card of [
        { provider: "demo", windows: [w] },
        {
            provider: "demo",
            windows: [{ ...w, rolls: false }],
            error: "offline",
        },
    ]) {
        assert.doesNotMatch(
            cardDetailLines(card, now, en).join(" "),
            /Time elapsed|Average use/,
        );
    }
});
