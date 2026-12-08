const { request } = require( '@playwright/test' );
const { RequestUtils } = require( '@wordpress/e2e-test-utils-playwright' );

module.exports = async function globalSetup( config ) {
	const { baseURL, storageState } = config.projects[ 0 ].use;
	const requestContext = await request.newContext( { baseURL } );
	const requestUtils = new RequestUtils( requestContext, {
		storageStatePath: storageState,
		baseURL,
	} );
	await requestUtils.setupRest();
	await requestUtils.resetPreferences();
	// Create one template before the workers start. A template is tied to
	// the theme by a `wp_theme` term that the first insert creates; on a
	// fresh cell two workers' first inserts race to create it, and the loser
	// cannot read its own template back (6.7: "No templates exist with that
	// id"; 7.2-RC3: a fatal in the templates controller). The term outlives
	// the template.
	const template = await requestUtils.rest( {
		method: 'POST',
		path: '/wp/v2/templates',
		data: {
			slug: 'cab-warmup',
			title: 'cab-warmup',
			content: '<!-- wp:paragraph --><p>warmup</p><!-- /wp:paragraph -->',
			status: 'publish',
		},
	} );
	await requestUtils.rest( {
		method: 'DELETE',
		path: `/wp/v2/templates/${ template.id }`,
		params: { force: true },
	} );
	await requestContext.dispose();
};
