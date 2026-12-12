/**
 * WordPress dependencies
 */
import { useSelect, useDispatch, useRegistry } from '@wordpress/data';
import { store as coreStore, useEntityId } from '@wordpress/core-data';
import {
	useBlockEditContext,
	store as blockEditorStore,
} from '@wordpress/block-editor';
import {
	useCallback,
	useContext,
	createContext,
	useMemo,
	useEffect,
	useRef,
	useSyncExternalStore,
} from '@wordpress/element';
import {
	parse,
	getBlockType,
	__unstableSerializeAndClean, // eslint-disable-line @wordpress/no-unsafe-wp-apis
} from '@wordpress/blocks';

const RenderedRefsContext = createContext( {} );

/**
 * Returns whether the current user can edit the given entity.
 *
 * @param {string} kind     Entity kind.
 * @param {string} name     Entity name.
 * @param {string} recordId Record's id.
 */
export function useCanEditEntity( kind, name, recordId ) {
	return useSelect(
		( select ) =>
			select( coreStore ).canUser( 'update', {
				kind,
				name,
				id: recordId,
			} ),
		[ kind, name, recordId ]
	);
}

/**
 * Immutably adds an unique identifier to a set scoped for a given block type.
 *
 * @param {Object} renderedBlocks Rendered blocks grouped by block name
 * @param {string} blockName      Name of the block.
 * @param {*}      uniqueId       Any value that acts as a unique identifier for a block instance.
 *
 * @return {Object} The list of rendered blocks grouped by block name.
 */
function addToBlockType( renderedBlocks, blockName, uniqueId ) {
	const result = {
		...renderedBlocks,
		[ blockName ]: renderedBlocks[ blockName ]
			? new Set( renderedBlocks[ blockName ] )
			: new Set(),
	};
	result[ blockName ].add( uniqueId );

	return result;
}

/**
 * A React hook for keeping track of blocks previously rendered up in the block
 * tree. Blocks susceptible to recursion can use this hook in their `Edit`
 * function to prevent said recursion.
 *
 * @see https://github.com/iansvo/gutenberg/blob/a7e2895829c16ecd77a5ba22d84f1dee1cfb0977/packages/block-editor/src/components/use-no-recursive-renders/index.js
 *
 * @param {*}      uniqueId  Any value that acts as a unique identifier for a block instance.
 * @param {string} blockName Optional block name.
 *
 * @return {[boolean, Function]} A tuple of:
 *                               - a boolean describing whether the provided id
 *                                 has already been rendered;
 *                               - a React context provider to be used to wrap
 *                                 other elements.
 */
export function useNoRecursiveRenders( uniqueId, blockName = '' ) {
	const previouslyRenderedBlocks = useContext( RenderedRefsContext );
	const { name } = useBlockEditContext();
	blockName = blockName || name;
	const hasAlreadyRendered = Boolean(
		previouslyRenderedBlocks[ blockName ]?.has( uniqueId )
	);
	const newRenderedBlocks = useMemo(
		() => addToBlockType( previouslyRenderedBlocks, blockName, uniqueId ),
		[ previouslyRenderedBlocks, blockName, uniqueId ]
	);
	const Provider = useCallback(
		( { children } ) => (
			<RenderedRefsContext.Provider value={ newRenderedBlocks }>
				{ children }
			</RenderedRefsContext.Provider>
		),
		[ newRenderedBlocks ]
	);
	return [ hasAlreadyRendered, Provider ];
}

const EMPTY_ARRAY = [];

