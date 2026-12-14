/** One pinned WordPress Studio site per supported core line, all on PHP 8.2. */
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(
	path.dirname( fileURLToPath( import.meta.url ) ),
	'../..'
);
// Checkouts and this repo's .worktrees/* share the workspace's disposable sites.
const checkout =
	path.basename( path.dirname( ROOT ) ) === '.worktrees'
		? path.resolve( ROOT, '../..' )
		: ROOT;
const sites = path.resolve( checkout, '../sites' );

// Lock files live beside, never inside, a site: create() needs an empty dir.
export const LOCKS = path.join( sites, '.locks' );

export const CELLS = {
	wp67: { wp: '6.7', version: '6.7.12', php: '8.2' },
	wp70: { wp: '7.0', version: '7.0.9', php: '8.2' },
	wp71: { wp: '7.1', version: '7.1.5', php: '8.2' },
	wp72: { wp: '7.2', version: '7.2', php: '8.2' },
};

export function cellName( wp = process.env.CAB_WP || '7.2' ) {
	const name = Object.keys( CELLS ).find( ( key ) => CELLS[ key ].wp === wp );
	if ( ! name ) {
		throw new Error(
			`No matrix cell for CAB_WP=${ wp }. Use 6.7, 7.0, 7.1 or 7.2.`
		);
	}
	return name;
}

export function cellConfig( name ) {
	if ( ! Object.hasOwn( CELLS, name ) ) {
		throw new Error( `Unknown matrix cell: ${ name }` );
	}
	return { ...CELLS[ name ], site: path.join( sites, `e2e-${ name }` ) };
}
