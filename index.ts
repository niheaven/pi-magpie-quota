/**
 * pi-magpie-quota: when a magpie model is selected, show the matching gateway
 * card's (provider's) quota or balance in the footer.
 *
 * - Card source: `GET {root}/v1/magpie/quotas/cards` (60s TTL, no idle polling).
 * - Ownership: the card provider is a prefix of the model id; routing-group
 *   models (e.g. `auto/deepseek-flash`) that match nothing fall back to the
 *   actual model reported by the last `X-Magpie-Model` response header.
 * - Footer: themed color dot by remaining tier, block progress bar, reset
 *   countdown, ⚠ when ≤25% left or the window burns out within a week.
 * - Non-magpie models or missing readings clear the footer entry; no placeholder.
 */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { readCards, type CardsSnapshot, type MagpieCard } from "./lib/cards.ts";
import {
	cardDetailLines, cardName, cardReading, footerLabel, isFreePlan, matchCard, tierTone,
	type Tone,
} from "./lib/format.ts";
import { S } from "./lib/i18n.ts";

const PROVIDER = "magpie";
const STATUS_KEY = "magpie-quota";
const REFRESH = S.refresh;
const CLOSE = S.close;

/** `http://host:port/v1` → `http://host:port`; the cards endpoint sits outside /v1. */
function baseRoot(baseUrl: string): string | undefined {
	try {
		const url = new URL(baseUrl);
		if (url.protocol !== "http:" && url.protocol !== "https:") return;
		let path = url.pathname.replace(/\/+$/u, "");
		if (path.toLowerCase().endsWith("/v1")) path = path.slice(0, -3);
		return `${url.origin}${path}`;
	} catch {
		return undefined;
	}
}

async function resolveAuth(ctx: ExtensionContext): Promise<{ root: string; key: string } | undefined> {
	const registry = ctx.modelRegistry as {
		getProviderAuth?: (id: string) => Promise<{ auth?: { apiKey?: string; baseUrl?: string } }>;
	};
	let auth: { apiKey?: string; baseUrl?: string } | undefined;
	try {
		auth = typeof registry.getProviderAuth === "function"
			? (await registry.getProviderAuth(PROVIDER))?.auth
			: undefined;
	} catch { /* not logged in or unsupported host; treat as missing credentials */ }
	if (!auth?.apiKey) return;
	const key = auth.apiKey;
	const root = baseRoot(auth.baseUrl ?? ctx.model?.baseUrl ?? "");
	return root ? { root, key } : undefined;
}

/** One themed segment; index.ts paints it with ctx.ui.theme.fg at render time. */
interface Segment { tone: Tone; text: string; }

function footerSegments(card: MagpieCard, now = Date.now()): { segments: Segment[]; alert: boolean } {
	const { percent, alert } = cardReading(card, now);
	const tone = tierTone(percent);
	const segments: Segment[] = [{ tone, text: alert ? "⚠" : "●" }];
	const label = footerLabel(card, now);
	segments.push({ tone: alert ? "error" : tone === "muted" ? "muted" : "accent", text: ` ${label}` });
	if (isFreePlan(card)) segments.push({ tone: "muted", text: S.free });
	return { segments, alert };
}

