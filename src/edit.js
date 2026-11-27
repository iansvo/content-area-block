/**
 * WordPress dependencies
 */
import { __, sprintf } from '@wordpress/i18n';
import { useSelect } from '@wordpress/data';
import { store as editorStore } from '@wordpress/editor';
import { parse, getBlockTypes } from '@wordpress/blocks';
import {
	useBlockProps,
	useInnerBlocksProps,
	useBlockEditingMode,
	Warning,
	InspectorControls,
	__experimentalUseBlockPreview as useBlockPreview, // eslint-disable-line @wordpress/no-unsafe-wp-apis
} from '@wordpress/block-editor';
import { useCallback, useMemo } from '@wordpress/element';
import {
	TextControl,
	FormTokenField,
	PanelBody,
	Notice,
	SelectControl,
} from '@wordpress/components';
import { useEntityProp } from '@wordpress/core-data';

import {
	useNoRecursiveRenders,
	useCanEditEntity,
	useMetaBlockEditor,
} from './hooks';

const blockFilterTypes = [
	{
		value: 'allow',
		label: __( 'Allow', 'content-area-block' ),
	},
	{
		value: 'disallow',
		label: __( 'Disallow', 'content-area-block' ),
	},
];

function ReadOnlyContent( {
	parentLayout,
	layoutClassNames,
	userCanEdit,
	postType,
	postId,
	metaKey,
	tagName: TagName = 'div',
} ) {
	// The area previews its own meta field, never the post's content.
	const [ meta ] = useEntityProp( 'postType', postType, 'meta', postId );
	const raw = userCanEdit && metaKey ? meta?.[ metaKey ] : undefined;
	const blockProps = useBlockProps( { className: layoutClassNames } );
	const blocks = useMemo( () => {
		return typeof raw === 'string' && raw ? parse( raw ) : [];
	}, [ raw ] );
	const blockPreviewProps = useBlockPreview( {
		blocks,
		props: blockProps,
		layout: parentLayout,
	} );

	if ( userCanEdit ) {
		/*
		 * Rendering the block preview using the raw content blocks allows for
		 * block support styles to be generated and applied by the editor.
		 *
		 * The preview using the raw blocks can only be presented to users with
		 * edit permissions for the post to prevent potential exposure of private
		 * block content.
		 */
		return <div { ...blockPreviewProps }></div>;
	}

	/*
	 * Users who cannot edit the post get no preview: the meta is only exposed
	 * in the REST edit context, and there is no rendered form of it for them.
	 */
	return (
		<TagName { ...blockProps }>
			{ __( 'Content Area', 'content-area-block' ) }
		</TagName>
	);
}

function EditableContent( { context = {}, attributes = {} } ) {
	const {
		allowedBlocks = [],
		disallowedBlocks = [],
		blockFilter = 'allow',
	} = attributes;
	const { blocks, onChange, onInput } = useMetaBlockEditor( {
		attributes,
		context,
	} );

	const allowedBlocksList = useMemo( () => {
		const blockTypes = getBlockTypes();
		const filterMode =
			blockFilter === 'allow' && Array.isArray( allowedBlocks )
				? 'allow'
				: 'disallow';

		let list =
			filterMode === 'allow'
				? allowedBlocks
				: blockTypes.map( ( { name } ) => name );

		list =
			blockFilter === 'disallow'
				? list.filter(
						( blockType ) =>
							! disallowedBlocks.includes( blockType )
				  )
				: list;

		// Always ensure paragraph is available
		if ( list.length > 0 && ! list.includes( 'core/paragraph' ) ) {
			list = [ 'core/paragraph', ...list ];
		}

		return list;
	}, [ blockFilter, allowedBlocks, disallowedBlocks ] );

	const blockProps = useBlockProps();
	const innerBlocksProps = useInnerBlocksProps( blockProps, {
		value: blocks,
		onInput,
		onChange,
		allowedBlocks:
			allowedBlocksList.length > 0 ? allowedBlocksList : undefined,
		template: ! blocks?.length ? [ [ 'core/paragraph' ] ] : undefined,
	} );

	return <div { ...innerBlocksProps } />;
}

function Content( props ) {
	const {
		context: { queryId, postType, postId } = {},
		attributes: { metaKey } = {},
	} = props;
	const isDescendentOfQueryLoop = Number.isFinite( queryId );
	const userCanEdit = useCanEditEntity( 'postType', postType, postId );
	const isEditable = userCanEdit && ! isDescendentOfQueryLoop;

	return isEditable ? (
		<EditableContent { ...props } />
	) : (
		<ReadOnlyContent
			userCanEdit={ userCanEdit }
			postType={ postType }
			postId={ postId }
			metaKey={ metaKey }
		/>
	);
}

