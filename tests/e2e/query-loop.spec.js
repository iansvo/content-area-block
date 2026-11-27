/**
 * Inside a Query Loop the area is read-only and must preview each queried
 * post's area meta, not its post_content (defect 2 in the 7.1 review).
 *
 * The non-editor fallback is a neutral label (never private meta). Stock
 * contributor/author users cannot see other authors' posts in a Query Loop
 * editor preview: core fetches REST context=edit, which only returns posts
 * they may edit. See CONTRIBUTING.md and evidence/defect2-non-editor.
 */
const { test, expect } = require( './support/fixtures' );
const {
	cabMarkup,
	paragraph,
	openWithTemplate,
} = require( './support/editor' );

function queryLoop( search, inner ) {
	const attrs = {
		queryId: 7,
		query: {
			perPage: 5,
			pages: 0,
			offset: 0,
			postType: 'post',
			order: 'asc',
			orderBy: 'title',
			search,
			inherit: false,
		},
	};
	return [
		`<!-- wp:query ${ JSON.stringify( attrs ) } -->`,
		'<div class="wp-block-query"><!-- wp:post-template -->',
		...inner,
		'<!-- /wp:post-template --></div>',
		'<!-- /wp:query -->',
	].join( '\n' );
}

test( 'Query Loop: each area previews its own post meta, read-only', async ( {
	admin,
	page,
	editor,
	wp,
} ) => {
	const search = wp.token( 'q' );
	const queried = [];
	for ( const label of [ 'a', 'b' ] ) {
		const post = await wp.post( {
			title: `${ label } ${ search }`,
			content: paragraph( wp.token( `main-${ label }` ) ),
			meta: {
				extra_content_area: paragraph( wp.token( `meta-${ label }` ) ),
			},
		} );
		queried.push( { post, label } );
	}
	const template = await wp.template(
		[
			'<!-- wp:post-title /-->',
			queryLoop( search, [ '<!-- wp:post-title /-->', cabMarkup() ] ),
		].join( '\n' )
	);
	const host = await wp.post( {
		title: `Host ${ wp.uid }`,
		content: paragraph( wp.token( 'host-main' ) ),
		template: template.slug,
	} );

	const [ area ] = await openWithTemplate( admin, page, host.id );
	// Read-only: the area does not put editable inner blocks in the store.
	expect( area.inner ).toEqual( [] );

	// The Post Template renders one visible item per post (the active one
	// live, the rest as previews); hidden memoised previews are ignored.
	for ( const { post, label } of queried ) {
		const item = editor.canvas
			.locator( `.wp-block-post-template > li.post-${ post.id }` )
			.filter( { visible: true } );
		await expect( item ).toHaveCount( 1 );
		const preview = item.locator( '.wp-block-iansvo-content-area' );
		await expect( preview ).toContainText( wp.token( `meta-${ label }` ) );
		await expect( preview ).not.toContainText(
			wp.token( `main-${ label }` )
		);
	}
} );
