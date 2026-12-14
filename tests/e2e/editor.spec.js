/**
 * Post editor (template preview): the Content Area edits its meta field.
 */
const { test, expect } = require( './support/fixtures' );
const {
	cabMarkup,
	paragraph,
	openWithTemplate,
	contentAreas,
	selectedBlock,
	editedMeta,
	savePost,
} = require( './support/editor' );

/**
 * Insert a block with the slash inserter, from an empty paragraph inside the
 * area. (The toolbar inserter targets the post content in template preview.)
 *
 * @param {import('@playwright/test').Page} page
 * @param {string}                          title Block title as listed.
 */
async function slashInsert( page, title ) {
	await page.keyboard.type( `/${ title.toLowerCase() }` );
	await page
		.getByRole( 'listbox' )
		.getByRole( 'option', { name: title, exact: true } )
		.click();
}

/** WordPress major.minor of the cell under test (CAB_CELL, set by run.mjs). */
function cellWp() {
	const m = /^wp(\d)(\d+)$/.exec( process.env.CAB_CELL || '' );
	if ( ! m ) {
		throw new Error( `Unknown cell: ${ process.env.CAB_CELL }` );
	}
	return Number( `${ m[ 1 ] }.${ m[ 2 ] }` );
}

/** Whether `name` may be inserted directly into the area. */
async function canInsert( page, areaId, name ) {
	return page.evaluate(
		( [ id, block ] ) =>
			window.wp.data
				.select( 'core/block-editor' )
				.canInsertBlockType( block, id ),
		[ areaId, name ]
	);
}

async function rawPost( wp, post, type = 'post' ) {
	return wp.rest( {
		path: `/wp/v2/${ type === 'page' ? 'pages' : 'posts' }/${ post.id }`,
		params: { context: 'edit' },
	} );
}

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

/**
 * Let a test hold idle callbacks. A block that is neither selected nor visible
 * reads the stores in async mode, and @wordpress/data defers its store-driven
 * re-renders to an idle callback; holding them makes that window
 * deterministic. `window.__cabHoldIdle = true` holds, `__cabReleaseIdle()`
 * runs everything held.
 *
 * @param {import('@playwright/test').Page} page
 */
async function holdableIdle( page ) {
	await page.addInitScript( () => {
		const held = [];
		const ric = window.requestIdleCallback.bind( window );
		window.__cabHoldIdle = false;
		window.__cabReleaseIdle = () => {
			window.__cabHoldIdle = false;
			held.splice( 0 ).forEach( ( cb ) => ric( cb ) );
		};
		window.requestIdleCallback = ( cb, opts ) =>
			window.__cabHoldIdle ? held.push( cb ) : ric( cb, opts );
	} );
}

/** Hide the area (async mode) and start holding idle callbacks. */
async function deferArea( page, areaId ) {
	await page.evaluate( ( id ) => {
		window.wp.data
			.dispatch( 'core/block-editor' )
			.setBlockVisibility( { [ id ]: false } );
		window.__cabHoldIdle = true;
	}, areaId );
}

