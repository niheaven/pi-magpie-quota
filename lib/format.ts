/**
 * Pure card-to-text projection: model matching, bottleneck reading, footer label
 * and detail lines. No fetching, no fabricated readings; semantics follow
 * pi-tsgw extensions/magpie/{summary,view}.ts.
 */
import { visibleWidth } from "@earendil-works/pi-tui";
import type { MagpieCard, MagpieWindow } from "./cards.ts";
import { en, gatewayLabel, S, type Strings } from "./i18n.ts";

/**
 * A model belongs to the card whose `provider/` is the longest prefix of its id.
 * The gateway may list the same provider twice (one card carrying this round's
 * error, one healthy); prefer a card without an error that has readings.
 */
export function matchCard(
    cards: readonly MagpieCard[],
    modelId: string,
): MagpieCard | undefined {
    let best: MagpieCard[] = [];
    let bestLen = 0;
    for (const card of cards) {
        if (!modelId.startsWith(`${card.provider}/`)) continue;
        if (card.provider.length > bestLen) {
            bestLen = card.provider.length;
            best = [card];
        } else if (card.provider.length === bestLen) {
            best.push(card);
        }
    }
    if (!best.length) return;
    return (
        best.find((c) => !c.error && (c.windows?.length ?? 0) > 0) ??
        best.find((c) => !c.error) ??
        best[0]
    );
}

/** Preserve all readings in gateway order, or one diagnostic if a provider has none. */
export function visibleCards(cards: readonly MagpieCard[]): MagpieCard[] {
    const readable = new Set<MagpieCard>();
    const providers = new Set<string>();
    for (const card of cards) {
        if (
            card.balance ||
            card.windows?.some(
                (w) =>
                    walletText(w) !== undefined ||
                    windowRemaining(w) !== undefined,
            )
        ) {
            readable.add(card);
            providers.add(card.provider);
        }
    }
    return cards.filter((card) => {
        if (providers.has(card.provider)) return readable.has(card);
        providers.add(card.provider);
        return true;
    });
}

function isText(w: MagpieWindow) {
    return w.text || w.unit === "text";
}

/** Window remaining percent; Infinity = unlimited, undefined = unknown (a wallet without a limit has no percentage). */
export function windowRemaining(window: MagpieWindow): number | undefined {
    if (window.notReadSince) return;
    if (window.unlimited) return Infinity;
    if (isText(window)) return;
    if (
        (window.balance !== undefined || window.balanceText) &&
        !(window.limit !== undefined && window.limit > 0)
    )
        return;
    const used = window.used;
    if (used !== undefined && (used < 0 || used > 100)) return;
    const remaining =
        window.remaining ?? (used === undefined ? undefined : 100 - used);
    if (remaining === undefined || remaining < 0 || remaining > 100) return;
    return remaining;
}

export interface CardReading {
    percent?: number;
    groupCount?: number;
    groupWindow?: MagpieWindow;
    limiting?: MagpieWindow;
    resetsInMs?: number;
    stale: boolean;
    alert: boolean;
}

const STALE_READ_HOURS = 14;
const EXPIRY_HORIZON_MS = 7 * 86_400_000; // D-Hub: runsOut only matters within one week
const ALERT_REMAIN_PCT = 25;
const FREE_PLAN_WORDS = ["free", "trial", "免费", "试用", "體驗", "体验"];

