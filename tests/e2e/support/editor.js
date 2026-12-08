/**
 * Editor helpers. They read store state; none of them waits on a timer.
 */
const { expect } = require( '@playwright/test' );

const BLOCK = 'iansvo/content-area';

/** Markup for a Content Area block with the given attributes. */
function cabMarkup( attributes = {} ) {
	const json = Object.keys( attributes ).length
		? ` ${ JSON.stringify( attributes ) }`
		: '';
	return `<!-- wp:${ BLOCK }${ json } /-->`;
}

function paragraph( text ) {
	return `<!-- wp:paragraph -->\n<p>${ text }</p>\n<!-- /wp:paragraph -->`;
}

/**
 * Every Content Area block in the block-editor store, depth-first, with its
 * inner blocks. Runs in the page.
 */
function readContentAreas( blockName ) {
	const be = window.wp.data.select( 'core/block-editor' );
	const out = [];
	const walk = ( rootId, insideCab ) => {
		for ( const id of be.getBlockOrder( rootId ) ) {
			const name = be.getBlockName( id );
			if ( name === blockName ) {
				const attrs = be.getBlockAttributes( id );
				out.push( {
					clientId: id,
					metaKey: attrs.metaKey,
					attributes: attrs,
					nested: insideCab,
					editingMode: be.getBlockEditingMode( id ),
					inner: be.getBlocks( id ).map( ( b ) => ( {
						clientId: b.clientId,
						name: b.name,
						content: String( b.attributes.content ?? '' ),
					} ) ),
				} );
			}
			walk( id, insideCab || name === blockName );
		}
	};
	walk( '', false );
	return out;
}

async function contentAreas( page ) {
	return page.evaluate( readContentAreas, BLOCK );
}

/** Wait until `count` Content Areas are in the store, then return them. */
async function waitForContentAreas( page, count = 1 ) {
	await expect
		.poll( async () => ( await contentAreas( page ) ).length, {
			message: `waiting for ${ count } Content Area block(s)`,
		} )
		.toBeGreaterThanOrEqual( count );
	return contentAreas( page );
}

/**
 * Open a post in the post editor with its template shown ("template preview",
 * rendering mode `template-locked`), which is where a Content Area is edited.
 */
async function openWithTemplate( admin, page, postId, count = 1 ) {
	await admin.editPost( postId );
	// The editor applies its default rendering mode once the post type and
	// the theme resolve, and on 7.x that can land after the editor reports
	// ready, reverting a mode set earlier to post-only (seen on a fresh
	// cell). Set the mode only after both resolve, re-apply it if it was
	// reverted, and require it to hold for a moment.
	await page.waitForFunction( () => {
		const data = window.wp?.data;
		const ed = data?.select( 'core/editor' );
		if ( ! ed?.__unstableIsEditorReady?.() ) {
			return false;
		}
		const core = data.select( 'core' );
		if (
			! core.hasFinishedResolution( 'getPostType', [
				ed.getCurrentPostType(),
			] ) ||
			! core.hasFinishedResolution( 'getCurrentTheme' )
		) {
			return false;
		}
		if ( ed.getRenderingMode() !== 'template-locked' ) {
			data.dispatch( 'core/editor' ).setRenderingMode(
				'template-locked'
			);
			window.__cabModeSetAt = performance.now();
			return false;
		}
		return performance.now() - ( window.__cabModeSetAt ?? 0 ) > 300;
	} );
	await expect
		.poll( () =>
			page.evaluate( () =>
				window.wp.data.select( 'core/editor' ).getRenderingMode()
			)
		)
		.toBe( 'template-locked' );
	return waitForContentAreas( page, count );
}

async function selectedBlock( page ) {
	return page.evaluate( () => {
		const b = window.wp.data
			.select( 'core/block-editor' )
			.getSelectedBlock();
		return b
			? {
					clientId: b.clientId,
					name: b.name,
					content: String( b.attributes.content ?? '' ),
			  }
			: null;
	} );
}

async function editedMeta( page, postId, postType, key ) {
	return page.evaluate(
		( [ id, type, k ] ) =>
			window.wp.data
				.select( 'core' )
				.getEditedEntityRecord( 'postType', type, id )?.meta?.[ k ],
		[ postId, postType, key ]
	);
}

/**
 * Save through the editor and wait for the request to finish without error.
 * Waits on the save, not on a clean post: whether the post is clean afterwards
 * is asserted by its own test.
 *
 * @param {import('@playwright/test').Page} page
 */
async function savePost( page ) {
	const result = await page.evaluate( async () => {
		const editor = window.wp.data.select( 'core/editor' );
		await window.wp.data.dispatch( 'core/editor' ).savePost();
		const id = editor.getCurrentPostId();
		const type = editor.getCurrentPostType();
		const error = window.wp.data
			.select( 'core' )
			.getLastEntitySaveError( 'postType', type, id );
		const edits =
			window.wp.data
				.select( 'core' )
				.getEntityRecordEdits( 'postType', type, id ) || {};
		return {
			error: error ? String( error.message || error ) : null,
			saving: editor.isSavingPost(),
			unsavedMeta: 'meta' in edits,
		};
	} );
	expect( result ).toEqual( {
		error: null,
		saving: false,
		unsavedMeta: false,
	} );
}

/** Undo/redo through the same store action the toolbar buttons dispatch. */
async function hasUndo( page ) {
	return page.evaluate( () =>
		window.wp.data.select( 'core/editor' ).hasEditorUndo()
	);
}

module.exports = {
	BLOCK,
	cabMarkup,
	paragraph,
	contentAreas,
	waitForContentAreas,
	openWithTemplate,
	selectedBlock,
	editedMeta,
	savePost,
	hasUndo,
};
