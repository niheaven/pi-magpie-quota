import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as tick } from 'node:timers/promises';
import register from '../index.ts';
import { parseCards } from '../lib/cards.ts';
import { cardDetailLines } from '../lib/format.ts';
import { en, zh, S } from '../lib/i18n.ts';

const now = Date.parse('2026-02-02T12:00:00Z');
const iso = minutes => new Date(now + minutes * 60000).toISOString();

test('wallet splits, shared marker, remaining duration and balance history', () => {
	const [card] = parseCards({ data: [{ provider: 'demo', kind: 'balance', balance: '$10', sharedBalance: 'private',
		balanceSplit: [{ label: 'Granted', text: '$2' }, { label: 'Topped up', text: '$8' }],
		balanceParts: [{ text: 'skip' }], balanceTrend: { runsOut: iso(18000), points: [{ amount: 20 }, { amount: 10 }] },
	}] });
	const lines = cardDetailLines(card, now, zh).join(' ');
	assert.match(lines, /赠送余额：\$2.*充值余额：\$8.*剩余趋势 █▁.*12.5 天/);
	assert.ok(lines.includes(zh.shared));
	assert.doesNotMatch(lines, /private|skip/);
});

function host(t) {
	let command;
	const events = {}, notices = [];
	register({ on(name, fn) { events[name] = fn; }, registerCommand(_, def) { command = def; } });
	const ctx = { hasUI: true, model: { provider: 'magpie', id: 'demo/item', baseUrl: `https://${crypto.randomUUID()}.invalid` },
		modelRegistry: { getProviderAuth: async () => ({ auth: { apiKey: 'test' } }) },
		ui: { setStatus() {}, theme: { fg: (_, text) => text }, notify: msg => notices.push(msg) } };
	t.after(() => events.session_shutdown());
	return { notices, start: () => events.session_start({}, ctx), open: select => {
		ctx.ui.select = select;
		return command.handler('current', ctx);
	} };
}

test('startup restores only matching history, detects fast usage and never polls', async t => {
	t.mock.method(Date, 'now', () => now);
	const h = host(t);
	const resetsAt = iso(60);
	const points = [{ at: iso(-20), left: 99, resetsAt: iso(30) }, { at: iso(-10), left: 50, resetsAt, start: iso(-60) }, { at: iso(-5), left: 45, resetsAt }];
	const fetch = t.mock.method(globalThis, 'fetch', async url => {
		if (url.endsWith('/cards')) return Response.json({ data: [{ provider: 'demo', user: 'One', readAt: iso(0), windows: [{ name: 'test', remaining: 40, resetsAt }] }] });
		assert.equal(new URL(url).searchParams.get('user'), 'one');
		return Response.json({ data: [{ provider: 'demo', user: 'other', lines: [] }, { provider: 'demo', user: 'one', lines: [{ name: 'test', points }] }] });
	});
	h.start(); await tick();
	let result;
	await h.open(async (_, rows) => { result = rows.join(' '); return S.close; });
	assert.ok(result.includes(S.ahead));
	assert.ok(result.includes(`${S.rate} 60 ${S.points}/`));
	assert.ok(result.includes(S.projected));
	assert.match(result, /█[▄▅]▁/);
	assert.equal(fetch.mock.callCount(), 2);
});

test('manual refresh distinguishes unchanged, new and failed snapshots', async t => {
	const h = host(t);
	let i = 0;
	t.mock.method(globalThis, 'fetch', async () => {
		if (++i === 4) return new Response(null, { status: 503 });
		return Response.json({ data: [{ provider: 'demo', balance: i > 2 ? '$4' : '$5' }] });
	});
	await h.open(async () => i < 4 ? S.refresh : S.close);
	assert.deepEqual(h.notices.slice(0, 2), [S.unchanged, S.updated]);
	assert.ok(h.notices[2].includes(S.refreshFailed));
});

test('rolling and stale windows suppress pace and rates', () => {
	const w = { name: '5h', rolls: true, remaining: 40, resetsAt: iso(60), samples: [{ at: now - 600000, left: 80 }, { at: now, left: 40 }] };
	for (const card of [{ provider: 'demo', windows: [w] }, { provider: 'demo', windows: [{ ...w, rolls: false }], error: 'offline' }]) {
		assert.doesNotMatch(cardDetailLines(card, now, en).join(' '), /Time elapsed|Average use/);
	}
});