/** Bottleneck reading: only when every limiting window is interpretable (take the minimum); partly unknown means unknown. */
export function cardReading(card: MagpieCard, now = Date.now()): CardReading {
    const readAt = card.readAt ? Date.parse(card.readAt) : Number.NaN;
    const agedOut =
        Number.isFinite(readAt) && now - readAt > STALE_READ_HOURS * 3_600_000;
    const stale = Boolean(card.error || card.asOf) || agedOut;
    if (card.held || card.needsAccessKey) return { stale, alert: false };
    // Independent lanes and extra-spend rows are not the account's shared limit.
    const windows = (card.windows ?? []).filter(shared);
    if (!windows.length) return groupReading(card, stale, now);
    const percents = windows.map(windowRemaining);
    const percent = percents.every((p) => p !== undefined)
        ? Math.min(...percents)
        : undefined;
    const limiting =
        percent === undefined
            ? undefined
            : windows
                  .filter((_, i) => percents[i] === percent)
                  .sort((a, b) => resetTime(a, now) - resetTime(b, now))[0];
    const at = limiting && resetTime(limiting, now);
    return {
        percent,
        limiting,
        stale,
        resetsInMs: at && Number.isFinite(at) ? at - now : undefined,
        alert: !stale && hasAlert(card, now),
    };
}

// A custom group can have a reading without limiting the account.
function groupReading(
    card: MagpieCard,
    stale: boolean,
    now: number,
): CardReading {
    const groups = card.windows?.filter(
        (w) =>
            w.group &&
            w.aside &&
            !w.extra &&
            !w.lane &&
            windowRemaining(w) !== undefined,
    );
    if (!groups?.length || balanceText(card)) return { stale, alert: false };
    const alerted = stale ? [] : groups.filter(groupAlert);
    const [groupWindow] = (alerted.length ? alerted : groups).sort(
        (a, b) =>
            (windowRemaining(a) ?? Infinity) -
                (windowRemaining(b) ?? Infinity) ||
            resetTime(a, now) - resetTime(b, now),
    );
    const at = resetTime(groupWindow, now);
    return {
        stale,
        alert: alerted.length > 0,
        groupWindow,
        groupCount: groups.length,
        percent: windowRemaining(groupWindow),
        resetsInMs: Number.isFinite(at) ? at - now : undefined,
    };
}

function shared(w: MagpieWindow) {
    return !w.lane && !w.extra && !w.aside && !isText(w);
}

function resetTime(w: MagpieWindow, now: number) {
    const time = Date.parse(w.resetsAt ?? "");
    return time > now ? time : Infinity;
}

function hasAlert(card: MagpieCard, now: number) {
    return (
        card.windows?.some(
            (w) =>
                groupAlert(w) ||
                (shared(w) && (low(w) || expiry(w, now) !== undefined)),
        ) ?? false
    );
}

function groupSuffix(count = 0) {
    return count > 1 ? ` ×${count}` : "";
}

function groupAlert(w: MagpieWindow) {
    const left = windowRemaining(w);
    if (
        !w.group ||
        !w.alertAt ||
        w.alertAt <= 0 ||
        w.alertAt > 100 ||
        left === undefined ||
        left === Infinity
    )
        return false;
    return (w.used ?? 100 - left) >= w.alertAt;
}

function low(w: MagpieWindow) {
    if (w.group && (w.aside || w.alertAt)) return groupAlert(w);
    return !w.free && (windowRemaining(w) ?? Infinity) <= ALERT_REMAIN_PCT;
}

// RunsOutAt describes expiring credits, independent of the balance trend.
function expiry(w: MagpieWindow, now: number) {
    const at = Date.parse(w.runsOutAt ?? "");
    if (
        !w.free &&
        (w.runsOut ?? 0) > 0 &&
        at > now &&
        at - now < EXPIRY_HORIZON_MS &&
        at !== Date.parse(w.resetsAt ?? "")
    )
        return at - now;
}

/** Round minutes up so an imminent reset never reads as zero. Show hours and days to the nearest tenth. */
function countdown(ms: number, s: Strings): string {
    if (ms < 3_600_000) return `${Math.ceil(ms / 60_000)}${s.minute}`;
    if (ms < 86_400_000)
        return `${Math.round((ms * 10) / 3_600_000) / 10}${s.hour}`;
    return `${Math.round((ms * 10) / 86_400_000) / 10}${s.day}`;
}

