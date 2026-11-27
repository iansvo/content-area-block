<?php
/**
 * Plugin Name: Content Area Block — E2E support (test environments only)
 * Description: Test-only fixtures for the Content Area Block suite. Mapped into
 *              wp-env by tests/env/*.wp-env.json; never shipped (excluded from
 *              the plugin ZIP by .distignore).
 *
 * Everything here is opt-in per post, so a test that does not ask for it sees a
 * stock WordPress install.
 *
 * @package IanSvo\ContentAreaBlock
 */

defined( 'ABSPATH' ) || exit;

add_action(
	'init',
	static function () {
		// A second meta key, so two areas with different keys can be edited on one template.
		register_post_meta(
			'',
			'cab_e2e_second',
			array(
				'type'          => 'string',
				'single'        => true,
				'show_in_rest'  => array(
					'schema' => array(
						'type'    => 'string',
						'context' => array( 'edit' ),
					),
				),
				'auth_callback' => static function () {
					return current_user_can( 'edit_posts' );
				},
			)
		);

		// Opt-in switch for the filter probe below; settable through REST.
		register_post_meta(
			'',
			'_cab_e2e_filter',
			array(
				'type'          => 'string',
				'single'        => true,
				'show_in_rest'  => true,
				'auth_callback' => static function () {
					return current_user_can( 'edit_posts' );
				},
			)
		);

		// A REST-visible post type WITHOUT custom-fields support.
		register_post_type(
			'cab_nocf',
			array(
				'label'        => 'CAB no custom-fields',
				'public'       => true,
				'show_in_rest' => true,
				'supports'     => array( 'title', 'editor' ),
			)
		);
	},
	20
);

/*
 * Opt-in probe for the `content_area_block_content` filter: only posts carrying
 * the `_cab_e2e_filter` meta are touched. The marker records the arguments the
 * filter received, so the test can prove they are the documented ones.
 */
add_filter(
	'content_area_block_content',
	static function ( $output, $post_id, $attributes, $content, $block ) {
		if ( ! get_post_meta( $post_id, '_cab_e2e_filter', true ) ) {
			return $output;
		}
		return sprintf(
			'<div data-cab-filter="post:%d;key:%s;raw:%s;block:%s;loop:%s">%s</div>',
			(int) $post_id,
			esc_attr( $attributes['metaKey'] ?? '' ),
			false !== strpos( (string) $content, '<!-- wp:' ) ? 'blocks' : 'none',
			esc_attr( $block instanceof WP_Block ? $block->name : gettype( $block ) ),
			in_the_loop() ? 'in' : 'out',
			$output
		);
	},
	10,
	5
);

// Keep the suite off the network: no block-directory search on api.wordpress.org
// from the inserter.
remove_action( 'enqueue_block_editor_assets', 'wp_enqueue_editor_block_directory_assets' );
