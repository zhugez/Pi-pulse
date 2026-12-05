import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
	GeminiWebError,
	safeWebError,
	getFriendlyModelId,
	getFriendlyModelName,
	parseBootstrap,
	decodeWebFrames,
	parseModelCatalog,
	type WebModel,
} from '../extensions/gemini-web/protocol.ts';

test('GeminiWebError: produces fixed safe messages and codes without secret leakage', () => {
  const err = new GeminiWebError('auth');
  assert.equal(err.code, 'auth');
  assert.equal(err.name, 'GeminiWebError');
  assert.match(err.message, /authentication failed/i);
  assert.equal(safeWebError(err), err.message);

  const httpErr = new GeminiWebError('http', 403);
  assert.equal(httpErr.status, 403);
  assert.match(httpErr.message, /403/);
  assert.equal(safeWebError(httpErr), httpErr.message);

  // Unknown generic errors stay safe
  assert.equal(safeWebError(new Error('Sensitive database credentials leak!')), 'Gemini Web operation failed.');
  assert.equal(safeWebError(new Error('This operation was aborted by caller')), 'Operation was aborted.');
});

test('parseBootstrap: extracts tokens, handles escapes, and provides defaults', () => {
  // Standard object format
  const html1 = '<html><script>window.WIZ_global_data = {"SNlM0e":"sec_tok_123","cfb2h":"b_456","FdrFJe":"sid_789","TuX5cc":"fr"};</script></html>';
  const boot1 = parseBootstrap(html1);
  assert.equal(boot1.at, 'sec_tok_123');
  assert.equal(boot1.buildLabel, 'b_456');
  assert.equal(boot1.sessionId, 'sid_789');
  assert.equal(boot1.language, 'fr');

  // Fallback array format and escaped quotes
  const html2 = 'var data = [\\"SNlM0e\\",\\"tok\\\\\\\"escaped\\\\\\\"\\"];';
  const boot2 = parseBootstrap(html2);
  assert.equal(boot2.at, 'tok\\"escaped\\"');
  assert.equal(boot2.buildLabel, '');
  assert.equal(boot2.sessionId, '');
  assert.equal(boot2.language, 'en');

  // Missing or empty token throws auth error
  assert.throws(() => parseBootstrap('<html>no token here</html>'), (err: any) => err instanceof GeminiWebError && err.code === 'auth');
  assert.throws(() => parseBootstrap('{"SNlM0e":""}'), (err: any) => err instanceof GeminiWebError && err.code === 'auth');
});

test('decodeWebFrames: handles XSSI guard, multiline roots, and numeric length framing', () => {
  // Empty or whitespace-only
  assert.deepEqual(decodeWebFrames(")]}'\n\n"), []);
  assert.deepEqual(decodeWebFrames(''), []);

  // Multiple un-prefixed roots
  const unPrefixed = ")]}'\n[[\"wrb.fr\",null,\"p1\"]]\n[[\"wrb.fr\",null,\"p2\"]]\n";
  const frames1 = decodeWebFrames(unPrefixed);
  assert.equal(frames1.length, 2);
  assert.deepEqual(frames1[0], [['wrb.fr', null, 'p1']]);
  assert.deepEqual(frames1[1], [['wrb.fr', null, 'p2']]);

  // Multiline JSON roots
  const multiline = ")]}'\n[\n  [\"wrb.fr\",\n   null,\n   \"p1\"\n  ]\n]\n";
  const frames2 = decodeWebFrames(multiline);
  assert.equal(frames2.length, 1);
  assert.deepEqual(frames2[0], [['wrb.fr', null, 'p1']]);

  // Numeric length framing with UTF-8 multibyte characters (Unicode / emoji)
  const unicodePayload = JSON.stringify([['wrb.fr', null, 'こんにちは 🚀 Earth 🌍']]);
  const byteLen = Buffer.byteLength(unicodePayload, 'utf8');
  const lengthFramed = `)]}'\n${byteLen}\n${unicodePayload}\n`;
  const frames3 = decodeWebFrames(lengthFramed);
  assert.equal(frames3.length, 1);
  assert.deepEqual(frames3[0], [['wrb.fr', null, 'こんにちは 🚀 Earth 🌍']]);

  // Dummy length numbers in test fixtures (interleaved framing numbers)
  const fixture = `)]}'\n\n42\n[["wrb.fr","other-rpc","[]"]]\n${byteLen}\n${unicodePayload}\n12\n[["di",0]]\n`;
  const frames4 = decodeWebFrames(fixture);
  assert.equal(frames4.length, 3);
  assert.deepEqual(frames4[0], [['wrb.fr', 'other-rpc', '[]']]);
  assert.deepEqual(frames4[1], [['wrb.fr', null, 'こんにちは 🚀 Earth 🌍']]);
  assert.deepEqual(frames4[2], [['di', 0]]);

  // Truncated frame throws protocol error
  assert.throws(() => decodeWebFrames(')]}\'\n100\n[["wrb.fr",'), (err: any) => err instanceof GeminiWebError && err.code === 'protocol');
  assert.throws(() => decodeWebFrames(')]}\'\n[["wrb.fr", "unclosed'), (err: any) => err instanceof GeminiWebError && err.code === 'protocol');
  assert.throws(() => decodeWebFrames(')]}\'\n[invalid json]'), (err: any) => err instanceof GeminiWebError && err.code === 'protocol');
});

