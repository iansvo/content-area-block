/**
 * The test matrix. One wp-env config per cell, under tests/env/.
 *
 * CAB_WP selects core (6.7 | 7.0 | 7.1 | 7.2) and CAB_PHP selects PHP (8.3 by
 * default; 7.4 exists only for 6.7, the declared minimum).
 * "7.2" is the 7.2 GA release (was 7.2-RC3 until 2026-12).
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';

export const ROOT = path.resolve(
	path.dirname( fileURLToPath( import.meta.url ) ),
	'../..'
);

export const CELLS = {
	'wp67-php74': { wp: '6.7', php: '7.4' },
	'wp67-php83': { wp: '6.7', php: '8.3' },
	'wp70-php83': { wp: '7.0', php: '8.3' },
	'wp71-php83': { wp: '7.1', php: '8.3' },
	'wp72-php83': { wp: '7.2', php: '8.3' },
};

export function cellName( wp = process.env.CAB_WP, php = process.env.CAB_PHP ) {
	wp = wp || '7.2';
	php = php || '8.3';
	const name = `wp${ wp.replace( '.', '' ) }-php${ php.replace( '.', '' ) }`;
	if ( ! CELLS[ name ] ) {
		throw new Error(
			`No matrix cell for CAB_WP=${ wp } CAB_PHP=${ php }. Cells: ${ Object.keys(
				CELLS
			).join( ', ' ) }`
		);
	}
	return name;
}

export function cellConfig( name ) {
	const file = path.join( ROOT, 'tests/env', `${ name }.wp-env.json` );
	const json = JSON.parse( fs.readFileSync( file, 'utf8' ) );
	return { file, json, baseURL: `http://localhost:${ json.port }` };
}

/**
 * The core version a cell is pinned to, from its zip URL
 * (wordpress-6.7.12.zip -> "6.7.12", wordpress-7.2-RC3.zip -> "7.2-RC3").
 */
export function pinnedCore( name ) {
	const match = /wordpress-([^/]+)\.zip$/.exec(
		cellConfig( name ).json.core
	);
	if ( ! match ) {
		throw new Error( `Cannot read the pinned core version for ${ name }` );
	}
	return match[ 1 ];
}
