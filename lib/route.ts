import { isRec } from "./cards.ts";
import { quantity } from "./format.ts";
import type { Strings } from "./i18n.ts";

export interface RouteScope {
    root: string;
    key: string;
    session: string;
    asked: string;
    signal: AbortSignal;
}

function label(value: unknown) {
    if (
        typeof value === "string" &&
        value.trim() &&
        !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value)
    )
        return value.trim();
}

function status(value: unknown) {
    const code = unsigned(value);
    if (code && code >= 100 && code < 600) return code;
}

function failure(value: unknown): keyof Strings["failures"] | undefined {
    if (value === "rate" || value === "quota" || value === "timeout")
        return value;
}

function unsigned(value: unknown) {
    if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0)
        return value;
}

// Never retain account identities, raw errors or the gateway's full trace.
function decode(value: unknown, asked: string) {
    if (!isRec(value) || !label(asked) || value.asked !== asked) return;
    if (value.kind !== undefined && value.kind !== "") return;
    const model = label(value.model);
    const code = status(value.status);
    if (!model || value.done !== true || !code || code < 200 || code >= 300)
        return;
    const id = unsigned(value.id) || undefined;
    const tries = Array.isArray(value.tries)
        ? value.tries.filter(isRec).map((t) => ({
              model: label(t.model),
              code: status(t.status),
              reason: failure(t.fail),
              failed: Boolean(label(t.fail) || label(t.error)),
          }))
        : [];
    return {
        id,
        asked,
        model,
        code,
        tries,
        routing: label(value.routing),
        ms: unsigned(value.ms),
        ttft: unsigned(value.ttft_ms),
    };
}

type Route = NonNullable<ReturnType<typeof decode>>;

function money(value: unknown) {
    return typeof value === "number" && Number.isFinite(value) && value >= 0
        ? value
        : 0;
}

// A route id names exactly one turn, so one cached answer per id is enough.
let lastCost: { id: number; text: string } | undefined;

async function costLine(scope: RouteScope, id: number, s: Strings) {
    if (lastCost?.id === id) return lastCost.text;
    let text: string | undefined;
    try {
        const res = await fetch(
            `${scope.root}/v1/magpie/usage/requests?route=${id}&limit=50`,
            {
                headers: {
                    Authorization: `Bearer ${scope.key}`,
                    Accept: "application/json",
                },
                signal: AbortSignal.any([
                    scope.signal,
                    AbortSignal.timeout(2000),
                ]),
                redirect: "error",
            },
        );
        if (!res.ok) return;
        const body: unknown = await res.json();
        if (!isRec(body) || !Array.isArray(body.rows)) return;
        let cost = 0;
        let input = 0;
        let output = 0;
        let found = false;
        for (const row of body.rows) {
            if (!isRec(row)) continue;
            cost += money(row.cost);
            input += money(row.in);
            output += money(row.out);
            found = true;
        }
        if (found && cost > 0)
            text =
                `${s.turnCost}${s.sepName}$` +
                `${quantity(Number(cost.toPrecision(4)), s)} · ` +
                `${quantity(input, s)}→${quantity(output, s)}`;
    } catch {
        // Older gateways record no usage rows for a route.
    }
    lastCost = text ? { id, text } : undefined;
    return text;
}

function failureSummary(route: Route, s: Strings) {
    const counts = new Map<string, number>();
    for (const t of route.tries) {
        if (!t.failed && (t.code ?? 0) < 400) continue;
        const fallback =
            t.code && t.code >= 400 ? `HTTP ${t.code}` : s.otherFailure;
        const reason = t.reason ? s.failures[t.reason] : fallback;
        counts.set(reason, (counts.get(reason) ?? 0) + 1);
    }
    return Array.from(counts, ([name, count]) => `${name} ×${count}`).join(
        " · ",
    );
}

export async function routeLines(
    scope: RouteScope,
    s: Strings,
): Promise<string[]> {
    const latest = await readRoute(scope);
    if (!latest) return [s.routeUnavailable];
    const detail = latest.id ? await readRoute(scope, latest.id) : undefined;
    const route = detail && detail.model === latest.model ? detail : latest;
    const lines = [
        s.asked + s.sepName + route.asked,
        s.actual + s.sepName + route.model,
    ];
    if (route.routing) lines.push(s.strategy + s.sepName + route.routing);
    lines.push(s.status + s.sepName + route.code);
    if (route.ttft !== undefined)
        lines.push(`${s.firstToken}${s.sepName}${route.ttft} ms`);
    if (route.ms !== undefined)
        lines.push(`${s.totalTime}${s.sepName}${route.ms} ms`);
    if (route.id) {
        const spend = await costLine(scope, route.id, s);
        if (spend) lines.push(spend);
    }
    if (route.tries.length)
        lines.push(s.attempts + s.sepName + route.tries.length);
    const summary = failureSummary(route, s);
    if (summary) lines.push(s.failed + s.sepName + summary);
    for (const [i, attempt] of route.tries.entries()) {
        const reason = attempt.reason ? s.failures[attempt.reason] : undefined;
        lines.push(
            [
                `${i + 1}. ${attempt.model ?? s.notProvided}`,
                attempt.code,
                reason,
            ]
                .filter(Boolean)
                .join(" · "),
        );
    }
    return lines;
}

// A missing route ID is request-specific and must never disable session lookup.
let denied:
    | { root: string; key: string; session: string; until: number }
    | undefined;

function blocked(scope: RouteScope) {
    return (
        denied &&
        denied.root === scope.root &&
        denied.key === scope.key &&
        denied.session === scope.session &&
        Date.now() < denied.until
    );
}

function rememberDenial(scope: RouteScope, status: number) {
    if (scope.signal.aborted || ![403, 404].includes(status)) return;
    denied = {
        root: scope.root,
        key: scope.key,
        session: scope.session,
        until: Date.now() + 60_000,
    };
}

function parseReply(body: unknown, scope: RouteScope, id?: number) {
    if (!isRec(body) || scope.signal.aborted) return;
    if (id === undefined) {
        if (body.session !== scope.session) return;
        if (body.route === null) return null;
    }
    const route = decode(body.route, scope.asked);
    if (id === undefined || route?.id === id) return route;
}

/** Null means the gateway explicitly reported an empty session. */
export async function readRoute(
    scope: RouteScope,
    id?: number,
): Promise<Route | null | undefined> {
    if (!scope.session || scope.signal.aborted) return;
    if (id === undefined && blocked(scope)) return;
    const query = new URLSearchParams(
        id === undefined ? { session: scope.session } : { id: String(id) },
    );
    query.set("redact", "1");
    try {
        const res = await fetch(`${scope.root}/v1/magpie/route?${query}`, {
            headers: {
                Authorization: `Bearer ${scope.key}`,
                Accept: "application/json",
            },
            signal: AbortSignal.any([scope.signal, AbortSignal.timeout(3000)]),
            redirect: "error",
        });
        if (!res.ok) {
            if (id === undefined) rememberDenial(scope, res.status);
            return;
        }
        return parseReply(await res.json(), scope, id);
    } catch {
        // Older gateways and read-only keys may not support route lookup.
        return;
    }
}
