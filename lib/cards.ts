/**
 * Reading and parsing Magpie quota cards.
 *
 * Single data source: `GET {root}/v1/magpie/quotas/cards` → `{ data: Card[] }`.
 * Parsing follows pi-tsgw extensions/magpie/data.ts semantics, trimmed to a
 * field whitelist: `provider` is the card identity — cards missing it are
 * skipped; a malformed top-level shape fails loudly instead of passing as an
 * empty success. Readings with invalid types degrade to unknown, never to a
 * fabricated 0 or 100%.
 */

import { trackReadings } from "./history.ts";
import { S } from "./i18n.ts";

export interface MagpieWindow {
    name?: string;
    used?: number;
    remaining?: number;
    display?: string;
    text?: boolean;
    unlimited?: boolean;
    group?: boolean;
    alertAt?: number;
    startsAt?: string;
    period?: number;
    aside?: boolean;
    lane?: string;
    extra?: boolean;
    free?: boolean;
    balance?: number;
    balanceText?: string;
    unit?: string;
    amount?: number;
    limit?: number;
    spent?: number;
    resetsAt?: string;
    runsOut?: number;
    notReadSince?: string;
    runsOutAt?: string;
    rolls?: boolean;
    capacity?: number;
    routedTokens?: number;
    apiValue?: number;
    samples?: { at: number; left: number }[];
}

export interface MagpieCard {
    provider: string;
    name?: string;
    user?: string;
    plan?: string;
    from?: string;
    kind?: string;
    lastServedAt?: string;
    balanceRunsOut?: string;
    trendCurrency?: string;
    perDay?: number;
    balancePoints?: number[];
    parts?: { label?: string; text: string }[];
    sharedBalance?: string;
    previousLimit?: string;
    readAt?: string;
    asOf?: string;
    error?: string;
    balance?: string;
    windows?: MagpieWindow[];
    held?: boolean;
    needsAccessKey?: boolean;
}

export class MagpieDataError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "MagpieDataError";
    }
}

export const isRec = (v: unknown): v is Record<string, unknown> =>
    typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined =>
    typeof v === "string" && v.trim() ? v.trim() : undefined;
const num = (v: unknown): number | undefined =>
    typeof v === "number" && Number.isFinite(v) ? v : undefined;
const bool = (v: unknown): boolean | undefined =>
    typeof v === "boolean" ? v : undefined;

// Window whitelist decoded from a table: name → expected JSON kind.
const WINDOW_KINDS = {
    name: "str",
    display: "str",
    balanceText: "str",
    unit: "str",
    notReadSince: "str",
    resetsAt: "str",
    runsOutAt: "str",
    lane: "str",
    text: "bool",
    unlimited: "bool",
    group: "bool",
    aside: "bool",
    extra: "bool",
    free: "bool",
    balance: "num",
    amount: "num",
    limit: "num",
    spent: "num",
    runsOut: "num",
    alertAt: "num",
    startsAt: "str",
    period: "num",
    used: "num",
    remaining: "num",
    rolls: "bool",
} as const satisfies Partial<
    Record<keyof MagpieWindow, "str" | "bool" | "num">
>;
const DECODERS = { str, bool, num } as const;
// Flags that change how a numeric reading must be interpreted: when wrongly typed,
// used=0 would silently read as 100% remaining, so used/remaining degrade together.
const READING_DEPENDENT_FLAGS = [
    "text",
    "unlimited",
    "extra",
    "lane",
    "balance",
] as const;

function parseWindow(value: unknown): MagpieWindow {
    if (!isRec(value)) return {};
    const w: MagpieWindow = {};
    const readingsUnknown = READING_DEPENDENT_FLAGS.some(
        (key) =>
            value[key] !== undefined &&
            DECODERS[WINDOW_KINDS[key]](value[key]) === undefined,
    );
    for (const [key, kind] of Object.entries(WINDOW_KINDS)) {
        const decoded = DECODERS[kind](value[key]);
        if (decoded === undefined) continue;
        if (readingsUnknown && (key === "used" || key === "remaining"))
            continue;
        (w as Record<string, unknown>)[key] = decoded;
    }
    decodeEstimates(w, value);
    return w;
}

function decodeEstimates(
    w: MagpieWindow,
    { holds, spend }: Record<string, unknown>,
) {
    // Carried or frozen estimates do not describe this reading.
    if (isRec(holds) && !holds.prevAt && !holds.asOf) {
        w.capacity = num(holds.tokens);
        if (isRec(holds.routed)) w.routedTokens = num(holds.routed.tokens);
        if (holds.priced === true) w.apiValue = num(holds.cost);
    }
    if (isRec(spend)) w.apiValue = num(spend.cost) ?? w.apiValue;
}

function balanceParts(value: unknown) {
    if (!Array.isArray(value)) return [];
    return value.filter(isRec).flatMap((part) => {
        const text = str(part.text);
        return text && !part.error ? [{ label: str(part.label), text }] : [];
    });
}

