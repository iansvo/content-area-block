#!/usr/bin/env node
/**
 * Release gate, part 2: refuse unless `npm run test:matrix` stamped exactly
 * this commit green. Run first by `npm run plugin-zip` and `npm version`.
 */
import fs from 'node:fs';
import { CELLS } from './cells.mjs';
import { STAMP, headSha, isClean } from './stamp.mjs';

function refuse( reason ) {
	process.stderr.write(
		`release gate: REFUSED — ${ reason }\nRun \`npm run test:matrix\` on a clean, committed HEAD first.\n`
	);
	process.exit( 1 );
}

if ( ! fs.existsSync( STAMP ) ) {
	refuse( 'no matrix stamp (tests/artifacts/release-stamp.json)' );
}
const stamp = JSON.parse( fs.readFileSync( STAMP, 'utf8' ) );
const sha = headSha();
if ( stamp.sha !== sha ) {
	refuse( `stamp is for ${ stamp.sha }, HEAD is ${ sha }` );
}
if ( ! isClean() ) {
	refuse( 'working tree has uncommitted changes to tracked files' );
}
const missing = Object.keys( CELLS ).filter(
	( name ) => ! stamp.cells?.[ name ]?.ok
);
if ( ! stamp.ok || missing.length ) {
	refuse( `matrix not green for: ${ missing.join( ', ' ) || 'unknown' }` );
}
process.stdout.write(
	`release gate: OK — ${ sha } stamped ${ stamp.finishedAt }\n`
);
