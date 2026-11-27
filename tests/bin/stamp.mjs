import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { ROOT } from './cells.mjs';

export const STAMP = path.join( ROOT, 'tests/artifacts/release-stamp.json' );
export const HISTORY = path.join(
	ROOT,
	'tests/artifacts/matrix-history.jsonl'
);

function git( args ) {
	const res = spawnSync( 'git', args, { cwd: ROOT, encoding: 'utf8' } );
	if ( res.status !== 0 ) {
		throw new Error( `git ${ args.join( ' ' ) } failed: ${ res.stderr }` );
	}
	return res.stdout.trim();
}

export function headSha() {
	return git( [ 'rev-parse', 'HEAD' ] );
}

/** Only ignored build/dependency artifacts may coexist with a stamped commit. */
export function isClean() {
	return git( [ 'status', '--porcelain', '--untracked-files=all' ] ) === '';
}
