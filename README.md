# Magpie Quota for Pi

[中文说明](README.zh-CN.md) · [MIT License](LICENSE)

See the remaining quota or balance for your selected [Magpie](https://github.com/yetone/magpie) model in the [Pi](https://github.com/earendil-works/pi) footer. Run `/magpie` to inspect quota windows and reset times. The footer clears when you switch providers.

## Install

Requires Pi 1.10 or later and Node.js 20 or later.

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
- **Routing groups** — If the model ID matches no card, the footer uses `X-Magpie-Model` from the latest successful HTTP response that supplied it for this selection. Switching models clears `·last-route` until the gateway reports a new route.
- **Footer** — Wallets show their balance. The bar shows the lowest remaining percentage across shared limits, alongside that window’s reset time when available. `⚠` flags low quota (≤25%) or upcoming expiry within a week. Stale readings have a muted dot and a `(stale)` marker. Free plans show `·free`.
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
lib/i18n.ts       zh/en string tables and locale selection
test/             Formatting, cache, event and menu tests with synthetic data
```

## Development

```bash
npm run check     # tsc --noEmit + node --test
```

## License

[MIT License](LICENSE)
