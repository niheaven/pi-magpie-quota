import assert from "node:assert/strict";
import test from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";
import { MagpieDataError, parseCards } from "../lib/cards.ts";
import {
    bar,
    cardDetailLines,
    cardReading,
    compactLabel,
    footerLabel,
    isFreePlan,
    matchCard,
    tierTone,
    windowRemaining,
} from "../lib/format.ts";
import { en, pickStrings, zh } from "../lib/i18n.ts";

const NOW = Date.parse("2026-12-23T04:00:00Z");

test("narrow footers preserve the product suffix, card count and countdown", () => {
    const card = {
        provider: "demo",
        name: "Very Long Product Pro",
        windows: [
            {
                name: "7d",
                remaining: 38,
                resetsAt: new Date(NOW + 3600000).toISOString(),
            },
        ],
    };
    const reading = cardReading(card, NOW);
    assert.match(compactLabel(card, reading, en, 100), /…ct Pro ███░░░░░/);
    assert.match(
        compactLabel(card, reading, en, 70, 2),
        /…Pro ×2 ██░░░ 38% 1h\/7d/,
    );
    assert.equal(compactLabel(card, reading, en, 45), "Very…Pro 38% 1h");
});

test("reset countdown rounds days and hours to one decimal", () => {
    const day = 86_400_000;
    for (const [ms, chinese, english] of [
        [6.54 * day, "6.5 天", "6.5d"],
        [6.55 * day, "6.6 天", "6.6d"],
        [6.99 * day, "7 天", "7d"],
        [7 * day, "7 天", "7d"],
        [day, "1 天", "1d"],
        [day - 1, "24 小时", "24h"],
        [day / 16, "1.5 小时", "1.5h"],
        [1, "1 分钟", "1m"],
    ] as const) {
        const resetsAt = new Date(NOW + ms).toISOString();
        const card = { provider: "demo", windows: [{ used: 20, resetsAt }] };
        for (const [locale, text] of [
            [zh, `${chinese}后重置`],
            [en, `resets in ${english}`],
        ] as const) {
            assert.ok(footerLabel(card, NOW, locale).endsWith(text), text);
            assert.ok(
                cardDetailLines(card, NOW, locale).some(
                    (line) => line.includes(`${text} (`) && line.endsWith(")"),
                ),
                text,
            );
        }
    }
});

test("parseCards: malformed top-level shape fails loudly", () => {
    assert.throws(() => parseCards({ object: "list" }), MagpieDataError);
    assert.throws(() => parseCards(null), MagpieDataError);
});

test("parseCards: identity-less cards are skipped, others kept", () => {
    const cards = parseCards({
        data: [{ name: "无名" }, { provider: " chan-b ", balance: "$12.34" }],
    });
    assert.equal(cards.length, 1);
    assert.equal(cards[0].provider, "chan-b");
});

test("parseCards: missing/non-array windows stay undefined", () => {
    assert.equal(
        parseCards({ data: [{ provider: "a" }] })[0].windows,
        undefined,
    );
    assert.equal(
        parseCards({ data: [{ provider: "a", windows: null }] })[0].windows,
        undefined,
    );
    assert.equal(
        parseCards({ data: [{ provider: "a", windows: "x" }] })[0].windows,
        undefined,
    );
});

test("parseCards: wrongly typed flags degrade window readings to unknown", () => {
    const [card] = parseCards({
        data: [
            {
                provider: "a",
                windows: [{ name: "w", used: 10, unlimited: "yes" }],
            },
        ],
    });
    assert.ok(card.windows);
    assert.equal(card.windows[0].used, undefined);
    assert.equal(card.windows[0].unlimited, undefined);
});

test("matchCard: prefix ownership, longest prefix wins", () => {
    const cards = parseCards({
        data: [
            { provider: "chan-a" },
            { provider: "chan-a/sub-x" },
            { provider: "plain" },
        ],
    });
    assert.equal(
        matchCard(cards, "chan-a/sub-x/any-alias")?.provider,
        "chan-a/sub-x",
    );
    assert.equal(matchCard(cards, "plain/gpt-x")?.provider, "plain");
    assert.equal(matchCard(cards, "chan-a/m2")?.provider, "chan-a");
    assert.equal(matchCard(cards, "grp/model-x"), undefined);
    assert.equal(matchCard(cards, "chan-a/sub-x")?.provider, "chan-a"); // only full `provider/` prefix segments match
});

