/**
 * Site editor: the Content Area is configured on the template.
 */
const { test, expect } = require( './support/fixtures' );
const { paragraph } = require( './support/editor' );

const BLOCK = 'iansvo/content-area';

/** Open a template in the site editor canvas. */
async function openTemplate( admin, page, template ) {
	await admin.visitSiteEditor( {
		postId: template.id,
		postType: 'wp_template',
		canvas: 'edit',
	} );
	await page.waitForFunction(
		() =>
			window.wp?.data?.select( 'core/block-editor' )?.getBlockCount() > 0
	);
}

/** Attributes of every Content Area in the edited template. */
function areaAttributes( page ) {
	return page.evaluate( ( name ) => {
		const be = window.wp.data.select( 'core/block-editor' );
		return be
			.getClientIdsWithDescendants()
			.filter( ( id ) => be.getBlockName( id ) === name )
			.map( ( id ) => be.getBlockAttributes( id ) );
	}, BLOCK );
}

test.describe( 'site editor', () => {
	test( 'insert from the inserter; inspector settings survive save and reload; placeholder shows the key', async ( {
		admin,
		page,
		editor,
		wp,
	} ) => {
		const template = await wp.template( paragraph( wp.token( 'anchor' ) ) );
		await openTemplate( admin, page, template );

		// Insert through the real inserter, after the anchor paragraph.
		await editor.canvas.getByText( wp.token( 'anchor' ) ).click();
		await page
			.getByRole( 'region', { name: 'Editor top bar' } )
			.getByRole( 'button', {
				name: /^(Block Inserter|Toggle block inserter|Add block)$/,
			} )
			.click();
		await page
			.getByRole( 'searchbox', { name: /^Search/ } )
			.fill( 'Content Area' );
		await page
			// The accessible name carries a leading glyph from the icon.
			.getByRole( 'option', { name: /^.?\s*Content Area$/u } )
			.click();
		await expect.poll( () => areaAttributes( page ) ).toHaveLength( 1 );

		// Default key in the placeholder.
		const area = editor.canvas.locator( `[data-type="${ BLOCK }"]` );
		await expect( area ).toContainText(
			'Post Content from meta_key: extra_content_area'
		);

		// Inspector: meta key, filter mode, lists.
		await editor.openDocumentSettingsSidebar();
		await area.click();
		const settings = page.getByRole( 'region', {
			name: 'Editor settings',
		} );
		const metaKey = settings.getByRole( 'textbox', {
			name: 'Meta Key',
			exact: true,
		} );
		await metaKey.fill( 'cab_e2e_second' );
		await expect( area ).toContainText(
			'Post Content from meta_key: cab_e2e_second'
		);

		const allowed = settings.getByRole( 'combobox', {
			name: 'Allowed Blocks',
			exact: true,
		} );
		await allowed.fill( 'core/heading' );
		await allowed.press( 'Enter' );

		await settings
			.getByRole( 'combobox', { name: 'Block Filter Type', exact: true } )
			.selectOption( 'disallow' );
		const disallowed = settings.getByRole( 'combobox', {
			name: 'Disallowed Blocks',
			exact: true,
		} );
		await disallowed.fill( 'core/quote' );
		await disallowed.press( 'Enter' );

		const expected = {
			metaKey: 'cab_e2e_second',
			blockFilter: 'disallow',
			allowedBlocks: [ 'core/heading' ],
			disallowedBlocks: [ 'core/quote' ],
		};
		await expect
			.poll( async () => ( await areaAttributes( page ) )[ 0 ] )
			.toMatchObject( expected );

		await editor.saveSiteEditorEntities( {
			isOnlyCurrentEntityDirty: true,
		} );

		// Stored markup, then a reload of the editor.
		const saved = await wp.rest( {
			path: `/wp/v2/templates/${ template.id }`,
			params: { context: 'edit' },
		} );
		expect( saved.content.raw ).toContain( `<!-- wp:${ BLOCK } ` );
		await openTemplate( admin, page, template );
		await expect.poll( () => areaAttributes( page ) ).toHaveLength( 1 );
		expect( ( await areaAttributes( page ) )[ 0 ] ).toMatchObject(
			expected
		);
		await expect(
			editor.canvas.locator( `[data-type="${ BLOCK }"]` )
		).toContainText( 'Post Content from meta_key: cab_e2e_second' );
	} );
} );
