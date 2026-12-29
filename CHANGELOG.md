# Changelog

## Unreleased

- **Renamed to Remind Me How To Code.** The display name, packages (`@remind-me-how-to-code/*`), repository (`github.com/tikon-off/remind-me-how-to-code`) and release archive (`remind-me-how-to-code-<version>.tar.gz`) use the new name. The project began as TeachMeCoding by lxiao; see [NOTICE](NOTICE).
- **The default data folder moved** from `~/.teach-me-coding/` to `~/.remind-me-how-to-code/`. The first start renames the old folder in one step, never copies or merges, and leaves both folders alone if a rename is not possible. See [Data directory](docs/configuration.md#data-directory).
- Starting an older build after the move creates a new empty `~/.teach-me-coding/`. This build keeps using the moved data in `~/.remind-me-how-to-code/` and warns that the old folder is left untouched; the older build cannot see that data.
- **Environment variables were renamed** from `TMC_*` to `RMHTC_*` (`RMHTC_DATA_DIR`, `RMHTC_WEB_PORT`, `RMHTC_PREVIEW_ORIGIN`, `RMHTC_AGENT_DEBUG_SNAPSHOTS`, `RMHTC_LOG_LEVEL`). The old `TMC_*` names are deprecated: they still work for this release, with a startup warning, and are removed in the next release.
- Saved theme and language choices, the skill-install record and the temporary-file prefix now use `rmhtc` names. The old browser keys and file names are still read and are moved or replaced on first use.
- Browser and server share new wire names (`X-RMHTC-Client`, `X-RMHTC-Token`, `rmhtc-terminal`, `rmhtc-token.*`). Update any script that calls the local API directly.
- Learning requirements saved by earlier versions now carry English labels (for example "Learning goal" and "Desired outcome"). The first start after an upgrade from v0.2.0 or older may leave an `app.db.before-migration-14` copy of the database in the data folder; delete it when you no longer need it.