function pct(value: number): string {
    const rounded = Math.round(value * 100) / 100;
    return `${rounded}%`;
}

export function cardName(card: MagpieCard): string {
    return card.name ?? card.provider;
}

export type Tone = "success" | "warning" | "error" | "accent" | "muted";

/** Footer dot color from the bottleneck remaining (D-Hub threshold bands). */
export function tierTone(percent: number | undefined): Tone {
    if (percent === undefined) return "muted";
    if (percent === Infinity || percent >= 50) return "success";
    if (percent >= ALERT_REMAIN_PCT) return "warning";
    return "error";
}

export function isFreePlan(card: MagpieCard): boolean {
    const text =
        `${card.plan ?? ""} ${card.provider} ${card.name ?? ""}`.toLowerCase();
    return FREE_PLAN_WORDS.some((word) => text.includes(word));
}

/** Eight cells by default, scaled to the remaining percentage. */
export function bar(remaining: number, width = 8): string {
    if (remaining === Infinity) return "∞".repeat(Math.min(3, width));
    const filled = Math.max(
        0,
        Math.min(width, Math.round((remaining / 100) * width)),
    );
    if (filled === 0 && remaining > 0) return `▏${"░".repeat(width - 1)}`;
    return `${"█".repeat(filled)}${"░".repeat(width - filled)}`;
}

const segments = new Intl.Segmenter();
function short(text: string, max: number, suffix = 0) {
    const clean = text.replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, " ").trim();
    const parts = Array.from(segments.segment(clean), (part) => part.segment);
    if (parts.length <= max) return clean;
    return `${parts.slice(0, max - suffix - 1).join("")}…${parts.slice(parts.length - suffix).join("")}`;
}

function productName(card: MagpieCard) {
    const ids = card.provider.split("/");
    const product = ids.at(-1) || card.provider;
    if (!card.name) return product;
    const normalize = (part: string) =>
        part.toLowerCase().replace(/[\s._-]+/gu, "");
    const parts = card.name.split(/\s*[·|:：/]\s*|\s+[-–—]\s+/u);
    if (parts.length === 1) return card.name;
    const channels = [card.from ?? "", ids[0]].map(normalize);
    const names = parts.filter((part) => !channels.includes(normalize(part)));
    return (
        names.find((part) => normalize(part) === normalize(product)) ??
        (names.join(" · ") || product)
    );
}

function shortWindow(name = "") {
    const period = name
        .trim()
        .toLowerCase()
        .replace(/^(\d+)\s*(?:hours?|小时)$/, "$1h")
        .replace(/^(\d+)\s*(?:days?|天)$/, "$1d")
        .replace(/^(?:weekly|每周|周额度)$/, "7d")
        .replace(/^(?:daily|每日)$/, "1d");
    return /^[1-9]\d*[mhd]$/.test(period) ? period : "";
}

function resetLabel({ limiting, groupWindow, resetsInMs }: CardReading) {
    const period = shortWindow((limiting ?? groupWindow)?.name);
    if (!resetsInMs) return period;
    const left = countdown(resetsInMs, en);
    return period ? `${left}/${period}` : `↻${left}`;
}

function layout(columns: number) {
    if (columns < 60) return { width: 0, max: 8, suffix: 3 };
    if (columns < 90) return { width: 5, max: 12, suffix: 3 };
    return { width: 8, max: 18, suffix: 6 };
}

