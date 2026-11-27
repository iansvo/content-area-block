const { test, expect } = require( './support/fixtures' );
const { paragraph } = require( './support/editor' );

test( 'core/post-content control: undo restores store and visible paragraph together', async ( {
	admin,
	page,
	editor,
	wp,
} ) => {
	const initial = wp.token( 'core-control' );
	const post = await wp.post( { content: paragraph( initial ) } );
	await admin.editPost( post.id );
	await page.waitForFunction( () =>
		window.wp?.data?.select( 'core/editor' )?.__unstableIsEditorReady?.()
	);
	const value = () =>
		page.evaluate( () =>
			window.wp.data.select( 'core/editor' ).getEditedPostContent()
		);
	await editor.canvas.getByText( initial ).click();
	await page.keyboard.press( 'End' );
	await page.keyboard.type( ' one' );
	await expect.poll( value ).toContain( `${ initial } one` );
	await page.keyboard.press( 'ControlOrMeta+z' );
	await expect.poll( value ).toBe( paragraph( initial ) );
	await expect
		.poll( () =>
			page.evaluate(
				() =>
					window.wp.data
						.select( 'core/block-editor' )
						.getBlocks()[ 0 ]?.attributes?.content
			)
		)
		.toBe( initial );
	await expect(
		editor.canvas.getByText( initial, { exact: true } )
	).toBeVisible();
} );
