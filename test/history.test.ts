import assert from "node:assert/strict";
import test from "node:test";
import { type MagpieCard, parseCards } from "../lib/cards.ts";
import { cardDetailLines } from "../lib/format.ts";
import { trackReadings } from "../lib/history.ts";
import { en, zh } from "../lib/i18n.ts";

const now = Date.parse("2026-01-01T12:00:00Z");
const iso = (minutes: number) => new Date(now + minutes * 60000).toISOString();

test("gateway estimates distinguish routed tokens, capacity, API value and daily burn", () => {
    const [card] = parseCards({
        data: [
            {
                provider: "demo",
                balanceTrend: { perDay: 1.25, currency: "€" },
                windows: [
                    {
                        holds: {
                            tokens: 12000,
                            routed: { tokens: 3000 },
                            priced: false,
                            cost: 999,
                        },
                    },
                    { spend: { cost: 43.25 } },
                    { holds: { tokens: 999, prevAt: iso(-20) } },
                    { holds: { tokens: "999" }, spend: { cost: -999 } },
                ],
            },
        ],
    });
    const text = cardDetailLines(card, now, en).join(" ");
    assert.match(text, /Daily spend €1.25/);
    assert.match(text, /12,000 tokens · Routed by gateway 3,000 tokens/);
    assert.match(text, /Window at API prices \$43.25/);
    assert.doesNotMatch(text, /999/);
    assert.doesNotMatch(
        cardDetailLines({ ...card, error: "offline" }, now, en).join(" "),
        /tokens|Daily spend|API prices/,
    );
});

function sample(
    minutes: number,
    remaining: number,
    previous: MagpieCard[] = [],
    reset = 60,
    user = "one",
) {
    const card = {
        provider: "demo",
        user,
        readAt: iso(minutes),
        windows: [
            { name: "5h", remaining: 50, resetsAt: iso(90) },
            { name: "7d", remaining, resetsAt: iso(reset) },
        ],
    };
    trackReadings([card], previous, now);
    return card;
}

test("deltas and switch survive duplicate reads, forecasts need three decreasing points in one cycle", () => {
    const a = sample(-10, 60);
    const b = sample(-5, 40, [a]);
    const duplicate = sample(-5, 40, [b]);
    const details = (c: MagpieCard) => cardDetailLines(c, now, zh).join(" ");
    assert.match(details(duplicate), /5h → 7d.*↓20 个百分点/);
    assert.ok(!details(duplicate).includes(zh.projected));
    const c = sample(0, 20, [duplicate]);
    assert.ok(details(c).includes(zh.projected));
    assert.doesNotMatch(
        cardDetailLines(c, now + 3600000, zh).join(" "),
        /近期用量|个百分点/,
    );
    assert.ok(
        !details({
            ...c,
            windows: c.windows.map((w) => ({ ...w, rolls: true })),
        }).includes(zh.projected),
    );
    assert.ok(details(sample(0, 39, [duplicate], 60)).includes(zh.projected));
    assert.ok(
        details(sample(0, 39, [sample(-5, 40, [sample(-10, 41)])])).includes(
            zh.lasting,
        ),
    );
    for (const c of [
        sample(0, 20, [b], 120),
        sample(0, 20, [b], 60, "two"),
        sample(0, 20, [b, b]),
    ]) {
        assert.doesNotMatch(details(c), /个百分点|近期用量/);
    }
});
