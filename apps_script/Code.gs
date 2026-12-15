// ThunderCat gateway. All operations are authenticated POSTs.
const TABLES = Object.freeze({
  Sessions: 'session_id started_at last_activity_at ended_at duration_seconds language device_type viewport_width viewport_height interactions_count ai_requests_count storm_count gramapuma_count app_version status',
  Events: 'event_id timestamp session_id event_type event_source user_action cat_action previous_state current_state energy hunger mood curiosity irritation playfulness weather target_object decision_source caption details_json',
  AI_Requests: 'request_id timestamp session_id provider model prompt_version trigger context_json available_actions response_raw selected_action selected_target emotion duration_seconds caption_ru caption_en latency_ms input_tokens output_tokens total_tokens status fallback_reason',
  Gramapuma: 'visit_id session_id started_at ended_at duration_seconds trigger_type phrase language cat_state_before cat_reaction irritation_before irritation_after storm_triggered status',
  Errors: 'error_id timestamp session_id request_id source component severity error_code error_message context_json fallback_used app_version',
});
const CONFIG_COLUMNS = 'parameter value data_type category description updated_at'.split(' ');
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/;
const NUMERIC = new Set('duration_seconds viewport_width viewport_height interactions_count ai_requests_count storm_count gramapuma_count energy hunger mood curiosity irritation playfulness latency_ms input_tokens output_tokens total_tokens irritation_before irritation_after'.split(' '));
const BOOL = new Set(['storm_triggered', 'fallback_used']);
const REQUIRED_TIMES = Object.freeze({ Sessions: 'started_at', Events: 'timestamp', AI_Requests: 'timestamp', Gramapuma: 'started_at', Errors: 'timestamp' });

function doPost(e) {
  try {
    const raw = e && e.postData && e.postData.contents;
    if (typeof raw !== 'string' || raw.length > 300000) return response_(false, 'invalid_request');
    let request;
    try { request = JSON.parse(raw); } catch (_) { return response_(false, 'invalid_request'); }
    if (!isObject_(request)) return response_(false, 'invalid_request');
    const props = PropertiesService.getScriptProperties();
    const expected = props.getProperty('GATEWAY_SECRET');
    if (!secretMatches_(request.secret, expected)) return response_(false, 'auth');
    const id = props.getProperty('SPREADSHEET_ID');
    if (!id) return response_(false, 'sheet_schema');
    if (request.action === 'ping') {
      const book = SpreadsheetApp.openById(id);
      verifiedSheet_(book, 'Config', CONFIG_COLUMNS);
      for (const name of Object.keys(TABLES)) verifiedSheet_(book, name, TABLES[name].split(' '));
      return response_(true, { gateway: 'thundercat-v1' });
    }
    if (request.action === 'get_config') return response_(true, readConfig_(SpreadsheetApp.openById(id)));
    if (request.action !== 'write_batch' || !Array.isArray(request.items) ||
        request.items.length < 1 || request.items.length > 50) return response_(false, 'invalid_request');
    const rows = request.items.map(validateRow_);
    const lock = LockService.getScriptLock();
    if (!lock.tryLock(4500)) return response_(false, 'busy');
    try {
      const book = SpreadsheetApp.openById(id);
      writeBatch_(book, rows);
      SpreadsheetApp.flush();
    } finally { lock.releaseLock(); }
    return response_(true, { accepted: rows.length });
  } catch (error) {
    const known = ['invalid_request', 'sheet_schema'];
    return response_(false, known.includes(error.message) ? error.message : 'sheet_io');
  }
}

