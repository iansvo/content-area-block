/**
 * Stored-data backward compatibility: data exactly as 1.0.0 and 1.0.3 saved it
 * (tests/fixtures/stored/<version>/, captured from those builds by
 * capture-stored.js) must open cleanly, re-save byte-identical, and render
 * the same front-end HTML.
 */
const fs = require( 'fs' );
const path = require( 'path' );
const { test, expect } = require( './support/fixtures' );
const {
	openWithTemplate,
	editedMeta,
	savePost,
} = require( './support/editor' );

const STORED = path.join( __dirname, '..', 'fixtures', 'stored' );
const BLOCK = 'iansvo/content-area';
const VERSIONS = fs
	.readdirSync( STORED )
	.filter( ( d ) =>
		fs.existsSync( path.join( STORED, d, 'template.html' ) )
	);

function load( version ) {
	const read = ( f ) =>
		fs.readFileSync( path.join( STORED, version, f ), 'utf8' );
	return {
		template: read( 'template.html' ),
		first: read( 'meta-extra_content_area.html' ),
		second: read( 'meta-cab_e2e_second.html' ),
		frontend: read( 'frontend.html' ),
	};
}

async function seed( wp, fixture ) {
	const template = await wp.template( fixture.template );
	const post = await wp.post( {
		content:
			'<!-- wp:paragraph -->\n<p>CAB-FIXTURE-MAIN</p>\n<!-- /wp:paragraph -->',
		meta: {
			extra_content_area: fixture.first,
			cab_e2e_second: fixture.second,
		},
		template: template.slug,
	} );
	return { template, post };
}

async function rawMeta( wp, post ) {
	const raw = await wp.rest( {
		path: `/wp/v2/posts/${ post.id }`,
		params: { context: 'edit' },
	} );
	return raw.meta;
}

/** Every block in the editor is valid (no recovery, no invalid content). */
function invalidBlocks( page ) {
	return page.evaluate( () => {
		const be = window.wp.data.select( 'core/block-editor' );
		return be
			.getClientIdsWithDescendants()
			.map( ( id ) => be.getBlock( id ) )
			.filter( ( b ) => b && b.isValid === false )
			.map( ( b ) => b.name );
	} );
}

/**
 * Core output that differs by WordPress version, not by plugin version:
 * 7.2 adds `wp-block-paragraph` to paragraphs. Whitespace between tags is
 * collapsed.
 */
function normalise( html ) {
	return html
		.replace( / ?wp-block-paragraph/g, '' )
		.replace( / class=""/g, '' )
		.replace( />\s+</g, '><' )
		.trim();
}

for ( const version of VERSIONS ) {
	test.describe( `stored by ${ version }`, () => {
		test( 'opens with no validation error and re-saves the meta byte-identical', async ( {
			admin,
			page,
			editor,
			wp,
		} ) => {
			const fixture = load( version );
			const { post } = await seed( wp, fixture );
			const areas = await openWithTemplate( admin, page, post.id, 2 );

			expect( await invalidBlocks( page ) ).toEqual( [] );
			expect( areas.map( ( a ) => a.inner.length ) ).toEqual( [ 3, 1 ] );
			expect( areas[ 0 ].attributes ).toMatchObject( {
				metaKey: 'extra_content_area',
				blockFilter: 'allow',
				allowedBlocks: [ 'core/heading', 'core/list' ],
			} );
			expect( areas[ 1 ].attributes ).toMatchObject( {
				metaKey: 'cab_e2e_second',
				blockFilter: 'disallow',
				disallowedBlocks: [ 'core/quote' ],
			} );

			// Edit and revert, so the current build serializes area 1 itself.
			await editor.canvas.getByText( 'Fixture heading' ).click();
			await page.keyboard.press( 'End' );
			await page.keyboard.type( 'x' );
			const meta = () =>
				editedMeta( page, post.id, 'post', 'extra_content_area' );
			await expect.poll( meta ).toContain( 'Fixture headingx' );
			await page.keyboard.press( 'Backspace' );
			await expect.poll( meta ).toBe( fixture.first );
			await savePost( page );

			const saved = await rawMeta( wp, post );
			expect( saved.extra_content_area ).toBe( fixture.first );
			// Untouched: an area the user did not edit is not rewritten.
			expect( saved.cab_e2e_second ).toBe( fixture.second );
		} );

		test( 'the template re-saves byte-identical from the site editor', async ( {
			admin,
			page,
			editor,
			wp,
		} ) => {
			const fixture = load( version );
			const { template } = await seed( wp, fixture );
			await admin.visitSiteEditor( {
				postId: template.id,
				postType: 'wp_template',
				canvas: 'edit',
			} );
			await page.waitForFunction(
				( name ) =>
					window.wp?.data
						?.select( 'core/block-editor' )
						?.getClientIdsWithDescendants()
						.some(
							( id ) =>
								window.wp.data
									.select( 'core/block-editor' )
									.getBlockName( id ) === name
						),
				BLOCK
			);
			expect( await invalidBlocks( page ) ).toEqual( [] );

			// Change a setting and change it back, through the inspector.
			await editor.openDocumentSettingsSidebar();
			await editor.canvas
				.locator( `[data-type="${ BLOCK }"]` )
				.first()
				.click();
			const metaKey = page
				.getByRole( 'region', { name: 'Editor settings' } )
				.getByRole( 'textbox', { name: 'Meta Key', exact: true } );
			await metaKey.fill( 'cab_changed' );
			await metaKey.fill( 'extra_content_area' );
			await editor.saveSiteEditorEntities( {
				isOnlyCurrentEntityDirty: true,
			} );

			const saved = await wp.rest( {
				path: `/wp/v2/templates/${ template.id }`,
				params: { context: 'edit' },
			} );
			expect( saved.content.raw ).toBe( fixture.template );
		} );

		test( 'renders the same front-end HTML', async ( {
			wp,
			playwright,
			baseURL,
		} ) => {
			const fixture = load( version );
			const { post } = await seed( wp, fixture );
			const ctx = await playwright.request.newContext( {
				baseURL,
				storageState: { cookies: [], origins: [] },
			} );
			const html = await ( await ctx.get( post.link ) ).text();
			await ctx.dispose();
			const start = html.indexOf( 'CAB-FIXTURE-BEFORE' );
			const end = html.indexOf( 'CAB-FIXTURE-AFTER' );
			expect( start ).toBeGreaterThan( -1 );
			expect( end ).toBeGreaterThan( start );
			expect(
				normalise(
					html.slice( start, end + 'CAB-FIXTURE-AFTER'.length )
				)
			).toBe( normalise( fixture.frontend ) );
		} );
	} );
}
