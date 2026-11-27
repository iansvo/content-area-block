#!/usr/bin/env node
// Package only committed source from the SHA verified by release-gate.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, copyFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ROOT } from './cells.mjs';
import { headSha } from './stamp.mjs';

function run( command, args, options = {} ) {
	const result = spawnSync( command, args, {
		cwd: ROOT,
		stdio: 'inherit',
		...options,
	} );
	if ( result.status !== 0 ) {
		throw new Error( `${ command } ${ args.join( ' ' ) } failed` );
	}
}
run( process.execPath, [ 'tests/bin/release-gate.mjs' ] );
const sha = headSha();
const directory = mkdtempSync( path.join( os.tmpdir(), 'cab-stamped-' ) );
try {
	const archive = spawnSync( 'git', [ 'archive', '--format=tar', sha ], {
		cwd: ROOT,
		maxBuffer: 50 * 1024 * 1024,
	} );
	if ( archive.status !== 0 ) {
		throw new Error( `git archive ${ sha } failed` );
	}
	run( 'tar', [ '-xf', '-', '-C', directory ], {
		input: archive.stdout,
		stdio: [ 'pipe', 'inherit', 'inherit' ],
	} );
	run( 'npm', [ 'ci', '--ignore-scripts' ], { cwd: directory } );
	run( 'npm', [ 'run', 'build', '--silent' ], { cwd: directory } );
	run(
		path.join( directory, 'node_modules/.bin/wp-scripts' ),
		[ 'plugin-zip' ],
		{
			cwd: directory,
		}
	);
	const zip = readdirSync( directory ).find( ( file ) =>
		file.endsWith( '.zip' )
	);
	if ( ! zip ) {
		throw new Error( 'wp-scripts produced no ZIP' );
	}
	copyFileSync( path.join( directory, zip ), path.join( ROOT, zip ) );
	process.stdout.write( `Packaged ${ zip } from ${ sha }\n` );
} finally {
	rmSync( directory, { recursive: true, force: true } );
}
