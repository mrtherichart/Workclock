/* Standalone regression checks for the in-app Weekstaat, using built-in Node modules only. */
const fs=require("node:fs");
const vm=require("node:vm");
const assert=require("node:assert/strict");
const html=fs.readFileSync("app/src/main/assets/index.html","utf8");
const scripts=["app.js","navigation.js"].map(name=>fs.readFileSync("app/src/main/assets/"+name,"utf8"));
for(const [index,script] of scripts.entries())new vm.Script(script,{filename:`workclock-inline-${index}.js`});
assert(html.includes('id="weekSheetPanel"'));
assert(html.includes('id="weekTableBody"'));
assert(html.includes('id="weekRoundQuarter"'), "Weekstaat must offer an independent quarter-hour rounding switch");
assert(html.includes('id="weekBreakNote"'), "Weekstaat must remind users that breaks are already deducted");
assert(html.includes('id="manualExtraHours"'), "Day editor must allow adding time to the finish");
for(const col of ["dag","datum","van","tot","pauze","totaal","zakelijke km"])assert(html.includes('>'+col+'</th>'));
const source=scripts[0];
const marker="let weekSheetMode=";
const start=source.indexOf(marker),end=source.indexOf("function renderHistory(){",start);
const helperStart=source.indexOf("function effectiveDayStop(");
const helperEnd=source.indexOf("\n",helperStart);
const recordedStart=source.indexOf("function recordedSegments(",helperEnd);
const recordedEnd=source.indexOf("\n",recordedStart);
const segmentsStart=source.indexOf("function effectiveSegments(",recordedEnd);
const segmentsEnd=source.indexOf("\n",segmentsStart);
assert(start!==-1&&end>start,"Weekstaat calculations must exist");
assert(helperStart!==-1&&helperEnd>helperStart&&recordedStart!==-1&&recordedEnd>recordedStart&&segmentsStart!==-1&&segmentsEnd>segmentsStart,"Effective finish helpers must exist");
const state={history:[],currentDay:null};
const elements=new Map();
function element(id){
  if(!elements.has(id))elements.set(id,{textContent:"",innerHTML:"",disabled:false,
    classList:{toggle(){}},setAttribute(){}});
  return elements.get(id);
}
const context=vm.createContext({
  state, Date,Intl,Map,Set,Math,Number,String,Array,uiText:value=>value,
  localStorage:{getItem:()=>null,setItem:()=>{}},
  window:{},
  esc:value=>String(value).replace(/[&<>"\x27]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;", "\x27":"&#039;"}[c])),
  localDateKey:d=>[d.getFullYear(),String(d.getMonth()+1).padStart(2,"0"),String(d.getDate()).padStart(2,"0")].join("-"),
  fmtTime:iso=>new Date(iso).toISOString().slice(11,16),
  $:selector=>element(selector.slice(1))
});
vm.runInContext(source.slice(helperStart,helperEnd)+"\n"+source.slice(recordedStart,recordedEnd)+"\n"+source.slice(segmentsStart,segmentsEnd)+"\n"+source.slice(start,end),context,{filename:"weekstaat.js"});
const run=expr=>vm.runInContext(expr,context);
const info=date=>run(`isoWeekData(mondayOfWeek(new Date(${JSON.stringify(date)})))`);
assert.equal(info("2026-09-28T12:00:00").week,40);
assert.equal(info("2025-12-29T12:00:00").year,2026);
assert.equal(info("2025-12-29T12:00:00").week,1);
assert.equal(info("2021-01-01T12:00:00").year,2020);
assert.equal(info("2021-01-01T12:00:00").week,53);
assert.equal(run("weekKm(46)"),"46");
assert.equal(run("weekKm(46.25)"),"46.3");
assert.equal(run("weekDuration(390)"),"6u30");
const make=(date,start,stop,pause=30,km=46)=>({
  date,start:date+"T"+start+":00",stop:stop?date+"T"+stop+":00":null,
  breakMin:pause,status:stop?"confirmed":"draft",
  commuteOut:km===null?null:{km:km/2},commuteBack:km===null?null:{km:km/2},
  segments:stop?[{projectName:"My Jewelry Marseille"}]:[]
});
state.history.push(
 make("2026-09-28","07:00","16:00"),
 make("2026-09-29","08:00","15:00"),
 make("2026-10-01","07:00","16:00"),
 make("2026-10-02","07:00","16:00")
);
run('weekSheetAnchor=mondayOfWeek(new Date(2026,8,28,12));renderWeekSheet()');
assert.equal(element("weekHeading").textContent,"Week 40");
assert.equal(element("weekTotalHours").textContent,"32u00");
assert.equal(element("weekTotalKm").textContent,"184");
assert.equal((element("weekTableBody").innerHTML.match(/<tr /g)||[]).length,7);
assert.match(element("weekTableBody").innerHTML,/<td>ma<\/td><td>28-09-26<\/td><td>07:00<\/td><td>16:00<\/td><td>0:30<\/td><td>8u30<\/td><td>46<\/td>/);
assert.match(element("weekTableBody").innerHTML,/<td>wo<\/td><td>30-09-26<\/td><td>—<\/td>/);
assert.match(element("weekProjects").textContent,/My Jewelry Marseille/);
state.currentDay=make("2026-10-16","07:00",null);
run('weekSheetAnchor=mondayOfWeek(new Date(2026,9,16,12));renderWeekSheet()');
assert.match(element("weekTableBody").innerHTML,/<td>vr\*<\/td><td>16-10-26<\/td><td>07:00<\/td><td>—<\/td>/);
assert.equal(element("weekTotalHours").textContent,"—");
state.currentDay=null;
state.history.push(make("2026-09-28","17:00","19:00",0,0));
run('weekSheetAnchor=mondayOfWeek(new Date(2026,8,28,12));renderWeekSheet()');
assert.equal(element("weekTotalHours").textContent,"34u00");
assert.equal(element("weekTotalKm").textContent,"184");