test("unlimited overrides arbitrary display text in both languages", () => {
    for (const display of ["Unlimited", " UNLIMITED ", "∞", "无限额"]) {
        const card = {
            provider: "demo",
            kind: "subscription",
            windows: [
                {
                    name: "Chat requests",
                    aside: true,
                    unlimited: true,
                    display,
                    balanceText: "unlimited",
                },
                {
                    name: "Completions",
                    unlimited: true,
                    display: "Custom note",
                },
                { name: "Premium requests", remaining: 70, display: "3 / 10" },
            ],
        };
        for (const s of [zh, en]) {
            const text = cardDetailLines(card, NOW, s).join("\n");
            assert.equal(text.match(/无限额|unlimited|∞/giu)?.length, 2);
            assert.ok(!text.includes("Custom note"));
            assert.ok(text.includes("3 / 10"));
            if (s === zh)
                assert.match(text, /类型：订阅.*聊天请求.*补全.*高级请求/s);
        }
    }
});

test("gateway labels are localized at render time without rewriting custom names or amounts", () => {
    const card = {
        provider: "demo",
        kind: "balance",
        plan: "Custom Plan",
        windows: [
            { name: "Balance", balanceText: "5 USD" },
            { name: "Today", text: true, display: "$1" },
            { name: "This month", text: true, display: "$2" },
            { name: "My balance", text: true, display: "Custom" },
        ],
    };
    const text = cardDetailLines(card, NOW, zh).join("\n");
    assert.match(
        text,
        /类型：余额.*Custom Plan.*余额： +5 USD.*今日： +\$1.*本月： +\$2.*My balance： +Custom/s,
    );
    assert.match(
        cardDetailLines(card, NOW, en).join(" "),
        /kind: balance.*Balance: +5 USD.*Today:.*This month:/,
    );
    assert.equal(card.windows[0].name, "Balance");
});

test("metered windows put exact amounts below the reset row before estimates", () => {
    const card = {
        provider: "demo",
        windows: [
            {
                name: "5h",
                used: 40,
                amount: 4,
                limit: 10,
                unit: "credits",
                resetsAt: new Date(NOW + 3600000).toISOString(),
            },
            { name: "7d", used: 0, amount: 0, limit: 50 },
        ],
    };
    for (const s of [zh, en]) {
        const lines = cardDetailLines(card, NOW, s);
        const first = lines.findIndex((line) => line.startsWith("▸ 5h"));
        assert.match(lines[first], /60%.*\(.+\)$/);
        assert.equal(lines[first + 1], `  ${s.amount(4, 10, "credits")}`);
        assert.equal(
            lines[lines.findIndex((line) => line.includes("7d")) + 1],
            `  ${s.amount(0, 50, "")}`,
        );
        const stale = cardDetailLines(
            { ...card, error: "offline" },
            NOW,
            s,
            (tone, text) => `${tone}${text}`,
        );
        assert.ok(stale.includes(`muted  ${s.amount(4, 10, "credits")}`));
    }
});

test("windowRemaining: unlimited/wallet/out-of-range/remaining precedence", () => {
    assert.equal(windowRemaining({ unlimited: true }), Infinity);
    assert.equal(windowRemaining({ unlimited: true, text: true }), Infinity);
    assert.equal(windowRemaining({ display: "Unlimited" }), undefined);
    assert.equal(windowRemaining({ balance: 5 }), undefined); // wallet without a limit: used is not a percentage
    assert.equal(windowRemaining({ used: 120 }), undefined);
    assert.equal(windowRemaining({ used: -3 }), undefined);
    assert.equal(windowRemaining({ used: 40, remaining: 7 }), 7);
    assert.equal(windowRemaining({ used: 40 }), 60);
    assert.equal(
        windowRemaining({ balance: 5, limit: 10, amount: 4, used: 40 }),
        60,
    );
    assert.equal(windowRemaining({ amount: 4, limit: 10 }), undefined); // no used/remaining: never fabricate a reading
});

