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
const nativeSource=fs.readFileSync(require('node:path').join(__dirname,'../app/src/main/java/nl/workclock/app/RompslompApi.kt'),'utf8');
const activitySource=fs.readFileSync(require('node:path').join(__dirname,'../app/src/main/java/nl/workclock/app/MainActivity.kt'),'utf8');
assert(activitySource.includes('fun rompslompSaveToken(token: String): String'), 'Android bridge must return the detailed save result code.');
assert(!nativeSource.includes('Log.'), 'Token save handling must not add diagnostic logging.');
for (const code of ['RSP-001','RSP-002','RSP-101','RSP-102','RSP-103','RSP-104','RSP-105','RSP-106','RSP-107','RSP-108','RSP-109','RSP-110','RSP-199']) {
  assert(nativeSource.includes(`\"${code}\"`),`Native save result is missing ${code}`);
  assert(Object.hasOwn(m.TOKEN_SAVE_MESSAGES,code),`Friendly UI message mapping is missing for ${code}`);
}
const readMethod=nativeSource.slice(nativeSource.indexOf('private fun readTokenResult'),nativeSource.indexOf('private fun loadKeyStore'));
assert(!readMethod.includes('createSecretKey'), 'Reading a token must never generate a replacement encryption key.');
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
// Every save failure has a stable, source-searchable code and keeps the token in the field.
const sampleToken='example-personal-api-token-123456';
for (const code of ['RSP-101','RSP-102','RSP-103','RSP-104','RSP-105','RSP-106','RSP-107','RSP-108','RSP-109','RSP-110','RSP-199']) {
  const input={value:sampleToken};
  const result=m.persistTokenInput(input,{rompslompSaveToken:()=>code});
  assert.equal(result.saved,false,`${code} must be treated as a failed save`);
  assert.equal(result.code,code,`${code} must be preserved for the user-facing message`);
  assert.equal(input.value,sampleToken,`${code} must not clear the only copy of the token`);
  assert(m.tokenSaveMessage(code).startsWith(`[${code}] `),`${code} must appear before its friendly message`);
}
const throwingInput={value:sampleToken};
const throwingSave=m.persistTokenInput(throwingInput,{rompslompSaveToken:()=>{throw new Error('keystore unavailable');}});
assert.equal(throwingSave.saved,false);
assert.equal(throwingSave.code,'RSP-199');
assert.equal(throwingInput.value,sampleToken);
const invalidInput={value:'token with spaces'};
assert.equal(m.persistTokenInput(invalidInput,{rompslompSaveToken:()=> 'OK'}).code,'RSP-002');
assert.equal(invalidInput.value,'token with spaces');
const emptyInput={value:''};
assert.equal(m.persistTokenInput(emptyInput,{rompslompSaveToken:()=> 'OK'}).code,'RSP-001');
const successfulInput={value:sampleToken};
assert.equal(m.persistTokenInput(successfulInput,{rompslompSaveToken:token=>token===sampleToken ? 'OK' : 'RSP-199'}).saved,true);
assert.equal(successfulInput.value,'','Only a confirmed native save may clear the token field.');
for(const date of [new Date(2026,0,1,12),new Date(2026,12-1,31,12),new Date(2027,0,1,12),new Date(2027,5,15,12)]){
  const value=m.weekValue(date);
  const monday=m.weekStart(value);
  assert(monday instanceof Date || Object.prototype.toString.call(monday)==='[object Date]');
  assert.equal(m.weekValue(monday),value,'ISO week conversion must round-trip');
  assert.equal(monday.getDay(),1,'Week selection must resolve to Monday');
}
console.log('Rompslomp export: nearest-quarter rounding, proportional break allocation, tri-state selection, ISO week ranges and safe API-token save handling passed.');