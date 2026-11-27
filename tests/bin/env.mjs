#!/usr/bin/env node
/**
 * wp-env wrapper for one matrix cell (CAB_WP / CAB_PHP).
 *
 *   node tests/bin/env.mjs start     start + configure the cell
 *   node tests/bin/env.mjs stop
 *   node tests/bin/env.mjs destroy
 *   node tests/bin/env.mjs cli wp option get home
 *   node tests/bin/env.mjs url
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { ROOT, cellName, cellConfig } from './cells.mjs';

const WP_ENV = path.join( ROOT, 'node_modules/.bin/wp-env' );

export function wpEnv( name, args, { capture = false } = {} ) {
	const { file } = cellConfig( name );
	const res = spawnSync( WP_ENV, [ `--config=${ file }`, ...args ], {
		cwd: ROOT,
		encoding: 'utf8',
		stdio: capture ? [ 'ignore', 'pipe', 'pipe' ] : 'inherit',
	} );
	if ( res.status !== 0 ) {
		const detail = capture ? `\n${ res.stdout }\n${ res.stderr }` : '';
		throw new Error(
			`wp-env ${ args.join( ' ' ) } failed (${ name })${ detail }`
		);
	}
	return capture ? res.stdout : '';
}

export function cli( name, args, opts ) {
	return wpEnv( name, [ 'run', 'cli', '--', ...args ], opts );
}

export function start( name ) {
	wpEnv( name, [ 'start' ] );
	// Idempotent site setup. Kept out of lifecycleScripts because those would
	// run against the default config, not this cell's.
	cli( name, [ 'wp', 'theme', 'activate', 'ollie' ], { capture: true } );
	cli( name, [ 'wp', 'plugin', 'activate', 'content-area-block' ], {
		capture: true,
	} );
	cli( name, [ 'wp', 'rewrite', 'structure', '/%postname%/', '--hard' ], {
		capture: true,
	} );
	const version = cli( name, [ 'wp', 'core', 'version' ], {
		capture: true,
	} ).trim();
	const php = cli( name, [ 'php', '-r', 'echo PHP_VERSION;' ], {
		capture: true,
	} ).trim();
	process.stdout.write(
		`cell ${ name }: WordPress ${ version }, PHP ${ php }, ${
			cellConfig( name ).baseURL
		}\n`
	);
	return { version, php };
}

if ( import.meta.url === `file://${ process.argv[ 1 ] }` ) {
	const [ cmd, ...rest ] = process.argv.slice( 2 );
	const name = cellName();
	switch ( cmd ) {
		case 'start':
			start( name );
			break;
		case 'stop':
		case 'destroy':
			wpEnv( name, cmd === 'destroy' ? [ cmd, '--force' ] : [ cmd ] );
			break;
		case 'cli':
			cli( name, rest );
			break;
		case 'url':
			process.stdout.write( cellConfig( name ).baseURL + '\n' );
			break;
		default:
			process.stderr.write(
				'usage: env.mjs start|stop|destroy|cli|url\n'
			);
			process.exit( 2 );
	}
}
