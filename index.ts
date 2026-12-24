import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { lastActivity, readCards, type CardsSnapshot, type MagpieCard } from "./lib/cards.ts";
import { cardDetailLines, cardName, cardReading, compactLabel, footerLabel, isFreePlan, matchCard, tierTone, visibleCards } from "./lib/format.ts";
import { readRoute, routeLines, type RouteScope } from "./lib/route.ts";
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

function label(ctx: ExtensionContext, card: MagpieCard, routed: boolean, compact = false): string {
	const now = Date.now();
	const reading = cardReading(card, now);
	const { percent, alert, stale } = reading;
	const theme = ctx.ui.theme;
	const tone = stale ? "muted" : tierTone(percent);
	const dot = theme.fg(tone, "● ");
	const text = theme.fg(alert ? "error" : "accent", compact ? compactLabel(card, reading) : footerLabel(card, now));
	const routeTag = compact ? " ↪" : S.lastRoute;
	const tags = (isFreePlan(card) ? S.free : "") + (routed ? routeTag : "");
	return dot + text + (tags ? theme.fg("muted", tags) : "");
}

function current(cards: MagpieCard[], id: string, lastRouted?: string) {
	const direct = matchCard(cards, id);
	if (direct) return { card: direct, routed: false };
	return { card: lastRouted ? matchCard(cards, lastRouted) : undefined, routed: true };
}

async function showRoute(ctx: ExtensionContext, scope: RouteScope, state: Selection) {
	if (scope !== state.scope) return S.close;
	const lines = await routeLines(scope, S);
	if (scope.signal.aborted || scope !== state.scope) return S.close;
	return ctx.ui.select(S.routeTitle, [...lines, S.close], { signal: scope.signal });
}

function menuRows(ctx: ExtensionContext, cards: MagpieCard[], lastRouted?: string) {
	const { card, routed } = current(cards, ctx.model?.id ?? "", lastRouted);
	const ordered = card ? [card, ...cards.filter(c => c !== card)] : cards;
	const rows = ordered.map((c, i) => `${c === card ? "▸" : " "} ${i + 1}. ${label(ctx, c, c === card && routed)}`);
	return { rows, ordered };
}

async function browse(ctx: ExtensionContext, snapshot: CardsSnapshot, state: Selection) {
	const { scope, lastRouted } = state;
	const { signal } = state.controller;
	const { rows, ordered } = menuRows(ctx, snapshot.cards ?? [], lastRouted);
	const title = snapshot.error ? `${S.cardListTitle} · ⚠ ${snapshot.error}` : S.cardListTitle;
	const options = [...rows];
	if (scope?.session) options.push(S.routeTitle);
	options.push(S.refresh, S.close);
	while (!signal.aborted) {
		const choice = await ctx.ui.select(title, options, { signal });
		if (signal.aborted || !choice || choice === S.close) return;
		if (choice === S.refresh) return S.refresh;
		const detail = choice === S.routeTitle && scope
			? await showRoute(ctx, scope, state)
			: await showCard(ctx, ordered[rows.indexOf(choice)], ordered, state);
		if (detail === S.close || detail === S.refresh) return detail;
	}
}

async function showCard(ctx: ExtensionContext, card: MagpieCard, cards: MagpieCard[], state: Selection) {
	const { scope } = state;
	if (!scope) return S.close;
	const peers = cards.filter(c => c.provider === card.provider);
	const lastServedAt = await lastActivity(card, peers, scope);
	if (scope.signal.aborted || scope !== state.scope) return S.close;
	const now = Date.now();
	const lines = cardDetailLines({ ...card, lastServedAt }, now);
	if (peers.length > 1) {
		lines.push(`${S.peers} (${peers.length})`);
		for (const peer of peers) {
			const number = cards.indexOf(peer) + 1;
			lines.push(`${peer === card ? "▸" : " "} ${number}. ${footerLabel(peer, now)}`);
		}
	}
	return ctx.ui.select(S.cardTitle(cardName(card)), [...lines, S.refresh, S.close], { signal: scope.signal });
}

interface Selection {
	controller: AbortController;
	scope?: RouteScope;
	lastRouted?: string;
	waiting?: boolean;
	pendingHeader?: string;
	pendingRoute?: ReturnType<typeof readRoute>;
	recover?: boolean;
	revision: number;
}

