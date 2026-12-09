/* Pure date, rounding, break-allocation and tri-state checks for the export screen. */
'use strict';
const fs=require('node:fs');
const vm=require('node:vm');
const assert=require('node:assert/strict');
const source=fs.readFileSync(require('node:path').join(__dirname,'../app/src/main/assets/rompslomp-export.js'),'utf8');
const window={};
const document={readyState:'loading',addEventListener(){}};
const context=vm.createContext({window,document,Date,Math,Number,String,Object,Array,Map,Set,Promise});
vm.runInContext(source,context,{filename:'rompslomp-export.js'});
const m=window.WorkClockRompslompMath;
assert.equal(m.roundToQuarter(7),0);
assert.equal(m.roundToQuarter(8),15);
assert.equal(m.roundToQuarter(22),15);
assert.equal(m.roundToQuarter(23),30);
assert.deepEqual(Array.from(m.allocateBreakMinutes([240,240],30)),[15,15]);
assert.deepEqual(Array.from(m.allocateBreakMinutes([180,300],30)),[11,19]);
assert.equal(m.allocateBreakMinutes([30,30],90).reduce((a,b)=>a+b,0),60,'Break allocation cannot exceed recorded work time');
assert.equal(m.parentState(0,3),'unchecked');
assert.equal(m.parentState(3,3),'checked');
assert.equal(m.parentState(1,3),'mixed');
// A failed native save must never erase the only copy of a pasted API token.
const failedInput={value:'example-personal-api-token-123456'};
const failedSave=m.persistTokenInput(failedInput,{rompslompSaveToken:()=>false});
assert.equal(failedSave.saved,false);
assert.equal(failedInput.value,'example-personal-api-token-123456');
const throwingInput={value:'example-personal-api-token-123456'};
const throwingSave=m.persistTokenInput(throwingInput,{rompslompSaveToken:()=>{throw new Error('keystore unavailable');}});
assert.equal(throwingSave.saved,false);
assert.equal(throwingInput.value,'example-personal-api-token-123456');
const invalidInput={value:'token with spaces'};
assert.equal(m.persistTokenInput(invalidInput,{rompslompSaveToken:()=>true}).reason,'format');
assert.equal(invalidInput.value,'token with spaces');
const successfulInput={value:'example-personal-api-token-123456'};
assert.equal(m.persistTokenInput(successfulInput,{rompslompSaveToken:token=>token==='example-personal-api-token-123456'}).saved,true);
assert.equal(successfulInput.value,'','Only a confirmed native save may clear the token field.');
for(const date of [new Date(2026,0,1,12),new Date(2026,12-1,31,12),new Date(2027,0,1,12),new Date(2027,5,15,12)]){
  const value=m.weekValue(date);
  const monday=m.weekStart(value);
  assert(monday instanceof Date || Object.prototype.toString.call(monday)==='[object Date]');
  assert.equal(m.weekValue(monday),value,'ISO week conversion must round-trip');
  assert.equal(monday.getDay(),1,'Week selection must resolve to Monday');
}
console.log('Rompslomp export: nearest-quarter rounding, proportional break allocation, tri-state selection, ISO week ranges and safe API-token save handling passed.');