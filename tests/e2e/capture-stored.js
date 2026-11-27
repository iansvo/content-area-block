/**
 * Capture stored data exactly as a given plugin build writes it.
 *
 * Not part of the suite (playwright.config.js matches it only when
 * CAB_CAPTURE_VERSION is set). Run against an old build to (re)create
 * tests/fixtures/stored/<version>/. See tests/fixtures/stored/README.md.
 */
const fs = require( 'fs' );
const path = require( 'path' );
const { test, expect } = require( './support/fixtures' );
const {
	paragraph,
	openWithTemplate,
	contentAreas,
	savePost,
} = require( './support/editor' );

const VERSION = process.env.CAB_CAPTURE_VERSION;
const OUT = path.join(
	__dirname,
	'..',
	'fixtures',
	'stored',
	VERSION || 'unset'
);
const BLOCK = 'iansvo/content-area';

test( 'capture', async ( { admin, page, editor, wp, playwright, baseURL } ) => {
	const template = await wp.template( paragraph( 'CAB-FIXTURE-BEFORE' ) );

	// 1. Template, saved by this build's site editor.
	await admin.visitSiteEditor( {
		postId: template.id,
		postType: 'wp_template',
		canvas: 'edit',
	} );
	await page.waitForFunction(
		() =>
			window.wp?.data?.select( 'core/block-editor' )?.getBlockCount() > 0
	);
	await page.evaluate( ( name ) => {
		const { createBlock } = window.wp.blocks;
		const be = window.wp.data.dispatch( 'core/block-editor' );
		be.insertBlocks( [
			createBlock( 'core/post-content' ),
			createBlock( name, {
				blockFilter: 'allow',
				allowedBlocks: [ 'core/heading', 'core/list' ],
			} ),
			createBlock( 'core/paragraph', { content: 'CAB-FIXTURE-MID' } ),
			createBlock( name, {
				metaKey: 'cab_e2e_second',
				blockFilter: 'disallow',
				disallowedBlocks: [ 'core/quote' ],
			} ),
			createBlock( 'core/paragraph', { content: 'CAB-FIXTURE-AFTER' } ),
		] );
	}, BLOCK );
	await editor.saveSiteEditorEntities( { isOnlyCurrentEntityDirty: true } );
	const savedTemplate = await wp.rest( {
		path: `/wp/v2/templates/${ template.id }`,
		params: { context: 'edit' },
	} );

	// 2. Meta, written by this build's post editor.
	const post = await wp.post( {
		content: paragraph( 'CAB-FIXTURE-MAIN' ),
		meta: {},
		template: template.slug,
	} );
	const areas = await openWithTemplate( admin, page, post.id, 2 );
	await page.evaluate( ( first ) => {
		const { createBlock } = window.wp.blocks;
		const be = window.wp.data.dispatch( 'core/block-editor' );
		be.replaceInnerBlocks( first, [
			createBlock( 'core/paragraph', {
				content:
					'Fixture <strong>bold</strong> &amp; <a href="https://example.org/?a=1&amp;b=2">link</a>',
			} ),
			createBlock( 'core/heading', {
				content: 'Fixture heading',
				level: 3,
			} ),
			createBlock( 'core/list', {}, [
				createBlock( 'core/list-item', { content: 'one' } ),
				createBlock( 'core/list-item', { content: 'two' } ),
			] ),
		] );
	}, areas[ 0 ].clientId );
	// One area at a time: builds before 1.1.0 lose a same-tick change.
	await expect
		.poll( async () => ( await contentAreas( page ) )[ 0 ].inner.length )
		.toBe( 3 );
	await page.evaluate(
		( [ , second ] ) => {
			const { createBlock } = window.wp.blocks;
			const be = window.wp.data.dispatch( 'core/block-editor' );
			be.replaceInnerBlocks( second, [
				createBlock(
					'core/group',
					{ layout: { type: 'constrained' } },
					[
						createBlock( 'core/paragraph', {
							content: 'Second area',
							align: 'center',
						} ),
					]
				),
			] );
		},
		[ areas[ 0 ].clientId, areas[ 1 ].clientId ]
	);
	await expect
		.poll( async () =>
			( await contentAreas( page ) ).map( ( a ) => a.inner.length )
		)
		.toEqual( [ 3, 1 ] );
	await savePost( page );
	const raw = await wp.rest( {
		path: `/wp/v2/posts/${ post.id }`,
		params: { context: 'edit' },
	} );

	// 3. Front end, as this build renders it.
	const ctx = await playwright.request.newContext( {
		baseURL,
		storageState: { cookies: [], origins: [] },
	} );
	const html = await ( await ctx.get( post.link ) ).text();
	await ctx.dispose();
	const between = ( a, b ) =>
		html.slice( html.indexOf( a ), html.indexOf( b ) + b.length );

	fs.mkdirSync( OUT, { recursive: true } );
	fs.writeFileSync(
		path.join( OUT, 'template.html' ),
		savedTemplate.content.raw
	);
	fs.writeFileSync(
		path.join( OUT, 'meta-extra_content_area.html' ),
		raw.meta.extra_content_area
	);
	fs.writeFileSync(
		path.join( OUT, 'meta-cab_e2e_second.html' ),
		raw.meta.cab_e2e_second
	);
	fs.writeFileSync(
		path.join( OUT, 'frontend.html' ),
		between( 'CAB-FIXTURE-BEFORE', 'CAB-FIXTURE-AFTER' ) + '\n'
	);
	fs.writeFileSync(
		path.join( OUT, 'captured.json' ),
		JSON.stringify(
			{ version: VERSION, cell: process.env.CAB_CELL || null },
			null,
			'\t'
		) + '\n'
	);
	expect( raw.meta.extra_content_area ).toContain( 'Fixture heading' );
	expect( raw.meta.cab_e2e_second ).toContain( 'Second area' );
} );