/** Show the product in the footer. Keep full card names in the browser. */
export function compactLabel(
    card: MagpieCard,
    reading: CardReading,
    s: Strings = S,
    columns = 100,
    count = 1,
) {
    const { width, max, suffix } = layout(columns);
    const name =
        short(productName(card), max, suffix) +
        (count > 1 ? ` ×${count}` : "") +
        (reading.groupWindow
            ? ` ·${s.group}${groupSuffix(reading.groupCount)}`
            : "");
    if (card.held || card.needsAccessKey)
        return `${name} ${card.held ? s.held : s.noKey}`;
    const { percent, stale, alert } = reading;
    let mark = alert ? s.alertMark : "";
    if (stale) mark = s.staleMark;
    if (percent === undefined)
        return `${name} ${short(gatewayLabel(balanceText(card) ?? s.unknown, s), 16)}${mark}`;
    if (percent === Infinity) return `${name} ∞${mark}`;
    const reset =
        !width && reading.resetsInMs
            ? countdown(reading.resetsInMs, en)
            : resetLabel(reading);
    return (
        [name, width ? bar(percent, width) : "", pct(percent), reset]
            .filter(Boolean)
            .join(" ") + mark
    );
}

function balanceText(card: MagpieCard) {
    return (
        card.balance ?? card.windows?.map((w) => walletText(w)).find(Boolean)
    );
}

/** Full quota label for the card browser. */
export function footerLabel(
    card: MagpieCard,
    now = Date.now(),
    s: Strings = S,
): string {
    const { percent, resetsInMs, stale, alert, groupWindow, groupCount } =
        cardReading(card, now);
    const name = groupWindow
        ? `${cardName(card)} · ${gatewayLabel(groupWindow.name ?? s.group, s)}${groupSuffix(groupCount)}`
        : cardName(card);
    if (card.held) return `${name} ${s.held}`;
    if (card.needsAccessKey) return `${name} ${s.noKey}`;
    let mark = "";
    if (stale) mark = s.staleMark;
    else if (alert) mark = s.alertMark;
    if (percent === undefined) {
        return `${name} ${gatewayLabel(balanceText(card) ?? s.unknown, s)}${mark}`;
    }
    const value = percent === Infinity ? "∞" : pct(percent);
    const reset =
        resetsInMs === undefined || percent === Infinity
            ? ""
            : s.resetIn(countdown(resetsInMs, s));
    return s.footerQuota(name, bar(percent), value, reset, mark);
}

function localTime(at: number, s: Strings) {
    return new Date(at).toLocaleString(s.locale, {
        dateStyle: "short",
        timeStyle: "short",
    });
}

export function timestamp(value: string | undefined, now: number, s: Strings) {
    const at = Date.parse(value ?? "");
    if (!Number.isFinite(at)) return s.notProvided;
    if (at > now) return localTime(at, s);
    const age = now - at < 60_000 ? s.justNow : s.ago(countdown(now - at, s));
    return `${age} · ${localTime(at, s)}`;
}

function windowNotes(w: MagpieWindow, now: number, s: Strings) {
    const notes: string[] = [];
    if (low(w))
        notes.push(groupAlert(w) ? `${s.threshold} ${w.alertAt}%` : s.low);
    const expires = expiry(w, now);
    if (expires)
        notes.push(
            s.expiry(
                `${w.runsOut} ${w.unit ?? ""}`.trim(),
                countdown(expires, s),
            ),
        );
    return notes.map((note) => `  ⚠ ${note}`);
}

function cardInfo(card: MagpieCard, now: number, s: Strings, stale: boolean) {
    const lines: string[] = [];
    if (card.name && card.name !== card.provider)
        lines.push(`${s.channel}${card.provider}`);
    if (card.kind) lines.push(`${s.kind}${gatewayLabel(card.kind, s)}`);
    if (card.user) lines.push(`${s.account}${card.user}`);
    if (card.plan) lines.push(`${s.plan}${card.plan}`);
    lines.push(...balanceDetails(card, s));
    if (card.held) lines.push(s.heldNote);
    if (card.needsAccessKey) lines.push(s.noKeyNote);
    lines.push(
        `${s.readAt}${timestamp(card.readAt, now, s)}${stale ? s.staleMark : ""}`,
    );
    if (card.asOf) lines.push(`${s.asOf}${timestamp(card.asOf, now, s)}`);
    if (card.lastServedAt)
        lines.push(`${s.activity}${timestamp(card.lastServedAt, now, s)}`);
    if (!stale) {
        const trend = balanceTrend(card, now, s);
        if (trend.length) lines.push(`─ ${s.analysis}`, ...trend);
    }
    if (card.error) lines.push(`${s.error}${card.error}`);
    return lines;
}

