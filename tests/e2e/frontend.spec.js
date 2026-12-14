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
	// An explicit empty state: the config's admin storageState would otherwise
	// be inherited, and the "visitor" would be logged in.
	const ctx = await playwright.request.newContext( {
		baseURL,
		storageState: { cookies: [], origins: [] },
	} );
	try {
		const res = await ctx.get( url );
		return { status: res.status(), html: await res.text() };
	} finally {
		await ctx.dispose();
	}
}

test( 'OPcache probe: HTTP rendering exposes content-area text', async ( {
	wp,
	playwright,
	baseURL,
} ) => {
	const marker = wp.token( 'opcache-render' );
	const post = await singular( wp, {
		meta: { extra_content_area: paragraph( marker ) },
	} );
	const { status, html } = await visit( playwright, baseURL, post.link );

	expect( status ).toBe( 200 );
	expect( html ).toContain( marker );
} );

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
		// The test site runs with WP_DEBUG and WP_DEBUG_DISPLAY on.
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

	test( 'a Query Loop never exposes locked post meta without a cookie', async ( {
		wp,
		playwright,
		baseURL,
	} ) => {
		const secret = wp.token( 'loop-secret' );
		const search = wp.token( 'locked-search' );
		const locked = await wp.post( {
			title: search,
			password: 'cab-e2e-loop',
			meta: { extra_content_area: paragraph( secret ) },
		} );
		const template = await wp.template(
			LOOP(
				{
					query: {
						postType: 'post',
						include: [ locked.id ],
						inherit: false,
					},
				},
				`<!-- wp:post-title /-->\n${ cabMarkup() }`
			)
		);
		const host = await wp.post( { template: template.slug } );
		const { html } = await visit( playwright, baseURL, host.link );
		expect( html ).toContain( `post-${ locked.id }` );
		expect( html ).not.toContain( secret );
		const context = await playwright.request.newContext( {
			baseURL,
			storageState: { cookies: [], origins: [] },
		} );
		try {
			await context.post( '/wp-login.php?action=postpass', {
				form: { post_password: 'cab-e2e-loop' },
			} );
			const unlocked = await ( await context.get( host.link ) ).text();
			expect( unlocked ).toContain( `post-${ locked.id }` );
			expect( unlocked ).toContain( secret );
		} finally {
			await context.dispose();
		}
	} );
} );

/**
 * A singular post whose template brackets each area with sentinel paragraphs,
 * so the test can read exactly what the area rendered (and nothing else).
 */
async function bracketed( wp, { meta, areas, ...extra } ) {
	const before = wp.token( 'before' );
	const after = wp.token( 'after' );
	const template = await wp.template(
		[
			'<!-- wp:post-content /-->',
			paragraph( before ),
			...( areas || [ cabMarkup() ] ),
			paragraph( after ),
		].join( '\n' )
	);
	const post = await wp.post( {
		content: paragraph( wp.token( 'main' ) ),
		meta,
		template: template.slug,
		...extra,
	} );
	const fragment = ( html ) => {
		const start = html.indexOf( `${ before }</p>` );
		const end = html.search( new RegExp( `<p[^>]*>${ after }` ) );
		expect( start, 'opening sentinel rendered' ).toBeGreaterThan( -1 );
		expect( end, 'closing sentinel rendered' ).toBeGreaterThan( start );
		return html.slice( start + before.length + 4, end );
	};
	return { post, fragment };
}

/**
 * Static block markup with its delimiters removed and whitespace collapsed.
 * WP 7.2 adds `wp-block-paragraph` to rendered paragraphs; that is core's
 * output, not the area's, so it is normalised away.
 */
function staticHtml( markup ) {
	return markup
		.replace( /<!--[\s\S]*?-->/g, '' )
		.replace( / class="wp-block-paragraph"/g, '' )
		.replace( />\s+</g, '><' )
		.trim();
}

