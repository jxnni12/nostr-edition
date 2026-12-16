/**
 * NON-NATIVE OUTPUTS. Everything else in this package is Nostr; these adapters push a
 * rendered EPUB into closed e-reader ecosystems that cannot speak Nostr.
 */
export { fileBaseName, writeFiles } from './files.js';
export { sendToKindle } from './kindle.js';