// Block trees by the markup they serialize to, so a markup that comes back
// (undo, redo, a re-render) gets its original blocks and client IDs instead
// of a re-parse. Two tiers, one insertion policy (`cacheBlocks`):
// - `inputs`: every other markup, mostly onInput keystrokes. Small and
//   rolling; a typing burst only needs its latest few.
// - `pinned`: markups undo can return to. That is the persisted value (load
//   and each save: the first edit after a save undoes to it) and every
//   onChange value (each starts an undo level). Cached input edits collapse
//   into one undo level, so distinct input markup must not evict these.
// Equal markup shares one slot even when the client IDs differ, and the
// pin limit can evict a tree that core can still undo to. The serialized
// text stays authoritative, and the caret is restored by position rather
// than by client ID when the cache cannot offer the original tree (see the
// cache-miss restoration in `useMetaBlockEditor`).
// Core-data's addEntities appends configs; it cannot extend the transient
// edits of an existing post type.
const INPUT_LIMIT = 64;
const PINNED_LIMIT = 500;

/**
 * Insert or refresh `markup` in the cache. The only writer of either tier.
 *
 * @param {{inputs: Map, pinned: Map}} cache
 * @param {string}                     markup
 * @param {Array}                      blocks
 * @param {Object}                     options
 * @param {boolean}                    options.pin      Keep for undo.
 * @param {boolean}                    options.snapshot Store a deep copy.
 * @return {Array} The stored blocks.
 */
function cacheBlocks(
	cache,
	markup,
	blocks,
	{ pin = false, snapshot = false }
) {
	// The editor may mutate attributes on a block object after writing it;
	// a snapshot keeps the written value, client IDs included, for undo.
	const value = snapshot ? JSON.parse( JSON.stringify( blocks ) ) : blocks;
	// Once pinned, a markup stays pinned.
	const tier = pin || cache.pinned.has( markup ) ? 'pinned' : 'inputs';
	const map = cache[ tier ];
	cache.inputs.delete( markup );
	cache.pinned.delete( markup );
	map.set( markup, value );
	if ( map.size > ( tier === 'pinned' ? PINNED_LIMIT : INPUT_LIMIT ) ) {
		map.delete( map.keys().next().value );
	}
	return value;
}

function cachedBlocks( cache, markup ) {
	return cache.pinned.get( markup ) || cache.inputs.get( markup );
}

/**
 * Index path of the block with `clientId` in `blocks`, or null.
 *
 * @param {Array}  blocks
 * @param {string} clientId
 * @return {?number[]} Child indexes from the root, or null.
 */
function pathOf( blocks, clientId ) {
	for ( let i = 0; i < blocks.length; i++ ) {
		if ( blocks[ i ].clientId === clientId ) {
			return [ i ];
		}
		const inner = pathOf(
			blocks[ i ].innerBlocks || EMPTY_ARRAY,
			clientId
		);
		if ( inner ) {
			return [ i, ...inner ];
		}
	}
	return null;
}

/**
 * One end of a selection, as a position independent of client IDs: the
 * block path in a tree, the block's name, the attribute and the offset.
 *
 * @param {Array}   blocks
 * @param {?Object} end    selectionStart or selectionEnd.
 * @return {?Object} The place, or null when the block is not in `blocks`.
 */
function placeOf( blocks, end ) {
	const path = end?.clientId ? pathOf( blocks, end.clientId ) : null;
	if ( ! path ) {
		return null;
	}
	let block = { innerBlocks: blocks };
	for ( const index of path ) {
		block = block.innerBlocks[ index ];
	}
	return {
		path,
		name: block.name,
		attributeKey: end.attributeKey,
		offset: end.offset,
	};
}

/**
 * The positions of a selection's ends in a tree serializing to `markup`.
 *
 * @param {Object} selection The `selection` edit (selectionStart/End).
 * @param {string} markup
 * @param {Array}  blocks
 * @return {?Object} `{ markup, start, end }`, or null when the selection
 *                   is not wholly inside `blocks`.
 */
function selectionPlace( selection, markup, blocks ) {
	const start = blocks && placeOf( blocks, selection?.selectionStart );
	const end = start && placeOf( blocks, selection.selectionEnd );
	return start && end ? { markup, start, end } : null;
}

/**
 * The start of the first block of `blocks`, as a position: in its text where
 * it has any, else the block itself.
 *
 * @param {Array}  blocks
 * @param {string} markup
 * @return {?Object} `{ markup, start, end }`, or null with no blocks.
 */
