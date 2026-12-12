import { addFilter } from '@wordpress/hooks';

//
function addCustomPostContentBlockTypes( blockTypes ) {
	return [ ...blockTypes, 'iansvo/content-area' ];
}

addFilter(
	'editor.postContentBlockTypes',
	'iansvo/content-area/post-content-block-types',
	addCustomPostContentBlockTypes
);

/*
 * Keep the area in the tree when its last block is deleted.
 *
 * WordPress 7.2's removeBlocks also removes the parent when every one of its
 * children goes and the parent "is unmodified": each attribute equals its
 * default (isUnmodifiedBlock in @wordpress/blocks). A Content Area in a
 * template has only default attributes, so Cmd+A twice and Backspace removed
 * the whole area from the editor, kept the meta and left nothing dirty, and
 * the delete came back after a reload. core/post-content is removed the same
 * way unless the template gives it an attribute (Twenty Twenty-Five does).
 *
 * The area holds a field, not a wrapper, so it is never "unmodified". A local
 * attribute that is not serialized, set on every parsed area, says so without
 * touching stored markup. Cores before 7.2 never look at it.
 */
const AREA = 'iansvo/content-area';
const STORES_CONTENT = 'storesContent';

addFilter(
	'blocks.registerBlockType',
	'iansvo/content-area/stores-content-attribute',
	( settings, name ) =>
		name === AREA
			? {
					...settings,
					attributes: {
						...settings.attributes,
						[ STORES_CONTENT ]: {
							type: 'boolean',
							default: false,
							role: 'local',
						},
					},
			  }
			: settings
);

addFilter(
	'blocks.getBlockAttributes',
	'iansvo/content-area/stores-content-value',
	( attributes, blockType ) =>
		blockType.name === AREA
			? { ...attributes, [ STORES_CONTENT ]: true }
			: attributes
);
