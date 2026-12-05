import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
	GeminiWebError,
	buildDiscoveryRequest,
	buildGenerateRequest,
	type WebSession,
	type WebModel,
	type WebThinkingLevel,
} from '../extensions/gemini-web/protocol.ts';

test('buildDiscoveryRequest: constructs exact wire URL and headers for slot 0 and slot N', () => {
  const session: WebSession = {
    at: 'token_abc',
    buildLabel: 'bl_123',
    sessionId: 'sid_456',
    language: 'en',
    authUser: 0,
    generationId: 'gen_uuid_789',
  };

  const req0 = buildDiscoveryRequest(session, 10001);
  assert.equal(req0.method, 'POST');
  assert.match(req0.url, /^https:\/\/gemini\.google\.com\/u\/0\/_\/BardChatUi\/data\/batchexecute\?/);
  assert.match(req0.url, /rpcids=otAQ7b/);
  assert.match(req0.url, /source-path=%2Fu%2F0%2Fapp/);
  assert.match(req0.url, /_reqid=10001/);
  assert.match(req0.url, /bl=bl_123/);
  assert.match(req0.url, /f\.sid=sid_456/);

  // Selector header has length 17, 1 at 0, [4,5,6,8] at 8, generationId at 16
  const selector = JSON.parse(req0.headers['x-goog-ext-525001261-jspb']);
  assert.equal(selector.length, 17);
  assert.equal(selector[0], 1);
  assert.deepEqual(selector[8], [4, 5, 6, 8]);
  assert.equal(selector[16], 'gen_uuid_789');
  assert.equal(req0.headers['x-goog-ext-73010989-jspb'], '[0]');

  // Form body contains at and generic otAQ7b req
  assert.match(req0.body, /at=token_abc/);
  assert.match(req0.body, /f\.req=/);

  // Invalid authUser throws protocol error
  assert.throws(() => buildDiscoveryRequest({ ...session, authUser: -1 }, 10001), (err: any) => err instanceof GeminiWebError && err.code === 'protocol');
  assert.throws(() => buildDiscoveryRequest({ ...session, authUser: 1.5 }, 10001), (err: any) => err instanceof GeminiWebError && err.code === 'protocol');
});

test('buildGenerateRequest: constructs exact 81-slot payload, model header offset, and auxiliary headers', () => {
  const session: WebSession = {
    at: 'token_abc',
    buildLabel: 'bl_123',
    sessionId: 'sid_456',
    language: 'en',
    authUser: 2,
    generationId: 'gen_uuid_789',
  };

  const model12: WebModel = {
    id: 'models/gemini-2.0-flash',
    name: 'Gemini 2.0 Flash',
    capacity: 2,
    capacityField: 12,
    modelNumber: 1,
  };

  const req12 = buildGenerateRequest(session, model12, { prompt: 'Hello world' }, 'req_uuid_001', 20002);
  assert.equal(req12.method, 'POST');
  assert.match(req12.url, /^https:\/\/gemini\.google\.com\/u\/2\/_\/BardChatUi\/data\/assistant\.lamda\.BardFrontendService\/StreamGenerate\?/);
  assert.match(req12.url, /at=token_abc/);

  // Model header for capacityField 12 (offset 0 -> length 17)
  const header12 = JSON.parse(req12.headers['x-goog-ext-525001261-jspb']);
  assert.equal(header12.length, 17);
  assert.equal(header12[0], 1);
  assert.equal(header12[4], 'models/gemini-2.0-flash');
  assert.equal(header12[7], 0);
  assert.deepEqual(header12[8], [4, 5, 6, 8]);
  assert.equal(header12[11], 2); // capacity at capacityField - 1
  assert.equal(header12[14], 1); // modelNumber
  assert.equal(header12[15], 1); // default thinking wire value 1
  assert.equal(header12[16], 'gen_uuid_789');

  // Request ID header [requestId, 1]
  assert.equal(req12.headers['x-goog-ext-525005358-jspb'], JSON.stringify(['req_uuid_001', 1]));
  assert.equal(req12.headers['x-goog-ext-73010989-jspb'], '[0]');
  assert.equal(req12.headers['x-goog-ext-73010990-jspb'], '[0,0,0]');

  // Body: outer [null, JSON.stringify(inner)] with inner length 81
  const formParams = new URLSearchParams(req12.body);
  assert.equal(formParams.get('at'), 'token_abc');
  const outer = JSON.parse(formParams.get('f.req')!);
  assert.equal(outer[0], null);
  const inner = JSON.parse(outer[1]);
  assert.equal(inner.length, 81);
  assert.deepEqual(inner[0], ['Hello world']);
  assert.deepEqual(inner[1], ['en']);
  assert.deepEqual(inner[2], ['', '', '', null, null, null, null, null, null, '']);
  assert.equal(inner[45], 1); // temporary flag
  assert.equal(inner[59], 'req_uuid_001');
  assert.equal(inner[79], 1); // modelNumber
  assert.equal(inner[80], 1); // thinking default wire value

  // Test capacityField 13 (offset 1 -> length 18)
  const model13: WebModel = {
    id: 'models/gemini-1.5-pro',
    name: 'Gemini 1.5 Pro',
    capacity: 1,
    capacityField: 13,
    modelNumber: 3,
  };
  const req13 = buildGenerateRequest(session, model13, { prompt: 'Hello pro' }, 'req_uuid_002', 20003);
  const header13 = JSON.parse(req13.headers['x-goog-ext-525001261-jspb']);
  assert.equal(header13.length, 18);
  assert.equal(header13[12], 1); // capacity at capacityField - 1 (index 12)
  assert.equal(header13[15], 3); // modelNumber at 14 + offset (index 15)
  assert.equal(header13[16], 1); // thinking default wire value at 15 + offset (index 16)
  assert.equal(header13[17], 'gen_uuid_789'); // generationId at 16 + offset (index 17)
});

