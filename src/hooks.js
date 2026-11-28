/**
 * WordPress dependencies
 */
import { useSelect, useDispatch, useRegistry } from '@wordpress/data';
import { store as coreStore, useEntityId } from '@wordpress/core-data';
import { useBlockEditContext } from '@wordpress/block-editor';
import {
	useCallback,
	useContext,
	createContext,
	useMemo,
	useEffect,
	useRef,
	useState,
} from '@wordpress/element';
import {
	parse,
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
// text remains authoritative, but the caret may no longer map to a block.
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
		[ postType, postId, metaKey, BLOCKS_KEY ]
	);
	const [ localBlocks, setLocalBlocks ] = useState( () => storedBlocks );

	// The cache keeps the controlled tree stable across unrelated renders;
	// selecting the primitive string detects meta edits even when core-data
	// reuses its record/meta object.

	// The last blocks this editor wrote, with the markup they serialized to.
	const written = useRef( { content: null, blocks: null } );

	// Save clears `_blocks` from entity edits, but undo can still reach any
	// previously saved markup. Retain its original block objects and IDs
	// (see `cacheBlocks` for what is kept and for how long).
	const history = useRef( { inputs: new Map(), pinned: new Map() } );

	// Pin the persisted markup on load and after every save. The tree is
	// whatever the cache holds for it: written just before the save, or
	// parsed on load by the render path below.
	useEffect( () => {
		const blocks = cachedBlocks( history.current, persisted );
		if ( persisted && blocks ) {
			cacheBlocks( history.current, persisted, blocks, { pin: true } );
		}
	}, [ persisted ] );

	const acknowledged = useRef( new WeakSet() );
	const dispatched = useRef( new WeakSet() );
	const registry = useRegistry();
	// Do not memoize this choice: undo may change the live entity between
	// renders with the same captured content/localBlocks dependencies. Block
	// references remain stable because the cache is keyed by markup.
	const blocks = ( () => {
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
	useEffect( () => {
		if (
			localBlocks &&
			( storedBlocks === localBlocks ||
				( acknowledged.current.has( localBlocks ) &&
					__unstableSerializeAndClean( localBlocks ) !== content ) )
		) {
			setLocalBlocks( null );
		}
	}, [ storedBlocks, localBlocks, content ] );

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
			written.current = { content: serializedContent, blocks: newBlocks };
			// A persistent change starts an undo level: keep it for undo.
			cacheBlocks( history.current, serializedContent, newBlocks, {
				pin: true,
				snapshot: true,
			} );

			// Set local blocks immediately for UI responsiveness
			setLocalBlocks( newBlocks );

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
		},
		[
			BLOCKS_KEY,
			blocks,
			editEntityRecord,
			isStored,
			metaKey,
			postId,
			postType,
			__unstableCreateUndoLevel,
		]
	);

	const onInput = useCallback(
		( newBlocks, options ) => {
			const serializedContent = __unstableSerializeAndClean( newBlocks );
			if ( isStored( serializedContent ) ) {
				return;
			}
			written.current = { content: serializedContent, blocks: newBlocks };
			cacheBlocks( history.current, serializedContent, newBlocks, {
				snapshot: true,
			} );

			// Set local blocks immediately for UI responsiveness
			setLocalBlocks( newBlocks );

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
		[ BLOCKS_KEY, editEntityRecord, isStored, metaKey, postId, postType ]
	);

	return { blocks, onChange, onInput };
}