test("a standalone quota group is visible without becoming an account limit", () => {
    const group = {
        name: "Weekly",
        group: true,
        aside: true,
        used: 90,
        resetsAt: new Date(NOW + 3600000).toISOString(),
    };
    const [card] = parseCards({
        data: [{ provider: "demo", windows: [group] }],
    });
    const reading = cardReading(card, NOW);
    assert.equal(reading.limiting, undefined);
    assert.equal(reading.alert, false);
    assert.match(
        footerLabel(card, NOW, en),
        /Weekly .*10% left · resets in 1h/,
    );
    assert.match(compactLabel(card, reading, zh), /额度组 .*10% 1h\/7d/);
    assert.match(cardDetailLines(card, NOW, en).join(" "), /10% left/);
    for (const other of [{ used: 20 }, { used: 0, notReadSince: "reset" }]) {
        assert.equal(
            cardReading({ ...card, windows: [group, other] }, NOW).percent,
            windowRemaining(other),
        );
    }
    const multi = {
        ...card,
        windows: [group, { ...group, name: "Daily", used: 95, alertAt: 95 }],
    };
    assert.match(footerLabel(multi, NOW, en), /Daily ×2 .*5% left.*⚠/);
    assert.match(
        compactLabel(multi, cardReading(multi, NOW), zh),
        /额度组 ×2 .*5%/,
    );
    assert.match(
        cardDetailLines(multi, NOW, en).join(" "),
        /Group usage reached 95%/,
    );
    assert.equal(cardReading({ ...multi, asOf: "old" }, NOW).alert, false);
    for (const windows of [
        [{ ...group, group: false }],
        [{ ...group, lane: "special" }],
    ]) {
        assert.equal(cardReading({ ...card, windows }, NOW).percent, undefined);
    }
});

test("cardReading: bottleneck minimum; lane/text rows excluded", () => {
    const card = {
        provider: "c1",
        windows: [
            { name: "5h", used: 10 },
            { name: "7d", used: 98 },
            { name: "lane", used: 0, lane: "image" },
            { name: "today", text: true, used: 0 },
        ],
    };
    const reading = cardReading(card, NOW);
    assert.equal(reading.percent, 2);
    assert.equal(reading.stale, false);
    assert.equal(reading.alert, true); // 2% ≤ 25% threshold
});

test("footerLabel: balance text, bottleneck percent with reset, stale marker", () => {
    const wallet = { provider: "chan-b", name: "Wallet", balance: "$12.34" };
    assert.equal(footerLabel(wallet, NOW, zh), "Wallet $12.34");
    const later = Date.parse("2026-12-23T13:00:00Z"); // readAt 14.5h old → aged out
    const plan = {
        provider: "chan-a/sub-x",
        name: "Demo Card",
        readAt: "2026-12-22T22:27:43Z",
        windows: [
            { name: "Team", used: 95.02, resetsAt: "2026-12-23T16:00:00Z" },
        ],
    };
    assert.equal(
        footerLabel(plan, later, zh),
        "Demo Card ▏░░░░░░░ 剩 4.98% · 3 小时后重置（旧）",
    );
    const unknown = {
        provider: "x",
        name: "X",
        windows: [{ name: "?", display: "?" }],
    };
    assert.equal(footerLabel(unknown, NOW, zh), "X 读数未知");
    const held = {
        provider: "y",
        name: "Y",
        held: true,
        windows: [{ used: 0 }],
    };
    assert.equal(footerLabel(held, NOW, zh), "Y 停派");
});

test("tierTone / bar: D-Hub bands and block glyphs", () => {
    assert.equal(tierTone(undefined), "muted");
    assert.equal(tierTone(Infinity), "success");
    assert.equal(tierTone(60), "success");
    assert.equal(tierTone(30), "warning");
    assert.equal(tierTone(10), "error");
    assert.equal(bar(100), "████████");
    assert.equal(bar(50), "████░░░░");
    assert.equal(bar(4.98), "▏░░░░░░░"); // tiny-but-nonzero stays visible
    assert.equal(bar(0), "░░░░░░░░");
    assert.equal(bar(Infinity), "∞∞∞");
});

