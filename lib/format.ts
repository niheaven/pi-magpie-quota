/**
 * Pure card-to-text projection: model matching, bottleneck reading, footer label
 * and detail lines. No fetching, no fabricated readings; semantics follow
 * pi-tsgw extensions/magpie/{summary,view}.ts.
 */
import type { MagpieCard, MagpieWindow } from "./cards.ts";
import { en, S, type Strings } from "./i18n.ts";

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
	if (isText(window) || window.notReadSince) return;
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
	const agedOut = Number.isFinite(readAt) && now - readAt > STALE_READ_HOURS * 3_600_000;
	const stale = Boolean(card.error || card.asOf) || agedOut;
	if (card.held || card.needsAccessKey) return { stale, alert: false };
	// Independent lanes and extra-spend rows are not the account's shared limit.
	const windows = (card.windows ?? []).filter(shared);
	const percents = windows.map(windowRemaining);
	const percent = percents.length && percents.every(p => p !== undefined) ? Math.min(...percents) : undefined;
	const limiting = percent === undefined ? undefined : windows.filter((_, i) => percents[i] === percent)
		.sort((a, b) => resetTime(a, now) - resetTime(b, now))[0];
	const at = limiting && resetTime(limiting, now);
	return {
		percent, limiting, stale,
		resetsInMs: at && Number.isFinite(at) ? at - now : undefined,
		alert: !stale && windows.some(w => low(w) || expiry(w, now) !== undefined),
	};
}

function shared(w: MagpieWindow) {
	return !w.lane && !w.extra && !w.aside && !isText(w);
}

function resetTime(w: MagpieWindow, now: number) {
	const time = Date.parse(w.resetsAt ?? "");
	return time > now ? time : Infinity;
}

function low(w: MagpieWindow) {
	return !w.free && (windowRemaining(w) ?? Infinity) <= ALERT_REMAIN_PCT;
}

// RunsOutAt describes expiring credits, independent of the balance trend.
function expiry(w: MagpieWindow, now: number) {
	const at = Date.parse(w.runsOutAt ?? "");
	if (!w.free && (w.runsOut ?? 0) > 0 && at > now && at - now < EXPIRY_HORIZON_MS && at !== Date.parse(w.resetsAt ?? "")) return at - now;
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

/** Eight cells by default, scaled to the remaining percentage. */
export function bar(remaining: number, width = 8): string {
	if (remaining === Infinity) return "∞".repeat(Math.min(3, width));
	const filled = Math.max(0, Math.min(width, Math.round((remaining / 100) * width)));
	if (filled === 0 && remaining > 0) return `▏${"░".repeat(width - 1)}`;
	return `${"█".repeat(filled)}${"░".repeat(width - filled)}`;
}

const segments = new Intl.Segmenter();
function short(text: string, max: number) {
	const clean = text.replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, " ").trim();
	const parts = Array.from(segments.segment(clean), part => part.segment);
	return parts.length > max ? parts.slice(0, max - 1).join("") + "…" : clean;
}

function productName(card: MagpieCard) {
	const ids = card.provider.split("/");
	const product = ids.at(-1) || card.provider;
	if (!card.name) return product;
	const normalize = (part: string) => part.toLowerCase().replace(/[\s._-]+/gu, "");
	const parts = card.name.split(/\s*[·|:：/]\s*|\s+[-–—]\s+/u);
	if (parts.length === 1) return card.name;
	const channels = [card.from ?? "", ids[0]].map(normalize);
	const names = parts.filter(part => !channels.includes(normalize(part)));
	return names.find(part => normalize(part) === normalize(product)) ?? (names.join(" · ") || product);
}

function shortWindow(name = "") {
	const period = name.trim().toLowerCase().replace(/^(\d+)\s*(?:hours?|小时)$/, "$1h")
		.replace(/^(\d+)\s*(?:days?|天)$/, "$1d").replace(/^(?:weekly|每周|周额度)$/, "7d")
		.replace(/^(?:daily|每日)$/, "1d");
	return /^[1-9]\d*[mhd]$/.test(period) ? period : "";
}

function resetLabel({ limiting, resetsInMs }: CardReading) {
	const period = shortWindow(limiting?.name);
	if (!resetsInMs) return period;
	const left = countdown(resetsInMs, en);
	return period ? `${left}/${period}` : `↻${left}`;
}

/** Show the product in the footer. Keep full card names in the browser. */
export function compactLabel(card: MagpieCard, reading: CardReading, s: Strings = S) {
	const name = short(productName(card), 18);
	if (card.held || card.needsAccessKey) return `${name} ${card.held ? s.held : s.noKey}`;
	const { percent, stale, alert } = reading;
	let mark = alert ? s.alertMark : "";
	if (stale) mark = s.staleMark;
	if (percent === undefined) return `${name} ${short(balanceText(card) ?? s.unknown, 16)}${mark}`;
	if (percent === Infinity) return `${name} ∞${mark}`;
	return [name, bar(percent), pct(percent), resetLabel(reading)].filter(Boolean).join(" ") + mark;
}

