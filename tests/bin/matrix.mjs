#!/usr/bin/env node
/**
 * Release gate, part 1: run every matrix cell (PHP + E2E) against HEAD and,
 * only if all are green with zero retries, write a stamp keyed to HEAD's SHA.
 *
 *   npm run test:matrix
 *
 * The stamp is read by tests/bin/release-gate.mjs, which `plugin-zip` and
 * `npm version` run first. A dirty tree is refused: a stamp must describe a
 * commit, not a working copy.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, CELLS } from './cells.mjs';
import { runCell } from './run.mjs';
import { wpEnv } from './env.mjs';
import { STAMP, HISTORY, headSha, isClean } from './stamp.mjs';

function e2eStats( name ) {
	const file = path.join( ROOT, 'tests/artifacts', name, 'e2e-results.json' );
	if ( ! fs.existsSync( file ) ) {
		return null;
	}
	const report = JSON.parse( fs.readFileSync( file, 'utf8' ) );
	let retries = 0;
	const walk = ( suite ) => {
		for ( const spec of suite.specs || [] ) {
			for ( const t of spec.tests || [] ) {
				for ( const r of t.results || [] ) {
					if ( r.retry > 0 ) {
						retries++;
					}
				}
			}
		}
		( suite.suites || [] ).forEach( walk );
	};
	( report.suites || [] ).forEach( walk );
	return { ...report.stats, retries };
}

function phpResult( name ) {
	const file = path.join( ROOT, 'tests/artifacts', name, 'php-results.txt' );
	const text = fs.existsSync( file ) ? fs.readFileSync( file, 'utf8' ) : '';
	const m = text.match( /^CAB-PHP-RESULT: (PASS|FAIL) (\d+)\/(\d+)/m );
	return m
		? { result: m[ 1 ], passed: Number( m[ 2 ] ), total: Number( m[ 3 ] ) }
		: { result: 'MISSING' };
}

if ( ! isClean() ) {
	process.stderr.write(
		'test:matrix: working tree has uncommitted changes to tracked files. Commit first; the stamp is keyed to a commit.\n'
	);
	process.exit( 1 );
}
const sha = headSha();
fs.rmSync( STAMP, { force: true } );

for ( const script of [ 'test:unit', 'build' ] ) {
	if (
		spawnSync( 'npm', [ 'run', script, '--silent' ], {
			cwd: ROOT,
			stdio: 'inherit',
		} ).status !== 0
	) {
		process.exit( 1 );
	}
}

const only = process.env.CAB_CELLS ? process.env.CAB_CELLS.split( ',' ) : null;
const results = {};
let allOk = true;
for ( const name of Object.keys( CELLS ) ) {
	if ( only && ! only.includes( name ) ) {
		continue;
	}
	const started = Date.now();
	const ok = runCell( name, 'all' );
	const e2e = e2eStats( name );
	const php = phpResult( name );
	const cellOk =
		ok &&
		php.result === 'PASS' &&
		e2e &&
		e2e.unexpected === 0 &&
		e2e.flaky === 0 &&
		e2e.retries === 0;
	results[ name ] = {
		...CELLS[ name ],
		ok: cellOk,
		php,
		e2e,
		seconds: Math.round( ( Date.now() - started ) / 1000 ),
	};
	allOk = allOk && cellOk;
	if ( ! process.env.CAB_KEEP ) {
		wpEnv( name, [ 'stop' ] );
	}
}

const complete =
	! only && Object.keys( results ).length === Object.keys( CELLS ).length;
const unchanged = headSha() === sha && isClean();
const record = {
	sha,
	finishedAt: new Date().toISOString(),
	complete,
	unchanged,
	ok: allOk && complete && unchanged,
	cells: results,
};
fs.mkdirSync( path.dirname( HISTORY ), { recursive: true } );
fs.appendFileSync( HISTORY, JSON.stringify( record ) + '\n' );

process.stdout.write( '\n== Matrix ==\n' );
for ( const [ name, r ] of Object.entries( results ) ) {
	process.stdout.write(
		`${ r.ok ? 'PASS' : 'FAIL' } ${ name }  php ${ r.php.passed ?? '?' }/${
			r.php.total ?? '?'
		}  e2e ${ r.e2e?.expected ?? '?' } passed, ${
			r.e2e?.unexpected ?? '?'
		} failed, ${ r.e2e?.flaky ?? '?' } flaky, ${
			r.e2e?.skipped ?? '?'
		} skipped, ${ r.e2e?.retries ?? '?' } retries  (${ r.seconds }s)\n`
	);
}

if ( ! record.ok ) {
	let why = 'failures';
	if ( ! complete ) {
		why = 'partial matrix';
	} else if ( ! unchanged ) {
		why = 'HEAD or tree changed during the run';
	}
	process.stderr.write( `test:matrix: NOT stamped (${ why }).\n` );
	process.exit( 1 );
}
fs.writeFileSync( STAMP, JSON.stringify( record, null, 2 ) + '\n' );
process.stdout.write( `test:matrix: stamped ${ sha }\n` );
