# Changelog

This project follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/)
and [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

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
