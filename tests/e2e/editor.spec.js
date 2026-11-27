/**
 * Post editor (template preview): the Content Area edits its meta field.
 */
const { test, expect } = require( './support/fixtures' );
const {
	cabMarkup,
	paragraph,
	openWithTemplate,
} = require( './support/editor' );

/** A post whose template holds post content plus one Content Area. */
async function postWithArea( wp, { meta, type = 'post', areas } = {} ) {
	const template = await wp.template(
		[
			'<!-- wp:post-title /-->',
			'<!-- wp:post-content /-->',
			...( areas || [ cabMarkup() ] ),
		].join( '\n' )
	);
	const post = await wp.post( {
		type,
		content: paragraph( wp.token( 'main' ) ),
		meta: meta ?? {
			extra_content_area: [
				paragraph( wp.token( 'inner' ) ),
				'<!-- wp:heading -->\n<h2 class="wp-block-heading">' +
					wp.token( 'heading' ) +
					'</h2>\n<!-- /wp:heading -->',
			].join( '\n\n' ),
		},
		template: template.slug,
	} );
	return { post, template };
}

test.describe( 'post editor, template preview', () => {
	test( 'inner blocks render from meta', async ( {
		admin,
		page,
		editor,
		wp,
	} ) => {
		const { post } = await postWithArea( wp );
		const [ area ] = await openWithTemplate( admin, page, post.id );

		expect( area.inner.map( ( b ) => [ b.name, b.content ] ) ).toEqual( [
			[ 'core/paragraph', wp.token( 'inner' ) ],
			[ 'core/heading', wp.token( 'heading' ) ],
		] );
		await expect(
			editor.canvas.getByText( wp.token( 'inner' ) )
		).toBeVisible();
	} );
} );
