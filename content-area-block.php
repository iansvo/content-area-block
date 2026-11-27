<?php
/**
 * Plugin Name:       Content Area Block
 * Description:       Add an outlet for blocks in a template that stores block data in a meta field.
 * Version:           1.1.0
 * Requires at least: 6.7
 * Requires PHP:      7.4
 * Author:            Ian Svoboda
 * License:           GPL-2.0-or-later
 * License URI:       https://www.gnu.org/licenses/gpl-2.0.html
 * Text Domain:       content-area-block
 *
 * @package IanSvo\ContentAreaBlock
 */
 
namespace IanSvo\ContentAreaBlock;

if ( ! defined( 'ABSPATH' ) ) {
	exit; // Exit if accessed directly.
}

/**
 * Registers the block using the metadata loaded from the `block.json` file.
 * Behind the scenes, it registers also all assets so they can be enqueued
 * through the block editor in the corresponding context.
 *
 * @see https://developer.wordpress.org/reference/functions/register_block_type/
 */
 
add_action( 'init', __NAMESPACE__ . '\\init' );

function init() {
	 register_block_type( __DIR__ . '/build' );
	 register_default_meta();
 }

function register_default_meta() {
	$register_default_meta = apply_filters( 'content_area_block_register_default_meta', true );
	
	if ( ! $register_default_meta ) {
		return;
	}
	
	register_post_meta(
		'', // Empty string = all post types.
		'extra_content_area',
		array(
			'type'         => 'string',
			'single'       => true,
			'label'        => __( 'Extra Content Area', 'content-area-block' ),
			'show_in_rest' => array(
				'schema' => array(
					'type'    => 'string',
					'context' => array( 'edit' ),
				),
			),
			'auth_callback' => function() {
				return current_user_can( 'edit_posts' );
			},
		)
	);
}


/**
 * Render a Content Area block. Called from build/render.php.
 *
 * The recursion state lives here, in a named function, so it persists for the
 * whole request. A `static` in the render file itself is reset whenever PHP
 * compiles that file again (any request without OPcache), which let
 * self-referential meta recurse until memory ran out.
 *
 * @param array     $attributes Block attributes.
 * @param string    $content    Block content.
 * @param \WP_Block $block      Block instance.
 *
 * @return string The block's front-end markup.
 */
function render( $attributes, $content, $block ) {
	static $rendering = array();

	$block_post_id = $block->context['postId'] ?? get_the_ID();

	if ( ! $block_post_id || post_password_required( $block_post_id ) ) {
		return '';
	}

	$meta_key = $attributes['metaKey'] ?? '';

	// Keyed by post and meta key: distinct areas of one post may nest; an area
	// that reaches itself again may not.
	$key = $block_post_id . '|' . $meta_key;

	if ( isset( $rendering[ $key ] ) ) {
		// WP_DEBUG_DISPLAY must only be honored when WP_DEBUG. This precedent
		// is set in `wp_debug_mode()`.
		$is_debug = defined( 'WP_DEBUG' ) && WP_DEBUG &&
			defined( 'WP_DEBUG_DISPLAY' ) && WP_DEBUG_DISPLAY;

		return $is_debug ?
			// translators: Visible only in the front end, this warning takes the place of a faulty block.
			__( '[block rendering halted]', 'content-area-block' ) :
			'';
	}

	$rendering[ $key ] = true;

	try {
		// Check is needed for backward compatibility with third-party plugins
		// that might rely on the `in_the_loop` check; calling `the_post` sets it to true.
		if ( ! in_the_loop() && have_posts() ) {
			the_post();
		}

		$content = $meta_key ? get_post_meta( $block_post_id, $meta_key, true ) ?? $content : '';

		/**
		 * Filter the block's frontend output.
		 *
		 * @param string $parsed_content The parsed block content for output.
		 * @param int    $block_post_id  The current post ID the block is displaying in.
		 * @param array  $attributes     The block attributes.
		 * @param string $content        The original unparsed block content.
		 * @param object $block          The current parsed block object.
		 *
		 * @return The block content for output on the frontend.
		 */
		$output = apply_filters(
			'content_area_block_content',
			do_blocks( str_replace( ']]>', ']]&gt;', $content ) ),
			$block_post_id,
			$attributes,
			$content,
			$block
		);
	} finally {
		unset( $rendering[ $key ] );
	}

	return empty( $output ) ? '' : (string) $output;
}
