import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { lastActivity, readCards, type CardsSnapshot, type MagpieCard } from "./lib/cards.ts";
import { cardDetailLines, cardName, cardReading, compactLabel, footerLabel, isFreePlan, matchCard, tierTone, timestamp, visibleCards } from "./lib/format.ts";
import { readRoute, routeLines, type RouteScope } from "./lib/route.ts";
import { restoreHistory } from "./lib/restore.ts";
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

function label(ctx: ExtensionContext, card: MagpieCard, routed: boolean, count = 0): string {
	const compact = count > 0;
	const now = Date.now();
	const reading = cardReading(card, now);
	const { percent, alert, stale } = reading;
	const theme = ctx.ui.theme;
	const tone = stale ? "muted" : tierTone(percent);
	const dot = theme.fg(tone, "● ");
	const text = theme.fg(alert ? "error" : "accent", compact ? compactLabel(card, reading, S, process.stdout.columns, count) : footerLabel(card, now));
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
	return { rows, ordered, card };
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
	warmHistory(state, scope, card, cards);
	const peers = cards.filter(c => c.provider === card.provider);
	const now = Date.now();
	const lines = cardDetailLines(card, now, S, (tone, text) => ctx.ui.theme.fg(tone, text));
	if (peers.length > 1) {
		lines.push(`${S.peers} (${peers.length})`);
		for (const peer of peers) {
			const number = cards.indexOf(peer) + 1;
			lines.push(`${peer === card ? "▸" : " "} ${number}. ${label(ctx, peer, false)}`);
		}
	}
	const title = S.cardTitle(cardName(card));
	const select = () => ctx.ui.select(title, [...lines, S.refresh, S.close], { signal: scope.signal });
	if (!card.lastServedAt && card.kind !== "balance" && card.windows?.length) lines.push(S.lookupActivity);
	const choice = await select();
	if (choice !== S.lookupActivity || scope.signal.aborted || scope !== state.scope) return choice;
	const time = await lastActivity(card, peers, scope);
	if (scope.signal.aborted || scope !== state.scope) return S.close;
	lines[lines.length - 1] = S.activity + (time ? timestamp(time, Date.now(), S) : S.unknown);
	return select();
}

interface Selection {
	cached?: { root: string; key: string; session: string; routes: Map<string, { model: string; until: number }> };
	controller: AbortController;
	scope?: RouteScope;
	lastRouted?: string;
	waiting?: boolean;
	pendingHeader?: string;
	pendingRoute?: ReturnType<typeof readRoute>;
	recover?: boolean;
	history?: Set<string>;
	repaint?: () => void;
	revision: number;
}

function bindScope(state: Selection, next: RouteScope) {
	const old = state.scope;
	if (!old || old.session !== next.session || old.asked !== next.asked || old.root !== next.root || old.key !== next.key) {
		state.history = new Set();
		state.scope = next;
		state.pendingRoute = undefined;
		state.lastRouted = undefined;
		state.waiting = false;
		state.recover = true;
		const cache = state.cached;
		if (!cache || cache.root !== next.root || cache.key !== next.key || cache.session !== next.session) {
			state.cached = { root: next.root, key: next.key, session: next.session, routes: new Map() };
		}
		const saved = state.cached?.routes.get(next.asked);
		if (saved && saved.until > Date.now()) {
			state.lastRouted = saved.model;
			state.recover = false;
		}
	}
	if (state.pendingHeader) {
		rememberRoute(state, next, state.pendingHeader);
		state.pendingRoute = undefined;
		state.pendingHeader = undefined;
		state.waiting = false;
		state.recover = false;
	}
}

function rememberRoute(state: Selection, { session, asked }: RouteScope, model: string) {
	state.lastRouted = model;
	if (session) state.cached?.routes.set(asked, { model, until: Date.now() + 60_000 });
}