function parseCard(value: unknown): MagpieCard | undefined {
    if (!isRec(value)) return;
    const provider = str(value.provider);
    if (!provider) return; // no identity → cannot be matched to a model, skip
    const card: MagpieCard = { provider };
    const split = balanceParts(value.balanceSplit);
    card.parts = split.length ? split : balanceParts(value.balanceParts);
    card.sharedBalance = str(value.sharedBalance);
    if (isRec(value.balanceTrend)) {
        const points = value.balanceTrend.points;
        if (Array.isArray(points))
            card.balancePoints = points
                .filter(isRec)
                .map((p) => num(p.amount))
                .filter((n) => n !== undefined)
                .slice(-12);
        card.perDay = num(value.balanceTrend.perDay);
        card.balanceRunsOut = str(value.balanceTrend.runsOut);
        card.trendCurrency = str(value.balanceTrend.currency);
    }
    for (const key of [
        "name",
        "user",
        "plan",
        "from",
        "kind",
        "lastServedAt",
        "readAt",
        "asOf",
        "error",
        "balance",
    ] as const) {
        const text = str(value[key]);
        if (text !== undefined) card[key] = text;
    }
    const held = bool(value.held);
    if (held !== undefined) card.held = held;
    const needsAccessKey = bool(value.needsAccessKey);
    if (needsAccessKey !== undefined) card.needsAccessKey = needsAccessKey;
    if (Array.isArray(value.windows))
        card.windows = value.windows.map(parseWindow);
    return card;
}

/** Throws MagpieDataError when top-level `data` is missing or not an array; skips identity-less cards. */
export function parseCards(payload: unknown): MagpieCard[] {
    if (!isRec(payload) || !Array.isArray(payload.data))
        throw new MagpieDataError(S.invalidCards);
    const cards: MagpieCard[] = [];
    for (const item of payload.data) {
        const card = parseCard(item);
        if (card) cards.push(card);
    }
    return cards;
}

/** Statusline may omit accounts. Never infer identity from order or a partial name. */
export async function lastActivity(
    card: MagpieCard,
    peers: MagpieCard[],
    scope: { root: string; key: string; signal: AbortSignal },
) {
    if (card.lastServedAt || card.kind === "balance" || !card.windows?.length)
        return card.lastServedAt;
    const matches = (other: Record<string, unknown> | MagpieCard) =>
        other.provider === card.provider &&
        other.user === card.user &&
        other.from === card.from &&
        (!card.kind || other.kind === card.kind);
    if (peers.filter(matches).length !== 1) return;
    const query = new URLSearchParams({ format: "json", only: card.provider });
    try {
        const res = await fetch(`${scope.root}/v1/magpie/statusline?${query}`, {
            headers: {
                Authorization: `Bearer ${scope.key}`,
                Accept: "application/json",
            },
            redirect: "error",
            signal: AbortSignal.any([scope.signal, AbortSignal.timeout(3000)]),
        });
        if (!res.ok) return;
        const body: unknown = await res.json();
        if (!isRec(body) || !Array.isArray(body.accounts)) return;
        const accounts = body.accounts.filter(isRec).filter(matches);
        if (accounts.length !== 1) return;
        const time = str(accounts[0].lastServedAt);
        if (time && Date.parse(time) <= Date.now()) return time;
    } catch {
        // Activity is optional. The card remains usable without it.
        return;
    }
}

export interface CardsSnapshot {
    cards?: MagpieCard[];
    error?: string;
    at: number;
}

const TTL = 60_000;
interface CardCache {
    root: string;
    key: string;
    snapshot?: CardsSnapshot;
    pending?: Promise<CardsSnapshot>;
}
let active: CardCache | undefined;

/**
 * Read cards: 60s TTL, concurrent-call dedup, and on failure keep the previous
 * readings while recording this failure in `error`. Re-fetch on `force` or when
 * the TTL expires; a cache from old credentials never leaks into a new gateway.
 */
export async function readCards(
    root: string,
    key: string,
    force = false,
): Promise<CardsSnapshot> {
    if (active?.root !== root || active.key !== key) active = { root, key };
    const cache = active;
    if (cache.pending) return cache.pending;
    const previous = cache.snapshot;
    if (!force && previous && Date.now() - previous.at < TTL) return previous;
    cache.pending = (async () => {
        let next: CardsSnapshot;
        try {
            const res = await fetch(`${root}/v1/magpie/quotas/cards`, {
                headers: {
                    Authorization: `Bearer ${key}`,
                    Accept: "application/json",
                },
                signal: AbortSignal.timeout(5_000),
                redirect: "error",
            });
            if (!res.ok) throw new MagpieDataError(S.httpFailed(res.status));
            next = { cards: parseCards(await res.json()), at: Date.now() };
            trackReadings(next.cards ?? [], previous?.cards ?? [], next.at);
        } catch (error) {
            const message =
                error instanceof MagpieDataError
                    ? error.message
                    : S.queryFailed;
            const cards = previous?.cards?.map((card) => ({
                ...card,
                error: card.error ?? message,
            }));
            next = { cards, error: message, at: Date.now() };
        }
        cache.snapshot = next;
        return next;
    })().finally(() => {
        cache.pending = undefined;
    });
    return cache.pending;
}
