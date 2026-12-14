#!/usr/bin/env node
/** Race live acquisition and stale recovery; each race must elect one owner. */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const directory = fs.mkdtempSync( path.join( os.tmpdir(), 'cab-lock-race-' ) );
const worker = path.join(
	path.dirname( fileURLToPath( import.meta.url ) ),
	'lock-race-worker.mjs'
);

function contender( lock, owners ) {
	return new Promise( ( resolve ) => {
		const child = spawn( process.execPath, [ worker, lock, owners ] );
		let stderr = '';
		child.stderr.on( 'data', ( chunk ) => {
			stderr += chunk;
		} );
		child.on( 'close', ( status ) => resolve( { status, stderr } ) );
	} );
}

async function race( label, { stale = false } = {} ) {
	const lock = path.join( directory, `${ label }.lock` );
	const owners = path.join( directory, `${ label }.owners` );
	if ( stale ) {
		fs.writeFileSync( lock, '99999999\n' );
	}
	const results = await Promise.all( [
		contender( lock, owners ),
		contender( lock, owners ),
	] );
	const ownerCount = fs.existsSync( owners )
		? fs
				.readFileSync( owners, 'utf8' )
				.trim()
				.split( '\n' )
				.filter( Boolean ).length
		: 0;
	if (
		ownerCount !== 1 ||
		results.filter( ( result ) => result.status === 0 ).length !== 1
	) {
		throw new Error(
			`${ label }: expected exactly one owner; got ${ ownerCount } owners (${ results
				.map(
					( result ) =>
						`${ result.status }: ${ result.stderr.trim() }`
				)
				.join( '; ' ) })`
		);
	}
}

try {
	await race( 'acquire' );
	await race( 'reclaim', { stale: true } );
	process.stdout.write(
		'lock race: PASS (one acquisition owner, one stale-reclaim owner)\n'
	);
} finally {
	fs.rmSync( directory, { recursive: true, force: true } );
}
