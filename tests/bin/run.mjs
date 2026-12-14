#!/usr/bin/env node
/**
 * Run the suite against one Studio cell (CAB_WP, default 7.2; PHP 8.2).
 *
 *   node tests/bin/run.mjs e2e [playwright args]
 *   node tests/bin/run.mjs php
 *   node tests/bin/run.mjs all
 *
 * Builds first (the plugin loads build/, not src/, so a stale build would be
 * tested instead of the source); CAB_NO_BUILD=1 skips that.
 * Starts or reuses Studio and stages a fresh copy of the build and fixtures.
 * Artifacts go to tests/artifacts/<cell>/.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, cellName } from './cells.mjs';
import { startUnlocked, cli, stop, withCellLock } from './env.mjs';

export function runCell(
	name,
	what,
	extra = [],
	{ stopWhenDone = false } = {}
) {
	return withCellLock( name, () => {
		try {
			const artifacts = path.join( ROOT, 'tests/artifacts', name );
			fs.mkdirSync( artifacts, { recursive: true } );
			const site = startUnlocked( name, {
				reuse: Boolean( process.env.CAB_NO_START ),
			} );

			let ok = true;
			if ( what === 'php' || what === 'all' ) {
				ok = runPhp( name, artifacts ) && ok;
			}
			if ( what === 'e2e' || what === 'all' ) {
				ok = runE2e( name, site, artifacts, extra ) && ok;
			}
			return ok;
		} finally {
			if ( stopWhenDone ) {
				// Keep ownership until Studio has stopped; another runner may now stage.
				stop( name );
			}
		}
	} );
}

function runPhp( name, artifacts ) {
	process.stdout.write( `\n== PHP integration tests (${ name }) ==\n` );
	let out = '';
	let ok = true;
	try {
		out = cli(
			name,
			[
				'eval-file',
				'wp-content/plugins/content-area-block/tests/php/run.php',
			],
			{ capture: true }
		);
	} catch ( error ) {
		out = error.message;
		ok = false;
	}
	fs.writeFileSync( path.join( artifacts, 'php-results.txt' ), out );
	process.stdout.write( out );
	// The runner prints a final machine-readable line.
	if ( ! /^CAB-PHP-RESULT: PASS/m.test( out ) ) {
		ok = false;
	}
	return ok;
}

export function runE2e( name, { baseURL, autoLoginUrl }, artifacts, extra ) {
	process.stdout.write( `\n== E2E (${ name }, ${ baseURL }) ==\n` );
	const res = spawnSync(
		path.join( ROOT, 'node_modules/.bin/playwright' ),
		[ 'test', '-c', 'tests/e2e/playwright.config.js', ...extra ],
		{
			cwd: ROOT,
			stdio: 'inherit',
			env: {
				...process.env,
				CAB_CELL: name,
				WP_BASE_URL: baseURL,
				CAB_STUDIO_LOGIN_URL: autoLoginUrl,
				CAB_ARTIFACTS: artifacts,
				STORAGE_STATE_PATH: path.join(
					artifacts,
					'storage/admin.json'
				),
			},
		}
	);
	return res.status === 0;
}

if ( import.meta.url === `file://${ process.argv[ 1 ] }` ) {
	const [ what = 'all', ...extra ] = process.argv.slice( 2 );
	if ( ! [ 'e2e', 'php', 'all' ].includes( what ) ) {
		process.stderr.write(
			'usage: run.mjs e2e|php|all [playwright args]\n'
		);
		process.exit( 2 );
	}
	if (
		! process.env.CAB_NO_BUILD &&
		spawnSync( 'npm', [ 'run', 'build', '--silent' ], {
			cwd: ROOT,
			stdio: [ 'ignore', 'ignore', 'inherit' ],
		} ).status !== 0
	) {
		process.stderr.write( 'build failed\n' );
		process.exit( 1 );
	}
	process.exit( runCell( cellName(), what, extra ) ? 0 : 1 );
}