function bindScope(state: Selection, next: RouteScope) {
	const old = state.scope;
	if (!old || old.session !== next.session || old.asked !== next.asked || old.root !== next.root || old.key !== next.key) {
		state.scope = next;
		state.pendingRoute = undefined;
		state.lastRouted = undefined;
		state.waiting = false;
		state.recover = true;
	}
	if (state.pendingHeader) {
		state.lastRouted = state.pendingHeader;
		state.pendingRoute = undefined;
		state.pendingHeader = undefined;
		state.waiting = false;
		state.recover = false;
	}
}

async function recoverRoute(state: Selection, scope: RouteScope, cards: MagpieCard[]) {
	if (state.recover && !matchCard(cards, scope.asked)) state.pendingRoute = readRoute(scope);
	state.recover = false;
	const pending = state.pendingRoute;
	if (!pending) return;
	const route = await pending;
	if (scope.signal.aborted || pending !== state.pendingRoute) return;
	state.pendingRoute = undefined;
	if (route) state.lastRouted = route.model;
	state.waiting = route === null && !state.lastRouted;
}

function fallbackLabel(state: Selection) {
	if (state.lastRouted) return S.noQuota;
	return state.waiting ? S.waiting : S.noCard;
}

async function refresh(ctx: ExtensionContext, state: Selection, force = false) {
	const ticket = ++state.revision;
	const { signal } = state.controller;
	const obsolete = () => signal.aborted || ticket !== state.revision;
	if (signal.aborted || !ctx.hasUI || ctx.model?.provider !== PROVIDER) return;
	const asked = ctx.model.id;
	const session = ctx.sessionManager?.getSessionId() ?? "";
	const auth = await resolveAuth(ctx);
	if (obsolete()) return;
	if (!auth) {
		state.scope = undefined;
		state.pendingHeader = undefined;
		ctx.ui.setStatus(STATUS_KEY, S.credsMissing);
		if (force) ctx.ui.notify(S.loginFirst, "error");
		return;
	}
	const scope = { ...auth, session, asked, signal };
	bindScope(state, scope);
	const snapshot = await readCards(auth.root, auth.key, force);
	if (obsolete()) return;
	const cards = visibleCards(snapshot.cards ?? []);
	if (snapshot.cards) await recoverRoute(state, scope, cards);
	if (obsolete()) return;
	const { card, routed } = current(cards, asked, state.lastRouted);
	ctx.ui.setStatus(STATUS_KEY, card ? label(ctx, card, routed, true) : snapshot.error ?? fallbackLabel(state));
	return { ...snapshot, cards };
}

export default function register(pi: ExtensionAPI): void {
	let state: Selection = { controller: new AbortController(), revision: 0 };
	let request: AbortSignal | undefined;
	let missingHeader = false;
	let userRun = false;

	function update(ctx: ExtensionContext) {
		void refresh(ctx, state).catch(() => { /* Pi can invalidate the context during reload. */ });
	}

	function reset() {
		state.controller.abort();
		state.scope = undefined;
		missingHeader = false;
		request = undefined;
		userRun = false;
	}

	function selectModel(ctx: ExtensionContext) {
		reset();
		state = { controller: new AbortController(), revision: 0 };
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
		if (!event.aborted && (userRun || missingHeader)) {
			if (missingHeader) state.recover = true;
			update(ctx);
		}
		missingHeader = false;
		userRun = false;
	});
	// Pi's response event has no model ID, so discard requests from a previous selection.
	pi.on("before_provider_request", (_, ctx) => {
		request = ctx.model?.provider === PROVIDER ? state.controller.signal : undefined;
	});
	pi.on("after_provider_response", (event, ctx) => {
		if (request !== state.controller.signal || event.status < 200 || event.status >= 300) return;
		const model = event.headers["x-magpie-model"]?.trim();
		missingHeader = !model;
		if (model) {
			state.pendingHeader = model;
			update(ctx);
		}
	});

	pi.registerCommand("magpie", {
		description: S.commandDescription,
		async handler(_args, ctx) {
			if (!ctx.hasUI) return;
			if (ctx.model?.provider !== PROVIDER) {
				ctx.ui.notify(S.notMagpie, "error");
				return;
			}
			const { signal } = state.controller;
			while (!signal.aborted) {
				const snapshot = await refresh(ctx, state, true);
				if (!snapshot || signal.aborted) return;
				if (await browse(ctx, snapshot, state) !== S.refresh) return;
			}
		},
	});
}
