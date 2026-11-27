<?php
/**
 * Default meta registration and its REST exposure.
 *
 * @package IanSvo\ContentAreaBlock
 */

defined( 'ABSPATH' ) || exit;

$cab_meta_key = 'extra_content_area';

return array(
	'register_default_meta filter turns registration off' => function () use ( $cab_meta_key ) {
		cab_assert_true( registered_meta_key_exists( 'post', $cab_meta_key, '' ), 'precondition: meta registered at init' );

		unregister_meta_key( 'post', $cab_meta_key, '' );
		cab_cleanup(
			function () use ( $cab_meta_key ) {
				remove_all_filters( 'content_area_block_register_default_meta' );
				if ( ! registered_meta_key_exists( 'post', $cab_meta_key, '' ) ) {
					\IanSvo\ContentAreaBlock\register_default_meta();
				}
			}
		);

		add_filter( 'content_area_block_register_default_meta', '__return_false' );
		\IanSvo\ContentAreaBlock\register_default_meta();
		cab_assert_true( ! registered_meta_key_exists( 'post', $cab_meta_key, '' ), 'filter returned false but the meta was registered' );

		remove_filter( 'content_area_block_register_default_meta', '__return_false' );
		\IanSvo\ContentAreaBlock\register_default_meta();
		cab_assert_true( registered_meta_key_exists( 'post', $cab_meta_key, '' ), 'without the filter the meta must register' );
	},

	'meta is in REST edit context and hidden from view context' => function () use ( $cab_meta_key ) {
		$token = cab_token( 'rest' );
		$id    = cab_post( array( 'meta' => array( $cab_meta_key => cab_paragraph( $token ) ) ) );

		$edit = cab_rest( 'GET', "/wp/v2/posts/{$id}", array( 'context' => 'edit' ) );
		cab_assert_same( 200, $edit->get_status() );
		$data = $edit->get_data();
		cab_assert_same( cab_paragraph( $token ), $data['meta'][ $cab_meta_key ], 'edit context returns the raw meta' );

		$view = cab_rest( 'GET', "/wp/v2/posts/{$id}", array( 'context' => 'view' ) );
		cab_assert_same( 200, $view->get_status() );
		$data = $view->get_data();
		cab_assert_true( ! isset( $data['meta'][ $cab_meta_key ] ), 'view context must not expose the meta' );

		// Anonymous readers get the view context only, and no meta.
		wp_set_current_user( 0 );
		$anon = cab_rest( 'GET', "/wp/v2/posts/{$id}" );
		cab_assert_not_contains( $token, wp_json_encode( $anon->get_data() ), 'anonymous REST response leaks the meta' );
	},

	'subscriber REST write is refused; contributor on own draft is allowed' => function () use ( $cab_meta_key ) {
		$original = cab_paragraph( cab_token( 'orig' ) );
		$id       = cab_post( array( 'meta' => array( $cab_meta_key => $original ) ) );

		wp_set_current_user( cab_user( 'subscriber' ) );
		$res = cab_rest( 'POST', "/wp/v2/posts/{$id}", array( 'meta' => array( $cab_meta_key => cab_paragraph( 'HACKED' ) ) ) );
		cab_assert_true( in_array( $res->get_status(), array( 401, 403 ), true ), 'subscriber write status ' . $res->get_status() );
		cab_assert_same( $original, get_post_meta( $id, $cab_meta_key, true ), 'meta changed by a refused write' );

		// Positive control: the same request shape works for a user who may edit.
		$contributor = cab_user( 'contributor' );
		wp_set_current_user( $contributor );
		$draft = cab_post(
			array(
				'post_status' => 'draft',
				'post_author' => $contributor,
			)
		);
		$value = cab_paragraph( cab_token( 'contrib' ) );
		$res   = cab_rest( 'POST', "/wp/v2/posts/{$draft}", array( 'meta' => array( $cab_meta_key => $value ) ) );
		cab_assert_same( 200, $res->get_status(), 'contributor write on own draft' );
		cab_assert_same( $value, get_post_meta( $draft, $cab_meta_key, true ) );
	},

	/*
	 * Documented behaviour: register_post_meta( '' ) covers every post type,
	 * but REST only exposes `meta` for types that support custom-fields. On such
	 * a type the editor cannot load or save the area (REST drops the field), while
	 * the front end still renders meta written by PHP.
	 */
	'post type without custom-fields: no REST meta, front end still renders' => function () use ( $cab_meta_key ) {
		cab_assert_true( ! post_type_supports( 'cab_nocf', 'custom-fields' ), 'precondition: cab_nocf lacks custom-fields' );
		$token = cab_token( 'nocf' );
		$id    = cab_post(
			array(
				'post_type' => 'cab_nocf',
				'meta'      => array( $cab_meta_key => cab_paragraph( $token ) ),
			)
		);

		$res  = cab_rest( 'GET', "/wp/v2/cab_nocf/{$id}", array( 'context' => 'edit' ) );
		$data = $res->get_data();
		cab_assert_same( 200, $res->get_status() );
		cab_assert_true( ! isset( $data['meta'][ $cab_meta_key ] ), 'meta unexpectedly exposed on a type without custom-fields' );

		$write = cab_rest( 'POST', "/wp/v2/cab_nocf/{$id}", array( 'meta' => array( $cab_meta_key => cab_paragraph( 'LOST' ) ) ) );
		cab_assert_same( 200, $write->get_status(), 'REST ignores the unknown field rather than erroring' );
		cab_assert_same( cab_paragraph( $token ), get_post_meta( $id, $cab_meta_key, true ), 'REST write must not reach the meta' );

		cab_assert_contains( ">{$token}</p>", cab_render( $id ), 'front end renders the PHP-written meta' );
	},
);