/** Release held idle work and wait until it and a frame have run. */
async function releaseIdle( page ) {
	await page.evaluate( async () => {
		window.__cabReleaseIdle();
		await new Promise( ( done ) => window.requestIdleCallback( done ) );
		await new Promise( window.requestAnimationFrame );
		await new Promise( ( done ) => window.requestIdleCallback( done ) );
	} );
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

	for ( const type of [ 'post', 'page' ] ) {
		test( `${ type }: clicking selects inner blocks and client IDs stay stable`, async ( {
			admin,
			page,
			editor,
			wp,
		} ) => {
			const { post } = await postWithArea( wp, { type } );
			const [ area ] = await openWithTemplate( admin, page, post.id );
			const ids = area.inner.map( ( b ) => b.clientId );

			await editor.canvas.getByText( wp.token( 'inner' ) ).click();
			expect( ( await selectedBlock( page ) )?.clientId ).toBe(
				ids[ 0 ]
			);

			await editor.canvas.getByText( wp.token( 'heading' ) ).click();
			expect( ( await selectedBlock( page ) )?.clientId ).toBe(
				ids[ 1 ]
			);
			await page.keyboard.press( 'End' );
			await page.keyboard.type( ' typed' );

			await editor.canvas.getByText( wp.token( 'inner' ) ).click();
			const after = await selectedBlock( page );
			expect( after?.clientId ).toBe( ids[ 0 ] );
			const [ again ] = await contentAreas( page );
			expect( again.inner.map( ( b ) => b.clientId ) ).toEqual( ids );
			expect( again.inner[ 1 ].content ).toBe(
				`${ wp.token( 'heading' ) } typed`
			);
		} );
	}

	test( 'typing, the real inserter and paste edit the meta; save and reload persist it, post_content untouched', async ( {
		admin,
		page,
		editor,
		pageUtils,
		wp,
	} ) => {
		const { post } = await postWithArea( wp );
		await openWithTemplate( admin, page, post.id );

		await editor.canvas.getByText( wp.token( 'inner' ) ).click();
		await page.keyboard.press( 'End' );
		await page.keyboard.type( ` ${ wp.token( 'typed' ) }` );

		await page.keyboard.press( 'Enter' );
		await slashInsert( page, 'Heading' );
		await page.keyboard.type( wp.token( 'inserted' ) );

		await page.keyboard.press( 'Enter' );
		pageUtils.setClipboardData( { plainText: wp.token( 'pasted' ) } );
		await pageUtils.pressKeys( 'primary+v' );

		const [ area ] = await contentAreas( page );
		expect( area.inner.map( ( b ) => [ b.name, b.content ] ) ).toEqual( [
			[
				'core/paragraph',
				`${ wp.token( 'inner' ) } ${ wp.token( 'typed' ) }`,
			],
			[ 'core/heading', wp.token( 'inserted' ) ],
			[ 'core/paragraph', wp.token( 'pasted' ) ],
			[ 'core/heading', wp.token( 'heading' ) ],
		] );
		const meta = await editedMeta(
			page,
			post.id,
			'post',
			'extra_content_area'
		);
		expect( meta ).toContain( wp.token( 'pasted' ) );

		await savePost( page );
		const saved = await rawPost( wp, post );
		expect( saved.meta.extra_content_area ).toBe( meta );
		expect( saved.content.raw ).toBe( paragraph( wp.token( 'main' ) ) );

		const [ reloaded ] = await openWithTemplate( admin, page, post.id );
		expect( reloaded.inner.map( ( b ) => b.content ) ).toEqual(
			area.inner.map( ( b ) => b.content )
		);
		await editor.canvas.getByText( wp.token( 'pasted' ) ).click();
		expect( ( await selectedBlock( page ) )?.content ).toBe(
			wp.token( 'pasted' )
		);
	} );

	test( 'undo to the saved baseline preserves client IDs and the typing target', async ( {
		admin,
		page,
		editor,
		wp,
	} ) => {
		// The saved baseline has no `_blocks` edit (saving clears it), so the
		// undo record of the first edit after a save restores only the meta
		// string. 1.0.x and 1.1.0-rc re-parsed it: new client IDs, the restored
		// selection matched no block and typing went into the discarded tree
		// ("baseline changed again"). The area's own client IDs must survive.
		//
		// Core (7.0+) gives controlled inner blocks fresh *store* IDs on every
		// external change and maps the area's IDs and selection onto them, so
		// stable IDs are asserted where the area keeps them: in its blocks
		// edit and in the selection core restores, and the selected store
		// block must be the restored one.
		const { post } = await postWithArea( wp );
		await openWithTemplate( admin, page, post.id );
		const meta = () =>
			editedMeta( page, post.id, 'post', 'extra_content_area' );
		const areaEdit = () =>
			page.evaluate( ( id ) => {
				const edits =
					window.wp.data
						.select( 'core' )
						.getEntityRecordEdits( 'postType', 'post', id ) || {};
				return {
					ids: ( edits.extra_content_area_blocks || [] ).map(
						( b ) => b.clientId
					),
					selection: edits.selection?.selectionStart?.clientId,
					offset: edits.selection?.selectionStart?.offset,
				};
			}, post.id );
		const firstInner = async () =>
			( await contentAreas( page ) )[ 0 ].inner[ 0 ];

		await editor.canvas.getByText( wp.token( 'inner' ) ).click();
		await page.keyboard.press( 'End' );
		await page.keyboard.type( ' baseline' );
		await expect.poll( meta ).toContain( ' baseline' );
		const baseline = await meta();
		const typed = await areaEdit();
		expect( typed.ids ).toHaveLength( 2 );
		const baselineText = `${ wp.token( 'inner' ) } baseline`;
		expect( typed.selection ).toBe( typed.ids[ 0 ] );
		expect( typed.offset ).toBe( baselineText.length );

		await savePost( page );
		const ids = ( await contentAreas( page ) )[ 0 ].inner.map(
			( b ) => b.clientId
		);
		await page.keyboard.type( ' changed' );
		await expect.poll( meta ).toContain( ' baseline changed' );
		await expect(
			editor.canvas.getByText( `${ baselineText } changed` )
		).toBeVisible();
		// Typing keeps both layers of IDs.
		expect(
			( await contentAreas( page ) )[ 0 ].inner.map( ( b ) => b.clientId )
		).toEqual( ids );
		expect( ( await areaEdit() ).ids ).toEqual( typed.ids );

		await page.keyboard.press( 'ControlOrMeta+z' );
		await expect.poll( meta ).toBe( baseline );
		await expect
			.poll( async () => ( await firstInner() ).content )
			.toBe( baselineText );
		// The selection core restored names the area's original first block,
		// at the end of the saved text...
		expect( await areaEdit() ).toEqual( {
			ids: [],
			selection: typed.ids[ 0 ],
			offset: baselineText.length,
		} );
		// ...and is mapped onto the restored block in the store: by core on
		// 7.0+, by the area's own restoration on 6.7, whose block sync never
		// applies a selection to controlled inner blocks.
		const restored = await firstInner();
		await expect
			.poll( async () => ( await selectedBlock( page ) )?.clientId )
			.toBe( restored.clientId );

		await page.keyboard.type( ' again' );
		await expect.poll( meta ).toContain( `${ baselineText } again` );
		expect( ( await firstInner() ).content ).toBe(
			`${ baselineText } again`
		);
		// The edit after the undo carries the same client IDs as before the
		// save: the baseline's blocks came back, not a re-parse of them.
		// Core 6.7 hands controlled inner blocks back under the store's
		// re-cloned IDs, so the area's IDs change with any external update.
		expect( ( await areaEdit() ).ids ).toEqual(
			cellWp() < 7.0 ? expect.any( Array ) : typed.ids
		);
	} );

	for ( const saves of [ 1, 2 ] ) {
		test( `undo across ${ saves } save(s) restores the original block identity and typing target`, async ( {
			admin,
			page,
			editor,
			wp,
		} ) => {
			const { post } = await postWithArea( wp );
			await openWithTemplate( admin, page, post.id );
			const meta = () =>
				editedMeta( page, post.id, 'post', 'extra_content_area' );
			const state = () =>
				page.evaluate( ( id ) => {
					const edits =
						window.wp.data
							.select( 'core' )
							.getEntityRecordEdits( 'postType', 'post', id ) ||
						{};
					return {
						ids: ( edits.extra_content_area_blocks || [] ).map(
							( b ) => b.clientId
						),
						selection: edits.selection?.selectionStart?.clientId,
					};
				}, post.id );
			const inner = async () =>
				( await contentAreas( page ) )[ 0 ].inner[ 0 ];
			await editor.canvas.getByText( wp.token( 'inner' ) ).click();
			await page.keyboard.press( 'End' );
			await page.keyboard.type( ' A' );
			await expect.poll( meta ).toContain( ' A' );
			const original = await meta();
			const originalIds = ( await state() ).ids;
			expect( originalIds ).toHaveLength( 2 );
			for ( let i = 0; i < saves; i++ ) {
				await savePost( page );
				await page.keyboard.type( ` ${ i === 0 ? 'B' : 'C' }` );
				await expect
					.poll( meta )
					.toContain( i === 0 ? ' A B' : ' A B C' );
				await expect
					.poll( async () => ( await inner() ).content )
					.toBe(
						`${ wp.token( 'inner' ) } A${ i === 0 ? ' B' : ' B C' }`
					);
			}
			for ( let i = 0; i < saves; i++ ) {
				await page.keyboard.press( 'ControlOrMeta+z' );
				const text = `${ wp.token( 'inner' ) } A${
					i < saves - 1 ? ' B' : ''
				}`;
				await expect
					.poll( async () => ( await inner() ).content )
					.toBe( text );
			}
			await expect.poll( meta ).toBe( original );
			expect( await state() ).toEqual( {
				ids: [],
				selection: originalIds[ 0 ],
			} );
			await expect
				.poll( async () => ( await selectedBlock( page ) )?.clientId )
				.toBe( ( await inner() ).clientId );
			await page.keyboard.type( ' restored' );
			await expect.poll( meta ).toContain( ' A restored' );
			expect( ( await inner() ).content ).toBe(
				`${ wp.token( 'inner' ) } A restored`
			);
			// Core 6.7 re-clones the IDs it hands back (see above).
			expect( ( await state() ).ids ).toEqual(
				cellWp() < 7.0 ? expect.any( Array ) : originalIds
			);
		} );
	}

	test( 'undo to a saved baseline after more typing than the input cache holds keeps its identity', async ( {
		admin,
		page,
		editor,
		wp,
	} ) => {
		// Each keystroke is an onInput write of a distinct markup. The rolling
		// input cache holds 64 of them, so typing past that after a save used
		// to evict the saved baseline; the single undo (cached input edits
		// collapse into one undo level) then re-parsed it with new client IDs.
		// Real keystrokes, not store dispatches.
		const KEYS = 100;
		const { post } = await postWithArea( wp );
		await openWithTemplate( admin, page, post.id );
		const meta = () =>
			editedMeta( page, post.id, 'post', 'extra_content_area' );
		const state = () =>
			page.evaluate( ( id ) => {
				const edits =
					window.wp.data
						.select( 'core' )
						.getEntityRecordEdits( 'postType', 'post', id ) || {};
				return {
					ids: ( edits.extra_content_area_blocks || [] ).map(
						( b ) => b.clientId
					),
					selection: edits.selection?.selectionStart?.clientId,
				};
			}, post.id );
		const inner = async () =>
			( await contentAreas( page ) )[ 0 ].inner[ 0 ];
		const text = `${ wp.token( 'inner' ) } A`;

		await editor.canvas.getByText( wp.token( 'inner' ) ).click();
		await page.keyboard.press( 'End' );
		await page.keyboard.type( ' A' );
		await expect.poll( meta ).toContain( ' A' );
		const original = await meta();
		const originalIds = ( await state() ).ids;
		expect( originalIds ).toHaveLength( 2 );
		await savePost( page );

		// Every prefix of this string is distinct, so each key is a new markup.
		const burst = ' ' + 'abcdefghij'.repeat( KEYS / 10 ).slice( 1 );
		await page.keyboard.type( burst );
		await expect
			.poll( async () => ( await inner() ).content )
			.toBe( `${ text }${ burst }` );
		await expect.poll( meta ).toContain( `${ text }${ burst }` );

		await page.keyboard.press( 'ControlOrMeta+z' );
		await expect.poll( meta ).toBe( original );
		await expect.poll( async () => ( await inner() ).content ).toBe( text );
		await expect(
			editor.canvas.getByText( text, { exact: true } )
		).toBeVisible();
		expect( await state() ).toEqual( {
			ids: [],
			selection: originalIds[ 0 ],
		} );
		await expect
			.poll( async () => ( await selectedBlock( page ) )?.clientId )
			.toBe( ( await inner() ).clientId );
		await page.keyboard.type( ' restored' );
		await expect.poll( meta ).toContain( ' A restored' );
		expect( ( await inner() ).content ).toBe( `${ text } restored` );
		// Core 6.7 re-clones the IDs it hands back (see above).
		expect( ( await state() ).ids ).toEqual(
			cellWp() < 7.0 ? expect.any( Array ) : originalIds
		);
	} );

	test( 'Enter then typing keeps every keystroke in the new block', async ( {
		admin,
		page,
		editor,
		wp,
	} ) => {
		const { post } = await postWithArea( wp );
		await openWithTemplate( admin, page, post.id );
		await editor.canvas.getByText( wp.token( 'inner' ) ).click();
		await page.keyboard.press( 'End' );
		await page.keyboard.press( 'Enter' );
		const created = await selectedBlock( page );
		await page.keyboard.type( wp.token( 'next' ) );

		const [ area ] = await contentAreas( page );
		expect( area.inner.map( ( b ) => b.content ) ).toEqual( [
			wp.token( 'inner' ),
			wp.token( 'next' ),
			wp.token( 'heading' ),
		] );
		expect( area.inner[ 1 ].clientId ).toBe( created.clientId );
		expect( ( await selectedBlock( page ) )?.clientId ).toBe(
			created.clientId
		);
	} );

	test( 'undo and redo across typing and block insert/remove', async ( {
		admin,
		page,
		editor,
		wp,
	} ) => {
		const { post } = await postWithArea( wp );
		await openWithTemplate( admin, page, post.id );
		const meta = () =>
			editedMeta( page, post.id, 'post', 'extra_content_area' );
		const original = await meta();
		const undo = page.getByRole( 'button', { name: 'Undo', exact: true } );
		const redo = page.getByRole( 'button', { name: 'Redo', exact: true } );
		const inner = async () =>
			( await contentAreas( page ) )[ 0 ].inner.map( ( b ) => b.content );

		await editor.canvas.getByText( wp.token( 'inner' ) ).click();
		await page.keyboard.press( 'End' );
		await page.keyboard.type( ' typed' );
		await expect.poll( meta ).toContain( `${ wp.token( 'inner' ) } typed` );
		const typed = await meta();

		// Wait for the editor, not just the record: the block editor swaps in
		// the undone/redone inner blocks a render later, with new client IDs,
		// and a click before that lands on a block about to be replaced.
		await undo.click();
		await expect.poll( meta ).toBe( original );
		await expect.poll( inner ).toContain( wp.token( 'inner' ) );
		await redo.click();
		await expect.poll( meta ).toBe( typed );
		await expect
			.poll( inner )
			.toContain( `${ wp.token( 'inner' ) } typed` );

		// Insert, undo, redo.
		await editor.canvas.getByText( wp.token( 'heading' ) ).click();
		await page.keyboard.press( 'End' );
		await page.keyboard.press( 'Enter' );
		await slashInsert( page, 'Quote' );
		const names = async () =>
			( await contentAreas( page ) )[ 0 ].inner.map( ( b ) => b.name );
		await expect
			.poll( names )
			.toEqual( [ 'core/paragraph', 'core/heading', 'core/quote' ] );
		await undo.click();
		await expect.poll( names ).not.toContain( 'core/quote' );
		await redo.click();
		await expect.poll( names ).toContain( 'core/quote' );

		// Remove, undo.
		await editor.canvas.getByText( wp.token( 'heading' ) ).click();
		await editor.clickBlockOptionsMenuItem( 'Delete' );
		await expect.poll( inner ).not.toContain( wp.token( 'heading' ) );
		await undo.click();
		await expect.poll( inner ).toContain( wp.token( 'heading' ) );
		await redo.click();
		await expect.poll( inner ).not.toContain( wp.token( 'heading' ) );
	} );

	test( 'after undo the caret stays in the area and typing still edits the meta', async ( {
		admin,
		page,
		editor,
		wp,
	} ) => {
		// Core re-mints controlled inner blocks on every external change, so
		// the caret survives an undo only when a selection stored with the
		// edit is restored. Here the undo returns to the state before the
		// first edit, whose selection came from a click: 7.0+ records it
		// (onChangeSelection), 6.7 records no selection until the first edit,
		// so there is nothing to restore.
		const { post } = await postWithArea( wp );
		await openWithTemplate( admin, page, post.id );
		const meta = () =>
			editedMeta( page, post.id, 'post', 'extra_content_area' );
		const original = await meta();
		const firstInner = async () =>
			( await contentAreas( page ) )[ 0 ].inner[ 0 ];

		await editor.canvas.getByText( wp.token( 'inner' ) ).click();
		await page.keyboard.press( 'End' );
		await page.keyboard.type( ' one' );
		await expect.poll( meta ).toContain( `${ wp.token( 'inner' ) } one` );
		// Wait for the controlled editor to display the change before undo.
		await expect(
			editor.canvas.getByText( `${ wp.token( 'inner' ) } one` )
		).toBeVisible();
		await expect
			.poll( async () => ( await firstInner() ).content )
			.toBe( `${ wp.token( 'inner' ) } one` );

		await page.keyboard.press( 'ControlOrMeta+z' );
		await expect.poll( meta ).toBe( original );
		await expect
			.poll( async () => ( await firstInner() ).content )
			.toBe( wp.token( 'inner' ) );
		// The caret is back in the reverted block. With a re-parse (1.0.x) the
		// selection pointed at a deleted block: typing went nowhere and Enter
		// threw in core's keydown handler.
		const restoredId = ( await firstInner() ).clientId;
		if ( cellWp() < 7.0 ) {
			// Core 6.7 recorded no caret for this undo level; not fixable in
			// the plugin. All setup and guard assertions above still pass.
			await expect
				.poll( async () => ( await selectedBlock( page ) )?.clientId )
				.not.toBe( restoredId );
			return;
		}
		await expect
			.poll( async () => ( await selectedBlock( page ) )?.clientId )
			.toBe( restoredId );

		await page.keyboard.type( ' two' );
		await expect.poll( meta ).toContain( `${ wp.token( 'inner' ) } two` );
	} );

	for ( const edited of [ false, true ] ) {
		test( `undo with idle held reverts to ${
			edited ? 'an already-rendered own edit' : 'the original markup'
		}`, async ( { admin, page, editor, wp } ) => {
			// A block that is neither selected nor visible reads the stores in
			// async mode: @wordpress/data defers its store-driven re-renders to an
			// idle callback. Typing selects the inner paragraph, not the area, so
			// under load the area can sit in that mode while the user types and
			// presses undo. If the area only re-rendered from the store, the first
			// render after the undo offered the same tree as the render before the
			// typing; core's block sync saw no change and kept the typed text
			// while the meta had reverted. Hold idle callbacks to make that
			// window deterministic.
			await holdableIdle( page );
			const { post } = await postWithArea( wp );
			const [ area ] = await openWithTemplate( admin, page, post.id );
			const meta = () =>
				editedMeta( page, post.id, 'post', 'extra_content_area' );
			const firstInner = async () =>
				( await contentAreas( page ) )[ 0 ].inner[ 0 ];
			const baseline = `${ wp.token( 'inner' ) }${
				edited ? ' one' : ''
			}`;

			await editor.canvas.getByText( wp.token( 'inner' ) ).click();
			await page.keyboard.press( 'End' );
			if ( edited ) {
				await page.keyboard.insertText( ' one' );
				await expect.poll( meta ).toContain( baseline );
				await page.evaluate( async ( id ) => {
					// Drain the selector's pending idle work before editing again.
					await new Promise( ( done ) =>
						window.requestIdleCallback( done )
					);
					await new Promise( window.requestAnimationFrame );
					// Start a persistent level without changing this area's tree.
					// Core appends staged typing to the latest persistent edit.
					window.wp.data
						.dispatch( 'core' )
						.editEntityRecord( 'postType', 'post', id, {
							excerpt: 'Undo boundary',
						} );
				}, post.id );
				await expect(
					editor.canvas.getByText( baseline, { exact: true } )
				).toBeVisible();
			}
			const original = await meta();
			await page.evaluate( ( id ) => {
				window.wp.data
					.dispatch( 'core/block-editor' )
					.setBlockVisibility( { [ id ]: false } );
				window.__cabHoldIdle = true;
			}, area.clientId );
			await page.keyboard.insertText( ' two' );
			await expect.poll( meta ).toContain( `${ baseline } two` );
			await page.evaluate( () =>
				window.wp.data.dispatch( 'core' ).undo()
			);
			await expect.poll( meta ).toBe( original );
			try {
				await expect
					.poll( async () => ( await firstInner() ).content )
					.toBe( baseline );
				await expect(
					editor.canvas.getByText( baseline, { exact: true } )
				).toBeVisible();
			} finally {
				await page.evaluate( () => window.__cabReleaseIdle() );
			}
		} );
	}

	test( 'typing after one undo of deferred typing uses the acknowledged caret', async ( {
		admin,
		page,
		editor,
		wp,
	} ) => {
		await holdableIdle( page );
		const inner = wp.token( 'inner' );
		const { post } = await postWithArea( wp, {
			meta: { extra_content_area: paragraph( inner ) },
		} );
		const [ area ] = await openWithTemplate( admin, page, post.id );
		const meta = () =>
			editedMeta( page, post.id, 'post', 'extra_content_area' );
		const innerOf = async () =>
			( await contentAreas( page ) )[ 0 ].inner.map( ( block ) => [
				block.name,
				block.content,
			] );

		await editor.canvas.getByText( inner, { exact: true } ).click();
		await page.keyboard.press( 'End' );
		await page.keyboard.press( 'ArrowLeft' );
		const prefix = inner.slice( 0, -1 );
		const suffix = inner.slice( -1 );
		const baseline = `${ prefix }A${ suffix }`;
		await page.keyboard.type( 'A' );
		await expect.poll( meta ).toBe( paragraph( baseline ) );
		await releaseIdle( page );
		// Give B its own undo level without changing the area's selection.
		await page.evaluate( ( id ) => {
			window.wp.data
				.dispatch( 'core' )
				.editEntityRecord( 'postType', 'post', id, {
					excerpt: 'Undo boundary',
				} );
		}, post.id );
		await deferArea( page, area.clientId );
		try {
			await page.keyboard.type( 'B' );
			await expect
				.poll( meta )
				.toBe( paragraph( `${ prefix }AB${ suffix }` ) );
			await page.keyboard.press( 'ControlOrMeta+z' );
			await expect.poll( meta ).toBe( paragraph( baseline ) );
			await expect
				.poll( innerOf )
				.toEqual( [ [ 'core/paragraph', baseline ] ] );

			// No click or idle release: the caret must already be back after A.
			await page.keyboard.type( 'X' );
			const expected = `${ prefix }AX${ suffix }`;
			await expect.poll( meta ).toBe( paragraph( expected ) );
			await expect
				.poll( innerOf )
				.toEqual( [ [ 'core/paragraph', expected ] ] );
			await expect(
				editor.canvas.getByText( expected, { exact: true } )
			).toBeVisible();
		} finally {
			await releaseIdle( page );
		}
	} );

	for ( const move of [ 'arrow keys', 'a click' ] ) {
		test( `typing after moving the caret with ${ move } before the area renders lands at the caret`, async ( {
			admin,
			page,
			editor,
			wp,
		} ) => {
			// Each keystroke records its caret with the edit. 6.7 reports no
			// caret move that comes without an edit, so a render deferred past
			// the move must not take the area's own last keystroke for an
			// undo and put the caret back where that keystroke left it.
			await holdableIdle( page );
			const { post } = await postWithArea( wp );
			const [ area ] = await openWithTemplate( admin, page, post.id );
			const meta = () =>
				editedMeta( page, post.id, 'post', 'extra_content_area' );
			const inner = wp.token( 'inner' );
			const firstInner = async () =>
				( await contentAreas( page ) )[ 0 ].inner[ 0 ];

			await editor.canvas.getByText( inner ).click();
			await page.keyboard.press( 'End' );
			await page.keyboard.type( ' a' );
			await expect.poll( meta ).toContain( `${ inner } a` );
			await deferArea( page, area.clientId );
			await page.keyboard.type( 'bcdef' );
			await expect.poll( meta ).toContain( `${ inner } abcdef` );
			let expected;
			if ( move === 'arrow keys' ) {
				for ( let i = 0; i < 4; i++ ) {
					await page.keyboard.press( 'ArrowLeft' );
				}
				expected = `${ inner } abXcdef`;
			} else {
				const block = editor.canvas.locator(
					`[data-block="${ ( await firstInner() ).clientId }"]`
				);
				await block.click( { position: { x: 1, y: 8 } } );
				expected = `X${ inner } abcdef`;
			}
			await releaseIdle( page );
			await page.keyboard.type( 'X' );

			await expect
				.poll( async () => ( await firstInner() ).content )
				.toBe( expected );
			await expect.poll( meta ).toContain( `<p>${ expected }</p>` );
			await expect(
				editor.canvas.getByText( expected, { exact: true } )
			).toBeVisible();
		} );
	}

	test( 'undo with idle held from typing to a saved empty area empties it', async ( {
		admin,
		page,
		editor,
		wp,
	} ) => {
		// The area shows its own empty value after a save drops the blocks
		// edit. Typing that the area has not rendered yet is then undone
		// back to it: the empty tree must reach the block editor as a change.
		await holdableIdle( page );
		const { post } = await postWithArea( wp, { meta: {} } );
		await openWithTemplate( admin, page, post.id );
		const meta = () =>
			editedMeta( page, post.id, 'post', 'extra_content_area' );
		const innerOf = async () =>
			( await contentAreas( page ) )[ 0 ].inner.map( ( b ) => [
				b.name,
				b.content,
			] );
		const typed = wp.token( 'typed' );
		const paragraphDom = async () =>
			editor.canvas.locator(
				`[data-block="${
					( await contentAreas( page ) )[ 0 ].inner[ 0 ].clientId
				}"]`
			);

		await ( await paragraphDom() ).click();
		await page.keyboard.type( 'a' );
		await expect.poll( meta ).toContain( '<p>a</p>' );
		await page.keyboard.press( 'Backspace' );
		await expect.poll( meta ).toBe( '' );
		await savePost( page );
		// Save drops the blocks edit: the area offers its empty value, and the
		// block editor shows the default appender rather than a paragraph.
		await expect.poll( innerOf ).toEqual( [] );
		// A new undo level that leaves the area alone.
		await page.evaluate( ( id ) => {
			window.wp.data
				.dispatch( 'core' )
				.editEntityRecord( 'postType', 'post', id, {
					excerpt: 'Undo boundary',
				} );
		}, post.id );

		// Saving can re-mint the template's blocks; find the area again.
		const [ saved ] = await contentAreas( page );
		// What the default appender does; its markup differs across cores.
		await page.evaluate(
			( id ) =>
				window.wp.data
					.dispatch( 'core/block-editor' )
					.insertDefaultBlock( {}, id ),
			saved.clientId
		);
		await expect.poll( innerOf ).toEqual( [ [ 'core/paragraph', '' ] ] );
		await ( await paragraphDom() ).click();
		await deferArea( page, saved.clientId );
		await page.keyboard.type( typed );
		await expect.poll( meta ).toContain( typed );
		await page.evaluate( () => window.wp.data.dispatch( 'core' ).undo() );
		try {
			await expect.poll( meta ).toBe( '' );
			await expect.poll( innerOf ).toEqual( [] );
			await expect( editor.canvas.getByText( typed ) ).toHaveCount( 0 );
		} finally {
			await page.evaluate( () => window.__cabReleaseIdle() );
		}
	} );

	test( 'an empty area shows the default paragraph', async ( {
		admin,
		page,
		wp,
	} ) => {
		const { post } = await postWithArea( wp, { meta: {} } );
		await openWithTemplate( admin, page, post.id );
		await expect
			.poll( async () =>
				( await contentAreas( page ) )[ 0 ].inner.map( ( b ) => [
					b.name,
					b.content,
				] )
			)
			.toEqual( [ [ 'core/paragraph', '' ] ] );
	} );

	test( 'opening an empty area adds exactly one paragraph and does not dirty the post', async ( {
		admin,
		page,
		editor,
		wp,
	} ) => {
		const { post } = await postWithArea( wp, { meta: {} } );
		await openWithTemplate( admin, page, post.id );
		const inner = async () =>
			( await contentAreas( page ) )[ 0 ].inner.map( ( b ) => [
				b.name,
				b.content,
			] );
		await expect.poll( inner ).toEqual( [ [ 'core/paragraph', '' ] ] );
		// Let any late template sync land before looking at the post.
		await page.waitForTimeout( 1000 );
		expect( await inner() ).toEqual( [ [ 'core/paragraph', '' ] ] );
		expect(
			await page.evaluate( () =>
				window.wp.data.select( 'core/editor' ).isEditedPostDirty()
			)
		).toBe( false );

		const typed = wp.token( 'typed' );
		const [ area ] = await contentAreas( page );
		await editor.canvas
			.locator( `[data-block="${ area.inner[ 0 ].clientId }"]` )
			.click();
		await page.keyboard.type( typed );
		await expect
			.poll( () =>
				editedMeta( page, post.id, 'post', 'extra_content_area' )
			)
			.toContain( typed );
		expect( await inner() ).toEqual( [ [ 'core/paragraph', typed ] ] );
	} );

	/**
	 * A page whose area holds two paragraphs, opened in template preview with
	 * the caret in the first one. Returns what the delete-everything tests use.
	 */
	async function twoParagraphArea( { admin, page, editor, wp } ) {
		const one = wp.token( 'one' );
		const two = wp.token( 'two' );
		const stored = [ paragraph( one ), paragraph( two ) ].join( '\n\n' );
		const { post } = await postWithArea( wp, {
			meta: { extra_content_area: stored },
		} );
		await openWithTemplate( admin, page, post.id );
		await editor.canvas.getByText( one ).click();
		const meta = () =>
			editedMeta( page, post.id, 'post', 'extra_content_area' );
		return { post, one, two, stored, meta };
	}

	/** Cmd/Ctrl+A twice selects every block in the area; Backspace deletes. */
	async function deleteEverything( page ) {
		await page.keyboard.press( 'ControlOrMeta+a' );
		await page.keyboard.press( 'ControlOrMeta+a' );
		await expect
			.poll( () =>
				page.evaluate(
					() =>
						window.wp.data
							.select( 'core/block-editor' )
							.getMultiSelectedBlocks().length
				)
			)
			.toBe( 2 );
		await page.keyboard.press( 'Backspace' );
	}

	const isDirty = ( page ) =>
		page.evaluate( () =>
			window.wp.data.select( 'core/editor' ).isEditedPostDirty()
		);

	test( 'deleting every block in the area keeps the area, empties the meta and marks the post dirty', async ( {
		admin,
		page,
		editor,
		wp,
	} ) => {
		const ctx = await twoParagraphArea( { admin, page, editor, wp } );
		await deleteEverything( page );

		await expect.poll( ctx.meta ).toBe( '' );
		// The area is still there (it was removed from the tree before).
		const areas = await contentAreas( page );
		expect( areas ).toHaveLength( 1 );
		expect( await isDirty( page ) ).toBe( true );

		// Save persists the empty value; a reload shows an empty area, and
		// the delete is not silently dropped.
		await savePost( page );
		const raw = await rawPost( wp, ctx.post );
		expect( raw.meta.extra_content_area ).toBe( '' );
		await openWithTemplate( admin, page, ctx.post.id );
		expect( await ctx.meta() ).toBe( '' );
		expect( await isDirty( page ) ).toBe( false );
	} );

	test( 'after deleting every block the user can type straight away', async ( {
		admin,
		page,
		editor,
		wp,
	} ) => {
		const ctx = await twoParagraphArea( { admin, page, editor, wp } );
		await deleteEverything( page );
		await expect.poll( ctx.meta ).toBe( '' );
		await expect
			.poll( async () => ( await contentAreas( page ) ).length )
			.toBe( 1 );

		// Straight away: no click, no wait for a block. The area offers one
		// empty paragraph with the caret in it, as when an empty area opens.
		const typed = wp.token( 'typed' );
		await page.keyboard.type( typed );
		await expect
			.poll( ctx.meta )
			.toBe(
				`<!-- wp:paragraph -->\n<p>${ typed }</p>\n<!-- /wp:paragraph -->`
			);
		expect( await isDirty( page ) ).toBe( true );
		await savePost( page );
		expect(
			( await rawPost( wp, ctx.post ) ).meta.extra_content_area
		).toContain( typed );
	} );

	test( 'deleting every block from List View keeps the area and empties the meta', async ( {
		admin,
		page,
		editor,
		wp,
	} ) => {
		const ctx = await twoParagraphArea( { admin, page, editor, wp } );
		await page
			.getByRole( 'button', { name: /List View|Document Overview/ } )
			.first()
			.click();
		const rows = page.getByRole( 'treegrid' ).getByRole( 'row' );
		// Title, Content, Content Area, then (once expanded) its two blocks.
		await rows
			.filter( { hasText: 'Content Area' } )
			.getByRole( 'link' )
			.click();
		await page.keyboard.press( 'ArrowRight' );
		await expect( rows ).toHaveCount( 5 );
		await rows.nth( 3 ).getByRole( 'link' ).click();
		await page.keyboard.down( 'Shift' );
		await rows.nth( 4 ).getByRole( 'link' ).click();
		await page.keyboard.up( 'Shift' );
		await page.keyboard.press( 'Delete' );

		await expect.poll( ctx.meta ).toBe( '' );
		expect( await contentAreas( page ) ).toHaveLength( 1 );
		expect( await isDirty( page ) ).toBe( true );
		await savePost( page );
		expect(
			( await rawPost( wp, ctx.post ) ).meta.extra_content_area
		).toBe( '' );
		await openWithTemplate( admin, page, ctx.post.id );
		expect( await ctx.meta() ).toBe( '' );
	} );

	test( 'undo after deleting every block restores the blocks and the caret', async ( {
		admin,
		page,
		editor,
		wp,
	} ) => {
		const ctx = await twoParagraphArea( { admin, page, editor, wp } );
		await deleteEverything( page );
		await expect.poll( ctx.meta ).toBe( '' );

		await page.keyboard.press( 'ControlOrMeta+z' );
		await expect.poll( ctx.meta ).toBe( ctx.stored );
		await expect
			.poll( async () =>
				( await contentAreas( page ) )[ 0 ]?.inner.map(
					( b ) => b.content
				)
			)
			.toEqual( [ ctx.one, ctx.two ] );
		await expect( editor.canvas.getByText( ctx.one ) ).toBeVisible();
		// The caret is in a restored block, so typing edits the meta.
		await expect
			.poll( async () => {
				const [ area ] = await contentAreas( page );
				const sel = await selectedBlock( page );
				return (
					!! sel &&
					area.inner.some( ( b ) => b.clientId === sel.clientId )
				);
			} )
			.toBe( true );
		await page.keyboard.type( 'X' );
		await expect.poll( ctx.meta ).toContain( `X${ ctx.one }` );
		await expect.poll( ctx.meta ).toContain( ctx.two );
	} );

	test( 'two areas changed in the same tick both keep their change', async ( {
		admin,
		page,
		wp,
	} ) => {
		const { post } = await postWithArea( wp, {
			areas: [ cabMarkup(), cabMarkup( { metaKey: 'cab_e2e_second' } ) ],
			meta: {
				extra_content_area: paragraph( wp.token( 'first' ) ),
				cab_e2e_second: paragraph( wp.token( 'second' ) ),
			},
		} );
		const areas = await openWithTemplate( admin, page, post.id, 2 );
		await page.evaluate(
			( [ first, second, a, b ] ) => {
				const { createBlock } = window.wp.blocks;
				const be = window.wp.data.dispatch( 'core/block-editor' );
				be.replaceInnerBlocks( first, [
					createBlock( 'core/paragraph', { content: a } ),
				] );
				be.replaceInnerBlocks( second, [
					createBlock( 'core/paragraph', { content: b } ),
				] );
			},
			[
				areas[ 0 ].clientId,
				areas[ 1 ].clientId,
				wp.token( 'first-new' ),
				wp.token( 'second-new' ),
			]
		);
		// The later of the two edits has landed.
		await expect
			.poll( () => editedMeta( page, post.id, 'post', 'cab_e2e_second' ) )
			.toContain( wp.token( 'second-new' ) );
		await savePost( page );

		const saved = await rawPost( wp, post );
		expect( saved.meta.extra_content_area ).toBe(
			paragraph( wp.token( 'first-new' ) )
		);
		expect( saved.meta.cab_e2e_second ).toBe(
			paragraph( wp.token( 'second-new' ) )
		);
	} );

	test( 'two areas with different meta keys edit independently', async ( {
		admin,
		page,
		editor,
		wp,
	} ) => {
		const { post } = await postWithArea( wp, {
			areas: [ cabMarkup(), cabMarkup( { metaKey: 'cab_e2e_second' } ) ],
			meta: {
				extra_content_area: paragraph( wp.token( 'first' ) ),
				cab_e2e_second: paragraph( wp.token( 'second' ) ),
			},
		} );
		const areas = await openWithTemplate( admin, page, post.id, 2 );
		expect( areas.map( ( a ) => a.inner[ 0 ]?.content ) ).toEqual( [
			wp.token( 'first' ),
			wp.token( 'second' ),
		] );

		await editor.canvas.getByText( wp.token( 'second' ) ).click();
		await page.keyboard.press( 'End' );
		await page.keyboard.type( ' edited' );
		await savePost( page );

		const saved = await rawPost( wp, post );
		expect( saved.meta.extra_content_area ).toBe(
			paragraph( wp.token( 'first' ) )
		);
		expect( saved.meta.cab_e2e_second ).toBe(
			paragraph( `${ wp.token( 'second' ) } edited` )
		);
	} );

	const FILTERS = [
		{
			label: 'allow mode offers only the allowed blocks, plus paragraph',
			attrs: { blockFilter: 'allow', allowedBlocks: [ 'core/heading' ] },
			offered: [ 'Heading', 'Paragraph' ],
			refused: [
				[ 'core/list', 'List' ],
				[ 'core/quote', 'Quote' ],
			],
		},
		{
			label: 'disallow mode hides the disallowed blocks but never paragraph',
			attrs: {
				blockFilter: 'disallow',
				disallowedBlocks: [ 'core/heading', 'core/paragraph' ],
			},
			offered: [ 'Paragraph', 'List', 'Quote' ],
			refused: [ [ 'core/heading', 'Heading' ] ],
		},
	];
	for ( const { label, attrs, offered, refused } of FILTERS ) {
		test( label, async ( { admin, page, editor, wp } ) => {
			const { post } = await postWithArea( wp, {
				areas: [ cabMarkup( attrs ) ],
				meta: { extra_content_area: paragraph( wp.token( 'inner' ) ) },
			} );
			const [ area ] = await openWithTemplate( admin, page, post.id );
			await editor.canvas.getByText( wp.token( 'inner' ) ).click();
			await page.keyboard.press( 'End' );
			await page.keyboard.press( 'Enter' );
			const options = page.getByRole( 'listbox' ).getByRole( 'option' );
			// The slash inserter never lists the current block's own type, so
			// paragraph is checked through canInsertBlockType below only.
			for ( const title of offered.filter(
				( t ) => t !== 'Paragraph'
			) ) {
				await page.keyboard.type( `/${ title.toLowerCase() }` );
				await expect(
					options.filter( { hasText: new RegExp( `^${ title }$` ) } ),
					`slash inserter offers ${ title }`
				).toHaveCount( 1 );
				for ( let i = 0; i <= title.length; i++ ) {
					await page.keyboard.press( 'Backspace' );
				}
			}
			for ( const [ name, title ] of refused ) {
				expect(
					await canInsert( page, area.clientId, name ),
					title
				).toBe( false );
			}
			for ( const title of offered ) {
				const name = `core/${ title.toLowerCase() }`;
				expect(
					await canInsert( page, area.clientId, name ),
					title
				).toBe( true );
			}
		} );
	}

	// Found by this suite: on WP 7.1+ the post stayed dirty after every save
	// (evidence/dirty-after-save). On 7.0, 1.0.3 left it clean but still
	// replaced the inner blocks on save (checked 2026-12-10).
	test( 'saving leaves the post clean and the inner blocks in place', async ( {
		admin,
		page,
		editor,
		wp,
	} ) => {
		const { post } = await postWithArea( wp );
		await openWithTemplate( admin, page, post.id );
		await editor.canvas.getByText( wp.token( 'inner' ) ).click();
		await page.keyboard.press( 'End' );
		await page.keyboard.type( ' edited' );
		const ids = async () =>
			( await contentAreas( page ) )[ 0 ].inner.map(
				( b ) => b.clientId
			);
		const before = await ids();
		const selected = ( await selectedBlock( page ) ).clientId;

		await savePost( page );

		expect(
			await page.evaluate( () =>
				window.wp.data.select( 'core/editor' ).isEditedPostDirty()
			)
		).toBe( false );
		expect( await ids() ).toEqual( before );
		expect( ( await selectedBlock( page ) )?.clientId ).toBe( selected );
	} );

	test( 'a change that serializes to the stored markup does not dirty the post', async ( {
		admin,
		page,
		wp,
	} ) => {
		const { post } = await postWithArea( wp );
		const [ area ] = await openWithTemplate( admin, page, post.id );
		const dirty = await page.evaluate( async ( id ) => {
			const { select, dispatch } = window.wp.data;
			const blocks = select( 'core/block-editor' ).getBlocks( id );
			// New objects, same client IDs and markup: a rebuilt identical tree.
			dispatch( 'core/block-editor' ).replaceInnerBlocks(
				id,
				blocks.map( ( b ) => ( {
					...b,
					attributes: { ...b.attributes },
				} ) ),
				false
			);
			return select( 'core/editor' ).isEditedPostDirty();
		}, area.clientId );
		expect( dirty ).toBe( false );
	} );

	test( 'a change straight back to the stored markup, before a re-render, is kept', async ( {
		admin,
		page,
		wp,
	} ) => {
		const { post } = await postWithArea( wp );
		const [ area ] = await openWithTemplate( admin, page, post.id );
		const original = area.inner[ 0 ].content;
		const meta = () =>
			editedMeta( page, post.id, 'post', 'extra_content_area' );
		const before = await meta();
		// Positive control: a single attribute update must reach meta. Without
		// this, a no-op pair could pass because both updates were discarded.
		await page.evaluate(
			( [ id, text ] ) => {
				window.wp.data
					.dispatch( 'core/block-editor' )
					.updateBlockAttributes( id, {
						content: `${ text }-control`,
					} );
			},
			[ area.inner[ 0 ].clientId, original ]
		);
		await expect.poll( meta ).toContain( `${ original }-control` );
		await page.evaluate(
			( [ id, text ] ) => {
				window.wp.data
					.dispatch( 'core/block-editor' )
					.updateBlockAttributes( id, { content: text } );
			},
			[ area.inner[ 0 ].clientId, original ]
		);
		await expect.poll( meta ).toBe( before );
		// A keystroke and its Backspace in one tick: the block editor calls
		// the change handler from the render before the first edit.
		const firstUpdate = await page.evaluate(
			( [ id, text ] ) => {
				const be = window.wp.data.dispatch( 'core/block-editor' );
				be.updateBlockAttributes( id, { content: `${ text }x` } );
				const first = window.wp.data
					.select( 'core/block-editor' )
					.getBlockAttributes( id ).content;
				be.updateBlockAttributes( id, { content: text } );
				return first;
			},
			[ area.inner[ 0 ].clientId, original ]
		);
		expect( firstUpdate ).toBe( `${ original }x` );
		await expect.poll( meta ).toBe( before );
		const [ reverted ] = await contentAreas( page );
		expect( reverted.inner[ 0 ].content ).toBe( original );
	} );

	test( 'self-referential meta renders once, then RecursionError', async ( {
		admin,
		page,
		editor,
		wp,
	} ) => {
		const { post } = await postWithArea( wp, {
			meta: {
				extra_content_area: [
					paragraph( wp.token( 'inner' ) ),
					cabMarkup(),
				].join( '\n\n' ),
			},
		} );
		const areas = await openWithTemplate( admin, page, post.id, 2 );
		const warning = editor.canvas.getByText(
			'Block cannot be rendered inside itself.'
		);
		await expect( warning ).toHaveCount( 1 );
		await expect(
			editor.canvas.getByText( wp.token( 'inner' ) )
		).toHaveCount( 1 );
		// The outer area edits normally; the nested one has no inner blocks.
		expect( areas.map( ( a ) => [ a.nested, a.inner.length ] ) ).toEqual( [
			[ false, 2 ],
			[ true, 0 ],
		] );
	} );

	test( 'content-only mode shows the notice and no settings', async ( {
		admin,
		page,
		editor,
		wp,
	} ) => {
		const { post } = await postWithArea( wp );
		const [ area ] = await openWithTemplate( admin, page, post.id );
		expect( area.editingMode ).toBe( 'contentOnly' );

		await page.evaluate(
			( id ) =>
				window.wp.data
					.dispatch( 'core/block-editor' )
					.selectBlock( id ),
			area.clientId
		);
		await editor.openDocumentSettingsSidebar();
		const sidebar = page.getByRole( 'region', { name: 'Editor settings' } );
		await sidebar.getByRole( 'tab', { name: 'Block' } ).click();
		await expect(
			sidebar.getByRole( 'heading', { name: 'Content Only Mode' } )
		).toBeVisible();
		await expect( sidebar.getByLabel( 'Meta Key' ) ).toHaveCount( 0 );
	} );
} );