function balanceDetails(card: MagpieCard, s: Strings) {
    const lines = card.balance
        ? [`${s.balance}${gatewayLabel(card.balance, s)}`]
        : [];
    if (card.sharedBalance) lines.push(s.shared);
    for (const { label, text } of card.parts ?? []) {
        if (!label && text === card.balance) continue;
        lines.push(
            label
                ? `  ${gatewayLabel(label, s)}${s.sepName}${text}`
                : `  ${text}`,
        );
    }
    return lines;
}

function spark(values: number[]) {
    const min = Math.min(...values);
    const range = Math.max(...values) - min;
    return values
        .map((n) => "▁▂▃▄▅▆▇█"[range ? Math.round(((n - min) / range) * 7) : 3])
        .join("");
}

export function quantity(n: number, s: Strings) {
    return n.toLocaleString(s.locale, { maximumSignificantDigits: 17 });
}

function balanceTrend(card: MagpieCard, now: number, s: Strings) {
    const lines: string[] = [];
    if (card.balancePoints && card.balancePoints.length >= 2) {
        const points = card.balancePoints;
        lines.push(
            `${s.trend} ${spark(points)}  ${quantity(points[0], s)} → ${quantity(points[points.length - 1], s)}`,
        );
    }
    if (card.perDay && card.perDay > 0)
        lines.push(
            `${s.perDay} ${card.trendCurrency ?? ""}${quantity(Number(card.perDay.toPrecision(4)), s)}`,
        );
    const depletion = Date.parse(card.balanceRunsOut ?? "");
    if (depletion > now) {
        const duration = countdown(depletion - now, s);
        lines.push(`${s.forecast(duration)} (${localTime(depletion, s)})`);
    }
    return lines;
}

function projection(w: MagpieWindow, now: number) {
    const points = w.samples?.slice(-3);
    if (w.rolls || points?.length !== 3) return;
    const [first, middle, last] = points;
    const elapsed = last.at - first.at;
    if (
        elapsed < 300_000 ||
        first.left <= middle.left ||
        middle.left <= last.left ||
        last.left <= 0
    )
        return;
    const end = last.at + (elapsed * last.left) / (first.left - last.left);
    if (Number.isFinite(end) && end > now) return end;
}

function estimates(w: MagpieWindow, now: number, s: Strings, paint: Paint) {
    const lines: string[] = [];
    const reset = Date.parse(w.resetsAt ?? "");
    if (w.notReadSince || reset <= now) return lines;
    if (w.capacity && w.capacity > 0)
        lines.push(
            `${s.capacity} ${w.capacity.toLocaleString(s.locale)} tokens`,
        );
    if (w.routedTokens !== undefined && w.routedTokens >= 0)
        lines.push(
            `${s.routedTokens} ${w.routedTokens.toLocaleString(s.locale)} tokens`,
        );
    if (w.apiValue && w.apiValue > 0)
        lines.push(
            `${s.apiValue} $${quantity(Number(w.apiValue.toPrecision(4)), s)}`,
        );
    const summary = lines.length ? [lines.join(" · ")] : [];
    if (reset > now) summary.push(...recentUsage(w, reset, now, s, paint));
    return summary.map((line) => `  ${line}`);
}