// Weekstaat quarter-hour rounding can be switched independently and affects both displayed times and totals.
state.history=[{...make("2026-09-28","07:07","16:08",30,0),extraMinutes:60}];
run('weekRoundQuarter=true;weekProjectFilter="";weekSheetAnchor=mondayOfWeek(new Date(2026,8,28,12));renderWeekSheet()');
assert.match(element("weekTableBody").innerHTML,/<td>ma<\/td><td>28-09-26<\/td><td>07:00<\/td><td>17:15<\/td><td>0:30<\/td><td>9u45<\/td>/);
assert.equal(element("weekTotalHours").textContent,"9u45");
assert.equal(element("weekRoundQuarter").checked,true);
assert.match(element("weekBreakNote").textContent,/already deducted/);
run('weekRoundQuarter=false;renderWeekSheet()');
assert.match(element("weekTableBody").innerHTML,/<td>ma<\/td><td>28-09-26<\/td><td>07:07<\/td><td>17:08<\/td><td>0:30<\/td><td>9u31<\/td>/);
assert.equal(element("weekTotalHours").textContent,"9u31");
assert.equal(element("weekRoundQuarter").checked,false);
// Extra time extends only the final project section, and project-filter totals include it.
state.history=[{id:"split",...make("2026-09-28","07:07","16:08",60,0),extraMinutes:60,segments:[
  {id:"a",projectName:"Project A",start:"2026-09-28T07:07:00",stop:"2026-09-28T12:00:00"},
  {id:"b",projectName:"Project B",start:"2026-09-28T12:00:00",stop:"2026-09-28T16:08:00"}
]}];
run('weekRoundQuarter=true;weekProjectFilter="Project B";renderWeekSheet()');
assert.match(element("weekTableBody").innerHTML,/<td>ma<\/td><td>28-09-26<\/td><td>12:00<\/td><td>17:15<\/td>/);
assert.equal(element("weekTotalHours").textContent,"4u47");
assert.equal(run('effectiveDayStop({stop:"2026-09-28T16:08:00.000Z",extraMinutes:60})'),"2026-09-28T17:08:00.000Z");

// Break allocation follows the unrounded recorded segment lengths, matching the Rompslomp export.
state.history=[{id:"allocation",...make("2026-09-28","07:06","16:08",60,0),extraMinutes:0,segments:[
  {id:"raw-a",projectName:"Raw A",start:"2026-09-28T07:06:00",stop:"2026-09-28T12:00:00"},
  {id:"raw-b",projectName:"Raw B",start:"2026-09-28T12:00:00",stop:"2026-09-28T16:08:00"}
]}];
run('weekRoundQuarter=true;weekProjectFilter="Raw A";renderWeekSheet()');
assert.match(element("weekTableBody").innerHTML,/<td>ma<\/td><td>28-09-26<\/td><td>07:00<\/td><td>12:00<\/td><td>0:33<\/td><td>4u27<\/td>/);


console.log("Weekstaat: inline JavaScript, ISO weeks, rounding toggle, break reminder, extra finish time, rows, totals, draft, kilometres and project tests passed.");
