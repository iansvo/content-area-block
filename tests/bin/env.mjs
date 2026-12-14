#!/usr/bin/env node
/** Manage one disposable WordPress Studio site (selected by CAB_WP). */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT, cellName, cellConfig } from './cells.mjs';

function studio( args, { cwd = ROOT, capture = false, input } = {} ) {
	const result = spawnSync( 'studio', args, {
		cwd,
		encoding: 'utf8',
		input,
		stdio: capture
			? [ input ? 'pipe' : 'ignore', 'pipe', 'pipe' ]
			: 'inherit',
	} );
	if ( result.error ) {
		throw result.error;
	}
	return result;
}

function checked( args, options ) {
	const result = studio( args, options );
	if ( result.status !== 0 ) {
		throw new Error(
			`studio ${ args.slice( 0, 2 ).join( ' ' ) } failed (${
				result.status ?? result.signal
			})\n${ result.stdout ?? '' }${ result.stderr ?? '' }`
		);
	}
	return result.stdout;
}

function siteCommand( name, command, args = [] ) {
	checked( [ command, '--path', cellConfig( name ).site, ...args ] );
}

function status( name ) {
	const { site } = cellConfig( name );
	const result = studio( [ 'status', '--path', site, '--format', 'json' ], {
		capture: true,
	} );
	if ( result.status !== 0 ) {
		if (
			result.stderr.includes(
				'The specified directory is not added to Studio.'
			)
		) {
			return null;
		}
		throw new Error(
			`Studio status failed (${ site }): ${ result.stderr }`
		);
	}
	return JSON.parse( result.stdout );
}

export function cli( name, args, { capture = false, input } = {} ) {
	return checked( [ 'wp', ...args ], {
		cwd: cellConfig( name ).site,
		capture,
		input,
	} );
}

const wp = ( name, ...args ) => cli( name, args, { capture: true } ).trim();

function lockPath( name ) {
	return path.join( cellConfig( name ).site, '.cab-e2e.lock' );
}

function processIsRunning( pid ) {
	if ( ! Number.isSafeInteger( pid ) || pid <= 0 ) {
		return false;
	}
	try {
		process.kill( pid, 0 );
		return true;
	} catch ( error ) {
		if ( error.code === 'ESRCH' ) {
			return false;
		}
		throw error;
	}
}

/**
 * Serialize each cell from staging through browser tests. A worktree copies
 * its plugin into a shared Studio site, so an unlocked second runner could
 * replace the first runner's plugin while it is testing.
 */
function writeLockCandidate( lock ) {
	const candidate = `${ lock }.${ process.pid }.${ crypto.randomUUID() }`;
	fs.writeFileSync( candidate, `${ process.pid }\n`, { flag: 'wx' } );
	return candidate;
}

/** Acquire a PID-bearing lock without ever exposing an empty lock file. */
export function withLockPath( lock, operation ) {
	const candidate = writeLockCandidate( lock );
	const reclaim = `${ lock }.reclaim`;
	let acquired = false;
	let reclaimAcquired = false;
	let stale;
	try {
		for ( let attempt = 0; attempt < 2 && ! acquired; attempt++ ) {
			try {
				// link() is atomic: the PID is already in candidate when lock appears.
				fs.linkSync( candidate, lock );
				acquired = true;
			} catch ( error ) {
				if ( error.code !== 'EEXIST' ) {
					throw error;
				}
				const contents = fs.readFileSync( lock, 'utf8' );
				const pid = Number.parseInt( contents, 10 );
				if ( processIsRunning( pid ) ) {
					throw new Error(
						`locked by running process ${ pid }: ${ lock }`
					);
				}
				fs.writeFileSync( reclaim, contents, { flag: 'wx' } );
				reclaimAcquired = true;
				if ( fs.readFileSync( lock, 'utf8' ) !== contents ) {
					fs.rmSync( reclaim, { force: true } );
					reclaimAcquired = false;
					continue;
				}
				stale = `${ lock }.stale.${
					process.pid
				}.${ crypto.randomUUID() }`;
				fs.renameSync( lock, stale );
				fs.rmSync( reclaim, { force: true } );
				reclaimAcquired = false;
			}
		}
		if ( ! acquired ) {
			throw new Error( `Could not acquire lock: ${ lock }` );
		}
		return operation();
	} finally {
		if ( acquired ) {
			fs.rmSync( lock, { force: true } );
		}
		fs.rmSync( candidate, { force: true } );
		if ( reclaimAcquired ) {
			fs.rmSync( reclaim, { force: true } );
		}
		if ( stale ) {
			fs.rmSync( stale, { force: true } );
		}
	}
}

export function withCellLock( name, operation ) {
	const { site } = cellConfig( name );
	fs.mkdirSync( site, { recursive: true } );
	try {
		return withLockPath( lockPath( name ), operation );
	} catch ( error ) {
		if ( error.message.startsWith( 'locked by running process' ) ) {
			throw new Error( `${ name } is ${ error.message }` );
		}
		throw error;
	}
}

function assertRuntime( name, info ) {
	const { version, php, wp: line } = cellConfig( name );
	const core = wp( name, 'core', 'version' );
	if (
		core !== version ||
		info.wpVersion !== version ||
		info.phpVersion !== php
	) {
		throw new Error(
			`${ name } runs WordPress ${ core } (Studio pin ${ info.wpVersion }), PHP ${ info.phpVersion }; ` +
				`expected WordPress ${ version }, PHP ${ php }. Reset: CAB_WP=${ line } npm run env -- reset`
		);
	}
}

