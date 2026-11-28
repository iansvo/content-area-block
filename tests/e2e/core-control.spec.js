const { test, expect } = require( './support/fixtures' );
const { paragraph, openWithTemplate } = require( './support/editor' );

/**
 * Control for the Content Area undo tests: the same steps against core's own
 * controlled inner blocks, core/post-content, in the surface the Content Area
 * lives in (a template in template-locked preview).
 *
 * Core guarantees less here than the Content Area tests demand. On WP 7.2-RC3,
 * with this plugin active or deactivated, undo always reverts the entity, but
 * the inner paragraph usually comes back re-parsed with a new client ID, and
 * in about one run in three the inner-block store and the DOM stay at the
 * typed text while the entity has reverted (analysis evidence:
 * wp72-round4/f3-core-post-content-probe.txt). So this asserts what core does
 * hold (the entity reverts; store and DOM agree with each other) and records
 * the rest as annotations instead of failing on a core defect.
 */
test( 'core/post-content control: undo reverts the entity and keeps store and DOM in step', async ( {
	admin,
	page,
	editor,
	wp,
} ) => {
	const initial = wp.token( 'core-control' );
	const template = await wp.template(
		[ '<!-- wp:post-title /-->', '<!-- wp:post-content /-->' ].join( '\n' )
	);
	const post = await wp.post( {
		content: paragraph( initial ),
		template: template.slug,
	} );
	await openWithTemplate( admin, page, post.id, 0 );

	// The post-content block's own inner blocks, not the root editor's.
	const inner = () =>
		page.evaluate( () => {
			const be = window.wp.data.select( 'core/block-editor' );
			const walk = ( rootId ) => {
				for ( const id of be.getBlockOrder( rootId ) ) {
					if ( be.getBlockName( id ) === 'core/post-content' ) {
						return id;
					}
					const found = walk( id );
					if ( found ) {
						return found;
					}
				}
				return null;
			};
			const host = walk( '' );
			return host
				? be.getBlocks( host ).map( ( b ) => ( {
						clientId: b.clientId,
						name: b.name,
						content: String( b.attributes.content ?? '' ),
				  } ) )
				: null;
		} );
	const entity = () =>
		page.evaluate( () =>
			window.wp.data.select( 'core/editor' ).getEditedPostContent()
		);

	await expect.poll( inner ).toHaveLength( 1 );
	const before = await inner();
	expect( before[ 0 ] ).toMatchObject( {
		name: 'core/paragraph',
		content: initial,
	} );

	await editor.canvas.getByText( initial ).click();
	await page.keyboard.press( 'End' );
	await page.keyboard.type( ' one' );
	await expect.poll( entity ).toContain( `${ initial } one` );
	expect( ( await inner() )[ 0 ].content ).toBe( `${ initial } one` );

	await page.keyboard.press( 'ControlOrMeta+z' );
	await expect.poll( entity ).toBe( paragraph( initial ) );
	const dom = () =>
		editor.canvas.locator( '.wp-block-post-content p' ).allInnerTexts();
	// Accept only the exact restored paragraph or the exact known stale
	// paragraph. Empty or identically corrupted store/DOM must not pass.
	await expect
		.poll( async () => {
			const store = await inner();
			const shown = await dom();
			const text = store?.[ 0 ]?.content;
			return store?.length === 1 &&
				store[ 0 ].name === 'core/paragraph' &&
				[ initial, `${ initial } one` ].includes( text ) &&
				shown.length === 1 &&
				shown[ 0 ] === text
				? 'in step'
				: { store, shown };
		} )
		.toBe( 'in step' );

	const after = await inner();
	test.info().annotations.push( {
		type: 'core-undo-observed',
		description: JSON.stringify( {
			storeMatchesEntity:
				after.length === 1 && after[ 0 ].content === initial,
			keptClientId: after[ 0 ]?.clientId === before[ 0 ].clientId,
		} ),
	} );
} );