test.describe( 'front end', () => {
	test( 'the area renders the saved meta, and only that, with no wrapper', async ( {
		wp,
		playwright,
		baseURL,
	} ) => {
		const markup = [
			`<!-- wp:heading -->\n<h2 class="wp-block-heading">${ wp.token(
				'heading'
			) }</h2>\n<!-- /wp:heading -->`,
			paragraph( wp.token( 'para' ) ),
			`<!-- wp:list -->\n<ul class="wp-block-list"><!-- wp:list-item -->\n<li>${ wp.token(
				'item'
			) }</li>\n<!-- /wp:list-item --></ul>\n<!-- /wp:list -->`,
		].join( '\n\n' );
		const { post, fragment } = await bracketed( wp, {
			meta: { extra_content_area: markup },
		} );
		const { status, html } = await visit( playwright, baseURL, post.link );
		expect( status ).toBe( 200 );
		expect( staticHtml( fragment( html ) ) ).toBe( staticHtml( markup ) );
		expect( count( html, wp.token( 'para' ) ) ).toBe( 1 );
	} );

	test( 'a custom meta key renders that key, not the default one', async ( {
		wp,
		playwright,
		baseURL,
	} ) => {
		const { post, fragment } = await bracketed( wp, {
			areas: [ cabMarkup( { metaKey: 'cab_e2e_second' } ) ],
			meta: {
				extra_content_area: paragraph( wp.token( 'default' ) ),
				cab_e2e_second: paragraph( wp.token( 'custom' ) ),
			},
		} );
		const { html } = await visit( playwright, baseURL, post.link );
		expect( staticHtml( fragment( html ) ) ).toBe(
			`<p>${ wp.token( 'custom' ) }</p>`
		);
		expect( html ).not.toContain( wp.token( 'default' ) );
	} );

	test( 'empty meta renders nothing at all', async ( {
		wp,
		playwright,
		baseURL,
	} ) => {
		const { post, fragment } = await bracketed( wp, { meta: {} } );
		const { html } = await visit( playwright, baseURL, post.link );
		expect( fragment( html ).trim() ).toBe( '' );
	} );

	test( 'content_area_block_content receives the documented arguments and its result is printed', async ( {
		wp,
		playwright,
		baseURL,
	} ) => {
		const { post, fragment } = await bracketed( wp, {
			meta: {
				extra_content_area: paragraph( wp.token( 'filtered' ) ),
				_cab_e2e_filter: '1',
			},
		} );
		const { html } = await visit( playwright, baseURL, post.link );
		expect( staticHtml( fragment( html ) ) ).toBe(
			`<div data-cab-filter="post:${
				post.id
			};key:extra_content_area;raw:blocks;block:iansvo/content-area;loop:in"><p>${ wp.token(
				'filtered'
			) }</p></div>`
		);
	} );

	test( 'a password-protected post hides meta until the visitor unlocks it', async ( {
		wp,
		playwright,
		baseURL,
	} ) => {
		const { post } = await bracketed( wp, {
			meta: { extra_content_area: paragraph( wp.token( 'secret' ) ) },
			password: 'cab-e2e',
		} );
		const { html } = await visit( playwright, baseURL, post.link );
		expect( html ).toContain( 'post-password-form' );
		expect( html ).not.toContain( wp.token( 'main' ) );
		expect( html ).not.toContain( wp.token( 'secret' ) );

		const context = await playwright.request.newContext( {
			baseURL,
			storageState: { cookies: [], origins: [] },
		} );
		try {
			const unlocked = await context.post(
				'/wp-login.php?action=postpass',
				{
					form: { post_password: 'cab-e2e' },
				}
			);
			expect( unlocked.status() ).toBeLessThan( 400 );
			const response = await context.get( post.link );
			const unlockedHtml = await response.text();
			expect( unlockedHtml ).toContain( wp.token( 'secret' ) );
			expect( unlockedHtml ).toContain( wp.token( 'main' ) );
		} finally {
			await context.dispose();
		}
	} );
} );
