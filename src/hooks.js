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
	const editedRecord = useSelect(
		( select ) => {
			const { getEditedEntityRecord } = select( 'core' );

			return getEditedEntityRecord( 'postType', postType, postId );
		},
		[ postType, postId ]
	);
	const { meta } = editedRecord;
	const content = useMemo( () => meta?.[ metaKey ] || '', [ meta, metaKey ] );
	const [ localBlocks, setLocalBlocks ] = useState(
		() => editedRecord?.[ BLOCKS_KEY ]
	);

	// Depend on the stable `content` string and the stored blocks array — NOT
	// the whole `editedRecord`, which `getEditedEntityRecord` hands back as a
	// new reference on nearly every render. Depending on it re-ran
	// `parse( content )` on each interaction, minting fresh inner-block
	// clientIds that orphaned the current selection (WP 7.0 symptom: inner
	// blocks visible in List View but impossible to select or edit).
	const storedBlocks = editedRecord?.[ BLOCKS_KEY ];

	// The last blocks this editor wrote, with the markup they serialized to.
	const written = useRef( { content: null, blocks: null } );

	// The blocks shown while there is no `_blocks` edit, with that markup: the
	// persisted baseline. Unlike core's transient `blocks` edit, `_blocks` is
	// sent with the save and cleared from edits when the response arrives, so
	// the first edit after loading or saving records an unset `_blocks` as its
	// undo state. Undoing it restores only the meta string; handing back these
	// same objects keeps the client IDs the undone selection refers to, so core
	// (7.1+) puts the caret back. A re-parse minted new IDs: the caret was
	// lost, typing went into the discarded tree and Enter threw in core's
	// keydown handler. After a save the baseline is the blocks just written,
	// which also keeps the block being edited (and the caret) on save.
	const baseline = useRef( { content: null, blocks: null } );

	const blocks = useMemo( () => {
		// If we have local blocks from a recent edit, use those
		if ( localBlocks ) {
			return localBlocks;
		}
		// Otherwise use stored blocks
		if ( storedBlocks ) {
			return storedBlocks;
		}
		if ( content ) {
			if ( content !== baseline.current.content ) {
				baseline.current =
					content === written.current.content
						? written.current
						: { content, blocks: parse( content ) };
			}
			return baseline.current.blocks;
		}
		return EMPTY_ARRAY;
	}, [ localBlocks, storedBlocks, content ] );

	const { editEntityRecord, __unstableCreateUndoLevel } =
		useDispatch( coreStore );

	// The block editor keeps its change handlers in a ref that is updated only
	// after a render, so a keystroke can arrive at the previous render's
	// callback. Compare against the live record, never this render's `content`:
	// a stale copy made Backspace-after-a-keystroke look like "no change".
	const registry = useRegistry();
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
		if ( localBlocks && storedBlocks === localBlocks ) {
			setLocalBlocks( null );
		}
	}, [ storedBlocks, localBlocks ] );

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
		},
		[ BLOCKS_KEY, editEntityRecord, isStored, metaKey, postId, postType ]
	);

	return { blocks, onChange, onInput };
}
