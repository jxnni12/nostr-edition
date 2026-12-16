/**
 * Test helpers: an in-memory NIP-01 relay, throwaway-key fixtures and a local-key signer.
 * Fixture keys are derived from public seed strings. Never use any of this with real keys.
 */
export { MockRelay } from './mock-relay.js';
export type { MockRelayOptions } from './mock-relay.js';
export { buildFixtures, fixtureKey, fixturePubkey, FIXTURE_NOW } from './fixtures.js';
export type { FixtureSet } from './fixtures.js';
export { LocalKeySigner } from './signer.js';