function pace(
    w: MagpieWindow,
    reset: number,
    now: number,
    s: Strings,
    paint: Paint,
) {
    const left = windowRemaining(w);
    if (w.rolls || left === undefined || left === Infinity) return [];
    const period = shortWindow(w.name);
    const units = new Map([
        ["d", 86400],
        ["h", 3600],
        ["m", 60],
    ]);
    const span =
        w.period ??
        Number(period.slice(0, -1)) * (units.get(period.slice(-1)) ?? 0);
    const start = w.startsAt ? Date.parse(w.startsAt) : reset - span * 1000;
    const at = w.samples?.at(-1)?.at ?? now;
    if (!(start <= at && at < reset && Number.isFinite(start))) return [];
    const elapsed = ((at - start) * 100) / (reset - start);
    const used = 100 - left;
    const lead = used - elapsed;
    let grade = s.onPace;
    if (lead >= 10) grade = paint("error", `⚠ ${s.ahead}`);
    else if (lead >= 5) grade = paint("warning", s.slight);
    return [
        `${s.elapsed} ${pct(elapsed)} · ${s.consumed} ${pct(used)} · ${grade}`,
    ];
}

function burn(w: MagpieWindow, s: Strings) {
    const points = w.samples ?? [];
    if (points.length < 2) return [];
    const first = points[0];
    const last = points[points.length - 1];
    const elapsed = last.at - first.at;
    const lines = [
        `${s.trend} ${spark(points.map((p) => p.left))}  ${pct(first.left)} → ${pct(last.left)} (${countdown(elapsed, s)})`,
    ];
    if (first.left === last.left) return lines;
    if (
        w.rolls ||
        elapsed < 300000 ||
        points.some((p, i) => i && p.left > points[i - 1].left)
    )
        return lines;
    const rate = ((first.left - last.left) * 3600000) / elapsed;
    lines.push(
        `${s.rate} ${Number(rate.toPrecision(3))} ${s.points}/${s.hour.trim()} · ${Number((rate * 24).toPrecision(3))} ${s.points}/${s.day.trim()}`,
    );
    return lines;
}

function recentUsage(
    w: MagpieWindow,
    reset: number,
    now: number,
    s: Strings,
    paint: Paint,
) {
    const trend = burn(w, s);
    const lines = [...pace(w, reset, now, s, paint)];
    const last = w.samples?.at(-1);
    const prior = w.samples?.at(-2);
    if (last && !prior) lines.push(paint("muted", `${s.collecting} (1/2)`));
    if (last && prior) {
        const change = Math.round((last.left - prior.left) * 100) / 100;
        const delta = `${Math.abs(change)} ${s.points}`;
        let changeText = paint("muted", `→ ${s.flat}`);
        if (change > 0) changeText = paint("success", `↑${delta}`);
        else if (change < 0) changeText = paint("error", `↓${delta}`);
        lines.push(`${trend[0]} · ${changeText}`);
        const end = projection(w, now);
        const rate = trend.slice(1);
        if (end)
            rate.push(
                end >= reset
                    ? s.lasting
                    : `${s.projected} ${countdown(end - now, s)}`,
            );
        if (rate.length) lines.push(rate.join(" · "));
    }
    return lines;
}

type Paint = (tone: Tone, text: string) => string;

/** Pad plain text before applying the host theme. */
export function cardDetailLines(
    card: MagpieCard,
    now = Date.now(),
    s: Strings = S,
    paint: Paint = (_, text) => text,
): string[] {
    const reading = cardReading(card, now);
    const lines = [
        `─ ${s.accountSection}`,
        ...cardInfo(card, now, s, reading.stale),
    ];
    if (!reading.stale && card.previousLimit && reading.limiting?.name)
        lines.push(
            `${s.changed} ${gatewayLabel(card.previousLimit, s)} → ${gatewayLabel(reading.limiting.name, s)}`,
        );
    const rows = (card.windows ?? []).map((w) => windowRow(w, now, s));
    if (!rows.length && card.kind !== "balance" && !card.balance)
        lines.push(s.noWindows);
    const names = rows.reduce(
        (max, row) => Math.max(max, visibleWidth(row.name)),
        0,
    );
    const values = rows.reduce(
        (max, row) => Math.max(max, visibleWidth(row.value)),
        0,
    );
    const times = rows.reduce(
        (max, row) => Math.max(max, visibleWidth(row.reset)),
        0,
    );
    if (rows.length) lines.push(`─ ${s.windowsSection}`);
    for (const row of rows) {
        const { w } = row;
        lines.push(
            ...renderWindow(row, { names, values, times }, reading, paint),
        );
        if (!reading.stale) lines.push(...estimates(w, now, s, paint));
        if (!reading.stale && (shared(w) || groupAlert(w)))
            lines.push(
                ...windowNotes(w, now, s).map((note) => paint("error", note)),
            );
    }
    return lines;
}

