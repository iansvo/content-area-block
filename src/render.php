<?php
/**
 * Frontend rendering for the block. The logic, and the recursion guard that
 * has to outlive this file, are in IanSvo\ContentAreaBlock\render().
 *
 * @var array    $attributes Block attributes.
 * @var string   $content    Block content.
 * @var WP_Block $block      Block instance.
 *
 * @package ContentAreaBlock
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

echo \IanSvo\ContentAreaBlock\render( $attributes, $content, $block ); // phpcs:ignore WordPress.Security.EscapeOutput.OutputNotEscaped
