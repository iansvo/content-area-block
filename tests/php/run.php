<?php
/**
 * PHP integration test runner. Runs inside a WordPress Studio site:
 *
 *   studio wp eval-file wp-content/plugins/content-area-block/tests/php/run.php
 *
 * Each tests/php/test-*.php file returns an array of name => callable. A test
 * fails by throwing; anything it creates is removed through cab_cleanup().
 * The last line is machine-readable: "CAB-PHP-RESULT: PASS|FAIL n/m".
 *
 * Kept to PHP 7.4 syntax, the plugin's declared minimum.
 *
 * @package IanSvo\ContentAreaBlock
 */

defined( 'ABSPATH' ) || exit;

require __DIR__ . '/lib.php';

$cab_files = glob( __DIR__ . '/test-*.php' );
sort( $cab_files );

// `wp eval-file run.php <substring>` runs only matching tests.
$cab_only    = isset( $args[0] ) ? (string) $args[0] : '';
$cab_results = array();

foreach ( $cab_files as $cab_file ) {
	$cab_tests = require $cab_file;
	foreach ( $cab_tests as $cab_name => $cab_test ) {
		$cab_label = basename( $cab_file, '.php' ) . ' › ' . $cab_name;
		if ( $cab_only && false === strpos( $cab_label, $cab_only ) ) {
			continue;
		}
		wp_set_current_user( 1 );
		$cab_error = null;
		try {
			$cab_test();
		} catch ( Throwable $e ) {
			$cab_error = $e;
		}
		try {
			cab_run_cleanups();
		} catch ( Throwable $e ) {
			$cab_error = $cab_error ? $cab_error : $e;
		}
		$cab_results[] = null === $cab_error;
		if ( $cab_error ) {
			WP_CLI::line( "FAIL {$cab_label}\n     " . str_replace( "\n", "\n     ", $cab_error->getMessage() ) );
		} else {
			WP_CLI::line( "PASS {$cab_label}" );
		}
	}
}

$cab_passed = count( array_filter( $cab_results ) );
$cab_total  = count( $cab_results );
$cab_ok     = $cab_total > 0 && $cab_passed === $cab_total;
WP_CLI::line( sprintf( 'CAB-PHP-RESULT: %s %d/%d', $cab_ok ? 'PASS' : 'FAIL', $cab_passed, $cab_total ) );
if ( ! $cab_ok ) {
	WP_CLI::halt( 1 );
}
