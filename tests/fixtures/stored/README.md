# Stored data from released builds

Each folder is what that plugin version actually wrote, captured from the
released source running in the matrix — not hand-written:

| folder   | build     | cell       |
| -------- | --------- | ---------- |
| `1.0.0/` | `ee06230` | wp67-php83 |
| `1.0.3/` | `2832543` | wp71-php83 |

- `template.html` — a template saved by that build's site editor: two Content
  Areas (allow mode with a list; a second key in disallow mode).
- `meta-*.html` — meta saved by that build's post editor.
- `frontend.html` — the front end that build rendered, between two sentinels.

`tests/e2e/stored-data.spec.js` opens each one with the current build and
requires: no invalid blocks, attributes intact, byte-identical re-save of meta
and template, and the same front-end HTML (ignoring core's version-specific
`wp-block-paragraph` class and inter-tag whitespace).

## Regenerating

    git checkout <sha> -- src content-area-block.php && npm run build
    CAB_CAPTURE_VERSION=<version> CAB_NO_BUILD=1 CAB_WP=<wp> CAB_PHP=8.3 \
      node tests/bin/run.mjs e2e
    git checkout HEAD -- src content-area-block.php && npm run build

`playwright.config.js` runs only `capture-stored.js` while
`CAB_CAPTURE_VERSION` is set. Builds before 1.1.0 lose a same-tick change to
two areas, so the capture edits them one at a time.