function isObject_(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function secretMatches_(received, expected) {
  if (typeof received !== 'string' || typeof expected !== 'string' ||
      expected.length < 32 || expected.length > 256 || received.length > 256) return false;
  let diff = received.length ^ expected.length;
  for (let i = 0; i < expected.length; i++) diff |= (received.charCodeAt(i) || 0) ^ expected.charCodeAt(i);
  return diff === 0;
}

function verifiedSheet_(book, name, expected) {
  const sheet = book.getSheetByName(name);
  if (!sheet || sheet.getLastColumn() !== expected.length) throw new Error('sheet_schema');
  const headers = sheet.getRange(1, 1, 1, expected.length).getValues()[0];
  if (new Set(headers).size !== headers.length || !expected.every(key => headers.includes(key))) throw new Error('sheet_schema');
  return { sheet, headers };
}

function readConfig_(book) {
  const { sheet, headers } = verifiedSheet_(book, 'Config', CONFIG_COLUMNS);
  const values = Object.create(null);
  const length = Math.min(300, sheet.getLastRow() - 1);
  if (length < 1) return values;
  const parameter = headers.indexOf('parameter');
  const value = headers.indexOf('value');
  for (const row of sheet.getRange(2, 1, length, headers.length).getValues()) {
    const key = row[parameter];
    const cell = row[value];
    if (typeof key !== 'string' || !/^[a-z][a-z0-9_]{1,60}$/.test(key)) continue;
    if (['boolean', 'number', 'string'].includes(typeof cell) && String(cell).length <= 240) values[key] = cell;
  }
  return values;
}

function validateRow_(item) {
  if (!isObject_(item) || !Object.prototype.hasOwnProperty.call(TABLES, item.table) || !isObject_(item.row)) {
    throw new Error('invalid_request');
  }
  const fields = TABLES[item.table].split(' ');
  const row = item.row;
  if (typeof row[fields[0]] !== 'string' || !UUID.test(row[fields[0]]) ||
      (item.table !== 'Errors' && (typeof row.session_id !== 'string' || !UUID.test(row.session_id))) ||
      typeof row[REQUIRED_TIMES[item.table]] !== 'string' || !TIME.test(row[REQUIRED_TIMES[item.table]]) ||
      (item.table === 'Sessions' && (typeof row.last_activity_at !== 'string' || !TIME.test(row.last_activity_at)))) {
    throw new Error('invalid_request');
  }
  for (const [key, value] of Object.entries(row)) {
    if (!fields.includes(key)) throw new Error('invalid_request');
    if (value === '' || value === null) continue;
    if (NUMERIC.has(key)) {
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1e9) throw new Error('invalid_request');
    } else if (BOOL.has(key)) {
      if (typeof value !== 'boolean') throw new Error('invalid_request');
    } else {
      const limit = key.endsWith('_json') || key === 'response_raw' ? 5000 : key === 'available_actions' ? 1600 : 240;
      if (typeof value !== 'string' || value.length > limit || /[\u0000-\u001f\u007f]/.test(value)) {
        throw new Error('invalid_request');
      }
      if ((key === 'session_id' || key === 'request_id') && !UUID.test(value)) throw new Error('invalid_request');
      if (key.endsWith('_at') && !TIME.test(value)) throw new Error('invalid_request');
    }
  }
  return item;
}

function safeCell_(value) {
  if (typeof value !== 'string') return value == null ? '' : value;
  return /^[\s\u200b\ufeff]*[=+\-@]/.test(value) ? "'" + value : value;
}

function writeBatch_(book, rows) {
  const names = [...new Set(rows.map(item => item.table))];
  const tables = new Map(names.map(name => [name, verifiedSheet_(book, name, TABLES[name].split(' '))]));
  for (const name of names) {
    const { sheet, headers } = tables.get(name);
    const key = TABLES[name].split(' ')[0];
    const ids = headers.indexOf(key) + 1;
    const last = sheet.getLastRow();
    const values = last > 1 ? sheet.getRange(2, ids, last - 1, 1).getValues() : [];
    const index = new Map(values.map((v, i) => [String(v[0]), i + 2]));
    const appended = [];
    for (const item of rows.filter(row => row.table === name)) {
      const row = item.row;
      const data = headers.map(header => safeCell_(row[header]));
      const found = index.get(row[key]);
      if (!found) {
        index.set(row[key], last + 1 + appended.length);
        appended.push(data);
      } else if (name === 'AI_Requests' && ['applied', 'rejected'].includes(row.status)) {
        const range = found <= last ? sheet.getRange(found, 1, 1, headers.length) : null;
        const prior = range ? range.getValues()[0] : appended[found - last - 1];
        const statusColumn = headers.indexOf('status');
        if (prior[statusColumn] !== 'ok') continue;
        if (range) range.setValues([data]);
        else appended[found - last - 1] = data;
      } else if (name === 'Sessions' || name === 'Gramapuma') {
        const range = found <= last ? sheet.getRange(found, 1, 1, headers.length) : null;
        const current = range ? range.getValues()[0] : appended[found - last - 1];
        const end = headers.indexOf('ended_at');
        const lastActivity = headers.indexOf('last_activity_at');
        if (current[end] && !row.ended_at) continue;
        if (lastActivity >= 0 && asTime_(current[lastActivity]) > asTime_(row.last_activity_at)) continue;
        if (range) range.setValues([data]);
        else appended[found - last - 1] = data;
      }
    }
    if (appended.length) {
      const extra = last + appended.length - sheet.getMaxRows();
      if (extra > 0) sheet.insertRowsAfter(sheet.getMaxRows(), extra);
      sheet.getRange(last + 1, 1, appended.length, headers.length).setValues(appended);
    }
  }
}

function asTime_(value) {
  return value instanceof Date ? value.toISOString() : String(value || '');
}

function response_(ok, value) {
  return ContentService.createTextOutput(JSON.stringify(ok ? { ok: true, data: value } : { ok: false, error: value }))
    .setMimeType(ContentService.MimeType.JSON);
}

