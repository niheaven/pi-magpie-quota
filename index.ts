import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { readCards, type CardsSnapshot, type MagpieCard } from "./lib/cards.ts";
import { cardDetailLines, cardName, cardReading, footerLabel, isFreePlan, matchCard, tierTone, visibleCards } from "./lib/format.ts";
import { S } from "./lib/i18n.ts";

const PROVIDER = "magpie";
const STATUS_KEY = "magpie-quota";

async function resolveAuth(ctx: ExtensionContext) {
	const baseUrl = ctx.model?.baseUrl;
	try {
		const auth = (await ctx.modelRegistry.getProviderAuth(PROVIDER))?.auth;
		if (!auth?.apiKey) return;
		const url = new URL(auth.baseUrl ?? baseUrl ?? "");
		if (url.protocol !== "http:" && url.protocol !== "https:") return;
		const path = url.pathname.replace(/\/+$/u, "").replace(/\/v1$/iu, "");
		return { root: url.origin + path, key: auth.apiKey };
	} catch {
		return undefined;
	}
}

function label(ctx: ExtensionContext, card: MagpieCard, routed: boolean): string {
	const now = Date.now();
	const { percent, alert, stale } = cardReading(card, now);
	const theme = ctx.ui.theme;
	const tone = stale ? "muted" : tierTone(percent);
	const dot = theme.fg(tone, "● ");
	const text = theme.fg(alert ? "error" : "accent", footerLabel(card, now));
	const tags = (isFreePlan(card) ? S.free : "") + (routed ? S.lastRoute : "");
	return dot + text + (tags ? theme.fg("muted", tags) : "");
}

function current(cards: MagpieCard[], id: string, lastRouted?: string) {
	const direct = matchCard(cards, id);
	if (direct) return { card: direct, routed: false };
	return { card: lastRouted ? matchCard(cards, lastRouted) : undefined, routed: true };
}

async function browse(ctx: ExtensionContext, snapshot: CardsSnapshot, signal: AbortSignal, lastRouted?: string) {
	const cards = snapshot.cards ?? [];
	const { card, routed } = current(cards, ctx.model?.id ?? "", lastRouted);
	const ordered = card ? [card, ...cards.filter(c => c !== card)] : cards;
	const rows = ordered.map((c, i) => `${c === card ? "▸" : " "} ${i + 1}. ${label(ctx, c, c === card && routed)}`);
	const title = snapshot.error ? `${S.cardListTitle} · ⚠ ${snapshot.error}` : S.cardListTitle;
	while (!signal.aborted) {
		const choice = await ctx.ui.select(title, [...rows, S.refresh, S.close], { signal });
		if (signal.aborted || !choice || choice === S.close) return;
		if (choice === S.refresh) return S.refresh;
		const selected = ordered[rows.indexOf(choice)];
		const detail = await ctx.ui.select(S.cardTitle(cardName(selected)),
			[...cardDetailLines(selected), S.refresh, S.close], { signal });
		if (detail === S.close || detail === S.refresh) return detail;
	}
}

export default function register(pi: ExtensionAPI): void {
	let selection = new AbortController();
	let request: AbortSignal | undefined;
	let lastRouted: string | undefined;
	let userRun = false;

	async function refresh(ctx: ExtensionContext, force = false): Promise<CardsSnapshot | undefined> {
		const { signal } = selection;
		if (signal.aborted || !ctx.hasUI || ctx.model?.provider !== PROVIDER) return;
		const id = ctx.model.id;
		const auth = await resolveAuth(ctx);
		if (signal.aborted) return;
		if (!auth) {
			ctx.ui.setStatus(STATUS_KEY, S.credsMissing);
			if (force) ctx.ui.notify(S.loginFirst, "error");
			return;
		}
		const snapshot = await readCards(auth.root, auth.key, force);
		if (signal.aborted) return;
		const cards = visibleCards(snapshot.cards ?? []);
		const { card, routed } = current(cards, id, lastRouted);
		ctx.ui.setStatus(STATUS_KEY, card ? label(ctx, card, routed) : snapshot.error ?? S.noCard);
		return { ...snapshot, cards };
	}

	function update(ctx: ExtensionContext) {
		void refresh(ctx).catch(() => { /* Pi can invalidate the context during reload. */ });
	}

	function reset() {
		selection.abort();
		lastRouted = undefined;
		request = undefined;
		userRun = false;
	}

	function selectModel(ctx: ExtensionContext) {
		reset();
		selection = new AbortController();
		if (!ctx.hasUI) return;
		ctx.ui.setStatus(STATUS_KEY, undefined);
		update(ctx);
	}

	pi.on("session_start", (_, ctx) => selectModel(ctx));
	pi.on("model_select", (_, ctx) => selectModel(ctx));
	pi.on("session_shutdown", reset);
	pi.on("before_agent_start", event => { userRun = event.messageType === "user"; });
	pi.on("agent_settled", (event, ctx) => {
		request = undefined;
		if (userRun && !event.aborted) update(ctx);
		userRun = false;
	});
	// Pi's response event has no model ID, so discard requests from a previous selection.
	pi.on("before_provider_request", (_, ctx) => {
		request = ctx.model?.provider === PROVIDER ? selection.signal : undefined;
	});
	pi.on("after_provider_response", (event, ctx) => {
		if (request !== selection.signal || event.status < 200 || event.status >= 300) return;
		const model = event.headers["x-magpie-model"]?.trim();
		if (!model || model === lastRouted) return;
		lastRouted = model;
		update(ctx);
	});

	pi.registerCommand("magpie", {
		description: S.commandDescription,
		async handler(_args, ctx) {
			if (!ctx.hasUI) return;
			if (ctx.model?.provider !== PROVIDER) {
				ctx.ui.notify(S.notMagpie, "error");
				return;
			}
			const { signal } = selection;
			while (!signal.aborted) {
				const snapshot = await refresh(ctx, true);
				if (!snapshot || signal.aborted) return;
				if (await browse(ctx, snapshot, signal, lastRouted) !== S.refresh) return;
			}
		},
	});
}
