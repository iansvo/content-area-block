#!/usr/bin/env node
/** Prove one warm Studio HTTP worker executes a freshly staged plugin file. */
import fs from 'node:fs';
import path from 'node:path';
import { cellName, ROOT } from './cells.mjs';
import { startUnlocked, withCellLock } from './env.mjs';
import { runE2e } from './run.mjs';

const name = cellName();
const artifacts = path.join( ROOT, 'tests/artifacts', name, 'opcache-probe' );
const probeTitle = 'OPcache probe: HTTP rendering exposes content-area text';
const probe = [ '--grep', probeTitle, 'frontend.spec.js' ];

function reportFor( phase ) {
	const report = path.join( artifacts, 'e2e-results.json' );
	const saved = path.join( artifacts, `${ phase }-e2e-results.json` );
	fs.copyFileSync( report, saved );
	return JSON.parse( fs.readFileSync( saved, 'utf8' ) );
}

function failedProbe( report ) {
	const specs = [];
	const visit = ( suite ) => {
		for ( const spec of suite.specs || [] ) {
			specs.push( spec );
		}
		( suite.suites || [] ).forEach( visit );
	};
	( report.suites || [] ).forEach( visit );
	const matching = specs.filter( ( spec ) => spec.title === probeTitle );
	return (
		report.stats.unexpected === 1 &&
		matching.length === 1 &&
		matching[ 0 ].tests.length === 1 &&
		matching[ 0 ].tests[ 0 ].results.length === 1 &&
		/Expected substring/.test(
			matching[ 0 ].tests[ 0 ].results[ 0 ].error?.message || ''
		)
	);
}

function sameServer( baseline, phase ) {
	if ( ! phase.reused || phase.serverPid !== baseline.serverPid ) {
		throw new Error(
			`OPcache probe requires the same running server PID ${ baseline.serverPid }; got ${ phase.serverPid }`
		);
	}
}

const result = withCellLock( name, () => {
	fs.mkdirSync( artifacts, { recursive: true } );
	const baseline = startUnlocked( name, { reuse: true } );
	if ( ! baseline.reused ) {
		throw new Error(
			'OPcache probe requires an already-running Studio cell.'
		);
	}
	const before = runE2e( name, baseline, artifacts, probe );
	reportFor( 'baseline' );

	const mutated = startUnlocked( name, {
		reuse: true,
		mutatePluginPhp: ( php ) =>
			php.replace(
				'function render( $attributes, $content, $block ) {',
				"function render( $attributes, $content, $block ) { return ''; // CAB-OPCACHE-PROBE"
			),
	} );
	sameServer( baseline, mutated );
	const redRun = runE2e( name, mutated, artifacts, probe );
	const red = ! redRun && failedProbe( reportFor( 'mutation' ) );

	const restored = startUnlocked( name, { reuse: true } );
	sameServer( baseline, restored );
	const after = runE2e( name, restored, artifacts, probe );
	reportFor( 'restore' );
	return { before, red, after, serverPid: baseline.serverPid };
} );

fs.writeFileSync(
	path.join( artifacts, 'result.json' ),
	JSON.stringify( result, null, 2 ) + '\n'
);
process.stdout.write(
	`OPcache probe ${
		result.before && result.red && result.after ? 'PASS' : 'FAIL'
	}: warm green=${ result.before }, mutation HTTP assertion red=${
		result.red
	}, restored green=${ result.after }, server PID=${ result.serverPid }\n`
);
process.exit( result.before && result.red && result.after ? 0 : 1 );
