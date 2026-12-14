# Contributing to Content Area Block

## Setup

```sh
npm install        # also installs the git hooks (prepare → core.hooksPath=.githooks)
                   # and runs `composer install` for PHP lint if composer is available
npm run build
npx playwright install chromium
```

Requires Node 22.19+ (24 recommended), WordPress Studio CLI (`studio` on PATH; tested on 1.24.0), PHP and Composer (for the pre-commit PHP lint).

## Tests

The PHP integration tests and Playwright E2E suite run against WordPress Studio (SQLite), once per matrix cell. The hook unit tests (`tests/unit/`) run `src/hooks.js` in jsdom under Jest with WordPress packages mocked, to drive selection and tree-identity edge cases that a browser cannot reach deterministically. `npm run test:matrix` runs them once before the first cell. There is no CI: the git hooks and a release stamp are the gate.

| Command | What it does |
| --- | --- |
| `npm run test:e2e` | Playwright suite against one matrix cell (default WordPress 7.2, PHP 8.2) |
| `npm run test:php` | PHP integration tests inside the same cell (`tests/php/`) |
| `npm run test:matrix` | Every cell, PHP + E2E; on a fully green run writes the release stamp for `HEAD` |
| `npm run test:unit` | jsdom/Jest hook tests, independent of Studio |
| `npm run env -- start\|stop\|reset\|destroy\|url` | Manage one disposable Studio site (`start` and `reset` need a build) |
| `npm run env -- cli core version` | Run WP-CLI inside the selected site via `studio wp` |

Select a cell with `CAB_WP=6.7|7.0|7.1|7.2`:

| Cell | Core pin | PHP | Site directory |
| --- | --- | --- | --- |
| `wp67` | 6.7.12 | 8.2 | `sites/e2e-wp67` |
| `wp70` | 7.0.9 | 8.2 | `sites/e2e-wp70` |
| `wp71` | 7.1.5 | 8.2 | `sites/e2e-wp71` |
| `wp72` | 7.2 | 8.2 | `sites/e2e-wp72` |

The sites live beside the checkout, outside Git. A checkout and its `.worktrees/*` share the sites: do not run the same cell concurrently from two worktrees. Studio assigns ports; the runner reads the URL from `studio status` and uses Studio auto-login. Each run checks the core pin, disables WordPress updates, and copies in the current build, PHP integration tests and test mu-plugin. Nothing is symlinked into the site. `reset` deletes and recreates the selected test site with a fresh database; `destroy` deletes it without recreating it. Artifacts (results, traces, logs, the stamp) go to the checkout's ignored `tests/artifacts/`.

Pass Playwright arguments after `--`, for example `npm run test:e2e -- -g "undo"`. `CAB_NO_START=1` requires an already-running site and still verifies the pin and copies the build. The matrix stops each site after use unless `CAB_KEEP=1`.

PHP 7.4 remains the declared minimum, checked statically by PHPCompatibilityWP (`testVersion=7.4-`) via `npm run lint:php` and on staged PHP in pre-commit. The last PHP 7.4 runtime run was green on WordPress 6.7 at `b1564e3`; Studio tests PHP 8.2 only.

### Rules for tests

- Each test creates its own posts, templates, users and meta through REST (`tests/e2e/support/fixtures.js` → `wp`) and deletes them afterwards. There is no shared state and no ordering.
- No `waitForTimeout`. Wait on store state or DOM state with `expect.poll` or locators.
- Every page is guarded: an uncaught page/React error, React's "Maximum update depth exceeded" warning, a block validation failure or a block crash boundary (including transient DOM during navigation) fails the test.
- The non-editor Query Loop branch displays a neutral “Content Area” label, not meta. Stock contributor/author users cannot edit another author's posts through REST `context=edit`; WordPress's Query Loop editor requests that context, so their preview cannot acquire those posts' private meta. The branch is a defensive fallback for alternative editors or custom permissions, not a route for viewing another author's meta. Evidence: `tests/artifacts/evidence/defect2-non-editor/` and `tests/e2e/query-loop.spec.js`.
- No tests of React internals and no whole-DOM snapshots. A test has to be able to fail. Check it by breaking the behaviour it covers.

### Undo and block identity

Core keeps its `blocks` and `selection` as transient entity edits; saving does not clear them. Core-data cannot extend another entity's transient properties through `addEntities`: it appends a config rather than merging it. Do not mutate the shared post-type config or duplicate it to change save behavior.

Content Area keeps a bounded per-editor identity cache, keyed by markup. Undo restores the meta markup independently of that cache. The persisted markup is pinned on load and on each save, and again by the first write after a save, because under load the save's effect can run only after a fast burst of typing has already pushed the saved tree out of the 64-entry input tier. If a paragraph is deleted and recreated with identical markup, the new IDs replace the cached IDs for the original; after more than 500 other pinned values the cache can forget a baseline that WordPress can still undo to. In both cases the area re-parses (or reuses) a tree whose client IDs no longer match the restored selection, so core's block sync has no block to put the caret in.

The area can restore a recorded selection by position (`src/hooks.js`). It keeps both endpoints (block path, block name, attribute and offset) for selections wholly in the area, scoped to the post, post type and meta key. Restoration happens only on a selection transition the area did not make: the entity selection changes (undo, redo, another editor) to an object other than the one this editor dispatched with its own last edit. Acknowledging a keystroke is never a restoration; 6.7 reports no caret move without an edit, so treating it as one rewound a caret moved after typing. On such a transition to a known selection object, both paths must resolve inside the area's live subtree and that subtree must serialize to the recorded markup; it is restored once, and the area only resets a selection if either endpoint differs. On any foreign transition the area offers a fresh array, empty or not, because core's block sync keys off array identity. For removal of the first block, the outgoing parent selection can inherit the last position in that block on the same markup. `saved-undo.spec.js` requires the next keystroke to land without refocus in both saved-undo scenarios on every matrix cell.

On 6.7, undoing the first edit is still an exception: that core version records no selection for the initial click, and the editor test expects the caret not to be restored. Core 6.7 may also re-clone inner block IDs on external updates; the tests check the resulting content without requiring particular IDs there.

## Git hooks

- **pre-commit:** ESLint on staged JS, `php -l` plus PHPCS (`phpcs.xml.dist`) on staged PHP.
- **pre-push:** build, then the full suite on WordPress 7.2. A failing test refuses the push. The tree must be clean and every pushed ref must be `HEAD`. A push that only deletes remote refs sends no commits, so it skips the suite and both checks; a deletion riding along with a branch update does not exempt the update.

**`--no-verify` is reserved for Ian.** Agents and contributors never use it. A hook that is wrong gets fixed in its own commit instead of skipped.

## Releasing

`npm run plugin-zip` and `npm version` run `tests/bin/release-gate.mjs` first. The gate refuses unless `tests/artifacts/release-stamp.json` exists, names the exact `HEAD` commit, records every matrix cell green with zero retries, and the tracked and untracked tree is clean. The ZIP is built from a fresh `git archive` of the stamped SHA with its own `npm ci`, never from the working copy's ignored build output. Run `npm run test:matrix` on the commit you intend to ship.

The WordPress.org SVN release is a manual step and stays Ian's.
