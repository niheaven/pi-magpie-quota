import { isRec, type MagpieCard, type MagpieWindow } from "./cards.ts";
import type { RouteScope } from "./route.ts";

const seconds = (date: unknown) =>
    typeof date === "string" ? Math.floor(Date.parse(date) / 1000) : NaN;

function restore(w: MagpieWindow, input: unknown) {
    const first = w.samples?.[0];
    if (!first || !Array.isArray(input) || w.rolls) return;
    const reset = seconds(w.resetsAt);
    const earlier: { at: number; left: number }[] = [];
    for (const point of input.filter(isRec)) {
        if (seconds(point.resetsAt) !== reset) continue;
        const at = seconds(point.at) * 1000;
        const left = point.left;
        if (
            !(at < Math.floor(first.at / 1000) * 1000) ||
            typeof left !== "number" ||
            !(left >= 0 && left <= 100)
        )
            continue;
        if (at <= (earlier.at(-1)?.at ?? 0)) continue;
        if (w.startsAt && at < Date.parse(w.startsAt)) continue;
        const start = seconds(point.start);
        if (start <= at / 1000 && typeof point.start === "string")
            w.startsAt ??= point.start;
        earlier.push({ at, left });
    }
    if (!earlier.length) return false;
    w.samples = [...earlier, ...(w.samples ?? [])].slice(-12);
    return true;
}

/** History identifies accounts by provider and lowercased user only. */
export async function restoreHistory(
    card: MagpieCard,
    cards: MagpieCard[],
    scope: RouteScope,
) {
    const user = card.user?.toLowerCase() ?? "";
    const same = (c: MagpieCard) =>
        c.provider === card.provider && (c.user?.toLowerCase() ?? "") === user;
    if (cards.filter(same).length !== 1) return;
    const query = new URLSearchParams({ provider: card.provider, days: "1" });
    if (user) query.set("user", user);
    try {
        const res = await fetch(
            `${scope.root}/v1/magpie/quotas/history?${query}`,
            {
                headers: {
                    Authorization: `Bearer ${scope.key}`,
                    Accept: "application/json",
                },
                redirect: "error",
                signal: AbortSignal.any([
                    scope.signal,
                    AbortSignal.timeout(3000),
                ]),
            },
        );
        if (!res.ok) return;
        const body: unknown = await res.json();
        if (scope.signal.aborted || !isRec(body) || !Array.isArray(body.data))
            return;
        const matches = body.data
            .filter(isRec)
            .filter(
                (c) =>
                    c.provider === card.provider &&
                    typeof c.user === "string" &&
                    c.user.toLowerCase() === user,
            );
        if (matches.length !== 1 || !Array.isArray(matches[0].lines)) return;
        const lines = matches[0].lines.filter(isRec);
        let restored = false;
        for (const w of card.windows ?? []) {
            if (
                !w.name ||
                card.windows?.filter((other) => other.name === w.name)
                    .length !== 1
            )
                continue;
            const found = lines.filter((line) => line.name === w.name);
            if (found.length === 1 && restore(w, found[0].points))
                restored = true;
        }
        return restored;
    } catch {
        // Older gateways and restricted keys may only provide live readings.
    }
}