function create( name ) {
	const { site, version, php } = cellConfig( name );
	if (
		fs.existsSync( site ) &&
		fs.readdirSync( site ).some( ( entry ) => entry !== '.cab-e2e.lock' )
	) {
		throw new Error(
			`Refusing to create Studio site over nonempty ${ site }`
		);
	}
	fs.mkdirSync( path.dirname( site ), { recursive: true } );
	siteCommand( name, 'create', [
		'--wp',
		version,
		'--php',
		php,
		'--skip-browser',
		'--skip-log-details',
	] );
}

export function stagePlugin( site, { mutatePluginPhp } = {} ) {
	const destination = path.join(
		site,
		'wp-content/plugins/content-area-block'
	);
	const build = path.join( ROOT, 'build' );
	fs.accessSync( path.join( build, 'index.js' ) );
	// Replace, rather than overlay, so files from an older build cannot linger.
	fs.rmSync( destination, { recursive: true, force: true } );
	fs.mkdirSync( destination, { recursive: true } );
	for ( const file of [
		'content-area-block.php',
		'readme.txt',
		'build',
		'tests/php',
	] ) {
		fs.cpSync( path.join( ROOT, file ), path.join( destination, file ), {
			recursive: true,
			dereference: true,
		} );
	}
	if ( mutatePluginPhp ) {
		const plugin = path.join( destination, 'content-area-block.php' );
		fs.writeFileSync(
			plugin,
			mutatePluginPhp( fs.readFileSync( plugin, 'utf8' ) )
		);
	}

	const mu = path.join( site, 'wp-content/mu-plugins' );
	const helper = 'cab-e2e-support.php';
	fs.mkdirSync( mu, { recursive: true } );
	fs.rmSync( path.join( mu, helper ), { force: true } );
	fs.copyFileSync(
		path.join( ROOT, 'tests/support/mu-plugins', helper ),
		path.join( mu, helper )
	);
}

function serverPid( baseURL ) {
	const port = new URL( baseURL ).port;
	const result = spawnSync(
		'lsof',
		[ '-nP', '-t', `-iTCP:${ port }`, '-sTCP:LISTEN' ],
		{ encoding: 'utf8' }
	);
	const pids = result.stdout.trim().split( /\s+/ ).filter( Boolean );
	if ( result.status !== 0 || pids.length !== 1 ) {
		throw new Error(
			`Could not identify the one server PID for ${ baseURL }`
		);
	}
	return Number.parseInt( pids[ 0 ], 10 );
}

export function startUnlocked( name, { reuse = false, mutatePluginPhp } = {} ) {
	const { site } = cellConfig( name );
	let info = status( name );
	const reused = Boolean( info?.isOnline );
	if ( reuse && ! info?.isOnline ) {
		throw new Error(
			`CAB_NO_START requires a running Studio site: ${ site }`
		);
	}
	if ( ! info ) {
		create( name );
	} else if ( ! info.isOnline ) {
		siteCommand( name, 'start', [
			'--skip-browser',
			'--skip-log-details',
		] );
	}
	info = status( name );
	assertRuntime( name, info );
	stagePlugin( site, { mutatePluginPhp } );

	for ( const [ constant, value ] of Object.entries( {
		WP_DEBUG: 'true',
		WP_DEBUG_DISPLAY: 'true',
		SCRIPT_DEBUG: 'true',
		AUTOMATIC_UPDATER_DISABLED: 'true',
		WP_AUTO_UPDATE_CORE: 'false',
	} ) ) {
		wp( name, 'config', 'set', constant, value, '--raw' );
	}
	const ollie = '1.4.9';
	const installedTheme = wp(
		name,
		'theme',
		'list',
		'--name=ollie',
		'--field=version'
	);
	if ( installedTheme !== ollie ) {
		wp(
			name,
			'theme',
			'install',
			`https://downloads.wordpress.org/theme/ollie.${ ollie }.zip`,
			'--force'
		);
	}
	wp( name, 'theme', 'activate', 'ollie' );
	wp( name, 'plugin', 'activate', 'content-area-block' );
	wp( name, 'rewrite', 'structure', '/%postname%/' );

	const { siteUrl: baseURL, autoLoginUrl } = info;
	const php = wp( name, 'eval', 'echo PHP_VERSION;' );
	process.stdout.write(
		`cell ${ name }: WordPress ${ info.wpVersion }, PHP ${ php }, ${ baseURL }\n`
	);
	return { baseURL, autoLoginUrl, reused, serverPid: serverPid( baseURL ) };
}

export function start( name, options = {} ) {
	return withCellLock( name, () => startUnlocked( name, options ) );
}

export function stop( name ) {
	siteCommand( name, 'stop' );
}

function destroy( name ) {
	if ( status( name ) ) {
		siteCommand( name, 'delete', [ '--files' ] );
	}
}

if (
	process.argv[ 1 ] &&
	import.meta.url === pathToFileURL( process.argv[ 1 ] ).href
) {
	const [ cmd, ...rest ] = process.argv.slice( 2 );
	const name = cellName();
	switch ( cmd ) {
		case 'start':
			start( name );
			break;
		case 'stop':
			stop( name );
			break;
		case 'destroy':
			destroy( name );
			break;
		case 'reset':
			destroy( name );
			start( name );
			break;
		case 'cli':
			cli( name, rest );
			break;
		case 'url': {
			const info = status( name );
			if ( ! info ) {
				throw new Error(
					`${ name } is not registered in Studio. Run npm run env -- start first.`
				);
			}
			process.stdout.write( info.siteUrl + '\n' );
			break;
		}
		default:
			process.stderr.write(
				'usage: env.mjs start|stop|destroy|reset|cli|url\n'
			);
			process.exit( 2 );
	}
}
