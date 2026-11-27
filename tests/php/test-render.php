<?php
/**
 * Server-side rendering: recursion guard (defect 1) and byte-identical output
 * against the 1.0.3 render file for non-recursive content.
 *
 * The CLI container runs without OPcache, which is what exposes defect 1: a
 * `static` in a `require`d render file is reset on every include unless
 * OPcache keeps the compiled file. Production web servers usually run OPcache,
 * WP-CLI and cron usually do not.
 *
 * @package IanSvo\ContentAreaBlock
 */

defined( 'ABSPATH' ) || exit;

/**
 * Cap nested Content Area renders at $limit so a broken guard fails the test
 * instead of exhausting memory. Returns a getter for the deepest level seen.
 *
 * @param int $limit Maximum nesting depth before short-circuiting.
 */
function cab_depth_probe( $limit = 4 ) {
	$state = (object) array(
		'depth' => 0,
		'max'   => 0,
	);
	$pre   = function ( $pre, $parsed ) use ( $state, $limit ) {
		if ( 'iansvo/content-area' !== $parsed['blockName'] || null !== $pre ) {
			return $pre;
		}
		if ( $state->depth >= $limit ) {
			return 'CAB-DEPTH-LIMIT';
		}
		++$state->depth;
		$state->max = max( $state->max, $state->depth );
		return null;
	};
	$post  = function ( $html, $parsed ) use ( $state ) {
		if ( 'iansvo/content-area' === $parsed['blockName'] && $state->depth > 0 ) {
			--$state->depth;
		}
		return $html;
	};
	add_filter( 'pre_render_block', $pre, 10, 2 );
	add_filter( 'render_block', $post, 10, 2 );
	cab_cleanup(
		function () use ( $pre, $post ) {
			remove_filter( 'pre_render_block', $pre, 10 );
			remove_filter( 'render_block', $post, 10 );
		}
	);
	return $state;
}

/** Render through the 1.0.3 file exactly as core's render-file callback does. */
function cab_render_legacy( $attributes, $content, $block ) {
	ob_start();
	require __DIR__ . '/fixtures/render-1.0.3.php';
	return ob_get_clean();
}

$cab_halt = '[block rendering halted]';

return array(
	'self-referential meta renders once and echoes the halt notice' => function () use ( $cab_halt ) {
		cab_assert_true( WP_DEBUG && WP_DEBUG_DISPLAY, 'precondition: debug display on' );
		$probe = cab_depth_probe();
		$token = cab_token( 'self' );
		$id    = cab_post( array( 'meta' => array( 'extra_content_area' => cab_paragraph( $token ) . "\n\n" . cab_markup() ) ) );

		$html = cab_render( $id );

		cab_assert_not_contains( 'CAB-DEPTH-LIMIT', $html, "recursion guard did not stop nesting (reached depth {$probe->max})" );
		cab_assert_same( 1, substr_count( $html, $token ), 'content rendered once' );
		cab_assert_same( 1, substr_count( $html, $cab_halt ), 'halt notice echoed once' );
	},

	'different meta keys on one post may nest; a key cycle halts' => function () use ( $cab_halt ) {
		cab_depth_probe();
		$a  = cab_token( 'a' );
		$b  = cab_token( 'b' );
		$id = cab_post(
			array(
				'meta' => array(
					'extra_content_area' => cab_paragraph( $a ) . "\n\n" . cab_markup( array( 'metaKey' => 'cab_e2e_second' ) ),
					'cab_e2e_second'     => cab_paragraph( $b ) . "\n\n" . cab_markup(),
				),
			)
		);

		$html = cab_render( $id );

		cab_assert_not_contains( 'CAB-DEPTH-LIMIT', $html );
		cab_assert_same( 1, substr_count( $html, $a ), 'outer area once' );
		cab_assert_same( 1, substr_count( $html, $b ), 'nested area with another key renders' );
		cab_assert_same( 1, substr_count( $html, $cab_halt ), 'the cycle back to the first key halts' );
	},

	'the same post renders again after a render (guard state is released)' => function () {
		cab_depth_probe();
		$token = cab_token( 'again' );
		$id    = cab_post( array( 'meta' => array( 'extra_content_area' => cab_paragraph( $token ) ) ) );

		// A throwing filter must not leave the post marked as "being rendered".
		$throw = function () {
			throw new RuntimeException( 'boom' );
		};
		add_filter( 'content_area_block_content', $throw );
		try {
			cab_render( $id );
		} catch ( RuntimeException $e ) {
			cab_assert_same( 'boom', $e->getMessage() );
		}
		remove_filter( 'content_area_block_content', $throw );

		cab_assert_contains( $token, cab_render( $id ), 'second render after an exception' );
		cab_assert_contains( $token, cab_render( $id ), 'third render' );
	},

	'output is byte-identical to 1.0.3 for non-recursive content' => function () {
		$token  = cab_token( 'bytes' );
		$nested = implode(
			"\n\n",
			array(
				cab_paragraph( "{$token} <strong>bold</strong> &amp; <a href=\"https://example.org\">link</a>" ),
				"<!-- wp:heading {\"level\":3} -->\n<h3 class=\"wp-block-heading\">{$token} heading</h3>\n<!-- /wp:heading -->",
				"<!-- wp:group {\"layout\":{\"type\":\"constrained\"}} -->\n<div class=\"wp-block-group\"><!-- wp:list -->\n<ul class=\"wp-block-list\"><!-- wp:list-item -->\n<li>one</li>\n<!-- /wp:list-item --></ul>\n<!-- /wp:list --></div>\n<!-- /wp:group -->",
				cab_paragraph( 'CDATA ]]> end' ),
				"<p>freeform {$token}</p>",
			)
		);
		$cases = array(
			'blocks'      => array( array( 'extra_content_area' => $nested ), array() ),
			'custom key'  => array( array( 'cab_e2e_second' => cab_paragraph( $token ) ), array( 'metaKey' => 'cab_e2e_second' ) ),
			'empty meta'  => array( array(), array() ),
			'blank key'   => array( array( 'extra_content_area' => cab_paragraph( $token ) ), array( 'metaKey' => '' ) ),
			'filtered'    => array(
				array(
					'extra_content_area' => cab_paragraph( $token ),
					'_cab_e2e_filter'    => '1',
				),
				array(),
			),
		);
		$type  = WP_Block_Type_Registry::get_instance()->get_registered( 'iansvo/content-area' );

		foreach ( $cases as $label => $case ) {
			list( $meta, $attrs ) = $case;
			$id                   = cab_post( array( 'meta' => $meta ) );
			$parsed               = parse_blocks( cab_markup( $attrs ) )[0];
			$context              = array(
				'postId'   => $id,
				'postType' => 'post',
			);

			$current = new WP_Block( $parsed, $context );
			$legacy  = new WP_Block( $parsed, $context );

			$got      = call_user_func( $type->render_callback, $current->attributes, '', $current );
			$expected = cab_render_legacy( $legacy->attributes, '', $legacy );

			cab_assert_same( $expected, $got, "case '{$label}'" );
			if ( 'empty meta' !== $label && 'blank key' !== $label ) {
				cab_assert_true( '' !== $got, "case '{$label}' rendered something" );
			}
		}
	},
);