function Placeholder( { metaKey = '' } ) {
	const blockProps = useBlockProps();
	return (
		<div { ...blockProps }>
			<p>
				{ metaKey
					? sprintf(
							// Translators: %s is the metaKey attribute value.
							__(
								'Post Content from meta_key: %s',
								'content-area-block'
							),
							metaKey
					  )
					: __(
							'Set a meta key to pull blocks from.',
							'content-area-block'
					  ) }
			</p>
		</div>
	);
}

function RecursionError() {
	const blockProps = useBlockProps();
	return (
		<div { ...blockProps }>
			<Warning>
				{ __(
					'Block cannot be rendered inside itself.',
					'content-area-block'
				) }
			</Warning>
		</div>
	);
}

export default function ContentAreaEdit( {
	context,
	attributes,
	setAttributes,
} ) {
	const {
		metaKey,
		allowedBlocks = [],
		disallowedBlocks = [],
		blockFilter = 'allow',
	} = attributes;
	const { postId, postType } = useSelect( ( select ) => {
		return {
			postId: select( editorStore ).getCurrentPostId(),
			postType: select( editorStore ).getCurrentPostType(),
		};
	} );
	const editingMode = useBlockEditingMode();
	const [ hasAlreadyRendered, RecursionProvider ] =
		useNoRecursiveRenders( postId );

	const isValidPostId = 'number' === typeof postId && postId;

	const handleMetaKeyChange = useCallback(
		function handleMetaKeyChange( value ) {
			setAttributes( { metaKey: value } );
		},
		[ setAttributes ]
	);

	const handleAllowedBlocksChange = useCallback(
		function handleAllowedBlocksChange( value ) {
			setAttributes( { allowedBlocks: value } );
		},
		[ setAttributes ]
	);

	const handleDisallowedBlocksChange = useCallback(
		function handleDisallowedBlocksChange( value ) {
			setAttributes( { disallowedBlocks: value } );
		},
		[ setAttributes ]
	);

	const blockSuggestions = useMemo( () => {
		const blockTypes = getBlockTypes();
		return blockTypes.map( ( block ) => block.name );
	}, [] );

	if ( isValidPostId && postType && hasAlreadyRendered ) {
		return <RecursionError />;
	}

	const showControls = editingMode === 'default';

	return (
		<RecursionProvider>
			{ isValidPostId && postType ? (
				<Content
					context={ context }
					attributes={ attributes }
					postId={ postId }
					postType={ postType }
				/>
			) : (
				<Placeholder metaKey={ metaKey } />
			) }
			<InspectorControls>
				{ showControls ? (
					<PanelBody
						title={ __(
							'Content Area Settings',
							'content-area-block'
						) }
					>
						<TextControl
							__next40pxDefaultSize
							__nextHasNoMarginBottom
							value={ metaKey }
							onChange={ handleMetaKeyChange }
							label={ __( 'Meta Key', 'content-area-block' ) }
						/>
						<SelectControl
							value={ blockFilter }
							onChange={ ( newValue ) =>
								setAttributes( { blockFilter: newValue } )
							}
							label={ __(
								'Block Filter Type',
								'content-area-block'
							) }
							options={ blockFilterTypes }
						/>
						{ blockFilter === 'allow' && (
							<FormTokenField
								__next40pxDefaultSize
								__nextHasNoMarginBottom
								value={ allowedBlocks }
								onChange={ handleAllowedBlocksChange }
								suggestions={ blockSuggestions }
								label={ __(
									'Allowed Blocks',
									'content-area-block'
								) }
							/>
						) }
						{ blockFilter === 'disallow' && (
							<FormTokenField
								__next40pxDefaultSize
								__nextHasNoMarginBottom
								value={ disallowedBlocks }
								onChange={ handleDisallowedBlocksChange }
								suggestions={ blockSuggestions }
								label={ __(
									'Disallowed Blocks',
									'content-area-block'
								) }
							/>
						) }
					</PanelBody>
				) : (
					<PanelBody opened={ true }>
						<Notice isDismissible={ false } status="warning">
							<h2 style={ { marginBlockStart: 0 } }>
								{ __(
									'Content Only Mode',
									'content-area-block'
								) }
							</h2>
							{ __(
								'Edit the template to change settings for this block.',
								'content-area-block'
							) }
						</Notice>
					</PanelBody>
				) }
			</InspectorControls>
		</RecursionProvider>
	);
}
