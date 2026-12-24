import type { MagpieCard, MagpieWindow } from "./cards.ts";
import { cardReading, windowRemaining } from "./format.ts";

function uniqueBy<T>(items: T[], key: (item: T) => string) {
    const result = new Map<string, T | undefined>();
    for (const item of items) {
        const id = key(item);
        result.set(id, result.has(id) ? undefined : item);
    }
    return result;
}

const cardId = (c: MagpieCard) =>
    JSON.stringify([c.provider, c.from, c.user, c.kind, c.plan]);
const windowId = (w: MagpieWindow) =>
    JSON.stringify([w.name, w.lane, w.extra, w.aside]);

function samples(
    w: MagpieWindow,
    old: MagpieWindow | undefined,
    at: number,
    now: number,
) {
    const left = windowRemaining(w);
    if (
        left === undefined ||
        !Number.isFinite(left) ||
        !(Date.parse(w.resetsAt ?? "") > now)
    )
        return;
    const points = old?.resetsAt === w.resetsAt ? (old?.samples ?? []) : [];
    const last = points.at(-1);
    if (last && at < last.at) return;
    if (last && at === last.at) return last.left === left ? points : undefined;
    return [...points.slice(-11), { at, left }];
}

/** Only join unambiguous cards and windows in the same credential cache. */
export function trackReadings(
    cards: MagpieCard[],
    previous: MagpieCard[],
    now: number,
) {
    const prior = uniqueBy(previous, cardId);
    for (const [id, card] of uniqueBy(cards, cardId)) {
        if (!card) continue;
        const reading = cardReading(card, now);
        const at = Date.parse(card.readAt ?? "");
        if (reading.stale || reading.percent === undefined || !(at <= now))
            continue;
        const old = prior.get(id);
        const before = old && cardReading(old, now);
        if (before?.stale) continue;
        const name = before?.limiting?.name;
        if (
            name &&
            reading.limiting?.name &&
            name !== reading.limiting.name &&
            at > Date.parse(old?.readAt ?? "")
        )
            card.previousLimit = name;
        if (old?.readAt === card.readAt)
            card.previousLimit = old?.previousLimit;
        const windows = uniqueBy(old?.windows ?? [], windowId);
        for (const [key, w] of uniqueBy(card.windows ?? [], windowId)) {
            if (!w) continue;
            const priorWindow = windows.get(key);
            w.samples = samples(w, priorWindow, at, now);
            if (priorWindow?.resetsAt === w.resetsAt)
                w.startsAt ??= priorWindow?.startsAt;
        }
    }
}
