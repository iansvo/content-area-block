/**
 * Playwright config for one matrix cell. Run through `npm run test:e2e`
 * (tests/bin/run.mjs), which starts the cell and sets WP_BASE_URL, CAB_CELL
 * and STORAGE_STATE_PATH before this file is loaded.
 */
const path = require( 'node:path' );
const { defineConfig } = require( '@playwright/test' );

const cell = process.env.CAB_CELL || 'adhoc';
const artifacts =
	process.env.CAB_ARTIFACTS ||
	path.resolve( __dirname, '../artifacts', cell );

module.exports = defineConfig( {
	testDir: __dirname,
	// capture-stored.js regenerates tests/fixtures/stored/ from an old build;
	// it runs only on request (see tests/fixtures/stored/README.md).
	testMatch: process.env.CAB_CAPTURE_VERSION
		? '**/capture-stored.js'
		: '**/*.spec.js',
	outputDir: path.join( artifacts, 'pw-results' ),
	globalSetup: require.resolve( './global-setup.js' ),
	// Every test owns its data, so tests may run in any order and in parallel.
	fullyParallel: true,
	workers: Number( process.env.CAB_WORKERS || 2 ),
	// A retry would hide a flake; the release gate requires a clean first run.
	retries: 0,
	forbidOnly: true,
	timeout: 120_000,
	expect: { timeout: 20_000 },
	reporter: [
		[ 'list' ],
		[ 'json', { outputFile: path.join( artifacts, 'e2e-results.json' ) } ],
	],
	use: {
		baseURL: process.env.WP_BASE_URL,
		storageState: process.env.STORAGE_STATE_PATH,
		headless: true,
		viewport: { width: 1600, height: 1000 },
		trace: 'retain-on-failure',
		screenshot: 'only-on-failure',
	},
} );
