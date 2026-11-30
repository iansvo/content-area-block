const { test, expect } = require( './support/fixtures' );
const {
	BLOCK,
	cabMarkup,
	paragraph,
	openWithTemplate,
	savePost,
} = require( './support/editor' );

const KEY = 'extra_content_area';
const LEVELS = 503;

/** WordPress major.minor of the cell under test (CAB_CELL, set by run.mjs). */
function cellWp() {
	const m = /^wp(\d)(\d+)-/.exec( process.env.CAB_CELL || '' );
	if ( ! m ) {
		throw new Error( `Unknown cell: ${ process.env.CAB_CELL }` );
	}
	return Number( `${ m[ 1 ] }.${ m[ 2 ] }` );
}

for ( const surface of [ 'core/post-content', BLOCK ] ) {
	for ( const scenario of [ 'identical replacement', 'deep undo' ] ) {
		test( `${ surface }: saved undo after ${ scenario }`, async ( {
			admin,
			page,
			editor,
			wp,
		} ) => {
			test.setTimeout( 90_000 );
			const area = surface === BLOCK;
			const initial = wp.token( 'saved-undo' );
			const anchor = wp.token( 'anchor' );
			const original = [ paragraph( initial ), paragraph( anchor ) ].join(
				'\n\n'
			);
			const template = await wp.template(
				[
					'<!-- wp:post-title /-->',
					'<!-- wp:post-content /-->',
					...( area ? [ cabMarkup() ] : [] ),
				].join( '\n' )
			);
			const post = await wp.post( {
				content: area ? '' : original,
				template: template.slug,
				...( area ? { meta: { [ KEY ]: original } } : {} ),
			} );
			await openWithTemplate( admin, page, post.id, Number( area ) );
			const host = await page
				.waitForFunction( ( name ) => {
					const be = window.wp.data.select( 'core/block-editor' );
					return be
						.getClientIdsWithDescendants()
						.find( ( id ) => be.getBlockName( id ) === name );
				}, surface )
				.then( ( handle ) => handle.jsonValue() );
			const fingerprint = () =>
				page.evaluate(
					( { host: id, area: isArea, key } ) => {
						const be = window.wp.data.select( 'core/block-editor' );
						const ed = window.wp.data.select( 'core/editor' );
						const entity = window.wp.data
							.select( 'core' )
							.getEditedEntityRecord(
								'postType',
								ed.getCurrentPostType(),
								ed.getCurrentPostId()
							);
						return {
							entity: isArea
								? entity.meta[ key ]
								: ed.getEditedPostContent(),
							ids: be.getBlockOrder( id ),
							text: be
								.getBlocks( id )
								.map( ( block ) =>
									String( block.attributes.content ?? '' )
								),
							treeIds:
								( isArea
									? entity[ `${ key }_blocks` ]
									: entity.blocks
								)?.map( ( b ) => b.clientId ) ?? [],
							selected: be.getSelectedBlockClientId(),
						};
					},
					{ host, area, key: KEY }
				);
			const paragraphs = editor.canvas.locator(
				`[data-block="${ host }"] p[data-block]`
			);
			const baselineText = `${ initial }x`;
			const markup = ( text ) =>
				[ paragraph( text ), paragraph( anchor ) ].join( '\n\n' );
			await paragraphs.first().click();
			await page.keyboard.press( 'End' );
			await page.keyboard.type( 'x' );
			await expect
				.poll( async () => ( await fingerprint() ).entity )
				.toBe( markup( baselineText ) );
			const baseline = await fingerprint();
			await savePost( page );
			await expect( paragraphs ).toHaveText( [ baselineText, anchor ] );
			await page.evaluate( () =>
				window.wp.data.dispatch( 'core' ).__unstableCreateUndoLevel()
			);

			let undoCount;
			if ( scenario === 'identical replacement' ) {
				await page.evaluate(
					( id ) =>
						window.wp.data
							.dispatch( 'core/block-editor' )
							.removeBlock( id ),
					( await fingerprint() ).ids[ 0 ]
				);
				await expect( paragraphs ).toHaveText( [ anchor ] );
				await expect
					.poll( async () => ( await fingerprint() ).entity )
					.toBe( paragraph( anchor ) );
				await page.evaluate(
					( id ) =>
						window.wp.data
							.dispatch( 'core/block-editor' )
							.insertBlock(
								window.wp.blocks.createBlock(
									'core/paragraph'
								),
								0,
								id
							),
					host
				);
				await expect( paragraphs ).toHaveCount( 2 );
				await paragraphs.first().click();
				await page.keyboard.insertText( baselineText );
				await expect
					.poll( async () => ( await fingerprint() ).entity )
					.toBe( markup( baselineText ) );
				expect( ( await fingerprint() ).ids[ 0 ] ).not.toBe(
					baseline.ids[ 0 ]
				);
				undoCount = 3;
				await page.evaluate( () =>
					window.wp.data
						.dispatch( 'core' )
						.__unstableCreateUndoLevel()
				);
			} else {
				// Structural changes, one per browser frame. Consecutive edits
				// to the same block attribute collapse into a single level.
				await page.evaluate(
					async ( { id, levels } ) => {
						const be = window.wp.data.select( 'core/block-editor' );
						const dispatch =
							window.wp.data.dispatch( 'core/block-editor' );
						for ( let level = 1; level <= levels; level++ ) {
							const [ , tail ] = be.getBlocks( id );
							dispatch.replaceInnerBlocks( id, [
								window.wp.blocks.createBlock(
									'core/paragraph',
									{
										content: `Undo level ${ level }`,
									}
								),
								tail,
							] );
							await new Promise( requestAnimationFrame );
						}
					},
					{ id: host, levels: LEVELS }
				);
				await expect
					.poll( async () => ( await fingerprint() ).entity )
					.toBe( markup( `Undo level ${ LEVELS }` ) );
				undoCount = LEVELS;
			}
			const undone = await page.evaluate(
				async ( { count, deep, isArea, key, saved } ) => {
					const { undo } = window.wp.data.dispatch( 'core/editor' );
					const ed = window.wp.data.select( 'core/editor' );
					for ( let i = 1; i <= count; i++ ) {
						await undo();
						await new Promise( requestAnimationFrame );
						const content = isArea
							? ed.getEditedPostAttribute( 'meta' )[ key ]
							: ed.getEditedPostContent();
						if ( deep && content === saved ) {
							return i;
						}
					}
					return count;
				},
				{
					count: undoCount,
					deep: scenario === 'deep undo',
					isArea: area,
					key: KEY,
					saved: markup( baselineText ),
				}
			);
			expect( undone ).toBeGreaterThanOrEqual(
				scenario === 'deep undo' ? 501 : 3
			);
			await expect
				.poll( async () => ( await fingerprint() ).entity )
				.toBe( markup( baselineText ) );
			if ( area ) {
				await expect( paragraphs ).toHaveText( [
					baselineText,
					anchor,
				] );
				expect( ( await fingerprint() ).text ).toEqual( [
					baselineText,
					anchor,
				] );
			}
			const restored = await fingerprint();
			const restoredDom = await paragraphs.allInnerTexts();
			await page.keyboard.type( '!' );
			const expected = `${ baselineText }!`;
			const typed = await fingerprint();
			const typedDom = await paragraphs.allInnerTexts();
			test.info().annotations.push( {
				type: 'saved-undo-outcome',
				description: JSON.stringify( {
					undone,
					baseline,
					restored,
					restoredDom,
					typed,
					typedDom,
				} ),
			} );
			if ( area ) {
				if ( cellWp() >= 7.1 ) {
					// The restored tree may come from a cache miss (deep undo) or
					// from a slot that now holds other client IDs for the same
					// markup (identical replacement). Either way the restored
					// caret must accept the very next keystroke, no refocus.
					await expect
						.poll( async () => ( await fingerprint() ).entity )
						.toBe( markup( expected ) );
					await expect( paragraphs ).toHaveText( [
						expected,
						anchor,
					] );
					expect( ( await fingerprint() ).text ).toEqual( [
						expected,
						anchor,
					] );
					return;
				}
				// Core 6.7 does not restore the store selection into controlled
				// inner blocks at all (editor.spec.js, undo/caret tests), so the
				// caret can be lost there. Pin exact text recovery and editing
				// after refocus.
				expect( [
					markup( baselineText ),
					markup( expected ),
				] ).toContain( typed.entity );
				if ( typed.entity === markup( baselineText ) ) {
					await paragraphs.first().click();
					await page.keyboard.press( 'End' );
					await page.keyboard.type( '!' );
				}
				await expect( paragraphs ).toHaveText( [ expected, anchor ] );
				await expect
					.poll( async () => ( await fingerprint() ).entity )
					.toBe( markup( expected ) );
				expect( ( await fingerprint() ).text ).toEqual( [
					expected,
					anchor,
				] );
			}
		} );
	}
}