function balanceText(card: MagpieCard) {
	return card.balance ?? card.windows?.map(walletText).find(Boolean);
}

/** Full quota label for the card browser. */
export function footerLabel(card: MagpieCard, now = Date.now(), s: Strings = S): string {
	const name = cardName(card);
	if (card.held) return `${name} ${s.held}`;
	if (card.needsAccessKey) return `${name} ${s.noKey}`;
	const { percent, resetsInMs, stale, alert } = cardReading(card, now);
	let mark = "";
	if (stale) mark = s.staleMark;
	else if (alert) mark = s.alertMark;
	if (percent === undefined) {
		return `${name} ${balanceText(card) ?? s.unknown}${mark}`;
	}
	const value = percent === Infinity ? "∞" : pct(percent);
	const reset = resetsInMs === undefined || percent === Infinity ? "" : s.resetIn(countdown(resetsInMs, s));
	return s.footerQuota(name, bar(percent), value, reset, mark);
}

function localTime(at: number, s: Strings) {
	return new Date(at).toLocaleString(s.locale, { dateStyle: "short", timeStyle: "short" });
}

function timestamp(value: string | undefined, now: number, s: Strings) {
	const at = Date.parse(value ?? "");
	if (!Number.isFinite(at)) return s.notProvided;
	if (at > now) return localTime(at, s);
	const age = now - at < 60_000 ? s.justNow : s.ago(countdown(now - at, s));
	return `${age} · ${localTime(at, s)}`;
}

function windowNotes(w: MagpieWindow, now: number, s: Strings) {
	const notes: string[] = [];
	if (low(w)) notes.push(s.low);
	const expires = expiry(w, now);
	if (expires) notes.push(s.expiry(`${w.runsOut} ${w.unit ?? ""}`.trim(), countdown(expires, s)));
	return notes.map(note => `  ⚠ ${note}`);
}

function cardInfo(card: MagpieCard, now: number, s: Strings, stale: boolean) {
	const lines: string[] = [];
	if (card.name && card.name !== card.provider) lines.push(`${s.channel}${card.provider}`);
	if (card.kind) lines.push(`${s.kind}${card.kind}`);
	if (card.user) lines.push(`${s.account}${card.user}`);
	if (card.plan) lines.push(`${s.plan}${card.plan}`);
	if (card.balance) lines.push(`${s.balance}${card.balance}`);
	if (card.held) lines.push(s.heldNote);
	if (card.needsAccessKey) lines.push(s.noKeyNote);
	lines.push(`${s.readAt}${timestamp(card.readAt, now, s)}${stale ? s.staleMark : ""}`);
	if (card.asOf) lines.push(`${s.asOf}${timestamp(card.asOf, now, s)}`);
	if (card.lastServedAt) lines.push(`${s.activity}${timestamp(card.lastServedAt, now, s)}`);
	const depletion = Date.parse(card.balanceRunsOut ?? "");
	if (!stale && depletion > now) lines.push([card.trendCurrency, s.forecast(countdown(depletion - now, s)), localTime(depletion, s)].filter(Boolean).join(" · "));
	if (card.error) lines.push(`${s.error}${card.error}`);
	return lines;
}

/** Card detail uses local times and the same limiting window as the footer. */
export function cardDetailLines(card: MagpieCard, now = Date.now(), s: Strings = S): string[] {
	const reading = cardReading(card, now);
	const lines = cardInfo(card, now, s, reading.stale);
	const windows = card.windows;
	if (windows == null || !windows.length) lines.push(s.noWindows);
	for (const w of windows ?? []) {
		const prefix = reading.limiting === w && reading.percent !== Infinity ? "▸ " : "";
		lines.push(prefix + windowLine(w, now, s));
		if (reading.alert && shared(w)) lines.push(...windowNotes(w, now, s));
	}
	return lines;
}

function walletText(w: MagpieWindow): string | undefined {
	if (w.balanceText) return w.balanceText;
	if (w.balance !== undefined) return `${w.balance}${w.unit ? ` ${w.unit}` : ""}`;
}

function windowLine(w: MagpieWindow, now: number, s: Strings): string {
	const name = w.name ?? s.unnamedWindow;
	const details: string[] = [];
	if (w.notReadSince) details.push(s.unread);
	else if (w.display) details.push(w.display);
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
		if (Number.isFinite(at)) details.push(s.resetAt(localTime(at, s)));
		if (at > now) details.push(s.resetCountdown(countdown(at - now, s)));
	}
	return `${name}${s.sepName}${details.join(s.sepSemi)}`;
}
