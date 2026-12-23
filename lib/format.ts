/**
 * Pure card-to-text projection: model matching, bottleneck reading, footer label
 * and detail lines. No fetching, no fabricated readings; semantics follow
 * pi-tsgw extensions/magpie/{summary,view}.ts.
 */
import type { MagpieCard, MagpieWindow } from "./cards.ts";
import { S, type Strings } from "./i18n.ts";

/**
 * A model belongs to the card whose `provider/` is the longest prefix of its id.
 * The gateway may list the same provider twice (one card carrying this round's
 * error, one healthy); prefer a card without an error that has readings.
 */
export function matchCard(cards: readonly MagpieCard[], modelId: string): MagpieCard | undefined {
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
	return best.find(c => !c.error && (c.windows?.length ?? 0) > 0)
		?? best.find(c => !c.error) ?? best[0];
}

/** Preserve all readings in gateway order, or one diagnostic if a provider has none. */
export function visibleCards(cards: readonly MagpieCard[]): MagpieCard[] {
	const readable = new Set<MagpieCard>();
	const providers = new Set<string>();
	for (const card of cards) {
		if (card.balance || card.windows?.some(w => walletText(w) !== undefined || windowRemaining(w) !== undefined)) {
			readable.add(card);
			providers.add(card.provider);
		}
	}
	return cards.filter(card => {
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
	if (isText(window)) return;
	if (window.unlimited) return Infinity;
	if ((window.balance !== undefined || window.balanceText) && !(window.limit !== undefined && window.limit > 0)) return;
	const used = window.used;
	if (used !== undefined && (used < 0 || used > 100)) return;
	const remaining = window.remaining ?? (used === undefined ? undefined : 100 - used);
	if (remaining === undefined || remaining < 0 || remaining > 100) return;
	return remaining;
}

export interface CardReading {
	percent?: number;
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
	const agedOut = Number.isFinite(readAt) && now - readAt > STALE_READ_HOURS * 3_600_000;
	const stale = Boolean(card.error || card.asOf) || agedOut;
	if (card.held || card.needsAccessKey) return { stale, alert: false };
	// Independent lanes and extra-spend rows are not the account's shared limit.
	const windows = (card.windows ?? []).filter(w => !w.lane && !w.extra && !isText(w));
	const percents = windows.map(windowRemaining);
	const percent = percents.length && percents.every(p => p !== undefined) ? Math.min(...percents) : undefined;
	let resetsInMs: number | undefined;
	let alert = false;
	for (const [index, window] of windows.entries()) {
		if (percent !== undefined && percents[index] === percent && window.resetsAt) {
			const at = Date.parse(window.resetsAt);
			if (Number.isFinite(at) && at > now && (resetsInMs === undefined || at - now < resetsInMs))
				resetsInMs = at - now;
		}
		if (windowAlert(window, now)) alert = true;
	}
	return {
		percent,
		resetsInMs,
		stale,
		alert: alert && !stale,
	};
}

/** A limiting window is alarming at ≤25% left, or when its spend forecast burns out within the horizon. */
function windowAlert(window: MagpieWindow, now: number): boolean {
	if (window.aside || window.free) return false;
	const remaining = windowRemaining(window);
	if (remaining !== undefined && remaining <= ALERT_REMAIN_PCT) return true;
	const runsOutAt = window.runsOutAt ? Date.parse(window.runsOutAt) : Number.NaN;
	return (window.used ?? 0) > 0 && (window.runsOut ?? 0) > 0 && Number.isFinite(runsOutAt)
		&& runsOutAt > now && runsOutAt - now < EXPIRY_HORIZON_MS && window.runsOutAt !== window.resetsAt;
}

/** Round minutes up so an imminent reset never reads as zero. Show hours and days to the nearest tenth. */
function countdown(ms: number, s: Strings): string {
	if (ms < 3_600_000) return `${Math.ceil(ms / 60_000)}${s.minute}`;
	if (ms < 86_400_000) return `${Math.round(ms * 10 / 3_600_000) / 10}${s.hour}`;
	return `${Math.round(ms * 10 / 86_400_000) / 10}${s.day}`;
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
	const text = `${card.plan ?? ""} ${card.provider} ${card.name ?? ""}`.toLowerCase();
	return FREE_PLAN_WORDS.some(word => text.includes(word));
}

/** Block progress bar of `width` cells for a remaining fraction (0..1 / Infinity). */
export function bar(remaining: number, width = 8): string {
	if (remaining === Infinity) return "∞".repeat(Math.min(3, width));
	const filled = Math.max(0, Math.min(width, Math.round((remaining / 100) * width)));
	if (filled === 0 && remaining > 0) return `▏${"░".repeat(width - 1)}`;
	return `${"█".repeat(filled)}${"░".repeat(width - filled)}`;
}

/** Footer label: card balance text first, then bottleneck percent; balance-type cards fall back to a wallet window. */
export function footerLabel(card: MagpieCard, now = Date.now(), s: Strings = S): string {
	const name = cardName(card);
	if (card.held) return `${name} ${s.held}`;
	if (card.needsAccessKey) return `${name} ${s.noKey}`;
	const { percent, resetsInMs, stale, alert } = cardReading(card, now);
	let mark = "";
	if (stale) mark = s.staleMark;
	else if (alert) mark = s.alertMark;
	if (percent === undefined) {
		if (card.balance) return `${name} ${card.balance}${mark}`;
		const wallet = card.windows?.find(w => w.balanceText || w.balance !== undefined);
		return `${name} ${wallet ? walletText(wallet) : s.unknown}${mark}`;
	}
	const value = percent === Infinity ? "∞" : pct(percent);
	const reset = resetsInMs === undefined || percent === Infinity ? "" : s.resetIn(countdown(resetsInMs, s));
	return s.footerQuota(name, bar(percent), value, reset, mark);
}

/** /magpie detail: identity, timings, errors, balance and every window — one card, self-contained. */
export function cardDetailLines(card: MagpieCard, now = Date.now(), s: Strings = S): string[] {
	const lines: string[] = [];
	if (card.name && card.name !== card.provider) lines.push(`${s.channel}${card.provider}`);
	if (card.kind) lines.push(`${s.kind}${card.kind}`);
	if (card.user) lines.push(`${s.account}${card.user}`);
	if (card.plan) lines.push(`${s.plan}${card.plan}`);
	if (card.balance) lines.push(`${s.balance}${card.balance}`);
	if (card.held) lines.push(s.heldNote);
	if (card.needsAccessKey) lines.push(s.noKeyNote);
	lines.push(`${s.readAt}${card.readAt ?? s.notProvided}`);
	if (card.asOf) lines.push(`${s.asOf}${card.asOf}`);
	if (card.error) lines.push(`${s.error}${card.error}`);
	const windows = card.windows;
	if (windows == null || !windows.length) lines.push(s.noWindows);
	for (const w of windows ?? []) lines.push(windowLine(w, now, s));
	return lines;
}

function walletText(w: MagpieWindow): string | undefined {
	if (w.balanceText) return w.balanceText;
	if (w.balance !== undefined) return `${w.balance}${w.unit ? ` ${w.unit}` : ""}`;
}

function windowLine(w: MagpieWindow, now: number, s: Strings): string {
	const name = w.name ?? s.unnamedWindow;
	const details: string[] = [];
	if (w.display) details.push(w.display);
	const remaining = windowRemaining(w);
	if (remaining === Infinity) details.push(s.unlimited);
	else if (remaining !== undefined) details.push(`${bar(remaining)} ${s.remainingShort(pct(remaining))}`);
	const wallet = walletText(w);
	if (wallet && wallet !== w.display) details.push(s.wallet(wallet));
	if (!details.length) details.push(s.unknown);
	if (w.amount !== undefined && w.limit !== undefined)
		details.push(s.amount(w.amount, w.limit, w.unit ?? ""));
	if (w.resetsAt) {
		const at = Date.parse(w.resetsAt);
		details.push(Number.isFinite(at) && at > now ? s.resetCountdown(countdown(at - now, s)) : s.resetAt(w.resetsAt));
	}
	return `${name}${s.sepName}${details.join(s.sepSemi)}`;
}
