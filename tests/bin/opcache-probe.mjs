#!/usr/bin/env node
/**
 * Prove a warm Studio HTTP worker executes a freshly staged plugin file.
 * The deliberate render mutation must make the browser suite fail without a
 * Studio restart; a final normal stage must turn that same suite green again.
 */
import fs from 'node:fs';
import path from 'node:path';
import { cellName, ROOT } from './cells.mjs';
import { startUnlocked, withCellLock } from './env.mjs';
import { runE2e } from './run.mjs';

const name = cellName();
const artifacts = path.join( ROOT, 'tests/artifacts', name, 'opcache-probe' );
const probe = [ 'frontend.spec.js' ];

const result = withCellLock( name, () => {
	fs.mkdirSync( artifacts, { recursive: true } );
	// Ensure there is a live site, then stage again into the now-warm cell.
	startUnlocked( name );
	const warm = startUnlocked( name );
	if ( ! warm.reused ) {
		throw new Error(
			'OPcache probe requires a reused, already-running cell.'
		);
	}
	const before = runE2e( name, warm, artifacts, probe );
	const mutated = startUnlocked( name, {
		mutatePluginPhp: ( php ) =>
			php.replace(
				'function render( $attributes, $content, $block ) {',
				"function render( $attributes, $content, $block ) { return ''; // CAB-OPCACHE-PROBE"
			),
	} );
	const red = ! runE2e( name, mutated, artifacts, probe );
	const restored = startUnlocked( name );
	const after = runE2e( name, restored, artifacts, probe );
	return { before, red, after, reused: warm.reused };
} );

fs.writeFileSync(
	path.join( artifacts, 'result.json' ),
	JSON.stringify( result, null, 2 ) + '\n'
);
process.stdout.write(
	`OPcache probe ${
		result.before && result.red && result.after ? 'PASS' : 'FAIL'
	}: ` +
		`warm green=${ result.before }, mutation red=${ result.red }, restored green=${ result.after }\n`
);
process.exit( result.before && result.red && result.after ? 0 : 1 );
