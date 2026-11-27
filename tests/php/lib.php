<?php
/**
 * Assertion and fixture helpers for tests/php. PHP 7.4 syntax.
 *
 * @package IanSvo\ContentAreaBlock
 */

defined( 'ABSPATH' ) || exit;

/** Thrown by a failed assertion. */
class Cab_Assertion_Failed extends Exception {}

$GLOBALS['cab_cleanups'] = array();

/**
 * Register something to undo after the current test, run in reverse order.
 *
 * @param callable $fn Cleanup.
 */
function cab_cleanup( callable $fn ) {
	$GLOBALS['cab_cleanups'][] = $fn;
}

function cab_run_cleanups() {
	$fns                       = array_reverse( $GLOBALS['cab_cleanups'] );
	$GLOBALS['cab_cleanups'] = array();
	foreach ( $fns as $fn ) {
		$fn();
	}
}

function cab_export( $value ) {
	return is_string( $value ) ? json_encode( $value, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE ) : var_export( $value, true );
}

function cab_assert_same( $expected, $actual, $message = '' ) {
	if ( $expected !== $actual ) {
		throw new Cab_Assertion_Failed( trim( "{$message}\nexpected: " . cab_export( $expected ) . "\nactual:   " . cab_export( $actual ) ) );
	}
}

function cab_assert_true( $condition, $message ) {
	if ( true !== $condition ) {
		throw new Cab_Assertion_Failed( $message );
	}
}

function cab_assert_contains( $needle, $haystack, $message = '' ) {
	if ( false === strpos( (string) $haystack, $needle ) ) {
		throw new Cab_Assertion_Failed( trim( "{$message}\nexpected to contain: " . cab_export( $needle ) . "\nactual: " . cab_export( $haystack ) ) );
	}
}

function cab_assert_not_contains( $needle, $haystack, $message = '' ) {
	if ( false !== strpos( (string) $haystack, $needle ) ) {
		throw new Cab_Assertion_Failed( trim( "{$message}\nexpected NOT to contain: " . cab_export( $needle ) . "\nactual: " . cab_export( $haystack ) ) );
	}
}

/** Unique token for one test. */
function cab_token( $label ) {
	return strtoupper( $label ) . '-' . wp_generate_password( 8, false, false );
}

/**
 * Create a post that is deleted after the test.
 *
 * @param array $args wp_insert_post args, plus 'meta' => [ key => value ].
 */
function cab_post( array $args = array() ) {
	$meta = isset( $args['meta'] ) ? $args['meta'] : array();
	unset( $args['meta'] );
	$id = wp_insert_post(
		array_merge(
			array(
				'post_type'   => 'post',
				'post_status' => 'publish',
				'post_title'  => cab_token( 'post' ),
			),
			$args
		),
		true
	);
	if ( is_wp_error( $id ) ) {
		throw new Exception( $id->get_error_message() );
	}
	foreach ( $meta as $key => $value ) {
		update_post_meta( $id, $key, wp_slash( $value ) );
	}
	cab_cleanup(
		function () use ( $id ) {
			wp_delete_post( $id, true );
		}
	);
	return $id;
}

function cab_user( $role ) {
	$login = $role . '-' . strtolower( wp_generate_password( 6, false, false ) );
	$id    = wp_insert_user(
		array(
			'user_login' => $login,
			'user_pass'  => wp_generate_password(),
			'user_email' => $login . '@example.org',
			'role'       => $role,
		)
	);
	if ( is_wp_error( $id ) ) {
		throw new Exception( $id->get_error_message() );
	}
	cab_cleanup(
		function () use ( $id ) {
			require_once ABSPATH . 'wp-admin/includes/user.php';
			wp_delete_user( $id );
		}
	);
	return $id;
}

function cab_paragraph( $text ) {
	return "<!-- wp:paragraph -->\n<p>{$text}</p>\n<!-- /wp:paragraph -->";
}

/** Block markup for a Content Area. */
function cab_markup( array $attributes = array() ) {
	$json = $attributes ? ' ' . wp_json_encode( $attributes, JSON_UNESCAPED_SLASHES ) : '';
	return "<!-- wp:iansvo/content-area{$json} /-->";
}

/**
 * Render a Content Area the way a singular template does: as a block with
 * postId context while the global $post is that post (render_block() derives
 * nested blocks' context from the global).
 *
 * @param int   $post_id    Post ID for context.
 * @param array $attributes Block attributes.
 */
function cab_render( $post_id, array $attributes = array() ) {
	global $post;
	$previous = $post;
	$post     = get_post( $post_id ); // phpcs:ignore WordPress.WP.GlobalVariablesOverride.Prohibited
	try {
		$parsed = parse_blocks( cab_markup( $attributes ) )[0];
		$block  = new WP_Block(
			$parsed,
			array(
				'postId'   => $post_id,
				'postType' => get_post_type( $post_id ),
			)
		);
		return $block->render();
	} finally {
		$post = $previous; // phpcs:ignore WordPress.WP.GlobalVariablesOverride.Prohibited
	}
}

/**
 * Dispatch a REST request as the current user.
 *
 * @param string $method HTTP method.
 * @param string $route  Route.
 * @param array  $params Query or body params.
 */
function cab_rest( $method, $route, array $params = array() ) {
	$request = new WP_REST_Request( $method, $route );
	if ( 'GET' === $method ) {
		$request->set_query_params( $params );
	} else {
		$request->set_header( 'content-type', 'application/json' );
		$request->set_body( wp_json_encode( $params ) );
	}
	return rest_do_request( $request );
}
