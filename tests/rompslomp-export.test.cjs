/* Rompslomp export payload and duplicate-protection regressions. */
'use strict';
process.env.TZ = 'Europe/Amsterdam';
const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const source = fs.readFileSync('app/src/main/assets/rompslomp-export.js', 'utf8');
const context = vm.createContext({ window: {}, Date, Number, String, Math, Map, JSON });
vm.runInContext(source, context);
const api = context.window.WorkClockRompslompExport;
assert(api, 'Rompslomp export helper was not registered');

const day = {
  id: 'day-1', date: '2026-12-07', status: 'confirmed',
  start: '2026-12-07T06:00:00.000Z', // 07:00 local
  stop: '2026-12-07T15:00:00.000Z',  // 16:00 local
  breakMin: 30,
  segments: [{
    id: 'seg-1', projectId: 'proj-1', projectName: 'My Jewelry',
    start: '2026-12-07T06:00:00.000Z', stop: '2026-12-07T15:00:00.000Z'
  }]
};
const mappings = [{
  workClockProjectId: 'proj-1', customerId: '741', customerName: 'My Jewelry B.V.'
}];
let rows = api.buildRows([day], mappings, [], '2026-12-01', '2026-12-31');
assert.equal(rows.length, 1);
assert.equal(rows[0].status, 'new');
assert.equal(rows[0].customerId, '741');
assert.equal(rows[0].netMinutes, 510, '30 minute break must be deducted from 9 hours');
const payload = api.buildHourPayload(rows[0]);
assert.equal(payload.hour.client_id, 741);
assert.equal(payload.hour.project_id, null, 'Hours must be created without a Rompslomp project');
assert.equal(payload.hour.date, '2026-12-07');
assert.equal(payload.hour.started_at, '2026-12-07 07:00:00 +0100');
assert.equal(payload.hour.ended_at, '2026-12-07 15:30:00 +0100', 'Net duration is sent while the original interval stays in the description');
assert.match(payload.hour.description, /My Jewelry/);
assert.match(payload.hour.description, /07:00–16:00/);
assert.match(payload.hour.description, /30 min break deducted/);
const patchPayload = api.buildHourPatchPayload(rows[0]);
assert.equal(Object.hasOwn(patchPayload.hour, 'project_id'), false, 'PATCH must preserve a project assigned manually in Rompslomp');

const splitDay = {
  ...day,
  segments: [
    { id: 'seg-a', projectId: 'proj-a', projectName: 'Project A', start: day.start, stop: '2026-12-07T09:00:00.000Z' },
    { id: 'seg-b', projectId: 'proj-b', projectName: 'Project B', start: '2026-12-07T09:00:00.000Z', stop: day.stop }
  ]
};
const splitRows = api.buildRows([splitDay], [
  { workClockProjectId: 'proj-a', customerId: '1', customerName: 'Customer A' },
  { workClockProjectId: 'proj-b', customerId: '2', customerName: 'Customer B' }
], [], '2026-12-07', '2026-12-07');
assert.equal(splitRows.length, 2);
assert.equal(splitRows[0].pauseMinutes, 10);
assert.equal(splitRows[1].pauseMinutes, 20);
assert.equal(splitRows[0].netMinutes + splitRows[1].netMinutes, 510);

const noMapping = api.buildRows([day], [], [], '2026-12-07', '2026-12-07');
assert.equal(noMapping[0].status, 'unmapped');
const already = api.buildRows([day], mappings, [{
  segmentId: 'seg-1', hourId: '9001', fingerprint: rows[0].fingerprint, status: 'exported'
}], '2026-12-07', '2026-12-07');
assert.equal(already[0].status, 'exported');
const changedMapping = api.buildRows([day], [{
  workClockProjectId: 'proj-1', customerId: '742', customerName: 'New Customer'
}], [{ segmentId: 'seg-1', hourId: '9001', fingerprint: rows[0].fingerprint, status: 'exported' }], '2026-12-07', '2026-12-07');
assert.equal(changedMapping[0].status, 'update', 'Changing the customer mapping must update the existing Rompslomp hour');
const uncertain = api.buildRows([day], mappings, [{ segmentId: 'seg-1', hourId: null, fingerprint: rows[0].fingerprint, status: 'uncertain' }], '2026-12-07', '2026-12-07');
assert.equal(uncertain[0].status, 'uncertain', 'Ambiguous requests must not be sent again automatically');
assert.equal(api.buildRows([{...day,status:'draft'}], mappings, [], '2026-12-01', '2026-12-31').length, 0, 'Unconfirmed days must never be exported');
assert.equal(api.buildRows([day], mappings, [], '2026-12-08', '2026-12-31').length, 0, 'Date filter must be respected');

console.log('Rompslomp export: customer mapping, null project, net break allocation, period filtering and duplicate protection passed.');
