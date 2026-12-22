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
- **Routing groups** — request aliases like `auto/deepseek-flash` that match no card fall back to the actual model reported by the last `X-Magpie-Model` response header; the label is suffixed `·last-route` (`·上次路由` in Chinese).
- **Footer label** — balance cards show the money text; quota cards show a block progress bar, the bottleneck window's remaining percent and the nearest reset countdown. A theme-colored dot marks the tier (green ≥50%, yellow 25–50%, red <25%); `⚠` fires at ≤25% remaining or when the gateway's spend forecast burns the window out within a week; stale readings are marked stale; free plans get a `·free` suffix.
- **Refresh** — once per session start, model switch, and completed user turn, served from a 60 s TTL cache; no idle polling, no timers.
- **`/magpie`** — force-refreshes, then lists every card with the current model's card pinned first (`▸`); pick a card for its full window detail, refresh from within the browser, or close.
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
test/format.test.ts   node --test, pure functions, synthetic data only
```

## Development

```bash
npm run check     # tsc --noEmit + node --test
```

## License

[MIT License](LICENSE)
