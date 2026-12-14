#!/usr/bin/env node
/* global Atomics, SharedArrayBuffer */
import fs from 'node:fs';
import { withLockPath } from './env.mjs';

const [ lock, owners ] = process.argv.slice( 2 );
try {
	withLockPath( lock, () => {
		fs.appendFileSync( owners, `${ process.pid }\n` );
		Atomics.wait( new Int32Array( new SharedArrayBuffer( 4 ) ), 0, 0, 400 );
	} );
	process.exit( 0 );
} catch ( error ) {
	process.stderr.write( `${ error.message }\n` );
	process.exit( 1 );
}