function makeModelRecord(statusCode: any, tiers: any, caps: any, entries: any[]): unknown {
  const status = new Array(18).fill(null);
  status[14] = statusCode;
  status[15] = entries;
  status[16] = tiers;
  status[17] = caps;
  return [['wrb.fr', 'otAQ7b', JSON.stringify(status), null, null, null, 'generic']];
}

test('parseModelCatalog: parses account models, validates status and capacity flags, and deduplicates', () => {
  const entries = [
    ['model-flash', 'Fast', null, null, null, null, null, null, null, 1, null, 'Gemini 2.0 Flash', null, null, null, null, null, 1],
    ['model-pro', 'Pro', null, null, null, null, null, null, null, 3, null, 'Gemini 1.5 Pro', null, null, null, null, null, 3],
    ['model-flash', 'Fast Dupe', null, null, null, null, null, null, null, 1, null, 'Gemini 2.0 Flash', null, null, null, null, null, 1],
  ];

  // Tier 21 -> capacity 1, capacityField 13
  const frames1 = [makeModelRecord(1000, [21], [], entries)];
  const catalog1 = parseModelCatalog(frames1);
  assert.equal(catalog1.length, 2);
  assert.equal(catalog1[0].id, 'model-flash');
  assert.equal(catalog1[0].name, 'Gemini 2.0 Flash');
  assert.equal(catalog1[0].capacity, 1);
  assert.equal(catalog1[0].capacityField, 13);
  assert.equal(catalog1[0].modelNumber, 1);
  assert.equal(catalog1[1].id, 'model-pro');
  assert.equal(catalog1[1].modelNumber, 3);

  // Capability 115 -> capacity 4, capacityField 12
  const frames2 = [makeModelRecord(1000, [], [115], entries)];
  const catalog2 = parseModelCatalog(frames2);
  assert.equal(catalog2[0].capacity, 4);
  assert.equal(catalog2[0].capacityField, 12);

  // Default capacity -> 1, 12
  const frames3 = [makeModelRecord(1000, [], [], entries)];
  const catalog3 = parseModelCatalog(frames3);
  assert.equal(catalog3[0].capacity, 1);
  assert.equal(catalog3[0].capacityField, 12);

  // Status not 1000 throws auth error
  assert.throws(() => parseModelCatalog([makeModelRecord(2000, [], [], entries)]), (err: any) => err instanceof GeminiWebError && err.code === 'auth');

  // RPC rejection at index 5 throws auth error
  const rejectedRecord = [['wrb.fr', 'otAQ7b', '[]', null, null, [2]]];
  assert.throws(() => parseModelCatalog([rejectedRecord]), (err: any) => err instanceof GeminiWebError && err.code === 'auth');

  // Empty catalog throws model error
  assert.throws(() => parseModelCatalog([makeModelRecord(1000, [], [], [])]), (err: any) => err instanceof GeminiWebError && err.code === 'model');
});

