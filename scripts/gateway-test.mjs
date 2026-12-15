import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import vm from 'node:vm';

const code = await readFile('apps_script/Code.gs', 'utf8');
const secret = 'a'.repeat(48);
const sid = '0'.repeat(8) + '-0000-4000-8000-000000000001';
const eventId = '0'.repeat(8) + '-0000-4000-8000-000000000002';
const requestId = '0'.repeat(8) + '-0000-4000-8000-000000000003';
const ts = '2026-12-07T00:00:00.000Z';
const later = '2026-12-07T00:01:30.000Z';

function mock({ busy = false, brokenSheet = '' } = {}) {
  let access = 0;
  let releases = 0;
  const sheets = new Map();
  const scope = vm.createContext({
    PropertiesService: { getScriptProperties: () => ({ getProperty: name => name === 'GATEWAY_SECRET' ? secret : 'test-sheet' }) },
    SpreadsheetApp: { openById: id => {
      assert.equal(id, 'test-sheet');
      access++;
      return { getSheetByName: name => sheets.get(name) };
    }, flush() {} },
    LockService: { getScriptLock: () => ({ tryLock: () => !busy, releaseLock: () => { releases++; } }) },
    ContentService: { createTextOutput: text => ({ setMimeType: () => text }), MimeType: { JSON: 'application/json' } },
  });
  vm.runInContext(code, scope);
  const headers = JSON.parse(vm.runInContext('JSON.stringify(TABLES)', scope));
  headers.Config = vm.runInContext('CONFIG_COLUMNS.join(" ")', scope);
  const state = {};
  for (const [name, text] of Object.entries(headers)) {
    const fields = text.split(' ');
    if (name === brokenSheet) fields[0] = 'wrong_header';
    const store = [fields];
    if (name === 'Config') store.push(['ai_enabled', false, 'bool', '', '', '']);
    state[name] = store;
    sheets.set(name, {
      getLastRow: () => store.length, getLastColumn: () => fields.length,
      getMaxRows: () => 1000,
      getRange(row, col, n, m) {
        return {
          getValues: () => Array.from({ length: n }, (_, y) => Array.from({ length: m }, (_, x) => store[row - 1 + y]?.[col - 1 + x] ?? '')),
          setValues(values) {
            for (let y = 0; y < n; y++) {
              const dest = store[row - 1 + y] ?? [];
              for (let x = 0; x < m; x++) dest[col - 1 + x] = values[y][x];
              store[row - 1 + y] = dest;
            }
          },
        };
      },
    });
  }
  return { state, call: (action, params, credential = secret) => JSON.parse(scope.doPost({
    postData: { contents: JSON.stringify({ action, secret: credential, ...params }) },
  })), access: () => access, releases: () => releases };
}

const item = (table, row) => ({ table, row });
const session = item('Sessions', { session_id: sid, started_at: ts, last_activity_at: ts, ended_at: '', status: 'local_test_active' });
const event = item('Events', { event_id: eventId, session_id: sid, timestamp: ts, caption: ' =1+1', event_type: 'ai_applied' });
const request = item('AI_Requests', { request_id: requestId, session_id: sid, timestamp: ts, status: 'ok', latency_ms: 25 });
const visit = item('Gramapuma', { visit_id: eventId, session_id: sid, started_at: ts, ended_at: '', status: 'local_test_active' });
const error = item('Errors', { error_id: eventId, session_id: sid, timestamp: ts, error_code: 'test' });

test('gateway authenticates before touching any sheet and reads Config without modifying it', () => {
  const mockGateway = mock();
  assert.deepEqual(mockGateway.call('get_config', {}, 'wrong'), { ok: false, error: 'auth' });
  assert.equal(mockGateway.access(), 0);
  assert.deepEqual(mockGateway.call('ping', {}), { ok: true, data: { gateway: 'thundercat-v1' } });
  assert.deepEqual(mockGateway.call('get_config', {}), { ok: true, data: { ai_enabled: false } });
  assert.equal(mockGateway.state.Config.length, 2);
});

test('batch covers all five data sheets, rejects formulas as formulas and retries without duplicates', () => {
  const g = mock();
  const items = [session, event, request, visit, error];
  for (let i = 0; i < 2; i++) assert.deepEqual(g.call('write_batch', { items }), { ok: true, data: { accepted: 5 } });
  for (const row of items) assert.equal(g.state[row.table].length, 2);
  assert.equal(g.state.Events[1][g.state.Events[0].indexOf('caption')], "' =1+1");
  assert.equal(g.releases(), 2);
});

test('upserts session/visit once and clips an older active update after a confirmed end', () => {
  const g = mock();
  g.call('write_batch', { items: [session, visit] });
  const endSession = item('Sessions', { ...session.row, ended_at: later, last_activity_at: later, status: 'local_test_ended' });
  const endVisit = item('Gramapuma', { ...visit.row, ended_at: later, status: 'local_test_complete' });
  for (const items of [[endSession, endVisit], [session, visit]]) g.call('write_batch', { items });
  for (const table of ['Sessions', 'Gramapuma']) {
    assert.equal(g.state[table].length, 2);
    assert.equal(g.state[table][1][g.state[table][0].indexOf('ended_at')], later);
  }
});

test('marks a model response stale on the original row', () => {
  const g = mock();
  g.call('write_batch', { items: [request] });
  const rejected = item('AI_Requests', { ...request.row, status: 'rejected', fallback_reason: 'stale' });
  g.call('write_batch', { items: [rejected] });
  g.call('write_batch', { items: [request] });
  assert.equal(g.state.AI_Requests.length, 2);
  assert.equal(g.state.AI_Requests[1][g.state.AI_Requests[0].indexOf('fallback_reason')], 'stale');
});

test('bad operations, types, sheet schemas and contention do not write', () => {
  const g = mock();
  assert.equal(g.call('write_batch', { items: [item('Dashboard', {})] }).error, 'invalid_request');
  assert.equal(g.call('write_batch', { items: [item('AI_Requests', { ...request.row, latency_ms: 'huge' })] }).error, 'invalid_request');
  assert.equal(g.call('write_batch', { items: Array(51).fill(session) }).error, 'invalid_request');
  assert.equal(g.state.Sessions.length, 1);
  const locked = mock({ busy: true });
  assert.equal(locked.call('write_batch', { items: [session] }).error, 'busy');
  const broken = mock({ brokenSheet: 'Events' });
  assert.equal(broken.call('write_batch', { items: [session, event] }).error, 'sheet_schema');
  assert.equal(broken.state.Sessions.length, 1);
});