export default function register(pi: ExtensionAPI): void {
	let lifetime = new AbortController();
	let userRun = false;
	/** Last actual model the gateway reported (a routing-group member); prefix-match fallback. */
	let lastRouted: string | undefined;

	function cardFor(cards: MagpieCard[] | undefined, modelId: string):
		{ card: MagpieCard; routed: boolean } | undefined {
		if (!cards?.length) return;
		const direct = matchCard(cards, modelId);
		if (direct) return { card: direct, routed: false };
		if (lastRouted) {
			const via = matchCard(cards, lastRouted);
			if (via) return { card: via, routed: true };
		}
		return undefined;
	}

	function paint(ctx: ExtensionContext, segments: Segment[]): void {
		const theme = ctx.ui.theme;
		ctx.ui.setStatus(STATUS_KEY, segments.map(s => theme.fg(s.tone, s.text)).join(""));
	}

	function render(ctx: ExtensionContext, snapshot: CardsSnapshot): void {
		if (!ctx.hasUI || ctx.model?.provider !== PROVIDER) {
			ctx.ui.setStatus(STATUS_KEY, undefined);
			return;
		}
		const match = cardFor(snapshot.cards, ctx.model.id);
		if (!match) {
			paint(ctx, [{ tone: "muted", text: snapshot.error ?? S.noCard }]);
			return;
		}
		const { segments } = footerSegments(match.card);
		if (match.routed) segments.push({ tone: "muted", text: S.lastRoute });
		paint(ctx, segments);
	}

	async function refresh(ctx: ExtensionContext, force = false): Promise<void> {
		if (!ctx.hasUI || ctx.model?.provider !== PROVIDER) {
			ctx.ui?.setStatus(STATUS_KEY, undefined);
			return;
		}
		const auth = await resolveAuth(ctx);
		if (!auth) {
			paint(ctx, [{ tone: "muted", text: S.credsMissing }]);
			return;
		}
		const snapshot = await readCards(auth.root, auth.key, force);
		if (lifetime.signal.aborted) return;
		render(ctx, snapshot);
	}

	pi.on("session_start", (_event, ctx) => {
		lifetime.abort();
		lifetime = new AbortController();
		lastRouted = undefined;
		void refresh(ctx).catch(() => {});
	});
	pi.on("session_shutdown", () => {
		lifetime.abort();
		userRun = false;
		lastRouted = undefined;
	});
	pi.on("model_select", (_event, ctx) => {
		lifetime.abort();
		lifetime = new AbortController();
		void refresh(ctx).catch(() => {});
	});
	pi.on("before_agent_start", event => { userRun = event.messageType === "user"; });
	// Refresh once after a normal user turn (hits the TTL cache; no idle polling).
	pi.on("agent_settled", (event, ctx) => {
		const normal = userRun;
		userRun = false;
		if (!normal || event.aborted) return;
		void refresh(ctx).catch(() => {});
	});
	// After a routing-group request the gateway reports the actual model in a
	// response header; use it to point the footer at the card really consumed.
	pi.on("after_provider_response", (event, ctx) => {
		if (ctx.model?.provider !== PROVIDER) return;
		const model = event.headers?.["x-magpie-model"];
		if (typeof model !== "string" || !model || model === lastRouted) return;
		lastRouted = model;
		void refresh(ctx).catch(() => {});
	});

	pi.registerCommand("magpie", {
		description: S.commandDescription,
		handler: async (_args, ctx) => {
			if (!ctx.hasUI) return;
			if (ctx.model?.provider !== PROVIDER) {
				ctx.ui.notify(S.notMagpie, "error");
				return;
			}
			const auth = await resolveAuth(ctx);
			if (!auth) {
				ctx.ui.notify(S.loginFirst, "error");
				return;
			}
			let snapshot = await readCards(auth.root, auth.key, true);
			render(ctx, snapshot);
			await browse(ctx, snapshot, auth);
		},
	});

	/** Card list → per-card detail → back; refresh re-reads the gateway. */
	async function browse(ctx: ExtensionContext, snapshot: CardsSnapshot,
		auth: { root: string; key: string }): Promise<void> {
		const now = Date.now();
		const cards = snapshot.cards ?? [];
		const currentId = ctx.model?.id;
		const current = currentId ? matchCard(cards, currentId) : undefined;
		const label = (card: MagpieCard): string => {
			const { segments } = footerSegments(card, now);
			const theme = ctx.ui.theme;
			const text = segments.map(s => theme.fg(s.tone, s.text)).join("");
			return card === current ? `▸ ${text}` : `  ${text}`;
		};
		const options = [
			...cards.map(label),
			...(snapshot.error ? [`⚠ ${snapshot.error}`] : []),
			REFRESH, CLOSE,
		];
		const choice = await ctx.ui.select(S.cardListTitle, options);
		if (choice === undefined || choice === CLOSE) return;
		if (choice === REFRESH) {
			snapshot = await readCards(auth.root, auth.key, true);
			render(ctx, snapshot);
			return browse(ctx, snapshot, auth);
		}
		const index = cards.findIndex(card => label(card) === choice);
		if (index < 0) return;
		const card = cards[index];
		const detail = await ctx.ui.select(S.cardTitle(cardName(card)),
			[...cardDetailLines(card, now), REFRESH, CLOSE]);
		if (detail === REFRESH) {
			snapshot = await readCards(auth.root, auth.key, true);
			render(ctx, snapshot);
			return browse(ctx, snapshot, auth);
		}
		if (detail === CLOSE) return;
		return browse(ctx, snapshot, auth);
	}
}