test("window rows align by terminal cells with a single space before local time", () => {
    const resetsAt = new Date(NOW + 3600000).toISOString();
    const card = {
        provider: "demo",
        windows: [
            { name: "5h", remaining: 100, resetsAt, display: "extra" },
            { name: "每周额度", remaining: 9.25, resetsAt },
            {
                name: "Daily",
                remaining: 38,
                resetsAt: new Date(NOW + 12 * 3600000).toISOString(),
            },
        ],
    };
    for (const s of [zh, en]) {
        const tones: string[] = [];
        const rows = cardDetailLines(card, NOW, s, (tone, text) => {
            tones.push(tone);
            return text;
        }).filter((line) => line.includes(" ("));
        assert.equal(rows.length, 3);
        const reset = s.resetCountdown(s === zh ? "1 小时" : "1h");
        assert.ok(rows[1].includes(`${reset} (`));
        assert.ok(
            rows.every(
                (line) => /\S \(/u.test(line) && line === line.trimEnd(),
            ),
        );
        for (const marker of [/█/, /\(/]) {
            assert.equal(
                new Set(
                    rows.map((line) =>
                        visibleWidth(line.slice(0, line.search(marker))),
                    ),
                ).size,
                1,
            );
        }
        assert.deepEqual(tones, [
            "success",
            "error",
            "accent",
            "warning",
            "error",
        ]);
        const stale = cardDetailLines(
            { ...card, error: "old" },
            NOW,
            s,
            (tone) => tone,
        );
        assert.equal(stale.filter((line) => line === "muted").length, 3);
    }
});

test("compact footer and details agree on the limiting window and local reset", () => {
    const card = {
        provider: "demo",
        name: "Demo",
        readAt: new Date(NOW - 180000).toISOString(),
        windows: [
            { name: "Extra", used: 100, aside: true },
            { name: "5 hours", used: 62 },
            {
                name: "7 days",
                used: 62,
                resetsAt: new Date(NOW + 6.5 * 86400000).toISOString(),
            },
        ],
    };
    assert.equal(
        compactLabel(card, cardReading(card, NOW), zh),
        "Demo ███░░░░░ 38% 6.5d/7d",
    );
    const lines = cardDetailLines(card, NOW, en);
    assert.ok(lines.some((l) => l.includes("3m ago")));
    const local = new Date(NOW + 6.5 * 86400000).toLocaleString("en-US", {
        dateStyle: "short",
        timeStyle: "short",
    });
    assert.ok(
        lines.some(
            (l) =>
                l.startsWith("▸ 7 days") &&
                l.includes("resets in 6.5d") &&
                l.includes(local),
        ),
    );
    assert.equal(
        windowRemaining({ used: 0, notReadSince: "reset" }),
        undefined,
    );
});

test("compact product name is independent of channel position", () => {
    const resetsAt = new Date(NOW + 5.8 * 86400000).toISOString();
    for (const name of [
        "DemoHub · Product",
        "Product · DemoHub",
        "Remote: Product · DemoHub",
    ]) {
        const card = {
            provider: "demo-hub/product",
            name,
            windows: [{ name: "Weekly", used: 62, resetsAt }],
        };
        assert.equal(
            compactLabel(card, cardReading(card, NOW), en),
            "Product ███░░░░░ 38% 5.8d/7d",
        );
        assert.ok(footerLabel(card, NOW, en).startsWith(name));
    }
    const wallet = {
        provider: "relay/sub",
        from: "DemoHub",
        name: "Product",
        balance: "$12",
    };
    for (const name of ["Product", "Product · DemoHub", "DemoHub · Product"]) {
        assert.equal(
            compactLabel({ ...wallet, name }, cardReading(wallet)),
            "Product $12",
        );
    }
    const unnamed = { provider: "relay/product", balance: "$12" };
    assert.equal(compactLabel(unnamed, cardReading(unnamed)), "product $12");
});

test("compact resets only pair known periods with a real countdown", () => {
    const resetsAt = new Date(NOW + 1800000).toISOString();
    const render = (name: string, reset?: string) => {
        const card = {
            provider: "demo/plan",
            name: "Plan · Tier",
            windows: [{ name, used: 50, resetsAt: reset }],
        };
        return compactLabel(card, cardReading(card, NOW), zh);
    };
    assert.equal(render("5 hours", resetsAt), "Plan ████░░░░ 50% 30m/5h");
    assert.equal(render("Team", resetsAt), "Plan ████░░░░ 50% ↻30m");
    assert.equal(render("7d"), "Plan ████░░░░ 50% 7d");
});

test("gateway balance projections and credit expiry are distinct and hidden when stale", () => {
    const time = new Date(NOW + 3600000).toISOString();
    const [card] = parseCards({
        data: [
            {
                provider: "demo",
                balanceTrend: { runsOut: time },
                windows: [
                    {
                        used: 75,
                        runsOut: 20,
                        runsOutAt: time,
                        unit: "credits",
                        group: true,
                        alertAt: 70,
                    },
                ],
            },
        ],
    });
    const lines = cardDetailLines(card, NOW, en).join(" ");
    assert.match(lines, /Expiring in 1h: 20 credits/);
    assert.match(lines, /Balance projected to run out in 1h/);
    assert.match(lines, /Group usage reached 70%/);
    assert.doesNotMatch(
        cardDetailLines({ ...card, error: "old" }, NOW, en).join(" "),
        /projected|⚠/,
    );
});

test("alert: expiration within horizon, suppressed when stale", () => {
    const burning = {
        provider: "p",
        name: "P",
        windows: [
            {
                name: "w",
                used: 10,
                runsOut: 100,
                runsOutAt: "2026-12-25T04:00:00Z",
            },
        ],
    };
    assert.equal(cardReading(burning, NOW).alert, true);
    const sameAsReset = {
        provider: "p",
        windows: [
            {
                used: 10,
                runsOut: 100,
                runsOutAt: "2026-12-23T06:00:00Z",
                resetsAt: "2026-12-23T06:00:00Z",
            },
        ],
    };
    assert.equal(cardReading(sameAsReset, NOW).alert, false); // runsOut == reset: not a burn-out signal
    const staleBurning = { ...burning, error: "x" };
    assert.equal(cardReading(staleBurning, NOW).alert, false);
});

test("isFreePlan: plan/provider/name keywords", () => {
    assert.equal(isFreePlan({ provider: "chan", plan: "Free Trial" }), true);
    assert.equal(isFreePlan({ provider: "freebox" }), true);
    assert.equal(isFreePlan({ provider: "chan", name: "体验版" }), true);
    assert.equal(isFreePlan({ provider: "chan", plan: "Pro" }), false);
});

test("pickStrings: LC_ALL/LC_MESSAGES/LANG then ICU locale; zh* → Chinese, else English", () => {
    assert.equal(pickStrings({}, "zh-CN"), zh);
    assert.equal(pickStrings({}, "en-US"), en);
    assert.equal(pickStrings({ LANG: "zh_TW.UTF-8" }, "en-US"), zh);
    assert.equal(
        pickStrings(
            { LANG: "en_US.UTF-8", LC_MESSAGES: "zh_CN.UTF-8" },
            "en-US",
        ),
        zh,
    );
    assert.equal(pickStrings({ LC_ALL: "C" }, "zh-CN"), en); // LC_ALL wins over ICU
    assert.equal(pickStrings({}, ""), en); // empty resolved locale falls back to English
});

test("strings: English footer and detail keep the same semantics", () => {
    const plan = {
        provider: "chan-a/sub-x",
        name: "Demo Card",
        readAt: "2026-12-22T22:27:43Z",
        windows: [
            { name: "Team", used: 95.02, resetsAt: "2026-12-23T16:00:00Z" },
        ],
    };
    const later = Date.parse("2026-12-23T13:00:00Z");
    assert.equal(
        footerLabel(plan, later, en),
        "Demo Card ▏░░░░░░░ 4.98% left · resets in 3h (stale)",
    );
    const held = {
        provider: "y",
        name: "Y",
        held: true,
        windows: [{ used: 0 }],
    };
    assert.equal(footerLabel(held, NOW, en), "Y paused");
    const lines = cardDetailLines(plan, later, en);
    assert.ok(lines.some((l) => l.startsWith("read at: ")));
    assert.ok(lines.some((l) => l.startsWith("▸ Team: ")));
    assert.ok(lines.some((l) => l.includes("resets in 3h")));
});

test("matchCard: duplicate providers prefer the healthy card with readings", () => {
    const cards = parseCards({
        data: [
            { provider: "dup/plan", error: "no window", windows: [] },
            {
                provider: "dup/plan",
                readAt: "2026-12-23T07:29:13Z",
                windows: [{ name: "Team", used: 96.28 }],
            },
        ],
    });
    assert.equal(matchCard(cards, "dup/plan/alias")?.windows?.[0]?.used, 96.28);
    assert.equal(matchCard(cards, "other/model"), undefined);
    const onlyErrored = parseCards({
        data: [{ provider: "dup/plan", error: "no window", windows: [] }],
    });
    assert.equal(matchCard(onlyErrored, "dup/plan/alias")?.error, "no window");
});