test('buildGenerateRequest: wire levels for low/medium/high, capacityField 12 and 13, and rejection of unsupported levels', () => {
  const session: WebSession = {
    at: 'token_abc',
    buildLabel: 'bl_123',
    sessionId: 'sid_456',
    language: 'en',
    authUser: 0,
    generationId: 'gen_uuid_789',
  };

  const levels: Array<{ level: WebThinkingLevel | undefined; wire: number }> = [
    { level: undefined, wire: 1 },
    { level: 'low', wire: 1 },
    { level: 'medium', wire: 4 },
    { level: 'high', wire: 2 },
  ];

  for (const capacityField of [12, 13] as const) {
    const model: WebModel = {
      id: 'models/gemini-thinking-test',
      name: 'Gemini Thinking Test',
      capacity: 3,
      capacityField,
      modelNumber: 7,
    };
    const offset = capacityField - 12;
    const headerLevelIndex = 15 + offset;

    for (const { level, wire } of levels) {
      const req = buildGenerateRequest(
        session,
        model,
        { prompt: 'Testing thinking' },
        'req_test_uuid',
        10001,
        level,
      );

      // Verify header index 15 + offset
      const header = JSON.parse(req.headers['x-goog-ext-525001261-jspb']);
      assert.equal(header[headerLevelIndex], wire);
      assert.equal(header[4], model.id);
      assert.equal(header[14 + offset], model.modelNumber);
      assert.equal(header[capacityField - 1], model.capacity);
      assert.equal(header[16 + offset], session.generationId);

      // Verify body inner[80]
      const formParams = new URLSearchParams(req.body);
      const outer = JSON.parse(formParams.get('f.req')!);
      const inner = JSON.parse(outer[1]);
      assert.equal(inner[80], wire);
      assert.equal(inner[79], model.modelNumber);
      assert.equal(inner[59], 'req_test_uuid');
      assert.deepEqual(inner[0], ['Testing thinking']);
    }
  }

  // Unsupported levels are rejected before generation
  const modelStd: WebModel = {
    id: 'models/gemini-std',
    name: 'Gemini Std',
    capacity: 1,
    capacityField: 12,
    modelNumber: 1,
  };
  for (const badLevel of ['off', 'none', 'minimal', 'xhigh', 'max', 'deep_think', 'invalid']) {
    assert.throws(
      () =>
        buildGenerateRequest(
          session,
          modelStd,
          { prompt: 'Bad' },
          'req_bad',
          10002,
          badLevel as any,
        ),
      (err: any) => err instanceof GeminiWebError && err.code === 'unsupported',
    );
  }
});
