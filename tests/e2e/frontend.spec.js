/**
 * Front-end rendering of the Content Area.
 */
const { test, expect } = require( './support/fixtures' );
const { cabMarkup, paragraph } = require( './support/editor' );

const HALT = '[block rendering halted]';

function count( haystack, needle ) {
	return haystack.split( needle ).length - 1;
}

/** GET a URL as an anonymous visitor; returns { status, html }. */
async function visit( playwright, baseURL, url ) {
	const ctx = await playwright.request.newContext( { baseURL } );
	try {
		const res = await ctx.get( url );
		return { status: res.status(), html: await res.text() };
	} finally {
		await ctx.dispose();
	}
}

async function singular( wp, { meta, areas, content } ) {
	const template = await wp.template(
		[
			'<!-- wp:post-title /-->',
			'<!-- wp:post-content /-->',
			...( areas || [ cabMarkup() ] ),
		].join( '\n' )
	);
	return wp.post( {
		content: content ?? paragraph( wp.token( 'main' ) ),
		meta,
		template: template.slug,
	} );
}

test.describe( 'recursion', () => {
	test( 'self-referential meta renders once and halts with the debug notice', async ( {
		wp,
		playwright,
		baseURL,
	} ) => {
		const post = await singular( wp, {
			meta: {
				extra_content_area: [
					paragraph( wp.token( 'self' ) ),
					cabMarkup(),
				].join( '\n\n' ),
			},
		} );
		const { status, html } = await visit( playwright, baseURL, post.link );

		expect( status ).toBe( 200 );
		expect( html ).not.toMatch( /Fatal error|Allowed memory size/ );
		expect( count( html, wp.token( 'self' ) ) ).toBe( 1 );
		// wp-env runs with WP_DEBUG and WP_DEBUG_DISPLAY on.
		expect( count( html, HALT ) ).toBe( 1 );
	} );

	test( 'areas with different meta keys may nest; a key cycle halts', async ( {
		wp,
		playwright,
		baseURL,
	} ) => {
		const post = await singular( wp, {
			meta: {
				extra_content_area: [
					paragraph( wp.token( 'first' ) ),
					cabMarkup( { metaKey: 'cab_e2e_second' } ),
				].join( '\n\n' ),
				cab_e2e_second: [
					paragraph( wp.token( 'second' ) ),
					cabMarkup(),
				].join( '\n\n' ),
			},
		} );
		const { status, html } = await visit( playwright, baseURL, post.link );

		expect( status ).toBe( 200 );
		expect( count( html, wp.token( 'first' ) ) ).toBe( 1 );
		expect( count( html, wp.token( 'second' ) ) ).toBe( 1 );
		expect( count( html, HALT ) ).toBe( 1 );
	} );
} );

const LOOP = ( attrs, inner ) =>
	[
		`<!-- wp:query ${ JSON.stringify( { queryId: 3, ...attrs } ) } -->`,
		'<div class="wp-block-query"><!-- wp:post-template -->',
		inner,
		'<!-- /wp:post-template --></div>',
		'<!-- /wp:query -->',
	].join( '\n' );

/**
 * Defect 3: `the_post()` in the render. These pin the observable behaviour of
 * an area next to a Query Loop; the call stays unless one of them fails.
 */
test.describe( 'the main query around a Query Loop', () => {
	for ( const placement of [ 'before', 'after' ] ) {
		test( `archive: an area ${ placement } an inherited loop leaves the list intact`, async ( {
			wp,
			playwright,
			baseURL,
		} ) => {
			const category = await wp.category();
			const titles = [];
			for ( const day of [ 1, 2, 3 ] ) {
				const title = wp.token( `archive-${ day }` );
				titles.unshift( title ); // listed newest first
				await wp.post( {
					title,
					categories: [ category.id ],
					date: `2020-01-0${ day }T10:00:00`,
					meta: {
						extra_content_area: paragraph(
							wp.token( `area-${ day }` )
						),
					},
				} );
			}
			const loop = LOOP(
				{ query: { inherit: true } },
				'<!-- wp:post-title /-->'
			);
			await wp.template(
				'before' === placement
					? `${ cabMarkup() }\n${ loop }`
					: `${ loop }\n${ cabMarkup() }`,
				{ slug: `category-${ category.slug }` }
			);

			const { status, html } = await visit(
				playwright,
				baseURL,
				category.link
			);
			expect( status ).toBe( 200 );
			const positions = titles.map( ( t ) => html.indexOf( t ) );
			expect(
				positions.every( ( p ) => p > -1 ),
				`every post listed: ${ positions }`
			).toBe( true );
			expect( [ ...positions ].sort( ( x, y ) => x - y ) ).toEqual(
				positions
			);
			// Outside the loop the area shows the first post's meta.
			expect( count( html, wp.token( 'area-3' ) ) ).toBe( 1 );
			expect( html ).not.toContain( wp.token( 'area-2' ) );
			expect( html ).not.toContain( wp.token( 'area-1' ) );
		} );
	}

	test( 'singular: an area before a custom loop keeps the main post for later blocks', async ( {
		wp,
		playwright,
		baseURL,
	} ) => {
		const search = wp.token( 'other' );
		await wp.post( {
			title: `other ${ search }`,
			content: paragraph( wp.token( 'other-main' ) ),
			meta: { extra_content_area: paragraph( wp.token( 'other-area' ) ) },
		} );
		const template = await wp.template(
			[
				cabMarkup(),
				LOOP(
					{ query: { postType: 'post', search, inherit: false } },
					`<!-- wp:post-title /-->\n${ cabMarkup() }`
				),
				'<!-- wp:post-title {"className":"cab-main-title"} /-->',
				'<!-- wp:post-content /-->',
			].join( '\n' )
		);
		const host = await wp.post( {
			title: wp.token( 'host-title' ),
			content: paragraph( wp.token( 'host-main' ) ),
			meta: { extra_content_area: paragraph( wp.token( 'host-area' ) ) },
			template: template.slug,
		} );

		const { status, html } = await visit( playwright, baseURL, host.link );
		expect( status ).toBe( 200 );
		expect( count( html, wp.token( 'host-area' ) ) ).toBe( 1 );
		expect( count( html, wp.token( 'other-area' ) ) ).toBe( 1 );
		expect( html ).toMatch(
			new RegExp( `cab-main-title[^>]*>${ wp.token( 'host-title' ) }<` )
		);
		expect( count( html, wp.token( 'host-main' ) ) ).toBe( 1 );
		expect( html ).not.toContain( wp.token( 'other-main' ) );
	} );

	// What the call is documented to be for: code filtering the area sees
	// in_the_loop() === true. Singular block templates already run inside the
	// main loop (core, since 6.4), so only an archive tells the difference.
	test( 'archive: filters on an area outside the loop run with in_the_loop() true', async ( {
		wp,
		playwright,
		baseURL,
	} ) => {
		const category = await wp.category();
		const post = await wp.post( {
			categories: [ category.id ],
			meta: {
				extra_content_area: paragraph( wp.token( 'loop' ) ),
				_cab_e2e_filter: '1',
			},
		} );
		await wp.template(
			`${ cabMarkup() }\n${ LOOP(
				{ query: { inherit: true } },
				'<!-- wp:post-title /-->'
			) }`,
			{ slug: `category-${ category.slug }` }
		);
		const { html } = await visit( playwright, baseURL, category.link );
		expect( html ).toContain(
			`data-cab-filter="post:${ post.id };key:extra_content_area;raw:blocks;block:iansvo/content-area;loop:in"`
		);
	} );
} );
