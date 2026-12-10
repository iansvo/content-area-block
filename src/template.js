/**
 * The blocks an empty area starts with: one default paragraph.
 *
 * Declared on the block type (src/index.js), which WordPress 7.2+ reads when an
 * area is empty. Earlier cores ignore it, and src/edit.js passes it as the
 * `template` prop there.
 */
export const DEFAULT_TEMPLATE = [ [ 'core/paragraph' ] ];
