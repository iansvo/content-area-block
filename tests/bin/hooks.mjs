#!/usr/bin/env node
/**
 * Git hook bodies (tracked in .githooks/, installed by `npm install` → prepare).
 *
 *   install     set core.hooksPath=.githooks; composer install for PHP lint
 *   pre-commit  lint staged JS and PHP
 *   pre-push    build, then the full suite (PHP + E2E) on the 7.2 cell;
 *               pure ref deletions skip it
 *
 * `git commit/push --no-verify` skips these. That is reserved for Ian
 * (CONTRIBUTING.md); agents and contributors never use it.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, cellName } from './cells.mjs';

function sh( cmd, args, opts = {} ) {
	return spawnSync( cmd, args, {
		cwd: ROOT,
		encoding: 'utf8',
		stdio: 'inherit',
		...opts,
	} );
}

function capture( cmd, args ) {
	const res = sh( cmd, args, { stdio: [ 'ignore', 'pipe', 'pipe' ] } );
	return { ...res, out: ( res.stdout || '' ).trim() };
}

function vendorLockStamp() {
	return path.join( ROOT, 'vendor/.cab-composer-lock.sha256' );
}

function lockHash() {
	return createHash( 'sha256' )
		.update( fs.readFileSync( path.join( ROOT, 'composer.lock' ) ) )
		.digest( 'hex' );
}

function vendorMatchesLock() {
	try {
		return (
			fs.readFileSync( vendorLockStamp(), 'utf8' ).trim() === lockHash()
		);
	} catch {
		return false;
	}
}

function install() {
	const inGit = capture( 'git', [ 'rev-parse', '--is-inside-work-tree' ] );
	if ( inGit.status !== 0 || inGit.out !== 'true' ) {
		// Installed as a dependency or from a tarball: nothing to hook.
		return 0;
	}
	sh( 'git', [ 'config', 'core.hooksPath', '.githooks' ] );
	process.stdout.write( 'git hooks: core.hooksPath=.githooks\n' );
	const composer = capture( 'composer', [ '--version' ] );
	if ( composer.status === 0 ) {
		const result = sh( 'composer', [
			'install',
			'--no-interaction',
			'--quiet',
		] );
		if ( result.status === 0 ) {
			fs.writeFileSync( vendorLockStamp(), `${ lockHash() }\n` );
		}
	} else {
		process.stdout.write(
			'git hooks: composer not found; PHP lint in pre-commit will refuse until `composer install` runs.\n'
		);
	}
	return 0;
}

function stagedFiles() {
	const res = capture( 'git', [
		'diff',
		'--cached',
		'--name-only',
		'--diff-filter=ACMR',
	] );
	return res.out ? res.out.split( '\n' ) : [];
}

function stagedBlob( file ) {
	const result = spawnSync( 'git', [ 'show', `:${ file }` ], {
		cwd: ROOT,
		encoding: 'utf8',
	} );
	if ( result.status !== 0 ) {
		throw new Error( `Cannot read staged ${ file }: ${ result.stderr }` );
	}
	return result.stdout;
}

function preCommit() {
	const files = stagedFiles();
	const js = files.filter(
		( f ) => /\.(m?js)$/.test( f ) && /^(src|tests)\//.test( f )
	);
	const php = files.filter(
		( f ) => f.endsWith( '.php' ) && ! f.startsWith( 'vendor/' )
	);
	let ok = true;

	if ( js.length ) {
		process.stdout.write( `pre-commit: eslint ${ js.length } file(s)\n` );
		const bin = path.join( ROOT, 'node_modules/.bin/wp-scripts' );
		for ( const file of js ) {
			ok =
				sh( bin, [ 'lint-js', '--stdin', '--stdin-filename', file ], {
					input: stagedBlob( file ),
					stdio: [ 'pipe', 'inherit', 'inherit' ],
				} ).status === 0 && ok;
		}
	}

	if ( php.length ) {
		process.stdout.write(
			`pre-commit: php lint ${ php.length } file(s)\n`
		);
		for ( const f of php ) {
			const res = sh( 'php', [ '-l' ], {
				input: stagedBlob( f ),
				stdio: [ 'pipe', 'pipe', 'pipe' ],
			} );
			if ( res.status !== 0 ) {
				process.stderr.write( res.stdout + res.stderr );
				ok = false;
			}
		}
		const phpcs = path.join( ROOT, 'vendor/bin/phpcs' );
		if ( ! fs.existsSync( phpcs ) || ! vendorMatchesLock() ) {
			process.stderr.write(
				'pre-commit: vendor/ does not match composer.lock. Run `npm install` or `composer install` followed by `npm run prepare`.\n'
			);
			return 1;
		}
		for ( const file of php ) {
			ok =
				sh( phpcs, [ `--stdin-path=${ file }`, '-' ], {
					input: stagedBlob( file ),
					stdio: [ 'pipe', 'inherit', 'inherit' ],
				} ).status === 0 && ok;
		}
	}

	if ( ! ok ) {
		process.stderr.write( 'pre-commit: lint failed; commit refused.\n' );
	}
	return ok ? 0 : 1;
}

// Git passes one line per ref: <local ref> <local sha> <remote ref> <remote sha>.
// A deletion (`git push origin :branch` / `--delete`) has an all-zero local
// sha (40 or 64 zeros, by object format) and sends no commits.
const ZERO_SHA = /^0+$/;

function prePush() {
	const refs = fs
		.readFileSync( 0, 'utf8' )
		.trim()
		.split( '\n' )
		.filter( Boolean )
		.map( ( line ) => line.trim().split( /\s+/ ) );
	// Pure deletions ship nothing to test: no tree, no commit. Let them
	// through without the suite or the clean-tree check. Any ref that sends
	// commits keeps every check, also when deletions ride in the same push.
	const updates = refs.filter(
		( fields ) => ! ( fields.length === 4 && ZERO_SHA.test( fields[ 1 ] ) )
	);
	if ( refs.length && ! updates.length ) {
		process.stdout.write(
			`pre-push: ${ refs.length } ref deletion(s) only; nothing to test.\n`
		);
		return 0;
	}
	const head = capture( 'git', [ 'rev-parse', 'HEAD' ] ).out;
	const dirty = capture( 'git', [
		'status',
		'--porcelain',
		'--untracked-files=all',
	] ).out;
	if (
		dirty ||
		updates.some(
			( fields ) => fields.length !== 4 || fields[ 1 ] !== head
		)
	) {
		process.stderr.write(
			'pre-push: dirty tree or pushed ref tip differs from HEAD; push refused.\n'
		);
		return 1;
	}
	if ( ! updates.length ) {
		return 0;
	}
	process.stdout.write(
		'pre-push: build, then the full suite on WordPress 7.2\n'
	);
	if ( sh( 'npm', [ 'run', 'build', '--silent' ] ).status !== 0 ) {
		process.stderr.write( 'pre-push: build failed; push refused.\n' );
		return 1;
	}
	const name = cellName( '7.2' );
	const res = sh( 'node', [ 'tests/bin/run.mjs', 'all' ], {
		env: {
			...process.env,
			CAB_WP: '7.2',
			CAB_NO_BUILD: '1',
		},
	} );
	if ( res.status !== 0 ) {
		process.stderr.write(
			`pre-push: suite failed on ${ name }; push refused.\n`
		);
		return 1;
	}
	return 0;
}

const cmd = process.argv[ 2 ];
const handlers = {
	install,
	'pre-commit': preCommit,
	'pre-push': prePush,
};
if ( ! handlers[ cmd ] ) {
	process.stderr.write( 'usage: hooks.mjs install|pre-commit|pre-push\n' );
	process.exit( 2 );
}
process.exit( handlers[ cmd ]() );
