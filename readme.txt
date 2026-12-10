=== Content Area Block ===
Contributors:      iansvo
Tags:              block, fse, site-editor, content, template
Tested up to:      7.2
Stable tag:        1.1.0
License:           GPL-2.0-or-later
License URI:       https://www.gnu.org/licenses/gpl-2.0.html
Repository URI:    https://github.com/iansvo/content-area-block

Adds a block content area to a site editor template and stores its blocks in a post meta field.

== Description ==

This block allows you to add an additional block content area to a site-editor template and store the block output inside a meta field. By default, WordPress posts or pages may only store blocks in one place: post_content. These blocks are output on the page using the core/post-content block. This block allows you to have multiple "outlets" where you can add blocks so you can have post-specific blocks appear in more than one location in the template. 

The block is a fork of the core/post-content block that uses a customized version of the useEntityBlockEditor hook which supports meta keys. The blocks for your content area are then stored inside that meta key (instead of post_content). This allows you to keep the blocks separate and you can use as many of these on a single template as you want (but in most cases 2 is probably enough). It's all up to you!

== Requirements ==

1. Using this plugin requires you to enable template previews (which will let you visually see the new content area you're adding). This can be enabled on any given post or page, but you can optionally set it on by default using a filter.
2. Your theme must be a block theme (i.e. it uses the site editor). This won't work for a hybrid or classic theme (which has no concept of live template preview in the block editor). 

== Hooks ==

If you want to disable this meta key's registration, add the following to your theme or plugin:

`
<?php
add_filter( 'content_area_block_register_default_meta', '__return_false' );
`

For advanced users, there is also a filter for the entire block's output. See the below snippet from the render() callback in content-area-block.php:

`
<?php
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
`

== Contributing ==
The plugin source code may be found here: https://github.com/iansvo/content-area-block. 

To build the plugin from source, you must have NodeJS (v24+) installed. 

Setup Steps:

1. Navigate to the project folder in your terminal.
2. Run `npm i` to install dependencies.
3. Run `npm run build` to performn the initial build.

If you're using wp-env to run the plugin...
1. Run `npm run wp-env start` to start the docker container.
2. Run `npm run start` to watch for file changes.

== Changelog ==

= 1.1.0 =
* Tested with WordPress 7.2. Still supports WordPress 6.7 and later.
* Fixed: a Content Area whose meta contains itself no longer recurses on the front end; it renders once and stops.
* Fixed: inside a Query Loop, the editor preview showed the post's main content instead of the Content Area's meta.
* Fixed: typing straight after pressing Enter inside a Content Area could lose keystrokes and the cursor.
* Fixed: on WordPress 6.7 and 6.8, "Allowed Blocks" was ignored and every block could be inserted.
* Fixed: after saving, the post still showed unsaved changes (WordPress 7.1 and later), and the inner blocks were replaced, moving the cursor.
* Fixed: changing two Content Areas at the same moment could undo the first change.
* Fixed: after Undo inside a Content Area the cursor was lost, so typing went nowhere. This includes undo past a save, undo after typing quickly right after a save, and long editing sessions (verified on WordPress 6.7, 7.0, 7.1 and 7.2; on 6.7, undo of the first edit still does not restore the cursor).
* Fixed: password-protected posts no longer expose Content Area meta before the password is entered.
* Fixed: deleting every block inside a Content Area silently did nothing on WordPress 7.2 (the whole area vanished from the editor and the change was never saved). The area now empties, can be typed into straight away, and the delete can be undone.
* Fixed: removed a WordPress 7.2 deprecation warning (the InnerBlocks `template` prop) and a 6.7 SelectControl margin deprecation.

= 1.0.3 =
* Fixed: in the WordPress 7.0 page editor, blocks inside the Content Area could not be selected or edited (they only appeared in the List View). The meta-backed inner blocks are now kept stable across re-renders, so their client IDs no longer regenerate on every interaction.

= 1.0.2 =
* Added content-only editing support (`contentRole`) and verified compatibility with WordPress 6.9.

= 1.0.1 =
* Additional minor bug fixes, improve filtering.

= 1.0.0 =
* Fixed issues with undo, paste, and default block display.

= 0.1.0 =
* Release
