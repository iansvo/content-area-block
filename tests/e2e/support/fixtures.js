/**
 * Shared Playwright fixtures for the Content Area Block suite.
 *
 * - Every page is guarded: an uncaught page error, a block validation failure
 *   or a block crash boundary fails the test that produced it, whatever the
 *   test itself asserts.
 * - `wp` creates posts, templates, terms and users over REST and deletes them
 *   after the test, so no test depends on another or on run order.
 */
const crypto = require( 'node:crypto' );
const {
	test: base,
	expect,
} = require( '@wordpress/e2e-test-utils-playwright' );

const VALIDATION_PATTERNS = [
	/React (?:error|will try to recreate|caught the following error)/i,
	/Minified React error #\d+/i,
	/CAB-GUARD:/,
	/Block validation failed/i,
	/Block validation:/i,
	/unexpected or invalid content/i,
	// React's development warning for a cascade of nested updates (an effect
	// that sets state on every render). Seen with fast typing before 1.1.0.
	/Maximum update depth exceeded/i,
];

/**
 * Core and theme deprecation notices that are not caused by this plugin.
 * `wp.deprecated` logs "<thing> is deprecated since version X ..." once per
 * message per page load, so any "deprecated" console message fails the test
 * unless it matches an entry below. Allowlist by exact subject, never by a
 * broad pattern, and say whose it is.
 */
const DEPRECATION_PATTERN = /deprecated/i;
const FOREIGN_DEPRECATIONS = [];

const CRASH_TEXT = 'This block has encountered an error';
const INVALID_TEXT = 'This block contains unexpected or invalid content';

/**
 * Attach the guard to a page. Returns an async `check()` to call at teardown.
 *
 * @param {import('@playwright/test').Page} page
 */
/**
 * Uncaught errors that core raises with this plugin deactivated. Exact
 * messages only; anything else still fails the test.
 */
const CORE_NOISE = [
	// WP 6.7 site editor, every load (document.startViewTransition).
	'Transition was skipped. New ViewTransition started',
];

async function guardPage( page ) {
	const problems = [];
	// Runs on every navigation and records transient crash/invalid DOM even if
	// React removes it before teardown. Console reports survive navigation.
	await page.addInitScript(
		( [ crash, invalid ] ) => {
			const seen = new Set();
			const inspect = () => {
				const text = document.body?.innerText || '';
				for ( const marker of [ crash, invalid ] ) {
					if ( text.includes( marker ) && ! seen.has( marker ) ) {
						seen.add( marker );
						console.error( `CAB-GUARD: ${ marker }` );
					}
				}
			};
			new MutationObserver( inspect ).observe( document, {
				subtree: true,
				childList: true,
				characterData: true,
			} );
		},
		[ CRASH_TEXT, INVALID_TEXT ]
	);
	page.on(
		'pageerror',
		( error ) =>
			CORE_NOISE.includes( error.message.trim() ) ||
			problems.push(
				`uncaught page error: ${ error.message }\n${ (
					error.stack || ''
				)
					.split( '\n' )
					.slice( 1, 6 )
					.join( '\n' ) }`
			)
	);
	page.on( 'console', ( message ) => {
		const text = message.text();
		if ( VALIDATION_PATTERNS.some( ( re ) => re.test( text ) ) ) {
			problems.push(
				`block validation (${ message.type() }): ${ text }`
			);
		} else if (
			DEPRECATION_PATTERN.test( text ) &&
			! FOREIGN_DEPRECATIONS.some( ( re ) => re.test( text ) )
		) {
			problems.push( `deprecation (${ message.type() }): ${ text }` );
		}
	} );

	return async function check() {
		if ( page.isClosed() ) {
			return problems;
		}
		for ( const frame of page.frames() ) {
			try {
				const found = await frame.evaluate(
					( [ crash, invalid ] ) => {
						const text = document.body?.innerText || '';
						const out = [];
						if ( text.includes( crash ) ) {
							out.push( `crash boundary: "${ crash }"` );
						}
						if ( text.includes( invalid ) ) {
							out.push( `invalid block warning: "${ invalid }"` );
						}
						const be =
							window.wp?.data?.select?.( 'core/block-editor' );
						if ( be?.getClientIdsWithDescendants ) {
							for ( const id of be.getClientIdsWithDescendants() ) {
								const b = be.getBlock( id );
								if ( b && b.isValid === false ) {
									out.push(
										`block ${ b.name } (${ id }) isValid=false`
									);
								}
							}
						}
						return out;
					},
					[ CRASH_TEXT, INVALID_TEXT ]
				);
				problems.push( ...found );
			} catch {
				// Frame detached or navigating; nothing to inspect.
			}
		}
		return problems;
	};
}

const REST_BASE = {
	post: 'posts',
	page: 'pages',
	cab_nocf: 'cab_nocf',
};

