import { registerBlockType } from '@wordpress/blocks';

import Edit from './edit';
import metadata from './block.json';
import './filters';
import { DEFAULT_TEMPLATE } from './template';

registerBlockType( metadata.name, {
	edit: Edit,
	save: () => null,
	template: DEFAULT_TEMPLATE,
} );
