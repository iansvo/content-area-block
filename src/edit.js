/**
 * WordPress dependencies
 */
import { __, sprintf } from '@wordpress/i18n';
import { useSelect, useRegistry } from '@wordpress/data';
import { store as editorStore } from '@wordpress/editor';
import { parse, getBlockTypes } from '@wordpress/blocks';
import {
	useBlockProps,
	useInnerBlocksProps,
	useBlockEditingMode,
	store as blockEditorStore,
	Warning,
	InspectorControls,
	__experimentalUseBlockPreview as useBlockPreview, // eslint-disable-line @wordpress/no-unsafe-wp-apis
} from '@wordpress/block-editor';
import {
	useCallback,
	useLayoutEffect,
	useMemo,
	useReducer,
} from '@wordpress/element';
import {
	TextControl,
	FormTokenField,
	PanelBody,
	Notice,
	SelectControl,
} from '@wordpress/components';
import { useEntityProp } from '@wordpress/core-data';

import { DEFAULT_TEMPLATE } from './template';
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

/**
 * Whether this core applies a block type's own `template` when an inner blocks
 * area is empty. `undefined` until observed once; then true or false for the
 * rest of the page load, so only the first empty area ever probes.
 *
 * WordPress 7.2 deprecated the `template` prop of useInnerBlocksProps in favour
 * of a `template` declared in the block type settings, and logs a deprecation
 * every time the prop is passed. Earlier cores ignore a block type's template,
 * so there the prop is the only way. No version number is compared and no core
 * internals are inspected: core is asked to do it, and what it did is observed.
 *
 * Core applies a template in a microtask queued from a layout effect of
 * useInnerBlocksProps. Our probe effect runs after it in the same commit, so
 * its microtask runs after core's. If an empty area still has no blocks then,
 * this core does not read the block type's template.
 */
let coreAppliesBlockTypeTemplate;

/**
 * Whether the area must pass the (deprecated on 7.2+) `template` prop itself.
 *
 * @param {string}  clientId Block client id.
 * @param {boolean} isEmpty  Whether the area has no blocks to show.
 * @return {boolean} True when the prop is needed.
 */
function useTemplatePropFallback( clientId, isEmpty ) {
	const registry = useRegistry();
	const [ , rerender ] = useReducer( ( n ) => n + 1, 0 );

	useLayoutEffect( () => {
		if ( coreAppliesBlockTypeTemplate !== undefined || ! isEmpty ) {
			return;
		}
		let cancelled = false;
		window.queueMicrotask( () => {
			if ( cancelled || coreAppliesBlockTypeTemplate !== undefined ) {
				return;
			}
			const applied =
				registry.select( blockEditorStore ).getBlocks( clientId )
					.length > 0;
			coreAppliesBlockTypeTemplate = applied;
			if ( ! applied ) {
				rerender();
			}
		} );
		return () => {
			cancelled = true;
		};
		// A probe is only ever armed by the mount that first sees an empty area.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [] );

	return coreAppliesBlockTypeTemplate === false;
}

function EditableContent( { clientId, context = {}, attributes = {} } ) {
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
	const needsTemplateProp = useTemplatePropFallback(
		clientId,
		! blocks?.length
	);
	const innerBlocksProps = useInnerBlocksProps( blockProps, {
		value: blocks,
		onInput,
		onChange,
		allowedBlocks:
			allowedBlocksList.length > 0 ? allowedBlocksList : undefined,
		// Only where core ignores the block type's template (see above).
		template:
			needsTemplateProp && ! blocks?.length
				? DEFAULT_TEMPLATE
				: undefined,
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
	clientId,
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
					clientId={ clientId }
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
							__next40pxDefaultSize
							__nextHasNoMarginBottom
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