function startOfFirst( blocks, markup ) {
	const first = blocks?.[ 0 ];
	if ( ! first ) {
		return null;
	}
	const hasText = !! getBlockType( first.name )?.attributes?.content;
	const place = {
		path: [ 0 ],
		name: first.name,
		attributeKey: hasText ? 'content' : undefined,
		offset: hasText ? 0 : undefined,
	};
	return { markup, start: place, end: place };
}

function sameEndpoint( current, expected ) {
	return (
		current?.clientId === expected.clientId &&
		current.attributeKey === expected.attributeKey &&
		current.offset === expected.offset
	);
}

/**
 * The block editor passes the selection with every change, as core's
 * useEntityBlockEditor records it: in the same edit as the blocks, so the
 * undo record carries the caret from before and after the change. Without it
 * an undo restored the blocks but left the caret wherever it was last moved
 * without typing, and the next keystroke landed mid-text.
 *
 * @param {Object} options Options the block editor passed to onChange/onInput.
 * @return {Object} A `selection` edit, or nothing when there is no selection.
 */
function withSelection( options ) {
	return options?.selection ? { selection: options.selection } : {};
}

export function useMetaBlockEditor( { attributes, context } ) {
	const { postType, postId: contextPostId } = context;
	const providerId = useEntityId( 'postType', postType );
	const postId = contextPostId ?? providerId;
	const { metaKey } = attributes;
	const BLOCKS_KEY = `${ metaKey }_blocks`;
	const registry = useRegistry();
	// The last blocks this editor wrote, with the markup they serialized to.
	const written = useRef( { content: null, blocks: null } );
	// The entity markup whenever this editor did not write it (undo, redo,
	// another editor), read through a synchronous subscription. The block
	// list puts a block that is neither selected nor visible into async mode,
	// and typing selects an inner block, not the area. In async mode useSelect
	// defers store-driven renders to an idle callback and keeps returning its
	// last snapshot until then. A typing burst and its undo could both land
	// before that callback: the snapshot went from the old markup back to the
	// old markup, so nothing re-rendered, and the block editor kept the typed
	// blocks while the meta had reverted. A foreign change now renders at
	// once, and as a dependency below it makes useSelect read fresh values.
	// The editor's own writes still render in async mode: `written` is set
	// before each write is dispatched, so typing leaves this value alone, and
	// a synchronous render per keystroke chained by the block editor's
	// effects is what trips React's "Maximum update depth exceeded" warning.
	const foreign = useSyncExternalStore(
		useCallback(
			( listener ) => registry.subscribe( listener, coreStore ),
			[ registry ]
		),
		() => {
			const markup =
				registry
					.select( coreStore )
					.getEditedEntityRecord( 'postType', postType, postId )
					?.meta?.[ metaKey ] || '';
			return markup === written.current.content ? null : markup;
		}
	);
	// Select the primitive markup, not the record/meta object: core-data may
	// retain its reference while merging meta edits, leaving a memoized string
	// frozen at the pre-edit value even though the entity has changed.
	const { content, storedBlocks, persisted } = useSelect(
		( select ) => {
			const record = select( coreStore ).getEditedEntityRecord(
				'postType',
				postType,
				postId
			);
			return {
				content: record?.meta?.[ metaKey ] || '',
				storedBlocks: record?.[ BLOCKS_KEY ],
				// The saved record, without edits: what load and save set.
				persisted:
					select( coreStore ).getEntityRecord(
						'postType',
						postType,
						postId
					)?.meta?.[ metaKey ] || '',
			};
		},
		// `foreign` is not read: it renews the selector (see above).
		// eslint-disable-next-line react-hooks/exhaustive-deps
		[ postType, postId, metaKey, BLOCKS_KEY, foreign ]
	);
	// The tree this editor wrote last, until the record holds it. A ref, not
	// state: every write also edits the entity, and that store update alone
	// re-renders this editor with the new tree. As state, each keystroke
	// queued two more renders, the second from the handover effect below;
	// fast typing chained enough passive-effect updates to trip React's
	// "Maximum update depth exceeded" warning (60+ keys at typing speed).
	const local = useRef( storedBlocks );
	const localBlocks = local.current;

	// The cache keeps the controlled tree stable across unrelated renders;
	// selecting the primitive string detects meta edits even when core-data
	// reuses its record/meta object.

	// Save clears `_blocks` from entity edits, but undo can still reach any
	// previously saved markup. Retain its original block objects and IDs
	// (see `cacheBlocks` for what is kept and for how long).
	const history = useRef( { inputs: new Map(), pinned: new Map() } );

	// Pin the persisted markup on load and after every save. The tree is
	// whatever the cache holds for it: written just before the save, or
	// parsed on load by the render path below. The effect alone is not
	// enough: under load it can run only after a burst of keystrokes that
	// follows a save has already pushed the saved tree out of the input tier,
	// so every write pins the live persisted markup first (`pinPersisted`).
	// A save refreshes the pin (the effect); a write only adds a missing one,
	// so typing does not reorder the pinned tier.
	const pinPersisted = useCallback( ( markup, refresh = false ) => {
		const cache = history.current;
		const blocks = markup && cachedBlocks( cache, markup );
		if ( blocks && ( refresh || ! cache.pinned.has( markup ) ) ) {
			cacheBlocks( cache, markup, blocks, { pin: true } );
		}
	}, [] );
	useEffect( () => {
		pinPersisted( persisted, true );
	}, [ persisted, pinPersisted ] );

	const acknowledged = useRef( new WeakSet() );
	const dispatched = useRef( new WeakSet() );
	// The area's own client ID in the block editor.
	const { clientId: areaId } = useBlockEditContext();
	// Selection objects (as stored in the entity's `selection` edit) mapped to
	// where they sat in this area: see `selectionPlace`. Undo restores these
	// objects by reference, so the map lives as long as the undo history and
	// needs no limit of its own. `seen` is the entity selection the
	// restoration effect last saw, `own` the one this editor dispatched last
	// and has not yet seen, and `target` a selection still to be restored.
	const positions = useMemo(
		() => ( {
			places: new WeakMap(),
			last: null,
			seen: undefined,
			own: null,
			target: null,
			afterDelete: null,
		} ),
		// Reset the history when the editor's binding changes.
		// eslint-disable-next-line react-hooks/exhaustive-deps
		[ postType, postId, metaKey, areaId ]
	);
	// The last tree handed to the block editor and the markup it serializes to.
	const shown = useRef( { content: null, blocks: null } );

	// Before dispatching an edit, record where its outgoing (`from`) and
	// incoming (`to`) selections sit; undo and redo restore them. The outgoing
	// one is matched against the tree the block editor holds for the live
	// markup, which this editor wrote, showed or cached.
	const recordSelections = useCallback(
		( options, markup, newBlocks ) => {
			const live = registry
				.select( coreStore )
				.getEditedEntityRecord( 'postType', postType, postId );
			const liveContent = live?.meta?.[ metaKey ] || '';
			let liveTree = cachedBlocks( history.current, liveContent );
			if ( liveContent === written.current.content ) {
				liveTree = written.current.blocks;
			} else if ( liveContent === shown.current.content ) {
				liveTree = shown.current.blocks;
			}
			const removedFirst =
				liveTree?.length === newBlocks.length + 1 &&
				! pathOf( newBlocks, liveTree[ 0 ].clientId ) &&
				newBlocks.every(
					( block, i ) =>
						block.clientId === liveTree[ i + 1 ].clientId
				);
			const removedAll = !! liveTree?.length && ! newBlocks.length;
			// The caret to return to if undo brings every block back: the
			// last one seen on this markup, or else the start of its first
			// block. Kept apart from the selections because a core that
			// records none (6.7 until the first edit) offers undo nothing.
			let allGone = null;
			if ( removedAll ) {
				allGone =
					positions.last?.markup === liveContent
						? positions.last
						: startOfFirst( liveTree, liveContent );
				positions.afterDelete = allGone;
			}
			const record = ( selection, tree, treeMarkup, outgoing ) => {
				if ( ! selection || positions.places.has( selection ) ) {
					return;
				}
				let place = selectionPlace( selection, treeMarkup, tree );
				// Removing the first block selects its parent, this area,
				// before the removal reaches onChange. That parent selection
				// becomes the removal's `from`, so undoing the removal would
				// restore a block selection on the area rather than the caret
				// the user had a moment before, on this same markup.
				if (
					! place &&
					outgoing &&
					removedFirst &&
					selection.selectionStart?.clientId === areaId &&
					selection.selectionEnd?.clientId === areaId &&
					positions.last?.markup === treeMarkup &&
					positions.last.start.path[ 0 ] === 0 &&
					positions.last.end.path[ 0 ] === 0
				) {
					place = positions.last;
				}
				// Removing every block selects this area just the same, and
				// the caret the user had is no longer known: the last one seen
				// on this markup, or else the start of its first block.
				if (
					! place &&
					outgoing &&
					removedAll &&
					selection.selectionStart?.clientId === areaId &&
					selection.selectionEnd?.clientId === areaId
				) {
					place = allGone;
				}
				if ( place ) {
					positions.places.set( selection, place );
					positions.last = place;
				}
			};
			record( live?.selection, liveTree, liveContent, true );
			record( options?.selection, newBlocks, markup, false );
		},
		[ registry, postType, postId, metaKey, areaId, positions ]
	);

	// Do not memoize this choice: undo may change the live entity between
	// renders with the same captured content/local-tree dependencies. Block
	// references remain stable because the cache is keyed by markup.
	const tree = ( () => {
		const liveContent =
			registry
				.select( coreStore )
				.getEditedEntityRecord( 'postType', postType, postId )?.meta?.[
				metaKey
			] || '';
		if ( localBlocks ) {
			const markup = __unstableSerializeAndClean( localBlocks );
			if ( markup === content ) {
				acknowledged.current.add( localBlocks );
			}
			// Before dispatch finishes, keep the local tree. After dispatch,
			// only live entity markup can authorize it: undo may land before
			// the local-clearing effect, even before the acknowledgement render.
			if (
				! dispatched.current.has( localBlocks ) ||
				markup === liveContent
			) {
				return localBlocks;
			}
		}
		if (
			storedBlocks &&
			__unstableSerializeAndClean( storedBlocks ) === content
		) {
			return storedBlocks;
		}
		if ( content ) {
			if ( content === written.current.content ) {
				return written.current.blocks;
			}
			return (
				cachedBlocks( history.current, content ) ||
				cacheBlocks( history.current, content, parse( content ), {
					pin: content === persisted,
				} )
			);
		}
		return EMPTY_ARRAY;
	} )();
	// Undo can give us the very same array we last offered, even after core
	// has applied new input locally. Its sync effect keys off array identity.
	// Refresh that identity on a foreign transition, not on own keystrokes.
	// An empty tree too: the empty array it would reuse can be the very value
	// the block editor was last offered, before it took input of its own.
	const blocks = useMemo(
		() => ( foreign === null ? tree : [ ...tree ] ),
		[ foreign, tree ]
	);
	if ( tree !== localBlocks ) {
		shown.current = { content, blocks: tree };
	}

	// Cache-miss restoration. Undo restores the meta markup together with the
	// selection recorded beside it, but the tree offered for that markup can
	// be a fresh parse (the cached tree was evicted) or a tree with other
	// client IDs (equal markup shares one cache slot), and the selection can
	// be the area itself (see `recordSelections`). Core's block sync then has
	// no block to put the caret in, and the next keystroke went nowhere.
	// When the restored selection was recorded on this exact markup, select
	// the block at the recorded path, attribute and offset instead: same
	// markup, same paths, same blocks. Runs after the inner block sync has
	// replaced the tree (it is a child component, so its effects run first).
	// Only a foreign selection transition restores anything. Undo can return
	// to `seen` before the effect observes a pending own edit; that is still
	// a transition. Acknowledging a keystroke never restores. 6.7 reports no caret
	// move without an edit, so a render deferred past such a move still sees
	// the keystroke's selection, and restoring it put the caret back where
	// typing had left it. A target is restored once; until then, renders retry
	// while the visible tree catches up.
	useEffect( () => {
		const live = registry
			.select( coreStore )
			.getEditedEntityRecord( 'postType', postType, postId );
		const selection = live?.selection;
		if ( selection !== positions.seen || positions.own !== null ) {
			positions.seen = selection;
			positions.target = selection === positions.own ? null : selection;
		}
		positions.own = null;
		const markup = live?.meta?.[ metaKey ] || '';
		let target = positions.target;
		let place = target && positions.places.get( target );
		// Undo to the markup every block was deleted from, with no recorded
		// selection to restore and the caret on a block that is gone: put it
		// back where it was (see `afterDelete` in `recordSelections`).
		if ( ! place && positions.afterDelete?.markup === markup ) {
			const at = registry.select( blockEditorStore ).getSelectionStart();
			if (
				! at?.clientId ||
				! registry.select( blockEditorStore ).getBlock( at.clientId )
			) {
				target = {};
				place = positions.afterDelete;
				positions.places.set( target, place );
				positions.target = target;
			}
		}
		if ( ! place || place.markup !== markup ) {
			positions.target = null;
			return;
		}
		if ( ! areaId ) {
			return;
		}
		const editor = registry.select( blockEditorStore );
		// Resolve against one snapshot of this area's live subtree. A missing
		// child must not turn the next lookup into a document-root lookup.
		const visible = editor.getBlocks( areaId );
		const resolve = ( { path, name, attributeKey, offset } ) => {
			let block = { innerBlocks: visible };
			for ( const index of path ) {
				block = block.innerBlocks?.[ index ];
				if ( ! block ) {
					return null;
				}
			}
			return block.clientId && block.name === name
				? { clientId: block.clientId, attributeKey, offset }
				: null;
		};
		const start = resolve( place.start );
		const end = resolve( place.end );
		if (
			! start ||
			! end ||
			__unstableSerializeAndClean( visible ) !== place.markup
		) {
			return;
		}
		positions.target = null;
		if (
			sameEndpoint( editor.getSelectionStart(), start ) &&
			sameEndpoint( editor.getSelectionEnd(), end )
		) {
			return;
		}
		registry
			.dispatch( blockEditorStore )
			.resetSelection( start, end, null );
	}, [
		blocks,
		content,
		registry,
		postType,
		postId,
		metaKey,
		areaId,
		positions,
	] );

	const { editEntityRecord, __unstableCreateUndoLevel } =
		useDispatch( coreStore );

	// The block editor keeps its change handlers in a ref that is updated only
	// after a render, so a keystroke can arrive at the previous render's
	// callback. Compare against the live record, never this render's `content`:
	// a stale copy made Backspace-after-a-keystroke look like "no change".
	const isStored = useCallback(
		( serialized ) =>
			serialized ===
			( registry
				.select( coreStore )
				.getEditedEntityRecord( 'postType', postType, postId )?.meta?.[
				metaKey
			] || '' ),
		[ registry, postType, postId, metaKey ]
	);

	// Hand over from the local copy to the entity record only once the record
	// holds these exact blocks. Clearing as soon as it held *any* blocks let the
	// controlled value fall back to the previous keystroke's blocks for a
	// render; the block editor took that as an external change and replaced
	// the inner blocks, losing the keystroke and the selection.
	// Clearing needs no render of its own: the render that ran this effect
	// already chose its tree, and the next store change re-renders anyway.
	useEffect( () => {
		const pending = local.current;
		if (
			pending &&
			( storedBlocks === pending ||
				( acknowledged.current.has( pending ) &&
					__unstableSerializeAndClean( pending ) !== content ) )
		) {
			local.current = null;
		}
	}, [ storedBlocks, content ] );

	const onChange = useCallback(
		( newBlocks, options ) => {
			const noChange = blocks === newBlocks;
			if ( noChange ) {
				return __unstableCreateUndoLevel(
					'postType',
					postType,
					postId
				);
			}

			const serializedContent = __unstableSerializeAndClean( newBlocks );

			// The block editor can hand back a rebuilt tree that serializes to
			// exactly the stored markup (WP 7.1+ does this while saving).
			// Recording that as an edit left the post dirty after every save.
			if ( isStored( serializedContent ) ) {
				return;
			}
			pinPersisted(
				registry
					.select( coreStore )
					.getEntityRecord( 'postType', postType, postId )?.meta?.[
					metaKey
				] || ''
			);
			recordSelections( options, serializedContent, newBlocks );
			if ( options?.selection ) {
				positions.own = options.selection;
			}
			written.current = { content: serializedContent, blocks: newBlocks };
			// A persistent change starts an undo level: keep it for undo.
			cacheBlocks( history.current, serializedContent, newBlocks, {
				pin: true,
				snapshot: true,
			} );

			// Keep this tree until the record holds it (see `local`).
			local.current = newBlocks;

			const edits = {
				[ BLOCKS_KEY ]: newBlocks,
				// Only this key: core-data merges `meta` edits into the record
				// at dispatch time. Spreading this render's copy of `meta` let
				// a second area changed in the same tick revert the first.
				meta: { [ metaKey ]: serializedContent },
				...withSelection( options ),
			};

			editEntityRecord( 'postType', postType, postId, edits, {
				isCached: false,
			} );
			dispatched.current.add( newBlocks );

			// The user removed every block (select all twice, then Delete or
			// Backspace; the toolbar's Remove on the last block). Core then
			// selects the area itself, which can take no typing, and shows a
			// bare appender. Return to the state an empty area opens in: one
			// default paragraph, with the caret in it. That paragraph
			// serializes to the same empty markup, so it is no further edit.
			if ( ! newBlocks.length && areaId ) {
				const editor = registry.select( blockEditorStore );
				if ( ! editor.getBlockOrder( areaId ).length ) {
					registry
						.dispatch( blockEditorStore )
						.insertDefaultBlock( {}, areaId );
				}
			}
		},
		[
			BLOCKS_KEY,
			blocks,
			editEntityRecord,
			isStored,
			metaKey,
			postId,
			postType,
			pinPersisted,
			positions,
			recordSelections,
			registry,
			areaId,
			__unstableCreateUndoLevel,
		]
	);

	const onInput = useCallback(
		( newBlocks, options ) => {
			const serializedContent = __unstableSerializeAndClean( newBlocks );
			if ( isStored( serializedContent ) ) {
				return;
			}
			pinPersisted(
				registry
					.select( coreStore )
					.getEntityRecord( 'postType', postType, postId )?.meta?.[
					metaKey
				] || ''
			);
			recordSelections( options, serializedContent, newBlocks );
			if ( options?.selection ) {
				positions.own = options.selection;
			}
			written.current = { content: serializedContent, blocks: newBlocks };
			cacheBlocks( history.current, serializedContent, newBlocks, {
				snapshot: true,
			} );

			// Keep this tree until the record holds it (see `local`).
			local.current = newBlocks;

			const edits = {
				[ BLOCKS_KEY ]: newBlocks,
				meta: { [ metaKey ]: serializedContent },
				...withSelection( options ),
			};

			editEntityRecord( 'postType', postType, postId, edits, {
				isCached: true,
			} );
			dispatched.current.add( newBlocks );
		},
		[
			BLOCKS_KEY,
			editEntityRecord,
			isStored,
			metaKey,
			postId,
			postType,
			pinPersisted,
			positions,
			recordSelections,
			registry,
		]
	);

	return { blocks, onChange, onInput };
}