test('model naming: user-observed pairs, existing Gemini prefix, reorder collision determinism, and fallbacks', () => {
  // Four user-observed discovered pairs
  const m1: WebModel = { id: '8c46e95b1a07cecc', name: '3.5 Flash-Lite', capacity: 1, capacityField: 13, modelNumber: 1 };
  const m2: WebModel = { id: '56fdd199312815e2', name: '3.8 Flash', capacity: 1, capacityField: 13, modelNumber: 1 };
  const m3: WebModel = { id: 'e6fa609c3fa255c0', name: '3.1 Pro', capacity: 1, capacityField: 13, modelNumber: 1 };
  const m4: WebModel = { id: '95a4c0abcba24364', name: '4 Argon', capacity: 1, capacityField: 13, modelNumber: 1 };

  const catalog = [m1, m2, m3, m4];

  // 1. User-observed discovered pairs map to expected friendly IDs and display names
  assert.equal(getFriendlyModelId(m1, catalog), 'gemini-3.5-flash-lite');
  assert.equal(getFriendlyModelName(m1), 'Gemini 3.5 Flash-Lite');

  assert.equal(getFriendlyModelId(m2, catalog), 'gemini-3.8-flash');
  assert.equal(getFriendlyModelName(m2), 'Gemini 3.8 Flash');

  assert.equal(getFriendlyModelId(m3, catalog), 'gemini-3.1-pro');
  assert.equal(getFriendlyModelName(m3), 'Gemini 3.1 Pro');

  assert.equal(getFriendlyModelId(m4, catalog), 'gemini-4-argon');
  assert.equal(getFriendlyModelName(m4), 'Gemini 4 Argon');

  // 2. Existing Gemini prefix in name is NOT duplicated
  const mPrefixed: WebModel = { id: 'abcd1234ef', name: 'Gemini 3.8 Flash', capacity: 1, capacityField: 13, modelNumber: 1 };
  assert.equal(getFriendlyModelName(mPrefixed), 'Gemini 3.8 Flash');
  assert.equal(getFriendlyModelId(mPrefixed, [mPrefixed]), 'gemini-3.8-flash');

  // 3. Collision resolution: entire raw ID is preserved injectively so models sharing first 8 chars are distinct
  const dupA: WebModel = { id: '1111222233334444', name: '3.8 Flash', capacity: 1, capacityField: 13, modelNumber: 1 };
  const dupB: WebModel = { id: '11112222aaaaaaaa', name: '3.8 Flash', capacity: 1, capacityField: 13, modelNumber: 1 };

  const catalogOrder1 = [dupA, dupB];
  const catalogOrder2 = [dupB, dupA];

  const idA1 = getFriendlyModelId(dupA, catalogOrder1);
  const idB1 = getFriendlyModelId(dupB, catalogOrder1);

  const idA2 = getFriendlyModelId(dupA, catalogOrder2);
  const idB2 = getFriendlyModelId(dupB, catalogOrder2);

  // Both orders yield identical deterministic IDs!
  assert.equal(idA1, idA2);
  assert.equal(idB1, idB2);
  assert.notEqual(idA1, idB1);
  assert.equal(idA1, 'gemini-3.8-flash-1111222233334444');
  assert.equal(idB1, 'gemini-3.8-flash-11112222aaaaaaaa');

  // 4. Missing or non-ASCII-only name falls back to raw ID deterministically
  const mNonAscii: WebModel = { id: 'aabbccdd1122', name: '???', capacity: 1, capacityField: 13, modelNumber: 1 };
  assert.equal(getFriendlyModelId(mNonAscii, [mNonAscii]), 'gemini-aabbccdd1122');
  assert.equal(getFriendlyModelName(mNonAscii), 'Gemini aabbccdd1122');

  const mEmpty: WebModel = { id: 'eeff00112233', name: '', capacity: 1, capacityField: 13, modelNumber: 1 };
  assert.equal(getFriendlyModelId(mEmpty, [mEmpty]), 'gemini-eeff00112233');
  assert.equal(getFriendlyModelName(mEmpty), 'Gemini eeff00112233');
});
