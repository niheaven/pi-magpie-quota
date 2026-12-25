# Changelog

This project follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/)
and [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.3.4] - 2026-12-25

### Added

- Route details show the turn’s API cost, input and output tokens when the gateway records usage.

### Changed

- Window details no longer repeat the low-quota note; the quota bar already marks it in red.

## [0.3.3] - 2026-12-24

### Added

- Use Right or Enter to open a card or route, Left to return to the previous selection and Esc to close the menu.
- The trend shows its first and last readings, sample span and latest change. A hint appears while the second reading is pending.
- GitHub Actions checks formatting, lint, types and tests on Node.js 24 and 26.
- Dependabot groups weekly npm and GitHub Actions updates. Its npm pull requests can apply Biome migrations and formatting fixes automatically.

### Changed

- Card details group account information and quota windows. Compact usage rows distinguish normal, slightly fast and excessive consumption.
- Open details update when history arrives, keeping the selected action in focus.
- The minimum Node.js version is now 22.19.0 to match the Pi SDK.
- `npm run check` now runs Biome. Run `npm run typecheck` and `npm test` separately for type checking and tests.
- The lockfile uses the public npm registry. The test command now discovers both TypeScript and JavaScript tests on Node.js 24.

### Fixed

- Failed history requests can be retried by reopening or refreshing the card.
- Group summaries prioritize the group that triggered an alert. Refresh feedback in `/magpie current` ignores changes to unrelated cards.

## [0.3.2] - 2026-12-24

### Added

- Restore up to 12 readings from the current reset cycle using the last day of gateway history. Details show a trend, hourly and daily usage rates and elapsed time against quota used.
- Show wallet trends, independent quota group thresholds and the outcome of manual refreshes.

### Fixed

- Honor unlimited windows even when the gateway also supplies display text. Show exact metered amounts below each window and localize standard gateway labels.

## [0.3.1] - 2026-12-24

### Added

- `/magpie current` opens the selected card directly. Look up missing account activity on demand.
- Show gateway capacity estimates, routed tokens, equivalent API cost and daily spend when available.
- Track changes in remaining quota and the limiting window. Three falling readings over at least five minutes can estimate whether a fixed window will run out before reset.

### Changed

- The footer adapts to terminal width. Window details align reset countdowns and local reset times.

## [0.3.0] - 2026-12-24

### Added

- Recover the last successful route for the selected model from the Pi session. Inspect redacted routing attempts, timings and failure counts in `/magpie`.
- Compare cards from the same provider and inspect the limiting window, reading age, alert reasons, account activity and balance forecasts.

### Changed

- The compact footer shows the product, remaining percentage and reset countdown alongside the window duration when known.

## [0.2.0] - 2026-12-23

### Changed

- Hide empty duplicate cards while retaining valid zero readings. Round reset countdowns in hours and days to one decimal place.

### Fixed

- Isolate cached readings by gateway and credential. Ignore late route responses after switching models.

## [0.1.0] - 2026-12-23

### Added

- Show the selected Magpie model’s quota or balance in the Pi footer, with a progress bar, reset countdown and low-quota and stale-reading indicators.
- Browse cards and refresh readings with `/magpie`. Routing groups use the model reported by successful gateway responses.
- Choose English or Chinese from the host locale and refresh on session events without polling while idle.
