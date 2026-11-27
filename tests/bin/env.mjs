#!/usr/bin/env node
/**
 * wp-env wrapper for one matrix cell (CAB_WP / CAB_PHP).
 *
 *   node tests/bin/env.mjs start     start + configure the cell
 *   node tests/bin/env.mjs stop
 *   node tests/bin/env.mjs destroy
 *   node tests/bin/env.mjs reset     re-download pinned core, fresh database
 *   node tests/bin/env.mjs cli wp option get home
 *   node tests/bin/env.mjs url
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { ROOT, cellName, cellConfig, pinnedCore } from './cells.mjs';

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

/**
 * Refuse a cell whose core is not the pinned version. Fresh wp-env installs
 * auto-update to new majors; on 2026-11-27 both 6.7 cells silently became
 * 7.1.5 mid-run. The updater is now off in every cell config; this catches
 * any cell created before that, or any other drift.
 */
export function assertCore( name ) {
	const version = cli( name, [ 'wp', 'core', 'version' ], {
		capture: true,
	} ).trim();
	const pinned = pinnedCore( name );
	// `wp core version` reports pre-releases with a build suffix
	// (7.2-RC3-65804), so compare on the pinned prefix.
	if ( version !== pinned && ! version.startsWith( `${ pinned }-` ) ) {
		throw new Error(
			`${ name } runs WordPress ${ version }, but is pinned to ${ pinned }. ` +
				`Reset it: CAB_WP=… CAB_PHP=… node tests/bin/env.mjs reset`
		);
	}
	return version;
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
	const version = assertCore( name );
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
		case 'reset':
			wpEnv( name, [ 'start', '--update' ] );
			wpEnv( name, [ 'clean', 'all' ] );
			start( name );
			break;
		case 'cli':
			cli( name, rest );
			break;
		case 'url':
			process.stdout.write( cellConfig( name ).baseURL + '\n' );
			break;
		default:
			process.stderr.write(
				'usage: env.mjs start|stop|destroy|reset|cli|url\n'
			);
			process.exit( 2 );
	}
}