function renderWindow(
    row: ReturnType<typeof windowRow>,
    widths: { names: number; values: number; times: number },
    reading: CardReading,
    paint: Paint,
) {
    const { w, name, value, remaining, reset, time, extra } = row;
    const active = reading.limiting === w && remaining !== Infinity;
    const title =
        (active ? "▸ " : "  ") +
        name +
        " ".repeat(widths.names - visibleWidth(name) + 1);
    const gap = reset
        ? " ".repeat(widths.values - visibleWidth(value) + 2)
        : "";
    const body = reading.stale ? value : paint(tierTone(remaining), value);
    const heading = active && !reading.stale ? paint("accent", title) : title;
    const when = time
        ? `${" ".repeat(widths.times - visibleWidth(reset))}${reset} (${time})`
        : reset;
    const line = heading + body + gap + when + extra;
    const lines = row.meter ? [line, row.meter] : [line];
    return reading.stale ? lines.map((text) => paint("muted", text)) : lines;
}

function walletText(w: MagpieWindow, s = S): string | undefined {
    if (w.balanceText) return w.balanceText;
    if (w.balance !== undefined)
        return `${quantity(w.balance, s)}${w.unit ? ` ${w.unit}` : ""}`;
}

function resetDetails(w: MagpieWindow, now: number, s: Strings) {
    const at = Date.parse(w.resetsAt ?? "");
    if (!Number.isFinite(at)) return { reset: "", time: "" };
    const time = localTime(at, s);
    if (at <= now) return { reset: s.resetAt(time), time: "" };
    return { reset: s.resetCountdown(countdown(at - now, s)), time };
}

function windowExtras(w: MagpieWindow, value: string, s: Strings) {
    if (w.notReadSince) return [s.unread];
    if (w.unlimited) return [];
    const details: string[] = [];
    const display = gatewayLabel(w.display ?? "", s);
    if (display && display !== s.unlimited && display !== value)
        details.push(display);
    const wallet = gatewayLabel(walletText(w, s) ?? "", s);
    if (wallet && wallet !== display && wallet !== value) {
        const namedBalance = w.name?.toLowerCase() === "balance";
        details.push(namedBalance ? wallet : s.wallet(wallet));
    }
    return details;
}

function windowRow(w: MagpieWindow, now: number, s: Strings) {
    const name =
        gatewayLabel(w.name ?? s.unnamedWindow, s) + s.sepName.trimEnd();
    const remaining = windowRemaining(w);
    let value = "";
    if (remaining === Infinity) value = s.unlimited;
    else if (remaining !== undefined)
        value = `${bar(remaining)} ${s.remainingShort(pct(remaining))}`;
    const details = windowExtras(w, value, s);
    if (!value) value = details.shift() ?? s.unknown;
    const meter =
        w.amount !== undefined && w.limit !== undefined
            ? `  ${s.amount(quantity(w.amount, s), quantity(w.limit, s), w.unit ?? "")}`
            : undefined;
    const extra = details.length ? s.sepSemi + details.join(s.sepSemi) : "";
    return {
        w,
        name,
        remaining,
        value,
        extra,
        meter,
        ...resetDetails(w, now, s),
    };
}
