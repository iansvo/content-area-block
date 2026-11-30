# Contributing to Content Area Block

## Setup

```sh
npm install        # also installs the git hooks (prepare → core.hooksPath=.githooks)
                   # and runs `composer install` for PHP lint if composer is available
npm run build
```

Requires Node 22.19+ (24 recommended), Docker (for `wp-env`), PHP and Composer (for the pre-commit PHP lint).

## Tests

Everything runs against real WordPress in Docker through `wp-env`. There is no CI: the git hooks and a release stamp are the gate.

| Command | What it does |
| --- | --- |
| `npm run test:e2e` | Playwright suite against one matrix cell (default WordPress 7.2, PHP 8.3) |
| `npm run test:php` | PHP integration tests inside the same cell (`tests/php/`) |
| `npm run test:matrix` | Every cell, PHP + E2E; on a fully green run writes the release stamp for `HEAD` |
| `npm run env -- start\|stop\|destroy\|url` | Manage one cell's environment |

Select a cell with `CAB_WP=6.7|7.1|7.2` and `CAB_PHP=8.3|7.4` (7.4 exists only for 6.7, the declared minimum):

| Cell | Core | PHP | URL |
| --- | --- | --- | --- |
| `wp67-php74` | 6.7.12 | 7.4 | http://localhost:8961 |
| `wp67-php83` | 6.7.12 | 8.3 | http://localhost:8962 |
| `wp71-php83` | 7.1.5 | 8.3 | http://localhost:8963 |
| `wp72-php83` | 7.2-RC3 (swap to GA when released) | 8.3 | http://localhost:8964 |

Configs live in `tests/env/<cell>.wp-env.json`. Paths in them resolve from the repository root, which is where the scripts run `wp-env`. Artifacts (results, traces, logs, the stamp) go to `tests/artifacts/`, which is ignored.

Pass Playwright arguments after `--`, for example `npm run test:e2e -- -g "undo"`. `CAB_NO_START=1` reuses a running cell without restarting it.

### Rules for tests

- Each test creates its own posts, templates, users and meta through REST (`tests/e2e/support/fixtures.js` → `wp`) and deletes them afterwards. There is no shared state and no ordering.
- No `waitForTimeout`. Wait on store state or DOM state with `expect.poll` or locators.
- Every page is guarded: an uncaught page/React error, React's "Maximum update depth exceeded" warning, a block validation failure or a block crash boundary (including transient DOM during navigation) fails the test.
- The non-editor Query Loop branch displays a neutral “Content Area” label, not meta. Stock contributor/author users cannot edit another author's posts through REST `context=edit`; WordPress's Query Loop editor requests that context, so their preview cannot acquire those posts' private meta. The branch is a defensive fallback for alternative editors or custom permissions, not a route for viewing another author's meta. Evidence: `tests/artifacts/evidence/defect2-non-editor/` and `tests/e2e/query-loop.spec.js`.
- No tests of React internals and no whole-DOM snapshots. A test has to be able to fail. Check it by breaking the behaviour it covers.

### Undo and block identity

Core keeps its `blocks` and `selection` as transient entity edits; saving does not clear them. Core-data cannot extend another entity's transient properties through `addEntities`: it appends a config rather than merging it. Do not mutate the shared post-type config or duplicate it to change save behavior.

Content Area keeps a bounded per-editor identity cache, keyed by markup. Undo restores the meta markup independently of that cache. The persisted markup is pinned on load and on each save, and again by the first write after a save, because under load the save's effect can run only after a fast burst of typing has already pushed the saved tree out of the 64-entry input tier. If a paragraph is deleted and recreated with identical markup, the new IDs replace the cached IDs for the original; after more than 500 other pinned values the cache can forget a baseline that WordPress can still undo to. In both cases the area re-parses (or reuses) a tree whose client IDs no longer match the restored selection, so core's block sync has no block to put the caret in.

The area restores the caret by position instead (cache-miss restoration in `src/hooks.js`). Before each edit it records where the edit's outgoing and incoming selections sit: block path, block name, attribute and offset, on the exact markup. Undo restores those selection objects by reference, so the record lives exactly as long as the undo history. When a restored selection was recorded on the markup now shown and the block editor's caret is not already on that block, the area selects the block at the recorded path and offset. Removing the first block selects the area itself before the removal is recorded; that selection inherits the caret recorded a moment before on the same markup. `saved-undo.spec.js` requires the next keystroke to land without a refocus in both cases on every cell.

This also gives 6.7 the caret back after undo to a saved baseline, which 6.7's block sync never restores into controlled inner blocks. Two 6.7 limits remain: undoing the very first edit loses the caret, because 6.7 records no selection for a click, and the area's client IDs change after any external update, because 6.7 hands back re-cloned store IDs. The tests pin both.

## Git hooks

- **pre-commit:** ESLint on staged JS, `php -l` plus PHPCS (`phpcs.xml.dist`) on staged PHP.
- **pre-push:** build, then the full suite on WordPress 7.2. A failing test refuses the push. The tree must be clean and every pushed ref must be `HEAD`. A push that only deletes remote refs sends no commits, so it skips the suite and both checks; a deletion riding along with a branch update does not exempt the update.

**`--no-verify` is reserved for Ian.** Agents and contributors never use it. A hook that is wrong gets fixed in its own commit instead of skipped.

## Releasing

`npm run plugin-zip` and `npm version` run `tests/bin/release-gate.mjs` first. The gate refuses unless `tests/artifacts/release-stamp.json` exists, names the exact `HEAD` commit, records every matrix cell green with zero retries, and the tracked and untracked tree is clean. The ZIP is built from a fresh `git archive` of the stamped SHA with its own `npm ci`, never from the working copy's ignored build output. Run `npm run test:matrix` on the commit you intend to ship.

The WordPress.org SVN release is a manual step and stays Ian's.
