/** @jest-environment jsdom */
/* eslint-env jest */
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { useMetaBlockEditor } from '../../src/hooks';

jest.mock( '@wordpress/element', () => jest.requireActual( 'react' ), {
	virtual: true,
} );
jest.mock(
	'@wordpress/core-data',
	() => ( { store: 'core', useEntityId: () => 1 } ),
	{ virtual: true }
);
jest.mock(
	'@wordpress/block-editor',
	() => ( {
		store: 'editor',
		useBlockEditContext: () => ( { clientId: 'area' } ),
	} ),
	{ virtual: true }
);
jest.mock(
	'@wordpress/data',
	() => ( {
		useRegistry: () => mockRegistry,
		useSelect: ( select ) => select( mockRegistry.select ),
		useDispatch: () => ( {
			editEntityRecord: mockEdit,
			__unstableCreateUndoLevel: jest.fn(),
		} ),
	} ),
	{ virtual: true }
);
jest.mock(
	'@wordpress/blocks',
	() => ( {
		parse: () => [],
		__unstableSerializeAndClean: ( blocks ) => mockSerialize( blocks ),
	} ),
	{ virtual: true }
);

const paragraph = ( clientId, text = 'text' ) => ( {
	clientId,
	name: 'core/paragraph',
	attributes: { content: text },
	innerBlocks: [],
} );
const group = ( clientId, ...innerBlocks ) => ( {
	clientId,
	name: 'core/group',
	innerBlocks,
} );
// Like core, an empty tree serializes to the empty string.
const mockSerialize = ( blocks ) =>
	blocks.length
		? JSON.stringify(
				blocks.map( ( block ) => [
					block.name,
					block.attributes?.content,
					mockSerialize( block.innerBlocks ),
				] )
		  )
		: '';
const point = ( clientId, offset, attributeKey = 'content' ) => ( {
	clientId,
	attributeKey,
	offset,
} );
const range = ( selectionStart, selectionEnd = selectionStart ) => ( {
	selectionStart,
	selectionEnd,
} );
const outside = paragraph( 'outside' );
let record, live, current, root, controls;
const resetSelection = jest.fn();
const mockEdit = ( kind, type, id, edits ) => {
	record = { ...record, ...edits, meta: { ...record.meta, ...edits.meta } };
};
function find( blocks, id ) {
	for ( const block of blocks ) {
		const found =
			block.clientId === id ? block : find( block.innerBlocks, id );
		if ( found ) {
			return found;
		}
	}
}
const getBlocks = ( id = '' ) => {
	if ( id === 'area' ) {
		return live;
	}
	return id === ''
		? [ outside, ...live ]
		: find( live, id )?.innerBlocks || [];
};
const stores = {
	core: { getEditedEntityRecord: () => record, getEntityRecord: () => null },
	editor: {
		getBlocks,
		getBlockOrder: ( id ) =>
			getBlocks( id ).map( ( block ) => block.clientId ),
		getBlockName: ( id ) => find( getBlocks(), id )?.name,
		getSelectionStart: () => current.selectionStart,
		getSelectionEnd: () => current.selectionEnd,
	},
};
const mockRegistry = {
	select: ( store ) => stores[ store ],
	subscribe: () => () => {},
	dispatch: () => ( { resetSelection } ),
};
function Area( { metaKey } ) {
	controls = useMetaBlockEditor( {
		attributes: { metaKey },
		context: { postType: 'post' },
	} );
	return null;
}
const render = ( metaKey = 'first' ) =>
	act( () => root.render( createElement( Area, { metaKey } ) ) );
function remember( blocks, selection, incoming ) {
	record = {
		meta: { first: mockSerialize( blocks ) },
		first_blocks: blocks,
		selection,
	};
	live = blocks;
	render();
	// Render again after handing the initial tree over to the entity store.
	render();
	controls.onChange( [ paragraph( 'edited', 'new text' ) ], {
		selection: incoming,
	} );
	live = record.first_blocks;
	render();
	resetSelection.mockClear();
}
function restore(
	blocks,
	selection,
	{ visible = blocks, metaKey = 'first' } = {}
) {
	record = {
		meta: { [ metaKey ]: mockSerialize( blocks ) },
		[ `${ metaKey }_blocks` ]: blocks,
		selection,
	};
	live = visible;
	render( metaKey );
}

beforeEach( () => {
	window.IS_REACT_ACT_ENVIRONMENT = true;
	current = range( point( 'elsewhere', 0 ) );
	resetSelection.mockClear();
	root = createRoot( document.createElement( 'div' ) );
} );
afterEach( () => act( () => root.unmount() ) );