class WpFactory {
	constructor( { requestUtils, browser, baseURL, testInfo } ) {
		this.requestUtils = requestUtils;
		this.browser = browser;
		this.baseURL = baseURL;
		this.uid = `cab${ crypto.randomBytes( 4 ).toString( 'hex' ) }`;
		this.testInfo = testInfo;
		this.cleanups = [];
		this.guards = [];
	}

	rest( options ) {
		return this.requestUtils.rest( options );
	}

	/** Unique, greppable token for this test. */
	token( label ) {
		return `${ label.toUpperCase() }-${ this.uid }`;
	}

	async post( {
		type = 'post',
		title,
		content = '',
		meta = {},
		template,
		status = 'publish',
		password,
		author,
		categories,
		...extra
	} = {} ) {
		const restBase = REST_BASE[ type ] || type;
		const data = {
			title: title || `CAB ${ type } ${ this.uid }`,
			content,
			status,
			meta,
			...extra,
		};
		if ( template !== undefined ) {
			data.template = template;
		}
		if ( password ) {
			data.password = password;
		}
		if ( author ) {
			data.author = author;
		}
		if ( categories ) {
			data.categories = categories;
		}
		const post = await this.rest( {
			method: 'POST',
			path: `/wp/v2/${ restBase }`,
			data,
		} );
		this.cleanups.push( () =>
			this.rest( {
				method: 'DELETE',
				path: `/wp/v2/${ restBase }/${ post.id }`,
				params: { force: true },
			} )
		);
		return post;
	}

	async getPost( id, type = 'post' ) {
		return this.rest( {
			path: `/wp/v2/${ REST_BASE[ type ] || type }/${ id }`,
			params: { context: 'edit' },
		} );
	}

	/**
	 * A custom block template for the active theme, assignable to posts by slug.
	 *
	 * @param {string} content Template block markup.
	 * @param {Object} options
	 */
	async template( content, { slug, title } = {} ) {
		slug = slug || `cab-${ this.uid }-${ this.cleanups.length }`;
		const template = await this.rest( {
			method: 'POST',
			path: '/wp/v2/templates',
			data: {
				slug,
				title: title || slug,
				content,
				status: 'publish',
			},
		} );
		this.cleanups.push( () =>
			this.rest( {
				method: 'DELETE',
				path: `/wp/v2/templates/${ template.id }`,
				params: { force: true },
			} )
		);
		return template;
	}

	async category( name ) {
		const term = await this.rest( {
			method: 'POST',
			path: '/wp/v2/categories',
			data: { name: name || `cab-${ this.uid }` },
		} );
		this.cleanups.push( () =>
			this.rest( {
				method: 'DELETE',
				path: `/wp/v2/categories/${ term.id }`,
				params: { force: true },
			} )
		);
		return term;
	}

	async user( role ) {
		const username = `${ role }-${ this.uid }-${ this.cleanups.length }`;
		const password = `pw-${ this.uid }`;
		const user = await this.rest( {
			method: 'POST',
			path: '/wp/v2/users',
			data: {
				username,
				password,
				email: `${ username }@example.org`,
				roles: [ role ],
			},
		} );
		this.cleanups.push( () =>
			this.rest( {
				method: 'DELETE',
				path: `/wp/v2/users/${ user.id }`,
				params: { force: true, reassign: 1 },
			} )
		);
		return { ...user, username, password };
	}

	/** A logged-in, guarded page for another user, in its own context. */
	async pageAs( user ) {
		const context = await this.browser.newContext( {
			baseURL: this.baseURL,
			storageState: { cookies: [], origins: [] },
		} );
		const page = await context.newPage();
		this.guards.push( await guardPage( page ) );
		await page.goto( '/wp-login.php' );
		await page.locator( '#user_login' ).fill( user.username );
		await page.locator( '#user_pass' ).fill( user.password );
		await page.locator( '#wp-submit' ).click();
		await page.waitForURL( /wp-admin/ );
		this.cleanups.push( () => context.close() );
		return page;
	}

	async cleanup() {
		const errors = [];
		for ( const fn of this.cleanups.reverse() ) {
			try {
				await fn();
			} catch ( error ) {
				errors.push( error );
			}
		}
		if ( errors.length ) {
			throw errors[ 0 ];
		}
	}
}

const test = base.extend( {
	page: async ( { page }, use ) => {
		const check = await guardPage( page );
		await use( page );
		const problems = await check();
		expect( problems, 'page guard: errors raised during the test' ).toEqual(
			[]
		);
	},
	wp: async ( { requestUtils, browser, baseURL }, use, testInfo ) => {
		const factory = new WpFactory( {
			requestUtils,
			browser,
			baseURL,
			testInfo,
		} );
		await use( factory );
		const problems = [];
		for ( const check of factory.guards ) {
			problems.push( ...( await check() ) );
		}
		await factory.cleanup();
		expect(
			problems,
			'page guard (secondary users): errors raised during the test'
		).toEqual( [] );
	},
} );

module.exports = { test, expect, guardPage };