async function recoverRoute(state: Selection, scope: RouteScope, cards: MagpieCard[]) {
	if (state.recover && !matchCard(cards, scope.asked)) state.pendingRoute = readRoute(scope);
	state.recover = false;
	const pending = state.pendingRoute;
	if (!pending) return;
	const route = await pending;
	if (scope.signal.aborted || pending !== state.pendingRoute) return;
	state.pendingRoute = undefined;
	if (route) rememberRoute(state, scope, route.model);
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
		state.repaint = undefined;
		state.cached = undefined;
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
	const count = card && cards.filter(c => c.provider === card.provider && !c.error && !c.held && !c.needsAccessKey).length;
	state.repaint = () => ctx.ui.setStatus(STATUS_KEY, card ? label(ctx, card, routed, count || 1) : snapshot.error ?? fallbackLabel(state));
	state.repaint();
	if (card) warmHistory(state, scope, card, cards);
	return { ...snapshot, cards };
}

function warmHistory(state: Selection, scope: RouteScope, card: MagpieCard, cards: MagpieCard[]) {
	if (!card.windows?.some(w => w.name && !w.rolls && w.samples?.length === 1)) return;
	const id = JSON.stringify([card.provider, card.user]);
	if (state.history?.has(id)) return;
	state.history?.add(id);
	void restoreHistory(card, cards, scope);
}

function refreshFeedback(ctx: ExtensionContext, snapshot: CardsSnapshot, previous: MagpieCard[]) {
	if (snapshot.error) return ctx.ui.notify(`${S.refreshFailed} · ${snapshot.error}`, "error");
	const stamp = (cards: MagpieCard[]) => JSON.stringify(cards, (key, value) => key === "samples" || key === "previousLimit" ? undefined : value);
	const unchanged = stamp(previous) === stamp(snapshot.cards ?? []);
	ctx.ui.notify(unchanged ? S.unchanged : S.updated, "info");
}

function showCurrent(ctx: ExtensionContext, snapshot: CardsSnapshot, state: Selection) {
	const { ordered, card } = menuRows(ctx, snapshot.cards ?? [], state.lastRouted);
	if (card) return showCard(ctx, card, ordered, state);
	ctx.ui.notify(snapshot.error ?? fallbackLabel(state), "info");
}

async function openCards(ctx: ExtensionContext, state: Selection, args: string) {
	if (!ctx.hasUI) return;
	if (ctx.model?.provider !== PROVIDER) {
		ctx.ui.notify(S.notMagpie, "error");
		return;
	}
	const { signal } = state.controller;
	const direct = args.trim() === "current";
	let previous: MagpieCard[] | undefined;
	while (!signal.aborted) {
		const snapshot = await refresh(ctx, state, !direct || previous !== undefined);
		if (!snapshot || signal.aborted) return;
		if (previous) refreshFeedback(ctx, snapshot, previous);
		previous = snapshot.cards;
		const choice = await (direct ? showCurrent(ctx, snapshot, state) : browse(ctx, snapshot, state));
		if (choice !== S.refresh) return;
	}
}

export default function register(pi: ExtensionAPI): void {
	let state: Selection = { controller: new AbortController(), revision: 0 };
	let request: AbortSignal | undefined;
	let missingHeader = false;
	let userRun = false;

	function update(ctx: ExtensionContext) {
		void refresh(ctx, state).catch(() => { /* Pi can invalidate the context during reload. */ });
	}

	const resize = () => state.repaint?.();

	function reset() {
		process.stdout.off("resize", resize);
		state.repaint = undefined;
		state.controller.abort();
		state.scope = undefined;
		missingHeader = false;
		request = undefined;
		userRun = false;
	}

	function selectModel(ctx: ExtensionContext, cached?: Selection["cached"]) {
		reset();
		state = { controller: new AbortController(), revision: 0, cached };
		if (!ctx.hasUI) return;
		if (process.stdout.isTTY && ctx.model?.provider === PROVIDER) process.stdout.on("resize", resize);
		ctx.ui.setStatus(STATUS_KEY, undefined);
		update(ctx);
	}

	pi.on("session_start", (_, ctx) => selectModel(ctx));
	pi.on("model_select", (_, ctx) => selectModel(ctx, state.cached));
	pi.on("session_shutdown", reset);
	pi.on("before_agent_start", event => { userRun = event.messageType === "user"; });
	pi.on("agent_settled", (event, ctx) => {
		request = undefined;
		if (!event.aborted && (userRun || missingHeader)) {
			if (missingHeader) {
				if (state.scope) state.cached?.routes.delete(state.scope.asked);
				state.recover = true;
			}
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
		handler: (args, ctx) => openCards(ctx, state, args),
	});
}
