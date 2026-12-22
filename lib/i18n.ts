/**
 * UI strings, chosen once at load from the host locale: LC_ALL/LC_MESSAGES/LANG
 * first, else the ICU default locale. zh* → Chinese, anything else → English.
 */

export const zh = {
	// card data errors
	invalidCards: "Magpie 数据无效：cards 响应 data 必须是数组。",
	httpFailed: (status: number) => `Magpie 查询失败（HTTP ${status}）。`,
	queryFailed: "Magpie 查询失败或超时。",
	// shared status words
	held: "停派",
	noKey: "缺密钥",
	staleMark: "（旧）",
	alertMark: " ⚠",
	unknown: "读数未知",
	lastRoute: " ·上次路由",
	free: " ·free",
	sepName: "：",
	sepSemi: "；",
	// footer label
	footerQuota: (name: string, bar: string, pct: string, reset: string, mark: string) =>
		`${name} ${bar} 剩 ${pct}${reset}${mark}`,
	resetIn: (when: string) => ` · ${when}后重置`,
	// detail lines
	channel: "渠道：",
	kind: "类型：",
	account: "账户：",
	plan: "套餐：",
	balance: "余额：",
	heldNote: "当前未被网关派发（held）。",
	noKeyNote: "缺少读取密钥，额度未取得。",
	readAt: "读数时间：",
	notProvided: "未提供",
	asOf: "旧读数时间：",
	error: "本次错误：",
	noWindows: "窗口：未返回（不代表无限额或满额）。",
	unnamedWindow: "未命名窗口",
	unlimited: "无限额",
	usedPartial: (used: number) => `已用 ${used}%（口径不完整）`,
	remainingShort: (pct: string) => `剩余 ${pct}`,
	wallet: (text: string) => `钱包 ${text}`,
	amount: (a: number, l: number, unit: string) => `计量 ${a} / ${l}${unit ? ` ${unit}` : ""}`,
	resetCountdown: (when: string) => `${when}后重置`,
	resetAt: (when: string) => `重置 ${when}`,
	// command + notices
	refresh: "⟳ 强制刷新",
	close: "✕ 关闭",
	cardListTitle: "Magpie 额度卡片",
	cardTitle: (name: string) => `Magpie 额度：${name}`,
	noCard: "尚无匹配额度卡片",
	credsMissing: "Magpie 凭据未配置",
	notMagpie: "当前模型不是 magpie，没有额度卡片。",
	loginFirst: "Magpie 凭据未配置，请先登录。",
	commandDescription: "查看 Magpie 额度卡片（强制刷新，可逐卡展开窗口明细）",
};

export type Strings = typeof zh;

export const en: Strings = {
	invalidCards: "Invalid Magpie data: cards response `data` must be an array.",
	httpFailed: status => `Magpie query failed (HTTP ${status}).`,
	queryFailed: "Magpie query failed or timed out.",
	held: "paused",
	noKey: "no key",
	staleMark: " (stale)",
	alertMark: " ⚠",
	unknown: "unknown",
	lastRoute: " ·last-route",
	free: " ·free",
	sepName: ": ",
	sepSemi: "; ",
	footerQuota: (name, bar, pct, reset, mark) => `${name} ${bar} ${pct} left${reset}${mark}`,
	resetIn: when => ` · resets in ${when}`,
	channel: "channel: ",
	kind: "kind: ",
	account: "account: ",
	plan: "plan: ",
	balance: "balance: ",
	heldNote: "Not currently dispatched by the gateway (held).",
	noKeyNote: "Read key missing; quota not fetched.",
	readAt: "read at: ",
	notProvided: "not provided",
	asOf: "cached reading from: ",
	error: "last error: ",
	noWindows: "windows: none returned (neither unlimited nor full).",
	unnamedWindow: "unnamed",
	unlimited: "unlimited",
	usedPartial: used => `used ${used}% (incomplete reading)`,
	remainingShort: pct => `${pct} left`,
	wallet: text => `wallet ${text}`,
	amount: (a, l, unit) => `meter ${a} / ${l}${unit ? ` ${unit}` : ""}`,
	resetCountdown: when => `resets in ${when}`,
	resetAt: when => `resets ${when}`,
	refresh: "⟳ Refresh",
	close: "✕ Close",
	cardListTitle: "Magpie quota cards",
	cardTitle: name => `Magpie quota: ${name}`,
	noCard: "no matching quota card yet",
	credsMissing: "Magpie credentials not configured",
	notMagpie: "Current model is not a magpie model; no quota card.",
	loginFirst: "Magpie credentials not configured; please log in first.",
	commandDescription: "Browse Magpie quota cards (force refresh, per-card window detail)",
};

export function pickStrings(
	env: Record<string, string | undefined> = process.env,
	intlLocale: string = Intl.DateTimeFormat().resolvedOptions().locale,
): Strings {
	const raw = env.LC_ALL || env.LC_MESSAGES || env.LANG || intlLocale || "en";
	return /^zh/i.test(raw) ? zh : en;
}

export const S: Strings = pickStrings();
