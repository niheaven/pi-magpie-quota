# Magpie Quota for Pi

[![Version](https://img.shields.io/github/package-json/v/niheaven/pi-magpie-quota)](CHANGELOG.md)
[![CI](https://github.com/niheaven/pi-magpie-quota/actions/workflows/ci.yml/badge.svg)](https://github.com/niheaven/pi-magpie-quota/actions/workflows/ci.yml)

[中文说明](README.zh-CN.md) · [MIT License](LICENSE)

See the remaining quota or balance for your selected [Magpie](https://github.com/yetone/magpie) model in the [Pi](https://github.com/earendil-works/pi) footer. Run `/magpie` to inspect quota windows and reset times. The footer clears when you switch providers.

## Install

Requires Pi 1.10 or later and Node.js 22.19.0 or later.

1. In Magpie, open **Agents** and turn on **Pi**.
2. Install the extension from your terminal.

    ```bash
    pi install git:github.com/niheaven/pi-magpie-quota
    ```

3. Start Pi or run `/reload` in an existing session. Select a model from the `magpie` provider.

To try a local checkout without installing it, run `pi -e ./index.ts` from the repository root.

## Behavior

- **Data source** — `GET {root}/v1/magpie/quotas/cards`; root and key come from the host's `magpie` provider credentials.
- **Ownership** — a model belongs to the card whose `provider` is a prefix segment of the model id (longest prefix wins; when the gateway lists the same provider twice, the error-free card with readings wins).
- **Routing groups** — Direct card matches take priority. Otherwise the footer uses `X-Magpie-Model` from a successful response and marks the footer `↪` and the menu row `·last-route`. On session start, reload or model selection, the extension can recover a route from `GET /v1/magpie/route?session=…&redact=1`. If the final successful response lacks the header, it checks once when the turn settles. There is no polling.
- **Session matching** — Recovery requires the gateway to recognize Pi’s session ID. Only a completed, successful main request for the selected model qualifies. An empty history shows `waiting for first route`. A known route with no matching card shows `no quota data for this model`. Unavailable or restricted history leaves the existing reading in place.
- **Route details** — In `/magpie`, choose **Last successful route details** to look up the latest session request. If it matches, the extension requests `route?id=…&redact=1` when an ID is available. The view shows requested and routed models, strategy, HTTP status, timings and attempts with recognized failure categories. It omits account identities and raw errors. Each lookup times out after 3 seconds. Failed attempts are counted by reason or HTTP status for this request. A session lookup returning 403 or 404 pauses lookups for that gateway, credential and session for 60 seconds.
- **Footer** — `● Product ███░░░░░ 38% 5.8d/7d` shows the product, remaining quota and reset countdown alongside the window length. Here 38% remains and the seven-day window resets in 5.8 days. An unknown period shows only the countdown (`↻30m`). The footer removes recognized gateway labels before or after the product name. Both `DemoHub · Product` and `Product · DemoHub` display as `Product`. Wallets show their balance. `⚠` flags low quota (≤25%) or upcoming expiry within a week. Stale readings have a muted dot and a `(stale)` marker. Free plans show `·free`.
- **Card details** — `/magpie` keeps full card names. Compare windows and cards from the same provider without adding shared balances. `▸` marks the limiting window. Window rows align by terminal display width. Bars and percentages use the footer's color bands. The countdown precedes the local reset time in parentheses. Details show reading age, local reset times and warning reasons. A fresh `balanceTrend.runsOut` supplies the projected depletion date. Window `runsOutAt` refers to expiring credits. A window awaiting a new reading after reset shows no percentage.
- **Keyboard** — Use ↑/↓ to move and → or Enter to open a card or run an action. ← returns one level and keeps your selection. Esc closes all levels.
- **Quick view** — `/magpie current` opens the matching card using the normal 60-second cache. Choose Refresh to fetch again. Details open immediately with available data. Choose **Look up last use** to request missing activity for a window card via `statusline?format=json&only=…` (3-second timeout). Ambiguous matches show unknown.
- **Terminal width** — At 90 columns or more the bar has eight cells. At 60–89 it has five. Below 60 the bar disappears and the countdown takes priority over the period. Long products retain both ends. `×2` means two eligible cards share a provider. The displayed reading belongs to one candidate. The exact account is unconfirmed.
- **Gateway estimates** — When available, `holds.tokens` estimates full window capacity and `holds.routed.tokens` counts traffic through Magpie. `spend.cost` or priced `holds.cost` gives the entire window's equivalent value at API prices. Restricted keys may omit these figures. Wallets can show `balanceTrend.perDay`.
- **Recent changes** — Details show changes in percentage points and limiting window switches. The local projection needs three falling readings spanning at least five minutes in the same fixed reset cycle. It compares linear depletion with the reset time. Rolling windows skip projections. Samples stay in memory and stale readings hide estimates.
- **Balance details** — When available, the card separates granted and topped-up credit, marks shared funds and shows a balance sparkline with the gateway's expected time left.
- **Groups** — A card with only independent groups shows the lowest remaining share among groups in alert, or among all readable groups when none is in alert. The count includes all readable groups. A positive `alertAt` refers to the percentage used. Without an explicit threshold, independent groups have no local alert.
- **History and pace** — For selected or opened cards with a fresh named window, the extension can load one day from `GET /v1/magpie/quotas/history` in the background. Up to 12 readings from the same cycle supply a sparkline and average percentage points per hour and day. Rates require five minutes without a refill. Fixed windows compare elapsed time with usage whenever the start or duration is known. Usage 5 percentage points ahead of elapsed time is slightly ahead. At 10 points it is too fast. A trend shows the first and latest readings and the sample span. Red means consumption, green means recovery and gray means no change.
- **Refresh** — Late history updates the open detail view. Reopening or refreshing retries failed lookups. `/magpie current` compares only the selected card. The browser compares all visible cards. Gateway balance strings retain their original currency and precision.
- **Route reuse** — Switching back within 60 seconds can reuse a successful route for the same gateway, credential, session and requested model. A new response header wins. A missing header triggers a fresh lookup at settlement.
- **Reset countdown** — The footer and `/magpie` details round times under an hour up to the next whole minute. Longer times use hours or, from 24 hours onward, days. Both round to one decimal place and omit trailing zeros (`1.5h`, `6.5d`, `7d`).
- **Refresh** — Session start, model changes, new routes and completed user turns reuse results for 60 seconds. If a request fails, previous readings for the same gateway and key appear as stale. Use `/magpie` to retry immediately.
- **`/magpie`** — Refresh the list and open a card for details. The current card appears first (`▸`). Each provider keeps all cards with quota or balance data, including zero values. If none have readings, one card remains for troubleshooting.
- **Language** — the UI language is chosen at load from the host locale (`LC_ALL` > `LC_MESSAGES` > `LANG` > ICU locale): `zh*` renders Chinese, anything else English.

## Limitations

- The extension reads gateway snapshots and marks readings older than 14 hours as stale.
- No configuration keys and no timer-based refresh; anything time-sensitive advances only on the events above.
- Read-only: the extension never triggers a gateway refresh or a card re-read on the provider side.

## Project layout

```text
index.ts          extension entry: events, footer painting, /magpie browser
lib/cards.ts      cards endpoint read (5s timeout, 60s TTL, dedup, keep-last-on-error) + tolerant decoder
lib/format.ts     pure projection: model matching, bottleneck reading, progress bar, labels, detail lines
lib/details.ts    live detail selector for pending history
lib/restore.ts    optional gateway history for the current reset cycle
lib/history.ts    in-memory quota samples and limiting window changes
lib/route.ts      session recovery and redacted route details
lib/i18n.ts       zh/en string tables and locale selection
test/             Formatting, cache, event and menu tests with synthetic data
```

## Development

```bash
npm ci
npm run check       # Biome formatting, lint and imports
npm run typecheck
npm test
```

## License

[MIT License](LICENSE)
