#!/usr/bin/env node
/**
 * Git hook bodies (tracked in .githooks/, installed by `npm install` → prepare).
 *
 *   install     set core.hooksPath=.githooks; composer install for PHP lint
 *   pre-commit  lint staged JS and PHP
 *   pre-push    build, then the full suite (PHP + E2E) on the 7.2 cell
 *
 * `git commit/push --no-verify` skips these. That is reserved for Ian
 * (CONTRIBUTING.md); agents and contributors never use it.
 */
import { spawnSync } from 'node:child_process';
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

function install() {
	const inGit = capture( 'git', [ 'rev-parse', '--is-inside-work-tree' ] );
	if ( inGit.status !== 0 || inGit.out !== 'true' ) {
		// Installed as a dependency or from a tarball: nothing to hook.
		return 0;
	}
	sh( 'git', [ 'config', 'core.hooksPath', '.githooks' ] );
	process.stdout.write( 'git hooks: core.hooksPath=.githooks\n' );
	if ( ! fs.existsSync( path.join( ROOT, 'vendor/bin/phpcs' ) ) ) {
		const composer = capture( 'composer', [ '--version' ] );
		if ( composer.status === 0 ) {
			sh( 'composer', [ 'install', '--no-interaction', '--quiet' ] );
		} else {
			process.stdout.write(
				'git hooks: composer not found; PHP lint in pre-commit will refuse until `composer install` runs.\n'
			);
		}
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
		ok = sh( bin, [ 'lint-js', ...js ] ).status === 0 && ok;
	}

	if ( php.length ) {
		process.stdout.write(
			`pre-commit: php lint ${ php.length } file(s)\n`
		);
		for ( const f of php ) {
			const res = capture( 'php', [ '-l', f ] );
			if ( res.status !== 0 ) {
				process.stderr.write( res.stdout + res.stderr );
				ok = false;
			}
		}
		const phpcs = path.join( ROOT, 'vendor/bin/phpcs' );
		if ( ! fs.existsSync( phpcs ) ) {
			process.stderr.write(
				'pre-commit: vendor/bin/phpcs missing. Run `composer install`.\n'
			);
			return 1;
		}
		ok = sh( phpcs, php ).status === 0 && ok;
	}

	if ( ! ok ) {
		process.stderr.write( 'pre-commit: lint failed; commit refused.\n' );
	}
	return ok ? 0 : 1;
}

function prePush() {
	process.stdout.write(
		'pre-push: build, then the full suite on WordPress 7.2\n'
	);
	if ( sh( 'npm', [ 'run', 'build', '--silent' ] ).status !== 0 ) {
		process.stderr.write( 'pre-push: build failed; push refused.\n' );
		return 1;
	}
	const name = cellName( '7.2', '8.3' );
	const res = sh( 'node', [ 'tests/bin/run.mjs', 'all' ], {
		env: {
			...process.env,
			CAB_WP: '7.2',
			CAB_PHP: '8.3',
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