test( 'a missing intermediate index cannot send the selection to the document root', () => {
	const original = [
		paragraph( 'first' ),
		group( 'group', paragraph( 'nested' ) ),
	];
	const selection = range( point( 'nested', 2 ) );
	remember( original, selection );
	restore(
		[
			paragraph( 'first-new' ),
			group( 'group-new', paragraph( 'nested-new' ) ),
		],
		selection,
		{ visible: [ paragraph( 'first-new' ) ] }
	);
	expect( resetSelection ).not.toHaveBeenCalled();
} );

test( 'a valid path with different live content is not restored', () => {
	const selection = range( point( 'old', 2 ) );
	remember( [ paragraph( 'old' ) ], selection );
	restore( [ paragraph( 'new' ) ], selection, {
		visible: [ paragraph( 'new', 'other text' ) ],
	} );
	expect( resetSelection ).not.toHaveBeenCalled();
} );

test( 'the right block with the wrong offset is corrected', () => {
	const selection = range( point( 'old', 2 ) );
	remember( [ paragraph( 'old' ) ], selection );
	current = range( point( 'new', 1 ) );
	restore( [ paragraph( 'new' ) ], selection );
	expect( resetSelection ).toHaveBeenCalledWith(
		point( 'new', 2 ),
		point( 'new', 2 ),
		null
	);
} );

test( 'a two-block range is restored even when the start already matches', () => {
	const selection = range( point( 'left', 2 ), point( 'right', 3 ) );
	remember( [ paragraph( 'left' ), paragraph( 'right' ) ], selection );
	current = range(
		point( 'left-new', 2 ),
		point( 'right-new', 3, 'caption' )
	);
	restore( [ paragraph( 'left-new' ), paragraph( 'right-new' ) ], selection );
	expect( resetSelection ).toHaveBeenCalledWith(
		point( 'left-new', 2 ),
		point( 'right-new', 3 ),
		null
	);
} );

test( 'a range with an endpoint outside the area must not become a caret', () => {
	const selection = range( point( 'old', 2 ), point( 'outside', 1 ) );
	remember( [ paragraph( 'old' ) ], selection );
	restore( [ paragraph( 'new' ) ], selection );
	expect( resetSelection ).not.toHaveBeenCalled();
} );

test( 'an area selection on a text edit does not inherit the previous caret', () => {
	const before = [ paragraph( 'old' ) ];
	const selection = range( point( 'old', 2 ) );
	remember( before, selection, selection );
	// Recreate a caret on the edited markup and then make an unrelated edit
	// with the area itself selected. No first block was removed.
	const edited = record.first_blocks;
	const editedCaret = range( point( edited[ 0 ].clientId, 2 ) );
	const parent = range( point( 'area', undefined, undefined ) );
	record = { ...record, selection: editedCaret };
	render();
	controls.onChange( [ paragraph( 'edited', 'still the same block' ) ], {
		selection: range( point( 'edited', 3 ) ),
	} );
	const next = record.first_blocks;
	record = { ...record, selection: parent };
	live = next;
	render();
	controls.onChange( [ paragraph( 'edited', 'edited again' ) ] );
	live = record.first_blocks;
	render();
	resetSelection.mockClear();
	restore( next, parent );
	expect( resetSelection ).not.toHaveBeenCalled();
} );

test( 'undo from pending input to a rendered own empty area offers a new array', () => {
	const before = [ paragraph( 'p', 'text' ) ];
	record = {
		meta: { first: mockSerialize( before ) },
		first_blocks: before,
		selection: range( point( 'p', 4 ) ),
	};
	live = before;
	render();
	render();
	// The area is emptied, then saved: save drops the `_blocks` edit.
	const emptied = range( point( 'area', undefined, undefined ) );
	controls.onChange( [], { selection: emptied } );
	live = [];
	render();
	record = { ...record, first_blocks: undefined };
	render();
	const offered = controls.blocks;
	expect( offered ).toEqual( [] );
	// Typing before the deferred render, then undo back to the empty area.
	controls.onInput( [ paragraph( 'b', 'b' ) ], {
		selection: range( point( 'b', 1 ) ),
	} );
	record = { meta: { first: '' }, selection: emptied };
	render();
	expect( controls.blocks ).toEqual( [] );
	expect( controls.blocks ).not.toBe( offered );
} );

test( 'a key switch on the same area must not reuse positions even for identical markup', () => {
	const selection = range( point( 'old', 2 ) );
	remember( [ paragraph( 'old' ) ], selection );
	restore( [ paragraph( 'new' ) ], selection, { metaKey: 'second' } );
	expect( resetSelection ).not.toHaveBeenCalled();
} );
