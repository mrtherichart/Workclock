
(() => {
"use strict";
const $=s=>document.querySelector(s);
const uiText=s=>window.WorkClockI18n?.t(s) || s;
const STORAGE_KEY="workclock-v4";
const PREVIOUS_KEYS=["workclock-v3","workclock-prototype-v1"];
const RHYTHM_KEY="workclock-first-run-hints-v1";
const RHYTHM_STARTED_KEY="workclock-first-run-started-v1";
const RHYTHM_SKIP_PLACE_KEY="workclock-first-run-skip-place-v1";
// Existing installations stay unchanged. Only a fresh installation receives tips.
let rhythmMode=(()=>{
  try{
    const saved=localStorage.getItem(RHYTHM_KEY);
    if(["active","dismissed","completed"].includes(saved)){
      if(saved==="active"&&!localStorage.getItem(RHYTHM_STARTED_KEY))
        localStorage.setItem(RHYTHM_STARTED_KEY,String(Date.now()));
      return saved;
    }
    const returning=!!localStorage.getItem(STORAGE_KEY)||PREVIOUS_KEYS.some(k=>!!localStorage.getItem(k));
    const mode=returning?"completed":"active";
    localStorage.setItem(RHYTHM_KEY,mode);
    if(mode==="active")localStorage.setItem(RHYTHM_STARTED_KEY,String(Date.now()));
    return mode;
  }catch(e){return "completed"}
})();
const HOLD_MS=1200;
const HOLD_MOVE_PX=10;
const OSRM_ENDPOINT="https://router.project-osrm.org/route/v1/driving/";
const DEFAULT_SETTINGS={automationDays:[1,2,3,4,5],startFrom:"05:00",startUntil:"11:30",finishFrom:"13:00",finishUntil:"21:00",defaultRadius:150,routingProvider:"osrm",orsKey:"",strongReminders:false};
let state=loadState();
let currentPosition=null,editingLocationId=null,timerInterval=null;
let pendingProjectAction=null;
let manualEditDayId=null;
let manualSegmentDraft=[];
let manualOriginalTimestamps=null;
const activeHoldCancels=new Set();
window.addEventListener("scroll",()=>{for(const cancel of [...activeHoldCancels])cancel();},{passive:true});

function uid(prefix="id"){if(globalThis.crypto?.randomUUID)return `${prefix}-${crypto.randomUUID()}`;return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2,9)}`}
function nowISO(){return new Date().toISOString()}
function deepCopy(x){return JSON.parse(JSON.stringify(x))}
function localDateKey(d=new Date()){const p=n=>String(n).padStart(2,"0");return `${d.getFullYear()}-${p(d.getMonth()+1)}-${p(d.getDate())}`}
function localDateTime(dateStr,timeStr){if(!dateStr||!timeStr)return null;const [y,m,d]=dateStr.split("-").map(Number),[hh,mm]=timeStr.split(":").map(Number),x=new Date(y,m-1,d,hh,mm,0,0);return Number.isFinite(x.getTime())?x:null}
function timeValue(v){if(!v)return "";const d=v instanceof Date?v:new Date(v),p=n=>String(n).padStart(2,"0");return `${p(d.getHours())}:${p(d.getMinutes())}`}
function parseTime(s){const [h,m]=String(s).split(":").map(Number);return h*60+m}
function minutesOfDay(d=new Date()){return d.getHours()*60+d.getMinutes()}
function inWindow(date,from,to){const n=minutesOfDay(date),a=parseTime(from),b=parseTime(to);return n>=a&&n<=b}
function fmtTime(v){if(!v)return "—";const d=v instanceof Date?v:new Date(v);return d.toLocaleTimeString(window.WorkClockI18n?.locale || undefined, {hour:"2-digit",minute:"2-digit",hourCycle:"h23"})}
function fmtDate(v){const d=v instanceof Date?v:new Date(v);return d.toLocaleDateString(window.WorkClockI18n?.locale || undefined, {weekday:"short",day:"numeric",month:"short",year:"numeric"})}
function fmtDuration(ms){ms=Math.max(0,Number(ms)||0);const h=Math.floor(ms/3600000),m=Math.floor((ms%3600000)/60000);return `${h}h ${String(m).padStart(2,"0")}m`}
function fmtTimer(ms){ms=Math.max(0,Number(ms)||0);const h=Math.floor(ms/3600000),m=Math.floor((ms%3600000)/60000),s=Math.floor((ms%60000)/1000);return `${String(h).padStart(2,"0")}:${String(m).padStart(2,"0")}:${String(s).padStart(2,"0")}`}
function esc(x){return String(x??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#039;"}[c]))}

function emptyIntegrations(){return {rompslomp:{companyId:null,companyName:null,companies:[],customers:[],projectMappings:[],exportHistory:[],lastCustomerSync:null,period:"this-month",dateFrom:null,dateTo:null}}}
function normalizeIntegrations(value){const base=emptyIntegrations(),raw=value?.rompslomp||{};base.rompslomp={...base.rompslomp,...raw};const r=base.rompslomp;r.companyId=r.companyId?String(r.companyId):null;r.companyName=r.companyName?String(r.companyName):null;r.companies=Array.isArray(r.companies)?r.companies.filter(x=>x&&x.id!=null).map(x=>({id:String(x.id),name:String(x.name||"Administration")})):[];r.customers=Array.isArray(r.customers)?r.customers.filter(x=>x&&x.id!=null).map(x=>({id:String(x.id),name:String(x.name||x.company_name||x.contact_person_name||"Customer")})):[];r.projectMappings=Array.isArray(r.projectMappings)?r.projectMappings.filter(x=>x&&x.workClockProjectId&&x.customerId).map(x=>({workClockProjectId:String(x.workClockProjectId),workClockProjectName:String(x.workClockProjectName||""),customerId:String(x.customerId),customerName:String(x.customerName||""),updatedAt:x.updatedAt||null})):[];r.exportHistory=Array.isArray(r.exportHistory)?r.exportHistory.filter(x=>x&&x.segmentId).map(x=>({...x,segmentId:String(x.segmentId),hourId:x.hourId==null?null:String(x.hourId),customerId:x.customerId==null?null:String(x.customerId)})):[];r.period=["this-month","last-month","this-week","last-week","custom"].includes(r.period)?r.period:"this-month";return base}
function newState(){return {version:4,locations:[],projects:[],routeCache:{},currentDay:null,history:[],presence:{currentId:null,currentType:null,currentName:null,changedAt:null,source:null,lastHomeId:null,lastWorkId:null},settings:deepCopy(DEFAULT_SETTINGS),integrations:emptyIntegrations(),lastWorkGeofence:null,workGeofences:{arrive:null,leave:null}}}
function validLocation(x){return x&&["home","work"].includes(x.type)&&Number.isFinite(Number(x.lat))&&Number.isFinite(Number(x.lon))}
function normalizeSegment(s,fallbackStart=null,fallbackStop=null,legacyName="Unspecified project (legacy)"){if(!s&&!(fallbackStart&&fallbackStop))return null;const start=s?.start||fallbackStart,stop=s?.stop||fallbackStop;if(!start||!stop)return null;return {id:s?.id||uid("seg"),start,stop,projectId:s?.projectId||null,projectName:String(s?.projectName||s?.name||legacyName).trim()||legacyName,createdAt:s?.createdAt||nowISO()}}
function normalizeDay(d){if(!d||typeof d!=="object")return null;const day={id:d.id||uid("day"),date:d.date||localDateKey(d.start?new Date(d.start):new Date()),start:d.start||null,stop:d.stop||null,breakMin:Number(d.breakMin)||0,startSource:d.startSource||null,stopSource:d.stopSource||null,status:d.status||"draft",commuteOut:d.commuteOut||null,commuteBack:d.commuteBack||null,workplaceId:d.workplaceId||null,startHomeId:d.startHomeId||null,endHomeId:d.endHomeId||null,manuallyAdded:!!d.manuallyAdded,createdAt:d.createdAt||d.addedAt||nowISO(),segments:[]};if(Array.isArray(d.segments)&&d.segments.length)day.segments=d.segments.map(x=>normalizeSegment(x)).filter(Boolean);else if(day.start&&day.stop)day.segments=[normalizeSegment(null,day.start,day.stop)];return day}
function migrateOld(old){const n=newState();if(!old||typeof old!=="object")return n;if(Array.isArray(old.locations))n.locations=old.locations.filter(validLocation).map(x=>({...x,lat:Number(x.lat),lon:Number(x.lon),radius:Number(x.radius)||150}));else{const homes=Array.isArray(old.homes)?old.homes:(old.home?[old.home]:[]),works=Array.isArray(old.workplaces)?old.workplaces:[];for(const h of homes)if(validLocation({...h,type:"home"}))n.locations.push({id:h.id||uid("loc"),type:"home",name:h.name||"Home",lat:Number(h.lat),lon:Number(h.lon),radius:Number(h.radius)||150,createdAt:h.created||nowISO(),lastVisitedAt:h.lastVisited||null});for(const w of works)if(validLocation({...w,type:"work"}))n.locations.push({id:w.id||uid("loc"),type:"work",name:w.name||"Workplace",lat:Number(w.lat),lon:Number(w.lon),radius:Number(w.radius)||150,createdAt:w.created||nowISO(),lastVisitedAt:w.lastVisited||null})}n.routeCache=old.routeCache&&typeof old.routeCache==="object"?old.routeCache:{};n.history=Array.isArray(old.history)?old.history.map(normalizeDay).filter(Boolean):[];n.currentDay=old.currentDay?normalizeDay(old.currentDay):null;n.presence={...n.presence,...(old.presence||{})};n.lastWorkGeofence=old.lastWorkGeofence||null;n.workGeofences=old.workGeofences||n.workGeofences;const s=old.settings||{};n.settings={...n.settings,...s,startFrom:s.startFrom||s.morningStart||n.settings.startFrom,startUntil:s.startUntil||s.morningEnd||n.settings.startUntil,finishFrom:s.finishFrom||s.finishStart||n.settings.finishFrom,finishUntil:s.finishUntil||s.finishEnd||n.settings.finishUntil,defaultRadius:Number(s.defaultRadius)||150};if(Array.isArray(old.projects))n.projects=old.projects;rebuildProjectCatalog(n);return n}
function rebuildProjectCatalog(target=state){const map=new Map();for(const p of Array.isArray(target.projects)?target.projects:[]){const name=String(p.name||"").trim();if(name)map.set(name.toLowerCase(),{id:p.id||uid("proj"),name,lastUsedAt:p.lastUsedAt||null,useCount:Number(p.useCount)||0})}for(const day of [...(target.history||[]),target.currentDay].filter(Boolean))for(const seg of day.segments||[]){const name=String(seg.projectName||"").trim();if(!name)continue;const k=name.toLowerCase();if(!map.has(k))map.set(k,{id:seg.projectId||uid("proj"),name,lastUsedAt:seg.stop||day.stop||null,useCount:1});const p=map.get(k);seg.projectId=p.id;seg.projectName=p.name}target.projects=[...map.values()].sort((a,b)=>a.name.localeCompare(b.name))}
function validateState(s){const n=newState();if(!s||typeof s!=="object")return n;n.locations=Array.isArray(s.locations)?s.locations.filter(validLocation).map(x=>({...x,lat:Number(x.lat),lon:Number(x.lon),radius:Number(x.radius)||150})):[];n.routeCache=s.routeCache&&typeof s.routeCache==="object"?s.routeCache:{};n.history=Array.isArray(s.history)?s.history.map(normalizeDay).filter(Boolean):[];n.currentDay=s.currentDay?normalizeDay(s.currentDay):null;n.presence={...n.presence,...(s.presence||{})};n.lastWorkGeofence=s.lastWorkGeofence||null;n.workGeofences=s.workGeofences||n.workGeofences;n.settings={...n.settings,...(s.settings||{})};n.settings.defaultRadius=Number(n.settings.defaultRadius)||150;n.projects=Array.isArray(s.projects)?s.projects:[];n.integrations=normalizeIntegrations(s.integrations);rebuildProjectCatalog(n);return n}
function loadState(){try{const raw=localStorage.getItem(STORAGE_KEY);if(raw)return validateState(JSON.parse(raw));for(const key of PREVIOUS_KEYS){const legacy=localStorage.getItem(key);if(legacy){const migrated=migrateOld(JSON.parse(legacy));localStorage.setItem(STORAGE_KEY,JSON.stringify(migrated));return migrated}}}catch(e){console.error("State load failed",e)}return newState()}
let syncedPlacesJSON=null;
function persist(){try{localStorage.setItem(STORAGE_KEY,JSON.stringify(state));syncAndroidPlaces();syncStrongReminders();syncNativeWorkStatus()}catch(e){console.error("Persist failed",e);setNotice("mainMessage","Could not save WorkClock data on this device.","bad")}}
function syncStrongReminders(){try{WorkClockAndroid.setStrongReminders(!!state.settings.strongReminders)}catch(e){console.warn("Android reminder setting sync failed",e)}}
function syncNativeWorkStatus(){
  try{
    const key=localDateKey(),today=state.currentDay;
    const running=!!(today?.date===key&&today.start&&!today.stop);
    const finished=!!(today?.date===key&&today.stop)||state.history.some(d=>d.date===key&&d.stop);
    WorkClockAndroid.setWorkSessionStatus(key,running,finished,
      running?String(today.workplaceId||""):"",running?String(new Date(today.start).getTime()):"0");
  }catch(e){console.warn("Native work status sync failed",e)}
}
function syncAndroidPlaces(){try{const json=JSON.stringify(state.locations.map(({id,name,type,lat,lon,radius})=>({id,name,type,lat,lon,radius})));if(json===syncedPlacesJSON)return;WorkClockAndroid.syncPlaces(json);syncedPlacesJSON=json}catch(e){console.warn("Android place sync failed",e)}}
function refreshAndroidStatus(){
  try{
    const p=JSON.parse(WorkClockAndroid.permissionStatus());
    const confidence=$("#placeConfidence");
    if(confidence)confidence.textContent=!p.services?"Phone location is switched off.":!p.precise?"Precise location permission needed.":!p.background?"Background permission needed for arrival alerts.":p.geofences==="active"?"Android background place detection is active.":p.geofences==="no-saved-places"?"Save a home or workplace to enable detection.":"Background detection: "+String(p.geofences||"not configured");
    $("#nativeTrackingBox").classList.remove("hidden");
    const notifReady=p.notification===true;
    $("#enableNotifications").textContent=notifReady?"Notifications on":"Enable notifications";
    $("#enableNotifications").disabled=notifReady;
    setNotice("notificationHelp",notifReady?"Reminders are enabled. Use Test notification to check delivery.":"Notifications are off. Enable them to receive reminders.",notifReady?"good":"");
    const trackingReady=p.background&&p.geofences==="active";
    $("#enableNativeBackground").classList.toggle("hidden",trackingReady);
    $("#enableNativeBackground").textContent=p.background?"Retry background setup":"Enable background location";
    const summary=!p.location?"Android location permission not granted. Tap Enable location above.":
      !p.services?"Phone location services are OFF. Turn on Location in Android quick settings.":
      !p.precise?"Approximate location only. Precise location is required for background place detection.":
      !p.background?"Foreground location enabled. For background detection, tap above and allow location all the time.":
      p.geofences==="active"?"Background place detection active.":
      p.geofences==="no-saved-places"?"Location enabled. Save home and work locations to enable background reminders.":
      p.geofences?.startsWith("error:")?`Background detection failed: ${p.geofences.slice(6)}`:
      `Background setup: ${p.geofences||"checking"}`;
    setNotice("nativeTrackingHelp",summary+(p.location&&!trackingReady?` · Precise: ${p.precise?"yes":"no"} · Background: ${p.background?"yes":"no"}`:""),
      p.services&&p.geofences==="active"?"good":p.services?"":"bad");
  }catch(e){console.warn("Android status failed",e)}
}
window.__WorkClockNativeLocation=function(position){
  if(!position||!Number.isFinite(Number(position.lat))||!Number.isFinite(Number(position.lon)))return;
  const fix={lat:Number(position.lat),lon:Number(position.lon),accuracy:Number(position.accuracy)||0};
  currentPosition=fix;
  $("#enableLocation").textContent="Refresh location";
  $("#locationHelp").textContent=`Location found · accuracy about ${Math.round(fix.accuracy)} m.`;
  processPosition(fix,{source:"gps"});
  refreshAndroidStatus();
};
window.__WorkClockNativeLocationError=function(error){
  $("#enableLocation").textContent="Retry location";
  $("#locationHelp").textContent=error?.message||"Android could not obtain your location.";
  refreshAndroidStatus();
};
let syncingAndroidEvents=false;
function recentWorkTime(kind, actionAt=Date.now(), gpsAt=null){
  const event=state.workGeofences?.[kind==="start"?"arrive":"leave"];
  const stamp=Number(gpsAt)||Number(event?.at);
  const matching=Number(gpsAt)>0||!!event;
  const elapsed=actionAt-stamp;
  return matching&&stamp>0&&elapsed>=0&&elapsed<=5*60000?new Date(stamp).toISOString():null;
}
function closeWorkReminder(kind){try{WorkClockAndroid.resolveWorkReminders(kind==="start"?"arrive":"leave")}catch(e){console.warn("Cannot resolve Android reminder",e)}}
async function applyNotificationDecision(event){
  const action=String(event.action||""),stamp=Number(event.at)||Date.now(),date=new Date(stamp);
  const d=getToday();
  if(action==="START_NOW"){
    if(!d.start){const gpsTime=recentWorkTime("start",stamp,event.gpsAt);if(gpsTime)applyStart(gpsTime,"android-geofence");else{window.__activateWorkClockView?.("today");showTimeChoice("start","More than five minutes since arrival. When did work start?")}}
    else setNotice("mainMessage","Work was already started.");
  } else if(action==="START_EARLIER"){
    window.__activateWorkClockView?.("today");
    showTimeChoice("start","When did work actually start?");
  } else if(action==="NOT_WORKING"){
    setNotice("mainMessage","No workday started.");
  } else if(action==="FINISH_NOW"){
    if(d.start&&!d.stop){const gpsTime=recentWorkTime("stop",stamp,event.gpsAt);if(gpsTime)requestStop(gpsTime,"android-geofence");else{window.__activateWorkClockView?.("today");showTimeChoice("stop","More than five minutes since departure. When did you finish?")}}
    else setNotice("mainMessage","No running workday to finish.");
  } else if(action==="FINISH_EARLIER"){
    if(d.start&&!d.stop){window.__activateWorkClockView?.("today");showTimeChoice("stop","When did you actually finish?")}
  } else if(action==="STILL_WORKING"){
    setNotice("mainMessage","Work continues.");
  }
}
async function syncAndroidEvents(){
  if(syncingAndroidEvents)return;
  syncingAndroidEvents=true;
  try{
    syncAndroidPlaces();refreshAndroidStatus();
    let events=[];
    try{events=JSON.parse(WorkClockAndroid.getEvents()||"[]")}
    catch(e){console.warn("Cannot read Android events",e);return}
    events.sort((a,b)=>(Number(a.at)||0)-(Number(b.at)||0));
    for(const event of events){
      const loc=locationById(event.placeId);
      try{
        if(event.transition==="ACTION"){
          await applyNotificationDecision(event);
        }else if(loc){
          const at=Number(event.at)||Date.now();
          const age=Date.now()-at;
          if(event.transition==="ENTER"){
             if(loc.type==="work"){state.lastWorkGeofence={placeId:loc.id,transition:"ENTER",at};state.workGeofences.arrive={placeId:loc.id,at}};
             await processPosition({lat:loc.lat,lon:loc.lon,accuracy:Math.max(100,loc.radius||150)},
              {source:"android",eventAt:at});
          }else if(event.transition==="EXIT"&&loc.type==="work"){
             state.lastWorkGeofence={placeId:loc.id,transition:"EXIT",at};state.workGeofences.leave={placeId:loc.id,at};
            // Persist the original geofence timestamp, not the time the app opened.
            const previousAt=new Date(state.presence.changedAt||0).getTime();
            if(!Number.isFinite(previousAt)||at>=previousAt){
              state.presence.currentId=null;state.presence.currentType=null;state.presence.currentName=null;
              state.presence.changedAt=new Date(at).toISOString();
              state.presence.source="android";state.presence.lastWorkId=loc.id;
              persist();renderStatus(null,"android");
            }
            const d=getToday();
            if(age>=-60000&&age<2*3600000&&d.start&&!d.stop&&isAutomationDay(new Date(at))){
              setNotice("mainMessage",`Left ${loc.name} at ${fmtTime(at)}. Hold Finish to confirm.`);
            }
          }
        }
        if(loc?.type==="work"&&event.transition!=="ACTION")persist();
        WorkClockAndroid.acknowledgeEvent(event.id);
      }catch(e){console.error("Failed to process Android location event",e);break}
    }
    renderAttention();
  }finally{syncingAndroidEvents=false}
}
window.__WorkClockNativeSync=syncAndroidEvents;
window.__WorkClockBackupResult=message=>setNotice("backupMessage",message);
window.__WorkClockReceiveImport=function(raw){try{const parsed=JSON.parse(raw);if(!parsed||typeof parsed!=="object"||!Array.isArray(parsed.locations)||!Array.isArray(parsed.history))throw new Error("Not a valid WorkClock backup");if(!confirm(uiText("Replace existing WorkClock data with this backup? A safety copy of your current data will be stored on this device.")))return;saveSafetySnapshot("Before importing data");state=validateState(parsed);setRhythmMode("completed");persist();resetLocationEditor();resetManualEditor();renderAll();renderSettings();refreshAndroidStatus();setNotice("backupMessage","Backup imported. Workdays and places restored.","good")}catch(e){setNotice("backupMessage","Import failed: "+(e.message||e),"bad")}};
function showFolderBackupStatus(){
  const enabled=!!WorkClockAndroid.backupFolderEnabled();
  $("#backupFolderStatus").textContent=enabled?
    "Automatic daily folder backups enabled. Each day overwrites that day's backup file.":
    "Only app-local safety copies are enabled. Choose a folder for backups outside the app.";
}
function writeBackupToFolder(force=false){
  try{
    if(!state.history.length||!WorkClockAndroid.backupFolderEnabled())return;
    const today=localDateKey();
    if(!force&&localStorage.getItem("workclock-last-folder-backup")===today)return;
    WorkClockAndroid.saveFolderBackup(JSON.stringify(state));
    localStorage.setItem("workclock-last-folder-backup",today);
  }catch(e){console.warn("Backup folder unavailable",e)}
}
window.__WorkClockBackupFolderStatus=function(enabled){
  showFolderBackupStatus();
  if(enabled){writeBackupToFolder(true);setNotice("backupMessage","Automatic backup folder selected.","good")}
};
const SNAPSHOT_KEY="workclock-safety-snapshots-v1";
const SNAPSHOT_LIMIT_BYTES=650000;
function readSafetySnapshots(){
  try{const list=JSON.parse(localStorage.getItem(SNAPSHOT_KEY)||"[]");return Array.isArray(list)?list:[]}
  catch{return []}
}
function saveSafetySnapshot(reason){
  try{
    if(!state.history.length&&!dayHasData(state.currentDay))return false;
    const data=JSON.stringify(state);
    if(data.length>SNAPSHOT_LIMIT_BYTES)return false;
    const recent=readSafetySnapshots().filter(s=>s&&typeof s.data==="string"&&s.data.length<=SNAPSHOT_LIMIT_BYTES);
    recent.unshift({at:nowISO(),reason,data});
    localStorage.setItem(SNAPSHOT_KEY,JSON.stringify(recent.slice(0,3)));
    return true;
  }catch(e){console.warn("Could not make local safety snapshot",e);return false}
}
function maybeDailySnapshot(){
  const today=localDateKey();
  try{
    const last=localStorage.getItem("workclock-last-daily-snapshot");
    if(last===today||!state.history.length)return;
    if(saveSafetySnapshot("Daily safety copy"))localStorage.setItem("workclock-last-daily-snapshot",today);
    writeBackupToFolder();
  }catch(e){console.warn("Daily snapshot unavailable",e)}
}
function restoreSafetySnapshot(){
  const list=readSafetySnapshots();
  if(!list.length)return setNotice("backupMessage","No safety snapshots yet. Export your data to a file for long-term backups.","bad");
  const mostRecent=list[0];
  if(!confirm(uiText("Restore the safety copy from")+" "+new Date(mostRecent.at).toLocaleString(window.WorkClockI18n?.locale)+"? "+uiText("Current entries will be replaced.")))return;
  try{
    const recovered=validateState(JSON.parse(mostRecent.data));
    saveSafetySnapshot("Before restoring safety copy");
    state=recovered;persist();renderAll();renderSettings();resetManualEditor();
    setNotice("backupMessage","Safety snapshot restored.","good");
  }catch(e){setNotice("backupMessage","Restore failed: "+e.message,"bad")}
}
function exportWorkClockBackup(){WorkClockAndroid.exportBackup(JSON.stringify(state,null,2))}
function importWorkClockBackup(){WorkClockAndroid.importBackup()}
const noticeTimers=new Map();function setNotice(id,text,kind=""){const el=$("#"+id);if(!el)return;el.textContent=text;if(id==="mainMessage"){el.className="toast show"+(kind?` ${kind}`:"");if(noticeTimers.has(id))clearTimeout(noticeTimers.get(id));noticeTimers.set(id,setTimeout(()=>el.classList.remove("show"),4200));return}el.className="notice"+(kind?` ${kind}`:"")}
function ensureProject(name){name=String(name||"").trim();if(!name)return null;let p=state.projects.find(x=>x.name.toLowerCase()===name.toLowerCase());if(!p){p={id:uid("proj"),name,lastUsedAt:nowISO(),useCount:0};state.projects.push(p)}p.lastUsedAt=nowISO();p.useCount=(Number(p.useCount)||0)+1;renderProjectSuggestions();return p}
function projectNames(){return state.projects.slice().sort((a,b)=>(new Date(b.lastUsedAt||0))-(new Date(a.lastUsedAt||0))||a.name.localeCompare(b.name)).map(p=>p.name)}
const projectPickers=new Set();
function renderProjectMatches(picker){
  if(!picker.active)return;
  const q=picker.typed?picker.input.value.trim().toLocaleLowerCase():"";
  const names=projectNames().filter(name=>!q||name.toLocaleLowerCase().includes(q));
  picker.list.innerHTML="";
  for(const name of names){
    const button=document.createElement("button");button.type="button";button.className="projectPickerOption";
    button.textContent=name;button.className+=" i18n-user-data";
    button.addEventListener("pointerdown",e=>e.preventDefault());
    button.addEventListener("click",()=>{
      picker.input.value=name;picker.typed=false;picker.onSelect(name);
      picker.active=false;picker.list.classList.add("hidden");picker.input.blur();
    });
    picker.list.appendChild(button);
  }
  if(!names.length){const empty=document.createElement("div");empty.className="projectPickerEmpty";empty.textContent="No match. Save to create a new project.";picker.list.appendChild(empty)}
  picker.list.classList.remove("hidden");
}
function wireProjectPicker(input,list,onSelect=()=>{}){
  input.removeAttribute("list");
  const picker={input,list,onSelect,active:false,typed:false};
  projectPickers.add(picker);
  input.addEventListener("focus",()=>{picker.active=true;picker.typed=false;renderProjectMatches(picker)});
  input.addEventListener("input",()=>{picker.active=true;picker.typed=true;renderProjectMatches(picker)});
  input.addEventListener("blur",()=>{setTimeout(()=>{if(document.activeElement!==input){picker.active=false;list.classList.add("hidden")}},150)});
  return picker;
}
function renderProjectSuggestions(){for(const picker of projectPickers)if(picker.active)renderProjectMatches(picker)}

function isAutomationDay(date=new Date()){return state.settings.automationDays.includes(date.getDay())}
function blankDay(date=localDateKey()){return {id:uid("day"),date,start:null,stop:null,breakMin:30,startSource:null,stopSource:null,status:"draft",commuteOut:null,commuteBack:null,workplaceId:null,startHomeId:null,endHomeId:null,manuallyAdded:false,createdAt:nowISO(),segments:[]}}
function dayHasData(day){return !!(day&&(day.start||day.stop||day.commuteOut||day.commuteBack||(Array.isArray(day.segments)&&day.segments.length)))}
function getToday(){
  const key=localDateKey();
  if(!state.currentDay){state.currentDay=blankDay(key);persist()}
  else if(state.currentDay.date!==key){
    if(!dayHasData(state.currentDay)){state.currentDay=blankDay(key);persist()}
    else if(state.currentDay.stop){
      // Preserve a previous completed-but-unconfirmed workday as a draft.
      // Never silently merge its hours with the next day's clock.
      if(!state.history.some(d=>d.id===state.currentDay.id)){
        const previous=deepCopy(state.currentDay);previous.status="draft";
        state.history.push(previous);
      }
      state.currentDay=blankDay(key);persist();
    }
    // A running overnight shift stays active on its original start date.
  }
  return state.currentDay
}
function findDay(id){if(state.currentDay?.id===id)return state.currentDay;return state.history.find(x=>x.id===id)||null}
function locationById(id){return state.locations.find(x=>x.id===id)||null}
function locationsOf(type){return state.locations.filter(x=>x.type===type)}
function openSegmentStart(day){return day.segments?.length?day.segments[day.segments.length-1].stop:day.start}
function coverageError(day){if(!(day.start&&day.stop))return "Start and finish are required.";if(!Array.isArray(day.segments)||!day.segments.length)return "At least one project section is required.";const eps=1000;if(Math.abs(new Date(day.segments[0].start)-new Date(day.start))>eps)return "The first project section must start with the workday.";for(let i=0;i<day.segments.length;i++){const s=day.segments[i];if(!String(s.projectName||"").trim())return `Project section ${i+1} has no name.`;if(!(new Date(s.stop)>new Date(s.start)))return `Project section ${i+1} has an invalid time range.`;if(i&&Math.abs(new Date(s.start)-new Date(day.segments[i-1].stop))>eps)return `There is a gap or overlap before project section ${i+1}.`}if(Math.abs(new Date(day.segments.at(-1).stop)-new Date(day.stop))>eps)return "The last project section must end with the workday.";return null}
function appendProjectSegment(day,start,stop,projectName){const p=ensureProject(projectName);if(!p)throw new Error("Project name required");const a=new Date(start),b=new Date(stop);if(!(b>a))throw new Error("Project section must have positive duration");const seg={id:uid("seg"),start:a.toISOString(),stop:b.toISOString(),projectId:p.id,projectName:p.name,createdAt:nowISO()};day.segments.push(seg);return seg}

function haversineM(a,b){const R=6371000,p1=a.lat*Math.PI/180,p2=b.lat*Math.PI/180,dp=(b.lat-a.lat)*Math.PI/180,dl=(b.lon-a.lon)*Math.PI/180,q=Math.sin(dp/2)**2+Math.cos(p1)*Math.cos(p2)*Math.sin(dl/2)**2;return 2*R*Math.atan2(Math.sqrt(q),Math.sqrt(1-q))}
function nearestSavedLocation(pos){let best=null;for(const loc of state.locations){const m=haversineM(pos,loc);if(m<=(loc.radius||150)&&(!best||m<best.distanceM))best={...loc,distanceM:m}}return best}

function wireHold(el,callback){if(!el)return;const fill=el.querySelector(".fill");let start=0,raf=null,active=false,done=false,startX=0,startY=0,pointerId=null;const reset=()=>{active=false;done=false;pointerId=null;if(raf)cancelAnimationFrame(raf);raf=null;if(fill)fill.style.width="0%";activeHoldCancels.delete(reset)};const frame=()=>{if(!active||el.disabled)return reset();const p=Math.min(1,(performance.now()-start)/HOLD_MS);if(fill)fill.style.width=`${p*100}%`;if(p>=1){active=false;done=true;activeHoldCancels.delete(reset);if(navigator.vibrate)navigator.vibrate(60);Promise.resolve(callback()).catch(e=>console.error(e));setTimeout(()=>{if(fill)fill.style.width="0%";done=false},120);return}raf=requestAnimationFrame(frame)};el.addEventListener("pointerdown",e=>{if(el.disabled||e.button>0)return;startX=e.clientX;startY=e.clientY;pointerId=e.pointerId;active=true;done=false;start=performance.now();activeHoldCancels.add(reset);frame()});el.addEventListener("pointermove",e=>{if(!active||e.pointerId!==pointerId)return;if(Math.abs(e.clientY-startY)>HOLD_MOVE_PX||Math.abs(e.clientX-startX)>HOLD_MOVE_PX)reset()});el.addEventListener("pointerup",()=>{if(!done)reset()});el.addEventListener("pointercancel",reset);el.addEventListener("lostpointercapture",()=>{if(!done)reset()});el.addEventListener("contextmenu",e=>e.preventDefault())}

let customTimeKind="start";
function localDateTimeValue(date){const n=number=>String(number).padStart(2,"0");return `${date.getFullYear()}-${n(date.getMonth()+1)}-${n(date.getDate())}T${n(date.getHours())}:${n(date.getMinutes())}`}
function showTimeChoice(kind,reason){
  const isStart=kind==="start";customTimeKind=kind;
  $("#timeModalTitle").textContent=isStart?"When did you start?":"When did you finish?";
  $("#timeModalText").textContent=reason||"Choose the closest option.";
  const box=$("#timeChoices");box.innerHTML="";
  $("#customTimeEditor").classList.add("hidden");$("#customTimeError").classList.add("hidden");
  const choices=[["Now",0],["5 min",5],["10 min",10],["15 min",15],["30 min",30],["1 hour",60],["2 hours",120],["3 hours",180]];
  for(const [label,minutes] of choices){
    const b=document.createElement("button");b.type="button";b.textContent=label;
    b.addEventListener("click",()=>{hideTimeChoice();const time=new Date(Date.now()-minutes*60000).toISOString();if(isStart)applyStart(time,"assisted");else requestStop(time,"assisted")});box.appendChild(b);
  }
  const custom=document.createElement("button");custom.type="button";custom.className="customTimeChoice";custom.textContent="Custom time";
  custom.addEventListener("click",()=>{const editor=$("#customTimeEditor");editor.classList.remove("hidden");$("#customTimeError").classList.add("hidden");const d=getToday(),current=isStart?d.start:d.stop;$("#customTimeInput").value=localDateTimeValue(current?new Date(current):new Date());$("#customTimeInput").focus()});box.appendChild(custom);
  const skip=document.createElement("button");skip.type="button";skip.className="timeChoiceSkip";skip.textContent=isStart?"Not working":"Still working";
  skip.addEventListener("click",()=>{hideTimeChoice();closeWorkReminder(kind)});box.appendChild(skip);
  $("#timeModal").classList.add("show");
}
function confirmCustomTime(){const input=$("#customTimeInput"),message=$("#customTimeError"),date=new Date(input.value),day=getToday(),isStart=customTimeKind==="start";let error="";if(!input.value||!Number.isFinite(date.getTime()))error="Enter a valid date and time.";else if(date.getTime()>Date.now()+59999)error="The time cannot be in the future.";else if(!isStart&&!day.start)error="Set a start time first.";else if(!isStart&&date.getTime()<=new Date(day.start).getTime())error="Finish must be after start.";else if(!isStart&&day.segments.length&&date.getTime()<=new Date(day.segments.at(-1).start).getTime())error="Finish must be after the last project started.";else if(isStart&&day.segments.length&&date.getTime()>=new Date(day.segments[0].stop).getTime())error="Start must be before the first project finished.";if(error){message.textContent=error;message.classList.remove("hidden");return}hideTimeChoice();if(isStart)applyStart(date.toISOString(),"custom");else requestStop(date.toISOString(),"custom")}

function hideTimeChoice(){$("#timeModal").classList.remove("show")}
function applyStart(iso,source){const d=getToday(),t=new Date(iso);if(d.segments.length&&!(new Date(d.segments[0].stop)>t)){setNotice("mainMessage","The new start would be after the first project section ends.","bad");return}d.start=t.toISOString();d.startSource=source;if(d.segments.length)d.segments[0].start=d.start;if(d.stop&&new Date(d.stop)<=t){d.stop=null;d.segments=[]}d.status="draft";closeWorkReminder("start");persist();renderAll();setNotice("mainMessage",`Start set to ${fmtTime(d.start)}.`,"good")}
function requestStop(iso,source){const d=getToday(),t=new Date(iso);if(!d.start)return setNotice("mainMessage","Set a start time first.","bad");if(!(t>new Date(d.start)))return setNotice("mainMessage","Finish must be after start.","bad");if(d.stop&&d.segments.length){const last=d.segments.at(-1);if(!(t>new Date(last.start)))return setNotice("mainMessage","The finish would be before the final project section starts.","bad");d.stop=t.toISOString();d.stopSource=source;last.stop=d.stop;closeWorkReminder("stop");persist();renderAll();setNotice("mainMessage",`Finish changed to ${fmtTime(d.stop)}.`,"good");return}closeWorkReminder("stop");openProjectNaming({mode:"finish",marker:t.toISOString(),source})}
function openProjectNaming(action){const d=getToday(),start=openSegmentStart(d);if(!start)return setNotice("mainMessage","Start work first.","bad");if(!(new Date(action.marker)>new Date(start)))return setNotice("mainMessage","Project marker must be after the current section started.","bad");pendingProjectAction={...action,dayId:d.id,segmentStart:start};$("#projectModalTitle").textContent=action.mode==="split"?"Name the project you just finished":"What was the last project?";$("#projectModalText").textContent=action.mode==="split"?`Marker saved at ${fmtTime(action.marker)}. Work continues after this marker.`:`Work finish is ${fmtTime(action.marker)}. Name the final project section before the day is stopped.`;$("#projectModalInput").value="";setNotice("projectModalMessage","Type a project name or choose a previous one.");$("#projectModal").classList.add("show");setTimeout(()=>$("#projectModalInput").focus(),50)}
function saveProjectNaming(){if(!pendingProjectAction)return;const name=$("#projectModalInput").value.trim();if(!name)return setNotice("projectModalMessage","Project name is required.","bad");const day=findDay(pendingProjectAction.dayId);if(!day)return cancelProjectNaming();try{appendProjectSegment(day,pendingProjectAction.segmentStart,pendingProjectAction.marker,name);if(pendingProjectAction.mode==="finish"){day.stop=pendingProjectAction.marker;day.stopSource=pendingProjectAction.source||"manual";day.status="draft";setNotice("mainMessage",`Finish set to ${fmtTime(day.stop)}. Review the day and confirm it.`,"good")}else setNotice("mainMessage",`Project section saved. Work continues from ${fmtTime(pendingProjectAction.marker)}.`,"good");pendingProjectAction=null;$("#projectModal").classList.remove("show");persist();renderAll()}catch(e){setNotice("projectModalMessage",e.message||String(e),"bad")}}
function cancelProjectNaming(){pendingProjectAction=null;$("#projectModal").classList.remove("show");setNotice("mainMessage","Project marker cancelled. Work continues unchanged.")}
function endProjectNow(){const d=getToday();if(!(d.start&&!d.stop))return;openProjectNaming({mode:"split",marker:nowISO(),source:"quick-project"})}

async function routeBetween(from,to){if(!from||!to)return null;const provider=state.settings.routingProvider||"osrm",key=`${provider}:${from.id}>${to.id}`;if(state.routeCache[key])return state.routeCache[key];try{let result;if(provider==="ors"){const apiKey=(state.settings.orsKey||"").trim();if(!apiKey)throw new Error("OpenRouteService API key missing");const r=await fetch("https://api.openrouteservice.org/v2/directions/driving-car",{method:"POST",headers:{Authorization:apiKey,"Content-Type":"application/json"},body:JSON.stringify({coordinates:[[from.lon,from.lat],[to.lon,to.lat]],preference:"shortest"})});if(!r.ok)throw new Error(`ORS HTTP ${r.status}`);const j=await r.json(),summary=j.routes?.[0]?.summary;if(!summary)throw new Error("No route returned");result={km:summary.distance/1000,seconds:summary.duration,source:"OpenRouteService shortest",updatedAt:nowISO()}}else{const url=`${OSRM_ENDPOINT}${from.lon},${from.lat};${to.lon},${to.lat}?overview=false&alternatives=false&steps=false`,r=await fetch(url,{cache:"no-store"});if(!r.ok)throw new Error(`OSRM HTTP ${r.status}`);const j=await r.json(),route=j.routes?.[0];if(!route)throw new Error("No route returned");result={km:route.distance/1000,seconds:route.duration,source:"OSRM road route",updatedAt:nowISO()}}state.routeCache[key]=result;
    const entries=Object.entries(state.routeCache);
    if(entries.length>150){
      entries.sort((a,b)=>String(a[1]?.updatedAt||"").localeCompare(String(b[1]?.updatedAt||"")));
      for(const [oldKey] of entries.slice(0,entries.length-120))delete state.routeCache[oldKey];
    }
    persist();return result}catch(e){console.warn("Route calculation failed",e);return null}}
async function attachCommute(dayId,slot,from,to){const route=await routeBetween(from,to),day=findDay(dayId);if(!day)return;if(!route){setNotice("mainMessage",`Road distance could not be calculated for ${from.name} → ${to.name}.`,"bad");return}day[slot]={fromId:from.id,toId:to.id,from:from.name,to:to.name,km:route.km,source:route.source,at:nowISO()};if(slot==="commuteOut"){day.startHomeId=from.type==="home"?from.id:day.startHomeId;day.workplaceId=to.type==="work"?to.id:day.workplaceId}if(slot==="commuteBack"){day.endHomeId=to.type==="home"?to.id:day.endHomeId;day.workplaceId=from.type==="work"?from.id:day.workplaceId}persist();renderAll()}
function pendingReturnDay(){
  const all=[state.currentDay,...state.history].filter(Boolean);
  const eligible=all.filter(day=>{
    if(!day.start||!day.stop||day.commuteBack||!day.workplaceId||day.manuallyAdded)return false;
    const stop=new Date(day.stop).getTime();
    if(!Number.isFinite(stop))return false;
    const age=Date.now()-stop;
    return age>=-5*60*1000&&age<=7*24*3600000;
  }).sort((a,b)=>new Date(b.stop)-new Date(a.stop));

  const candidate=eligible[0];
  if(!candidate)return null;

  const candidateStop=new Date(candidate.stop).getTime();
  const laterWorkday=all.some(day=>
    day.id!==candidate.id &&
    day.start &&
    new Date(day.start).getTime()>candidateStop
  );
  return laterWorkday?null:candidate;
}
async function recoverPendingReturn(home,{source="gps"}={}){
  if(home?.type!=="home")return false;
  const candidate=pendingReturnDay();
  if(!candidate)return false;
  const work=locationById(candidate.workplaceId);
  if(work?.type!=="work")return false;

  const route=await routeBetween(work,home);
  const day=findDay(candidate.id);
  if(!route||!day||day.commuteBack)return false;

  day.commuteBack={
    fromId:work.id,
    toId:home.id,
    from:work.name,
    to:home.name,
    km:route.km,
    source:route.source,
    at:nowISO()
  };
  day.endHomeId=home.id;
  day.workplaceId=work.id;
  persist();
  renderAll();

  const label=day===state.currentDay?"today's draft":fmtDate(day.start);
  setNotice("mainMessage",`Added missing return commute to ${label}: ${work.name} → ${home.name}, ${route.km.toFixed(1)} km.`,"good");
  return true;
}
function updatePresence(found,source,at=nowISO()){
  if(found){const loc=locationById(found.id);if(loc)loc.lastVisitedAt=at}
  const prev={...state.presence};state.presence.currentId=found?.id||null;state.presence.currentType=found?.type||null;state.presence.currentName=found?.name||null;state.presence.changedAt=at;state.presence.source=source;if(found?.type==="home")state.presence.lastHomeId=found.id;if(found?.type==="work")state.presence.lastWorkId=found.id;persist();return prev}
async function processPosition(pos,{source="gps",force=false,forcePreviousId=null,eventAt=null}={}){
  currentPosition={lat:Number(pos.lat),lon:Number(pos.lon),accuracy:Number(pos.accuracy)||null};
  const found=nearestSavedLocation(currentPosition);
  const staleAndroidEvent=source==="android"&&eventAt&&Date.now()-Number(eventAt)>2*3600000;
  if(staleAndroidEvent){
    // Old events cannot move the live GPS position backward in time.
    // An old home arrival can still restore a missing journey on a confirmed day.
    if(found?.type==="home")await recoverPendingReturn(found,{source});
    return;
  }
  let prev={...state.presence};

  if(forcePreviousId){
    const p=locationById(forcePreviousId);
    prev={...prev,currentId:p?.id||null,currentType:p?.type||null,currentName:p?.name||null};
  }

  const unchanged=found?.id===state.presence.currentId;
  if(!unchanged||force)prev=updatePresence(found,source,eventAt?new Date(eventAt).toISOString():nowISO());
  renderStatus(found,source);

  // Recovery happens before the normal short-circuits. Merely opening the app
  // while already at a saved home can therefore complete a previously
  // confirmed workday whose return route is still missing.
  if(found?.type==="home"){
    await recoverPendingReturn(found,{source});
  }

  if(unchanged&&!force)return;
  if(!force&&!isAutomationDay(eventAt?new Date(eventAt):new Date()))return;

  const day=getToday(),
        now=eventAt?new Date(eventAt):new Date(),
        startOK=force||inWindow(now,state.settings.startFrom,state.settings.startUntil),
        finishOK=force||inWindow(now,state.settings.finishFrom,state.settings.finishUntil);

  if(found?.type==="work"){
    const original=locationById(found.id);
    if(original)original.lastVisitedAt=nowISO();
    day.workplaceId=found.id;

    const homeId=prev.currentType==="home"?prev.currentId:prev.lastHomeId,
          home=locationById(homeId);
    if(home?.type==="home"&&!day.commuteOut){
      attachCommute(day.id,"commuteOut",home,found);
    }

    if(!day.start&&startOK){
      if(force)showTimeChoice("start",`Simulation: Detected at ${found.name}. How long ago did you start?`);
      notifyUser("WorkClock",`You are at ${found.name}, but work is not started.`,{tag:"workclock-start-missing"});
    }
  }

  if(prev.currentType==="work"&&!found&&day.start&&!day.stop&&finishOK){
    if(force)showTimeChoice("stop",`Simulation: Detected leaving ${prev.currentName}. When did you finish?`);
    notifyUser("WorkClock","You appear to have left work while the timer is running.",{tag:"workclock-finish-missing"});
  }

  if(found?.type==="home"){
    const workId=prev.currentType==="work"?prev.currentId:prev.lastWorkId,
          work=locationById(workId);

    // Never attach a return route to an empty new day. If the real workday was
    // already confirmed, recoverPendingReturn() above updates History instead.
    if(day.start&&work?.type==="work"&&!day.commuteBack){
      attachCommute(day.id,"commuteBack",work,found);
    }

    if(day.start&&!day.stop&&finishOK&&work?.type==="work"){
      if(force)showTimeChoice("stop",`Simulation: You arrived at ${found.name}. When did you finish work?`);
      notifyUser("WorkClock",`You are at ${found.name}, but today's finish time is missing.`,{tag:"workclock-home-finish-missing"});
    }
  }

  persist();
  renderAll();
}

// Android provides location and notifications through WorkClockAndroid.
async function notifyUser(title,body,{tag="workclock-reminder"}={}){
  try{WorkClockAndroid.showNotification(title,body,tag);return true}
  catch(e){console.warn("Android notification failed",e);return false}
}
function enableNotifications(){
  WorkClockAndroid.requestNotifications();
  setNotice("notificationHelp","Android notification permission requested. Check the system prompt or app settings.");
  refreshAndroidStatus();
}
function testNotification(){
  WorkClockAndroid.testNotification();
  setNotice("notificationHelp","Android test notification requested.","good");
}
function testStrongReminders(){
  // Test the native notification channel directly, whether or not the preference is on.
  // Unlike a real geofence event, this must never start a repeat-alarm sequence.
  WorkClockAndroid.testStrongReminder();
  const status=$("#workAlertTestStatus");
  status.textContent="One test alert sent. If it doesn't vibrate, check Android's notification settings.";
  status.classList.remove("hidden");
}
function requestLocation(){
  $("#locationHelp").textContent="Finding your position…";
  WorkClockAndroid.requestForegroundTracking();
  refreshAndroidStatus();
}
function refreshPermissionUI(){refreshAndroidStatus();}

function addLocation(type,name,lat,lon,radius){const loc={id:uid("loc"),type,name:name.trim()||`${type==="home"?"Home":"Workplace"} ${locationsOf(type).length+1}`,lat:Number(lat),lon:Number(lon),radius:Number(radius)||state.settings.defaultRadius,createdAt:nowISO(),lastVisitedAt:null};if(!validLocation(loc)||loc.lat<-90||loc.lat>90||loc.lon<-180||loc.lon>180)throw new Error("Invalid coordinates");state.locations.push(loc);state.routeCache={};persist();return loc}
function resetLocationEditor(){editingLocationId=null;$("#locationEditorTitle").textContent="Add location";$("#saveLocation").textContent="Add location";$("#locType").value="home";$("#locName").value="";$("#locLat").value="";$("#locLon").value="";$("#locRadius").value=state.settings.defaultRadius;setNotice("locationEditorMessage","You can add any number of homes and workplaces.")}
function editLocation(id){const l=locationById(id);if(!l)return;editingLocationId=id;$("#locationEditorTitle").textContent="Edit location";$("#saveLocation").textContent="Save changes";$("#locType").value=l.type;$("#locName").value=l.name;$("#locLat").value=l.lat;$("#locLon").value=l.lon;$("#locRadius").value=l.radius;setNotice("locationEditorMessage",`Editing ${l.name}.`);$("#locationEditorTitle").scrollIntoView({behavior:"smooth",block:"start"})}
function saveLocationEditor(){const type=$("#locType").value,name=$("#locName").value.trim(),lat=Number($("#locLat").value),lon=Number($("#locLon").value),radius=Number($("#locRadius").value);if(!Number.isFinite(lat)||!Number.isFinite(lon)||lat<-90||lat>90||lon<-180||lon>180){setNotice("locationEditorMessage","Enter valid latitude and longitude.","bad");return}if(!Number.isFinite(radius)||radius<30){setNotice("locationEditorMessage","Detection radius must be at least 30 m.","bad");return}if(editingLocationId){const l=locationById(editingLocationId);if(!l)return;Object.assign(l,{type,name:name||l.name,lat,lon,radius});state.routeCache={};persist();setNotice("locationEditorMessage",`Saved ${l.name}.`,"good")}else{const l=addLocation(type,name,lat,lon,radius);setNotice("locationEditorMessage",`Added ${l.name}.`,"good")}resetLocationEditor();renderAll()}
function deleteLocation(id){const l=locationById(id);if(!l)return;if(!confirm(`${uiText("Delete saved location")} “${l.name}”? ${uiText("Historical records keep their stored names and kilometres.")}`))return;state.locations=state.locations.filter(x=>x.id!==id);state.routeCache={};for(const key of ["currentId","lastHomeId","lastWorkId"])if(state.presence[key]===id)state.presence[key]=null;persist();renderAll();setNotice("locationEditorMessage",`Deleted ${l.name}.`,"good")}
function addCurrentLocation(type){if(!currentPosition){setNotice("locationEditorMessage","No current GPS position is available. Enable location first or add coordinates manually.","bad");return}const l=addLocation(type,"",currentPosition.lat,currentPosition.lon,state.settings.defaultRadius);renderAll();setNotice("locationEditorMessage",`Added ${l.name} from current GPS position.`,"good")}

function renderStatus(found=null,source=null){const auto=isAutomationDay();$("#dayAutomationStatus").textContent=auto?"Auto ON":"Auto OFF";$("#dayAutomationStatus").className=`pill ${auto?"good":""}`;const loc=found||locationById(state.presence.currentId);$("#placeStatus").textContent=loc?`At ${loc.name}`:"No saved place"}
function projectLines(day){if(!day.segments?.length)return '<div class="meta">No completed project sections yet.</div>';return `<div class="projectList">${day.segments.map(s=>`<div class="projectLine"><span class="name" data-i18n-ignore>${esc(s.projectName)}</span><span class="time">${fmtTime(s.start)}–${fmtTime(s.stop)} · ${fmtDuration(new Date(s.stop)-new Date(s.start))}</span></div>`).join("")}</div>`}
// First-run tips follow the saved workday state.
function rhythmStep(){
  if(rhythmMode!=="active")return null;
  const started=Number(localStorage.getItem(RHYTHM_STARTED_KEY));
  if(started>0&&Date.now()-started>14*86400000){
    setRhythmMode("completed");
    return null;
  }
  const day=state.currentDay;
  // The first-day hint must follow actual records even if the user never enables GPS.
  if(state.history.length)return "saved";
  if(day?.start&&day.stop)return "review";
  if(day?.start)return "working";
  if(!state.locations.length&&localStorage.getItem(RHYTHM_SKIP_PLACE_KEY)!=="yes")return "place";
  return "start";
}
const RHYTHM_HINTS={
  place:{
    label:"GETTING STARTED · OPTIONAL SETUP",
    text:"Save a place for automatic reminders, or start tracking manually.",
    action:"Add a place →",skip:"Not now"
  },
  start:{
    label:"YOUR FIRST DAY",
    text:"Hold the Start button below when you begin working."
  },
  working:{
    label:"WHILE YOU WORK",
    text:"Your start time is saved. You can close WorkClock until you're finished."
  },
  review:{
    label:"FINISH YOUR DAY",
    text:"Check your hours below, then hold Confirm to save the day."
  },
  saved:{
    label:"FIRST DAY SAVED",
    text:"Your first workday is saved. Find your weekly hours in Weekstaat.",
    action:"Open Weekstaat →"
  }
};
function renderRhythmGuide(){
  const step=rhythmStep(),hint=step?RHYTHM_HINTS[step]:null;
  const strip=$("#rhythmGuide"),placesHint=$("#rhythmPlacesHint");
  if(!strip||!placesHint)return;
  strip.classList.toggle("hidden",!hint);
  placesHint.classList.toggle("hidden",step!=="place");
  if(!hint)return;
  $("#rhythmGuideStep").textContent=hint.label;
  const message=$("#rhythmGuideMessage"),button=$("#rhythmGuideAction"),skip=$("#rhythmGuideSkip");
  if(message.textContent!==hint.text)message.textContent=hint.text;
  button.classList.toggle("hidden",!hint.action);
  skip.classList.toggle("hidden",!hint.skip);
  $("#rhythmGuideButtons").classList.toggle("hidden",!hint.action&&!hint.skip);
  if(hint.action)button.textContent=hint.action;
  if(hint.skip)skip.textContent=hint.skip;
}
function setRhythmMode(mode){
  rhythmMode=mode;
  try{
    localStorage.setItem(RHYTHM_KEY,mode);
    if(mode==="active")localStorage.setItem(RHYTHM_STARTED_KEY,String(Date.now()));
  }catch(e){console.warn("Could not save guidance preference",e)}
  renderRhythmGuide();
}
function renderToday(){const d=getToday(),running=!!(d.start&&!d.stop),stopped=!!(d.start&&d.stop),main=$("#mainHold");document.body.classList.toggle("work-running",running);document.body.classList.toggle("work-review",stopped);const openStart=openSegmentStart(d);const stateEl=$("#workState"),sectionEl=$("#currentSection");if(stateEl){stateEl.textContent=running?"WORKING":stopped?"READY TO REVIEW":"OFF THE CLOCK";stateEl.className=`workState ${running?"active":stopped?"review":""}`}if(sectionEl){sectionEl.innerHTML=running?`<span>Current section</span><strong>${uiText("Started")} ${fmtTime(openStart)}</strong>`:stopped?`<span>Workday</span><strong>${d.segments.length} ${d.segments.length===1?uiText("Project"):uiText("Projects")}</strong>`:`<span>Current section</span><strong>Starts when you clock in</strong>`};main.disabled=stopped;main.classList.toggle("finish",running);main.querySelector("span").textContent=running?"HOLD TO FINISH WORK":stopped?"WORKDAY STOPPED — REVIEW BELOW":"HOLD TO START WORK";$("#endProject").disabled=!running;$("#endProject").classList.toggle("hidden",!running);$("#projectQuickHelp").textContent=running?`${uiText("Current section started")} ${fmtTime(openSegmentStart(d))}. ${uiText("Tap End Project / Switch to place an exact marker without stopping work.")}`:"Start work first. A project marker does not stop the work timer.";$("#timerLabel").textContent=running?`${uiText("Working since")} ${fmtTime(d.start)}`:stopped?`${uiText("Draft finished at")} ${fmtTime(d.stop)}`:"Not working";$("#editStart").disabled=!d.start;$("#editStop").disabled=!d.stop;$("#clearDraft").disabled=!d.start&&!d.stop&&!d.commuteOut&&!d.commuteBack;const gross=d.start&&d.stop?new Date(d.stop)-new Date(d.start):null,net=gross===null?null:Math.max(0,gross-d.breakMin*60000),km=(d.commuteOut?.km||0)+(d.commuteBack?.km||0),coverage=d.stop?coverageError(d):null;$("#todayReview").innerHTML=`<div class="summaryGrid"><div class="summaryStat"><span>Start</span><strong>${fmtTime(d.start)}</strong></div><div class="summaryStat"><span>Finish</span><strong>${fmtTime(d.stop)}</strong></div><div class="summaryStat"><span>Worked</span><strong>${net===null?"—":fmtDuration(net)}</strong></div><div class="summaryStat"><span>Road</span><strong>${km?km.toFixed(1)+" km":"—"}</strong></div></div>${d.commuteOut?`<div class="meta">Out · ${esc(d.commuteOut.from)} → ${esc(d.commuteOut.to)} · ${d.commuteOut.km.toFixed(1)} km</div>`:""}${d.commuteBack?`<div class="meta">Back · ${esc(d.commuteBack.from)} → ${esc(d.commuteBack.to)} · ${d.commuteBack.km.toFixed(1)} km</div>`:(d.start&&d.stop&&d.workplaceId&&!d.manuallyAdded?`<div class="notice">Return route pending · open WorkClock when you reach a saved home.</div>`:"")}${projectLines(d)}${coverage?`<div class="notice bad">${esc(coverage)}</div>`:""}`;$("#breakChips").innerHTML="";for(const n of [0,15,30,45,60,75,90]){const b=document.createElement("button");b.type="button";b.className=`chip ${d.breakMin===n?"selected":""}`;b.textContent=n?`${n} min`:"No break";b.addEventListener("click",()=>{d.breakMin=n;persist();renderToday()});$("#breakChips").appendChild(b)}$("#confirmDayHold").disabled=!(d.start&&d.stop&&!coverage);updateTimer();renderRhythmGuide()}
function renderLocations(){
  const list=$("#locationList");
  list.innerHTML="";
  if(!state.locations.length)list.innerHTML='<div class="meta">No saved locations yet.</div>';
  for(const l of state.locations){
    const el=document.createElement("div");el.className="location";
    const visit=l.lastVisitedAt?new Date(l.lastVisitedAt):null;
    const visitText=visit&&Number.isFinite(visit.getTime())?uiText("Last detected")+" "+fmtDate(visit):uiText("Not detected yet");
    el.innerHTML=`<div class="locationHead"><div><div class="placeTitleLine"><button type="button" class="placeNameButton" title="Open in Maps"><span data-i18n-ignore>${esc(l.name)}</span><span class="placeExternalArrow" aria-hidden="true">↗</span></button><span class="placeKind">(${uiText(l.type==="home"?"home":"work")})</span></div><div class="meta">${esc(visitText)} · ${uiText("detection radius")} ${Number(l.radius)||150} m</div></div><div class="actions"><button class="btn small edit">${uiText("Edit")}</button><button class="btn small del">${uiText("Delete")}</button></div></div>`;
    el.querySelector(".placeNameButton").addEventListener("click",()=>WorkClockAndroid.openPlaceOnMap(l.id));
    el.querySelector(".edit").addEventListener("click",()=>editLocation(l.id));
    el.querySelector(".del").addEventListener("click",()=>deleteLocation(l.id));
    list.appendChild(el);
  }
  fillLocationSelects();
}
function fillSelect(el,items,placeholder,preferred=null){const old=preferred??el.value;el.innerHTML=`<option value="">${esc(placeholder)}</option>`+items.map(x=>`<option data-i18n-ignore value="${esc(x.id)}">${esc(x.name)}</option>`).join("");if(items.some(x=>x.id===old))el.value=old;else if(items.length===1)el.value=items[0].id}
function fillLocationSelects(){const homes=locationsOf("home"),works=locationsOf("work");fillSelect($("#simHome"),homes,"Choose home");fillSelect($("#simWork"),works,"Choose workplace");fillSelect($("#manualStartHome"),homes,"Choose start home");fillSelect($("#manualEndHome"),homes,"Choose return home");fillSelect($("#manualWork"),works,"Choose workplace");updateManualModeUI()}
let rompslompRequestCounter=0;
const rompslompPendingRequests=new Map();
function rompslompData(){return state.integrations.rompslomp}
function rompslompHasToken(){try{return !!window.WorkClockAndroid?.rompslompHasToken?.()}catch(_){return false}}
function rompslompApiError(response){const body=response?.body||{},detail=body.error?.message||body.message||`Rompslomp returned HTTP ${response?.status||"error"}.`;const error=new Error(detail);error.status=Number(response?.status)||0;error.type=body.error?.type||"";return error}
function requestRompslomp(method,path,body=null){return new Promise((resolve,reject)=>{const bridge=window.WorkClockAndroid;if(typeof bridge?.rompslompRequest!=="function"){reject(new Error("Rompslomp API access is only available in the Android app."));return}const id=`rs-${Date.now().toString(36)}-${(++rompslompRequestCounter).toString(36)}`;const timeout=setTimeout(()=>{if(!rompslompPendingRequests.has(id))return;rompslompPendingRequests.delete(id);const error=new Error("Rompslomp did not respond in time. Check the export in Rompslomp before trying again.");error.status=0;reject(error)},30000);rompslompPendingRequests.set(id,{resolve,reject,timeout});try{bridge.rompslompRequest(id,method,path,body?JSON.stringify(body):"")}catch(error){clearTimeout(timeout);rompslompPendingRequests.delete(id);reject(error)}})}
window.__WorkClockRompslompResponse=function(id,response){const pending=rompslompPendingRequests.get(String(id));if(!pending)return;rompslompPendingRequests.delete(String(id));clearTimeout(pending.timeout);pending.resolve(response||{ok:false,status:0,body:{error:{message:"Empty response from Rompslomp."}}})};
function rompslompRequireOk(response){if(!response?.ok)throw rompslompApiError(response);return response}
function localDateInput(date){const p=n=>String(n).padStart(2,"0");return `${date.getFullYear()}-${p(date.getMonth()+1)}-${p(date.getDate())}`}
function rompslompSetDefaultRange(){const r=rompslompData();if(r.dateFrom&&r.dateTo)return;const now=new Date();r.dateFrom=localDateInput(new Date(now.getFullYear(),now.getMonth(),1));r.dateTo=localDateInput(now);}
function rompslompApplyPeriod(period){const r=rompslompData(),now=new Date(),today=new Date(now.getFullYear(),now.getMonth(),now.getDate());r.period=period;if(period==="custom")return;let from,to;if(period==="this-month"){from=new Date(today.getFullYear(),today.getMonth(),1);to=today}else if(period==="last-month"){from=new Date(today.getFullYear(),today.getMonth()-1,1);to=new Date(today.getFullYear(),today.getMonth(),0)}else{const monday=new Date(today);monday.setDate(monday.getDate()-((monday.getDay()+6)%7));if(period==="this-week"){from=monday;to=today}else{from=new Date(monday);from.setDate(from.getDate()-7);to=new Date(monday);to.setDate(to.getDate()-1)}}r.dateFrom=localDateInput(from);r.dateTo=localDateInput(to)}
function renderRompslompConnection(){const hasToken=rompslompHasToken(),r=rompslompData(),connectPanel=$("#rompslompConnectPanel"),connectedPanel=$("#rompslompConnectedPanel"),badge=$("#rompslompBadge");connectPanel.classList.toggle("hidden",hasToken);connectedPanel.classList.toggle("hidden",!hasToken);badge.textContent=hasToken?"Token saved":"Not connected";badge.classList.toggle("connected",hasToken);if(!hasToken)return;const select=$("#rompslompCompany"),companies=r.companies||[];select.innerHTML=companies.length?companies.map(c=>`<option value="${esc(c.id)}">${esc(c.name)}</option>`).join(""):'<option value="">Load administrations first</option>';if(r.companyId&&!companies.some(c=>String(c.id)===String(r.companyId))&&r.companyName)select.insertAdjacentHTML("beforeend",`<option value="${esc(r.companyId)}">${esc(r.companyName)}</option>`);select.value=r.companyId||"";}
function renderRompslompMappings(){const box=$("#rompslompMappings"),r=rompslompData(),projects=state.projects.slice().sort((a,b)=>a.name.localeCompare(b.name)),customers=r.customers||[];if(!projects.length){box.innerHTML=`<div class="meta">${esc(uiText("No WorkClock projects yet."))}</div>`;return}if(!customers.length){box.innerHTML=`<div class="notice">${esc(uiText("Load customers from Rompslomp to link your WorkClock projects."))}</div>`;return}const mappingById=new Map(r.projectMappings.map(m=>[String(m.workClockProjectId),m]));box.innerHTML=projects.map(project=>{const mapping=mappingById.get(String(project.id));const options=['<option value="">Choose a Rompslomp customer</option>',...customers.map(c=>`<option value="${esc(c.id)}" ${mapping?.customerId===String(c.id)?"selected":""}>${esc(c.name)}</option>`)].join("");return `<div class="exportMapping"><div class="exportMappingName" data-i18n-ignore>${esc(project.name)}</div><select data-rompslomp-project="${esc(project.id)}" aria-label="${esc(uiText("Rompslomp customer for"))} ${esc(project.name)}">${options}</select>${mapping?`<div class="meta">${esc(mapping.customerName||customers.find(c=>c.id===mapping.customerId)?.name||"")}</div>`:""}</div>`}).join("")}
function renderRompslompPreview(){const box=$("#rompslompPreview"),button=$("#rompslompExportButton"),r=rompslompData(),from=$("#rompslompFrom").value||r.dateFrom||"",to=$("#rompslompTo").value||r.dateTo||"";const rows=window.WorkClockRompslompExport.buildRows(state.history,r.projectMappings,r.exportHistory,from,to);const ready=rows.filter(x=>x.status==="new"||x.status==="update"),unmapped=rows.filter(x=>x.status==="unmapped"),already=rows.filter(x=>x.status==="exported"),uncertain=rows.filter(x=>x.status==="uncertain"),minutes=rows.filter(x=>x.status!=="unmapped"&&x.status!=="uncertain").reduce((n,x)=>n+x.netMinutes,0);const hours=fmtDuration(minutes*60000);const groups=new Map();for(const row of rows.filter(x=>x.customerId)){const key=row.customerId;if(!groups.has(key))groups.set(key,{name:row.customerName||key,rows:[],minutes:0});const group=groups.get(key);group.rows.push(row);group.minutes+=row.netMinutes}const summary=`<div class="exportSummary"><div class="exportSummaryItem"><span>${esc(uiText("To export"))}</span><strong>${ready.length}</strong></div><div class="exportSummaryItem"><span>${esc(uiText("Net hours"))}</span><strong>${hours}</strong></div><div class="exportSummaryItem"><span>${esc(uiText("Unlinked"))}</span><strong>${unmapped.length}</strong></div></div>`;const grouped=[...groups.values()].map(g=>`<div class="exportCustomerGroup"><div class="exportCustomerHead"><span>${esc(g.name)}</span><strong>${fmtDuration(g.minutes*60000)}</strong></div><div class="exportCustomerProjects">${g.rows.map(x=>`${esc(x.projectName)} · ${fmtDuration(x.netMinutes*60000)}${x.status==="exported"?` · ${esc(uiText("Already exported"))}`:x.status==="update"?` · ${esc(uiText("Will update"))}`:""}`).join("<br>")}</div></div>`).join("");let note="";if(!rows.length)note=uiText("No confirmed hours in this period.");else if(unmapped.length)note=`${unmapped.length} ${uiText("project entries have no customer link. Link them above; mapped entries can still be exported.")}`;if(uncertain.length)note+=(note?" ":"")+`${uncertain.length} ${uiText("entries need checking in Rompslomp before retrying.")}`;box.innerHTML=summary+(grouped||`<div class="meta">${esc(uiText("No hours to show for this period."))}</div>`)+(note?`<div class="notice ${uncertain.length?"bad":""}">${esc(note)}</div>`:"");button.disabled=!rompslompHasToken()||!r.companyId||ready.length===0;button.textContent=ready.length?uiText("Send to Rompslomp"):uiText("Export hours to Rompslomp");button.dataset.ready=String(ready.length)}
function renderRompslompHistory(){const box=$("#rompslompExportHistory"),r=rompslompData(),items=r.exportHistory.slice().sort((a,b)=>String(b.exportedAt||"").localeCompare(String(a.exportedAt||"")));$("#rompslompHistoryCount").textContent=`${items.length} ${uiText("records")}`;if(!items.length){box.innerHTML=`<div class="meta">${esc(uiText("No exports yet."))}</div>`;return}box.innerHTML=items.slice(0,20).map(item=>{const needsCheck=item.status==="uncertain"||item.status==="sending";const status=needsCheck?"uncertain":item.status==="error"?"error":item.status==="updated"?"updated":"";const label=needsCheck?uiText("Check in Rompslomp"):item.status==="error"?uiText("Failed"):item.status==="updated"?uiText("Updated"):uiText("Exported");return `<div class="exportHistoryItem"><div><strong data-i18n-ignore>${esc(item.projectName||"WorkClock project")}</strong><div class="meta">${esc(item.date||"")} · ${esc(item.customerName||"")} · ${fmtDuration((Number(item.netMinutes)||0)*60000)}</div>${item.lastError?`<div class="meta">${esc(item.lastError)}</div>`:""}${needsCheck?`<button class="btn small" type="button" data-rompslomp-reset="${esc(item.segmentId)}" style="margin-top:6px">${esc(uiText("Retry after checking"))}</button>`:""}</div><span class="exportHistoryStatus ${status}">${esc(label)}</span></div>`}).join("")}
function renderExportView(){rompslompSetDefaultRange();const r=rompslompData();$("#rompslompPeriod").value=r.period;$("#rompslompFrom").value=r.dateFrom;$("#rompslompTo").value=r.dateTo;renderRompslompConnection();renderRompslompMappings();renderRompslompPreview();renderRompslompHistory()}
async function rompslompLoadCompanies(){setNotice("rompslompSyncStatus",uiText("Loading Rompslomp administrations…"));try{const response=rompslompRequireOk(await requestRompslomp("GET","/api/v1/companies"));const companies=Array.isArray(response.body?.companies)?response.body.companies:[];if(!companies.length)throw new Error(uiText("No administrations were returned by Rompslomp."));const r=rompslompData(),previous=r.companyId;r.companies=companies.filter(c=>c&&c.id!=null).map(c=>({id:String(c.id),name:String(c.name||"Administration")}));let selected=r.companies.find(c=>c.id===String(previous||""));if(!selected&&r.companies.length===1)selected=r.companies[0];r.companyId=selected?.id||null;r.companyName=selected?.name||null;if(!selected){r.customers=[];persist();renderExportView();setNotice("rompslompSyncStatus",`${r.companies.length} ${uiText("administrations found.")} ${uiText("Choose the administration to use.")}`,"good");return}persist();renderExportView();await rompslompLoadCustomers()}catch(error){setNotice("rompslompSyncStatus",error.message||uiText("Could not connect to Rompslomp."),"bad")}}
async function rompslompLoadCustomers(){const r=rompslompData();if(!r.companyId){setNotice("rompslompSyncStatus",uiText("Choose an administration first."),"bad");return}setNotice("rompslompSyncStatus",uiText("Loading customers…"));try{const all=[];let page=1,total=0;while(page<=100){const path=`/api/v1/companies/${encodeURIComponent(r.companyId)}/contacts?selection=customers&page=${page}&per_page=40`;const response=rompslompRequireOk(await requestRompslomp("GET",path));const list=Array.isArray(response.body?.contacts)?response.body.contacts:[];all.push(...list);total=Number(response.total)||total;if(total&&all.length>=total)break;const perPage=Number(response.perPage)||40;if(!list.length||(!total&&list.length<perPage))break;page++}r.customers=all.filter(c=>c&&c.id!=null).map(c=>({id:String(c.id),name:String(c.name||c.company_name||c.contact_person_name||"Customer")})).sort((a,b)=>a.name.localeCompare(b.name));r.lastCustomerSync=nowISO();persist();renderExportView();setNotice("rompslompSyncStatus",`${r.customers.length} ${uiText("customers loaded.")}`,"good")}catch(error){setNotice("rompslompSyncStatus",error.message||uiText("Could not load customers."),"bad")}}
async function rompslompConnect(){const token=$("#rompslompToken").value.trim();if(!token){setNotice("rompslompConnectionStatus",uiText("Paste your Rompslomp API token first."),"bad");return}if(!window.WorkClockAndroid?.rompslompSetToken){setNotice("rompslompConnectionStatus",uiText("Connect from the WorkClock Android app."),"bad");return}const saved=WorkClockAndroid.rompslompSetToken(token);if(!saved){setNotice("rompslompConnectionStatus",uiText("Could not store the API token securely."),"bad");return}$("#rompslompToken").value="";renderExportView();await rompslompLoadCompanies()}
function rompslompDisconnect(){try{WorkClockAndroid.rompslompClearToken()}catch(_){}const r=rompslompData();r.companies=[];r.customers=[];r.companyId=null;r.companyName=null;persist();renderExportView();setNotice("rompslompConnectionStatus",uiText("Rompslomp disconnected. Saved project links and export history remain on this device."),"good")}
function saveRompslompMapping(projectId,customerId){const r=rompslompData();r.projectMappings=r.projectMappings.filter(x=>String(x.workClockProjectId)!==String(projectId));if(customerId){const project=state.projects.find(x=>String(x.id)===String(projectId)),customer=r.customers.find(x=>String(x.id)===String(customerId));if(project&&customer)r.projectMappings.push({workClockProjectId:String(project.id),workClockProjectName:project.name,customerId:String(customer.id),customerName:customer.name,updatedAt:nowISO()})}persist();renderExportView()}
function updateRompslompDateRange(){const r=rompslompData();r.dateFrom=$("#rompslompFrom").value;r.dateTo=$("#rompslompTo").value;r.period="custom";persist();renderRompslompPreview()}
function rompslompHourId(response){return response?.body?.hour?.id??response?.body?.id??response?.body?.hours?.[0]?.id??null}
function saveRompslompExportRecord(row,values){const r=rompslompData(),index=r.exportHistory.findIndex(x=>String(x.segmentId)===String(row.segmentId));const entry={segmentId:row.segmentId,dayId:row.dayId,hourId:values.hourId==null?null:String(values.hourId),customerId:row.customerId,customerName:row.customerName,projectName:row.projectName,date:row.date,netMinutes:row.netMinutes,fingerprint:values.fingerprint??row.fingerprint,exportedAt:values.exportedAt||nowISO(),status:values.status,lastError:values.lastError||null};if(index>=0)r.exportHistory[index]={...r.exportHistory[index],...entry};else r.exportHistory.push(entry);persist()}
async function exportRompslompHours(){const r=rompslompData();if(!rompslompHasToken()||!r.companyId)return;const rows=window.WorkClockRompslompExport.buildRows(state.history,r.projectMappings,r.exportHistory,$("#rompslompFrom").value,$("#rompslompTo").value),ready=rows.filter(x=>x.status==="new"||x.status==="update");if(!ready.length)return;const button=$("#rompslompExportButton");button.disabled=true;let succeeded=0,failed=0,uncertain=0;setNotice("rompslompExportStatus",`${uiText("Sending")} 0/${ready.length}…`);for(let i=0;i<ready.length;i++){const row=ready[i],base=`/api/v1/companies/${encodeURIComponent(r.companyId)}/hours`;let method=row.status==="update"?"PATCH":"POST",path=method==="PATCH"?`${base}/${encodeURIComponent(row.previous.hourId)}`:base,payload=method==="PATCH"?window.WorkClockRompslompExport.buildHourPatchPayload(row):window.WorkClockRompslompExport.buildHourPayload(row);saveRompslompExportRecord(row,{hourId:row.previous?.hourId||null,status:"sending",fingerprint:row.previous?.fingerprint||null});try{let response=await requestRompslomp(method,path,payload);if(!response.ok&&method==="PATCH"&&response.status===404){method="POST";path=base;payload=window.WorkClockRompslompExport.buildHourPayload(row);response=await requestRompslomp(method,path,payload)}if(!response.ok)throw rompslompApiError(response);const id=rompslompHourId(response)||row.previous?.hourId||null;if(!id&&method==="POST"){uncertain++;saveRompslompExportRecord(row,{hourId:null,status:"uncertain",fingerprint:row.fingerprint,lastError:uiText("Rompslomp accepted the request but returned no hour ID. Check Rompslomp before retrying.")});continue}const status=method==="PATCH"?"updated":"exported";saveRompslompExportRecord(row,{hourId:id,status,fingerprint:row.fingerprint});succeeded++}catch(error){failed++;const isUncertain=!Number(error.status)||Number(error.status)>=500;if(isUncertain){uncertain++;saveRompslompExportRecord(row,{hourId:row.previous?.hourId||null,status:"uncertain",fingerprint:row.previous?.fingerprint||null,lastError:error.message})}else{saveRompslompExportRecord(row,{hourId:row.previous?.hourId||null,status:"error",fingerprint:row.previous?.fingerprint||null,lastError:error.message})}}setNotice("rompslompExportStatus",`${uiText("Sending")} ${i+1}/${ready.length} · ${succeeded} ${uiText("done")}, ${failed} ${uiText("failed")}`);renderRompslompHistory()}renderRompslompPreview();if(uncertain)setNotice("rompslompExportStatus",`${succeeded} ${uiText("hours sent.")} ${uncertain} ${uiText("entries need checking in Rompslomp before retrying.")}`,"bad");else if(failed)setNotice("rompslompExportStatus",`${succeeded} ${uiText("hours sent.")} ${failed} ${uiText("failed. Correct the problem and retry.")}`,"bad");else setNotice("rompslompExportStatus",`${succeeded} ${uiText("hours sent to Rompslomp.")}`,"good");renderRompslompHistory();renderRompslompPreview()}

function renderSettings(){const s=state.settings;$("#startFrom").value=s.startFrom;$("#startUntil").value=s.startUntil;$("#finishFrom").value=s.finishFrom;$("#finishUntil").value=s.finishUntil;$("#defaultRadius").value=s.defaultRadius;$("#routingProvider").value=s.routingProvider;$("#orsKey").value=s.orsKey;$("#strongReminders").checked=!!s.strongReminders}

// Weekstaat reads from the saved workdays.
let weekSheetMode=localStorage.getItem("workclock-history-mode")==="week"?"week":"days";
const WEEK_LAST_VISIT_KEY="workclock-week-last-visit";
let weekSheetAnchor=(()=>{const val=localStorage.getItem("workclock-week-anchor");if(!val||!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(val))return null;const date=new Date(val+"T12:00:00");return Number.isFinite(date.getTime())?date:null})();
let weekProjectFilter="";
function markWeekViewed(){
  const last=Number(localStorage.getItem(WEEK_LAST_VISIT_KEY)||0);
  if(!last||last>Date.now()||Date.now()-last>=24*3600000)weekSheetAnchor=mondayOfWeek(new Date());
  localStorage.setItem(WEEK_LAST_VISIT_KEY,String(Date.now()));
}
function mondayOfWeek(date){
  const d=new Date(date.getFullYear(),date.getMonth(),date.getDate(),12);
  d.setDate(d.getDate()-((d.getDay()+6)%7));return d;
}
function isoWeekData(monday){
  const thu=new Date(monday.getFullYear(),monday.getMonth(),monday.getDate(),12);
  thu.setDate(thu.getDate()+3);
  const year=thu.getFullYear();
  const jan4=mondayOfWeek(new Date(year,0,4,12));
  const week=1+Math.round((Date.UTC(thu.getFullYear(),thu.getMonth(),thu.getDate())-Date.UTC(jan4.getFullYear(),jan4.getMonth(),jan4.getDate()+3))/604800000);
  return {year,week};
}
function weekClock(iso){return iso?fmtTime(iso):"—"}
function weekDuration(minutes){const mins=Math.max(0,Math.floor(minutes));return `${Math.floor(mins/60)}u${String(mins%60).padStart(2,"0")}`}
function weekKm(km){if(!Number.isFinite(km))return "—";const n=km.toFixed(1);return n.endsWith(".0")?n.slice(0,-2):n}
function daysInWeek(anchor){
  const monday=mondayOfWeek(anchor);
  const keys=Array.from({length:7},(_,i)=>{const d=new Date(monday);d.setDate(monday.getDate()+i);return {date:d,key:localDateKey(d)}});
  const groups=new Map(keys.map(k=>[k.key,[]]));
  for(const day of [...state.history,...(state.currentDay?.start?[state.currentDay]:[])]){
    const key=day.date||((day.start&&localDateKey(new Date(day.start)))||"");
    if(groups.has(key)&&day.start)groups.get(key).push(day);
  }
  return keys.map(k=>({ ...k, entries:groups.get(k.key)}));
}
function renderWeekSheet(){
  const anchor=weekSheetAnchor||mondayOfWeek(new Date()),monday=mondayOfWeek(anchor);
  weekSheetAnchor=monday;
  localStorage.setItem("workclock-week-anchor",localDateKey(monday));
  const {year,week}=isoWeekData(monday),sunday=new Date(monday);
  sunday.setDate(monday.getDate()+6);
  const label=d=>d.toLocaleDateString(window.WorkClockI18n?.locale || "nl-NL",{day:"numeric",month:"short"});
  $("#weekHeading").textContent=`${typeof uiText === "function" ? uiText("Week") : "Week"} ${week}`;
   const selector=$("#weekProjectSelect");
  const names=[...new Set(state.history.flatMap(d=>(d.segments||[]).map(seg=>seg.projectName).filter(Boolean)))].sort((a,b)=>a.localeCompare(b));
  selector.innerHTML='<option value="">All projects</option>'+names.map(n=>`<option data-i18n-ignore value="${esc(n)}">${esc(n)}</option>`).join("");
  if(!names.includes(weekProjectFilter))weekProjectFilter="";
  selector.value=weekProjectFilter;
  $("#weekRange").textContent=`${label(monday)} – ${label(sunday)} ${year}`;
  $("#weekNow").disabled=localDateKey(monday)===localDateKey(mondayOfWeek(new Date()));
  $("#weekNow").setAttribute("aria-current",$("#weekNow").disabled?"date":"false");
  const weekdayFormatter=window.WorkClockI18n?new Intl.DateTimeFormat(window.WorkClockI18n.locale,{weekday:"short"}):null;
  const weekdays=["ma","di","wo","do","vr","za","zo"];
  const todayKey=localDateKey(new Date());
  const projects=new Set();
  let totalMinutes=0,totalDistance=0,hasDistance=false,hasDraft=false;
  $("#weekTableBody").innerHTML=daysInWeek(monday).map(({date,entries},i)=>{
    let first=null,last=null,minutes=0,breaks=0,km=0,validDistance=false,finishedCount=0;
    for(const d of entries){
      const start=new Date(d.start).getTime(),end=d.stop?new Date(d.stop).getTime():NaN;
      if(Number.isFinite(start)&&(!first||start<first))first=start;
      if(Number.isFinite(end)&&(!last||end>last))last=end;
      if(Number.isFinite(start)&&Number.isFinite(end)&&end>=start){
        const pause=Math.max(0,Number(d.breakMin)||0);
        minutes+=Math.max(0,Math.floor((end-start)/60000)-pause);
        breaks+=pause;finishedCount++;
      } else hasDraft=true;
      for(const c of [d.commuteOut,d.commuteBack]){
        if(c&&Number.isFinite(Number(c.km))){km+=Math.max(0,Number(c.km));validDistance=true;}
      }
      for(const seg of d.segments||[])if(seg.projectName)projects.add(seg.projectName.trim());
    }
    if(weekProjectFilter){
      const matching=entries.flatMap(d=>(d.segments||[]).filter(seg=>seg.projectName===weekProjectFilter).map(seg=>({day:d,seg})));
      if(!matching.length){first=null;last=null;minutes=0;breaks=0;validDistance=false;finishedCount=0;km=0;}
      else{
        first=Math.min(...matching.map(x=>new Date(x.seg.start).getTime()));
        last=Math.max(...matching.map(x=>new Date(x.seg.stop).getTime()));
        minutes=0;breaks=0;finishedCount=0;km=0;validDistance=false;
        for(const d of entries){
          const all=(d.segments||[]),hits=all.filter(seg=>seg.projectName===weekProjectFilter);
          if(!hits.length||!d.stop)continue;
          const gross=Math.max(0,Math.floor((new Date(d.stop)-new Date(d.start))/60000));
          const selected=hits.reduce((v,seg)=>v+Math.max(0,Math.round((new Date(seg.stop)-new Date(seg.start))/60000)),0);
          const pause=Math.round((Number(d.breakMin)||0)*selected/Math.max(1,gross));
          minutes+=Math.max(0,selected-pause);breaks+=pause;finishedCount++;
          if(all.length===hits.length){
            for(const c of [d.commuteOut,d.commuteBack])if(c&&Number.isFinite(Number(c.km))){km+=Math.max(0,Number(c.km));validDistance=true;}
          }
        }
      }
    }
    totalMinutes+=minutes;if(validDistance){totalDistance+=km;hasDistance=true;}
    const blank=!entries.length,partial=!!entries.length&&(finishedCount!==entries.length||entries.some(d=>d.status!=="confirmed"));if(partial)hasDraft=true;
    const dateLabel=`${String(date.getDate()).padStart(2,"0")}-${String(date.getMonth()+1).padStart(2,"0")}-${String(date.getFullYear()).slice(-2)}`;
    const startLabel=first!==null?weekClock(first):"—",endLabel=last!==null?weekClock(last):"—";
    const pauseLabel=finishedCount?`${Math.floor(breaks/60)}:${String(breaks%60).padStart(2,"0")}`:"—";
    const hoursLabel=finishedCount?weekDuration(minutes):"—";
    const distLabel=validDistance?weekKm(km):"—";
    return `<tr data-date="${localDateKey(date)}" class="${blank?"weekBlank":""} ${partial?"weekDraft":""} ${entries.length?"weekAction":""} ${localDateKey(date)===todayKey?"weekToday":""}"><td>${weekdayFormatter?weekdayFormatter.format(date).replace(/\.$/,"").toLocaleLowerCase():weekdays[i]}${partial?"*":""}</td><td>${dateLabel}</td><td>${startLabel}</td><td>${endLabel}</td><td>${pauseLabel}</td><td>${hoursLabel}</td><td>${distLabel}</td></tr>`;
  }).join("");
  $("#weekTotalHours").textContent=totalMinutes?weekDuration(totalMinutes):"—";
  $("#weekTotalKm").textContent=hasDistance?weekKm(totalDistance):"—";
  $("#weekProjects").textContent=weekProjectFilter||[...projects].filter(Boolean).join(" · ")||"—";
  $("#weekFilterInfo").textContent=weekProjectFilter?"Project hours: breaks divided proportionally. Journeys are shown only when the whole workday belongs to this project. Tap a row to edit.":"Tap a day to edit it. Hours exclude breaks; kilometres use registered journeys.";
  $("#weekDraftNote").classList.toggle("hidden",!hasDraft);
}
window.__WorkClockWeekResume=()=>{
  if(document.querySelector(".view.active")?.dataset.view==="history"&&weekSheetMode==="week"){
    markWeekViewed();renderWeekSheet();
  }
};
window.__WorkClockRestoreHistoryMode=()=>showHistoryMode(weekSheetMode);
function showHistoryMode(mode){
  weekSheetMode=mode==="week"?"week":"days";
  localStorage.setItem("workclock-history-mode",weekSheetMode);
  $("#historyDaysPanel").classList.toggle("hidden",weekSheetMode!=="days");
  $("#weekSheetPanel").classList.toggle("hidden",weekSheetMode!=="week");
  $("#historyShowDays").classList.toggle("active",weekSheetMode==="days");
  $("#historyShowWeek").classList.toggle("active",weekSheetMode==="week");
  $("#historyShowDays").setAttribute("aria-pressed",String(weekSheetMode==="days"));
  $("#historyShowWeek").setAttribute("aria-pressed",String(weekSheetMode==="week"));
  if(weekSheetMode==="week"){
    if(document.querySelector(".view.active")?.dataset.view==="history")markWeekViewed();
    renderWeekSheet();
    if(rhythmMode==="active"&&state.history.length)setRhythmMode("completed");
  }
}
function attentionDays(){
  const issues=[];
  const d=state.currentDay;
  if(d&&dayHasData(d)){
    if(d.start&&!d.stop){
      // A running shift is normal, including one crossing midnight.
      // Only a clock left running for over 24 hours needs review.
      const elapsed=Date.now()-new Date(d.start).getTime();
      if(Number.isFinite(elapsed)&&elapsed>24*3600000)
        issues.push({day:d,reason:"Workday still running after 24 hours"});
    }
    else if(d.start&&d.stop)issues.push({day:d,reason:"Unconfirmed workday"});
  }
  for(const day of state.history){
    if(day.status!=="confirmed")issues.push({day,reason:"Unconfirmed previous day"});
    else if(day.start&&day.stop&&!day.manuallyAdded&&day.workplaceId&&!day.commuteBack)issues.push({day,reason:"Return trip missing"});
    else if(!day.start||!day.stop||!day.segments?.length)issues.push({day,reason:"Incomplete workday"});
  }
  return issues;
}
function renderAttention(){
  const issues=attentionDays(),card=$("#attentionStrip");
  card.classList.toggle("hidden",issues.length===0);
  $("#attentionLabel").textContent=window.WorkClockI18n?.attentionCount(issues.length) || `${issues.length} workday${issues.length===1?"":"s"} need attention`;
  const nav=$("#attentionNav");if(nav){nav.textContent=String(issues.length);nav.classList.toggle("hidden",!issues.length)}
}
function jumpToAttention(){
  const first=attentionDays()[0];if(!first)return;
  if(first.day===state.currentDay){window.__activateWorkClockView?.("today");return}
  const index=state.history.slice().sort((a,b)=>new Date(b.start)-new Date(a.start)).findIndex(d=>d.id===first.day.id);
  if(index>=historyLimit){historyLimit=index+1;renderHistory()}
  showHistoryMode("days");const el=$("#historyList").querySelector('[data-day-id="'+first.day.id+'"]');
  el?.scrollIntoView({behavior:"smooth",block:"center"});
}
let historyLimit=60;
function renderHistory(){const box=$("#historyList");$("#clearHistory").closest(".section").classList.toggle("hidden",!state.history.length);if(!state.history.length){box.innerHTML='<div class="meta">No confirmed workdays yet.</div>';$("#historyShowOlder").classList.add("hidden");return}box.innerHTML="";for(const d of state.history.slice().sort((a,b)=>new Date(b.start)-new Date(a.start)).slice(0,historyLimit)){const ms=Math.max(0,new Date(d.stop)-new Date(d.start)-d.breakMin*60000),km=(d.commuteOut?.km||0)+(d.commuteBack?.km||0),el=document.createElement("div");el.className="historyItem";el.dataset.dayId=d.id;el.innerHTML=`<div class="historyTop"><strong>${fmtDate(d.start)}</strong><strong>${fmtDuration(ms)}</strong></div><div class="meta">${fmtTime(d.start)}–${fmtTime(d.stop)} · ${uiText("break")} ${d.breakMin} ${uiText("min")} · ${km.toFixed(1)} km${d.manuallyAdded?" · "+uiText("manual entry"):""}</div>${projectLines(d)}${d.commuteOut?`<div class="meta" style="margin-top:7px">${esc(d.commuteOut.from)} → ${esc(d.commuteOut.to)}: ${d.commuteOut.km.toFixed(1)} km</div>`:""}${d.commuteBack?`<div class="meta">${esc(d.commuteBack.from)} → ${esc(d.commuteBack.to)}: ${d.commuteBack.km.toFixed(1)} km</div>`:(!d.manuallyAdded&&d.workplaceId?`<div class="notice">Return route pending · open WorkClock at a saved home.</div>`:"")}<div class="buttonRow" style="margin-top:10px"><button class="hold mini editDay"><div class="fill"></div><span>HOLD TO EDIT</span></button><button class="hold mini danger deleteDay"><div class="fill"></div><span>HOLD TO DELETE</span></button></div>`;wireHold(el.querySelector(".editDay"),()=>beginEditDay(d.id));wireHold(el.querySelector(".deleteDay"),()=>deletePastDay(d.id));box.appendChild(el)}
const older=$("#historyShowOlder"),remaining=Math.max(0,state.history.length-historyLimit);
older.classList.toggle("hidden",remaining===0);older.textContent=remaining?`Show older workdays (${remaining} remaining)`:"";}
let renderInitialized=false;
function renderAll(){
  renderStatus();renderToday();renderProjectSuggestions();renderAttention();
  if(!renderInitialized){renderLocations();renderSettings();renderHistory();renderExportView();renderInitialized=true;return}
  const active=document.querySelector(".view.active")?.dataset.view;
  if(active==="places")renderLocations();
  // Settings inputs are intentionally left alone while the user is editing them.
  else if(active==="history"){renderHistory();if(weekSheetMode==="week")renderWeekSheet()}
  else if(active==="export")renderExportView()
}
window.__WorkClockRefreshView=function(name){
  if(name==="history"){renderHistory();renderAttention();if(weekSheetMode==="week"){markWeekViewed();renderWeekSheet()}}
  else if(name==="places"){renderLocations();refreshAndroidStatus()}
  else if(name==="export")renderExportView()
  else if(name==="settings")renderSettings();
};
function updateTimer(){const d=getToday();let ms=0;if(d.start)ms=(d.stop?new Date(d.stop):new Date())-new Date(d.start);$("#timer").textContent=fmtTimer(ms)}
function confirmToday(){const d=getToday(),err=coverageError(d);if(err){setNotice("mainMessage",err,"bad");return}const returnPending=!!(d.workplaceId&&!d.commuteBack&&!d.manuallyAdded);d.status="confirmed";state.history.push(deepCopy(d));state.history.sort((a,b)=>new Date(a.start)-new Date(b.start));state.currentDay=blankDay();persist();saveSafetySnapshot("Confirmed workday");writeBackupToFolder(true);renderAll();setNotice("mainMessage",returnPending?"Workday confirmed. Return route is pending and will be added when WorkClock sees you at a saved home.":"Workday confirmed and added to history.","good")}
function clearToday(){if(!confirm(uiText("Clear today's unconfirmed draft?")))return;saveSafetySnapshot("Before clearing draft");state.currentDay=blankDay();persist();renderAll();setNotice("mainMessage","Today's draft cleared.")}

function updateManualModeUI(){const mode=$("#manualDistanceMode").value,auto=mode==="auto",manual=mode==="manual",keep=mode==="keep";$("#manualStartHome").disabled=!auto;$("#manualEndHome").disabled=!auto;$("#manualCalculate").disabled=!auto;$("#manualKm").disabled=!manual;$("#manualDistanceMode").querySelector('option[value="keep"]').disabled=!manualEditDayId;if(keep&&!manualEditDayId)$("#manualDistanceMode").value="auto"}
async function manualDistancePreview(){const w=locationById($("#manualWork").value),h1=locationById($("#manualStartHome").value),h2=locationById($("#manualEndHome").value);if(w?.type!=="work"||h1?.type!=="home"||h2?.type!=="home"){setNotice("manualMessage","Choose a workplace, start home and return home.","bad");return null}setNotice("manualMessage","Calculating road distances…");const out=await routeBetween(h1,w),back=await routeBetween(w,h2);if(!out||!back){setNotice("manualMessage","Road-distance calculation failed. Check internet/routing settings.","bad");return null}const result={out,back,h1,h2,w,total:out.km+back.km};setNotice("manualMessage",`${h1.name} → ${w.name}: ${out.km.toFixed(1)} km · ${w.name} → ${h2.name}: ${back.km.toFixed(1)} km · total ${result.total.toFixed(1)} km`,"good");return result}
function repeatPreviousWorkday(){
  if(manualEditDayId)return setNotice("manualMessage","Cancel editing before copying another workday.","bad");
  const previous=state.history.filter(d=>d.start&&d.stop).sort((a,b)=>new Date(b.start)-new Date(a.start))[0];
  if(!previous)return setNotice("manualMessage","No completed workday to copy yet.","bad");
  const target=$("#manualDate").value;
  $("#manualStart").value=timeValue(previous.start);
  $("#manualFinish").value=timeValue(previous.stop);
  $("#manualBreak").value=String(previous.breakMin||0);
  $("#manualWork").value=previous.workplaceId||"";
  $("#manualStartHome").value=previous.startHomeId||"";
  $("#manualEndHome").value=previous.endHomeId||"";
  const canAuto=!!(previous.workplaceId&&previous.startHomeId&&previous.endHomeId);
  $("#manualDistanceMode").value=canAuto?"auto":"manual";
  $("#manualKm").value=((Number(previous.commuteOut?.km)||0)+(Number(previous.commuteBack?.km)||0)).toFixed(1);
  manualSegmentDraft=(previous.segments||[]).map((seg,i,all)=>({
    id:uid("draftseg"),projectName:seg.projectName||"",
    endTime:i<all.length-1?timeValue(seg.stop):null,endISO:null
  }));
  if(!manualSegmentDraft.length)manualSegmentDraft=[{id:uid("draftseg"),projectName:"",endTime:null,endISO:null}];
  $("#manualDate").value=target;
  renderManualSegments();updateManualModeUI();
  setNotice("manualMessage","Previous workday copied. Check the date, hours, workplace and kilometres before saving.","good");
}
function resetManualEditor(){manualEditDayId=null;manualOriginalTimestamps=null;const yesterday=new Date();yesterday.setDate(yesterday.getDate()-1);$("#manualTitle").textContent="Add a past workday manually";$("#manualSubtitle").textContent="For missed detection, forgotten registration, or work from before the app existed.";$("#manualDate").value=localDateKey(yesterday);$("#manualStart").value="07:00";$("#manualFinish").value="16:00";$("#manualBreak").value="30";$("#manualDistanceMode").value="auto";$("#manualKm").value="";$("#manualSaveHold span").textContent="HOLD TO ADD PAST WORKDAY";$("#cancelManualEdit").disabled=true;manualSegmentDraft=[{id:uid("draftseg"),projectName:"",endTime:null,endISO:null}];renderManualSegments();updateManualModeUI();setNotice("manualMessage","Choose the details for the historical workday.")}
function beginEditDay(id){const d=findDay(id);if(!d||d===state.currentDay)return;manualEditDayId=id;manualOriginalTimestamps={date:d.date||localDateKey(new Date(d.start)),startISO:d.start,stopISO:d.stop,startTime:timeValue(d.start),finishTime:timeValue(d.stop)};$("#manualTitle").textContent="Edit past workday";$("#manualSubtitle").textContent=`Editing ${fmtDate(d.start)}. Saving replaces this historical record.`;$("#manualDate").value=manualOriginalTimestamps.date;$("#manualStart").value=manualOriginalTimestamps.startTime;$("#manualFinish").value=manualOriginalTimestamps.finishTime;$("#manualBreak").value=String(d.breakMin);fillLocationSelects();$("#manualWork").value=d.workplaceId||"";$("#manualStartHome").value=d.startHomeId||"";$("#manualEndHome").value=d.endHomeId||"";$("#manualDistanceMode").value="keep";$("#manualKm").value=((d.commuteOut?.km||0)+(d.commuteBack?.km||0)).toFixed(1);manualSegmentDraft=(d.segments||[]).map((s,i,a)=>({id:s.id||uid("draftseg"),projectName:s.projectName||"",endTime:i<a.length-1?timeValue(s.stop):null,endISO:i<a.length-1?s.stop:null}));if(!manualSegmentDraft.length)manualSegmentDraft=[{id:uid("draftseg"),projectName:"",endTime:null,endISO:null}];$("#manualSaveHold span").textContent="HOLD TO SAVE CHANGES";$("#cancelManualEdit").disabled=false;renderManualSegments();updateManualModeUI();setNotice("manualMessage","Edit the day, then hold Save Changes.","good");$("#manualCard").classList.remove("collapsed");window.__activateWorkClockView?.("history");setTimeout(()=>$("#manualCard").scrollIntoView({behavior:"smooth",block:"start"}),40)}
function deletePastDay(id){const d=state.history.find(x=>x.id===id);if(!d)return;saveSafetySnapshot("Before deleting workday");state.history=state.history.filter(x=>x.id!==id);if(manualEditDayId===id)resetManualEditor();persist();renderHistory();renderAttention();setNotice("mainMessage",`Deleted ${fmtDate(d.start)} from history.`,"good")}
function renderManualSegments(){const box=$("#manualSegments");for(const picker of [...projectPickers])if(picker.input.classList.contains("segProject"))projectPickers.delete(picker);box.innerHTML="";manualSegmentDraft.forEach((seg,i)=>{const last=i===manualSegmentDraft.length-1,el=document.createElement("div");el.className=`manualSegment ${last?"last":""}`;el.dataset.segmentId=seg.id;el.innerHTML=`<div><label>Project ${i+1}</label><input class="segProject" autocomplete="off" placeholder="Type or choose project" value="${esc(seg.projectName)}"><div class="projectPickerList hidden" role="listbox"></div></div>${last?'<div><label>Ends</label><div class="until">At workday finish</div></div>':`<div><label>Ends at</label><input class="segEnd" type="time" value="${esc(seg.endTime||"")}"></div><button class="btn small removeSeg" title="Remove split">×</button>`}`;el.querySelector(".segProject").addEventListener("input",e=>seg.projectName=e.target.value);wireProjectPicker(el.querySelector(".segProject"),el.querySelector(".projectPickerList"),name=>{seg.projectName=name});if(!last){el.querySelector(".segEnd").addEventListener("input",e=>{seg.endTime=e.target.value;seg.endISO=null});el.querySelector(".removeSeg").addEventListener("click",()=>{manualSegmentDraft.splice(i,1);renderManualSegments()})}box.appendChild(el)})}
function addManualSegmentSplit(){const start=$("#manualStart").value,finish=$("#manualFinish").value;if(!start||!finish)return setNotice("manualMessage","Set start and finish first.","bad");let prev=start;if(manualSegmentDraft.length>1)prev=manualSegmentDraft[manualSegmentDraft.length-2].endTime||start;const a=parseTime(prev),b=parseTime(finish)+(parseTime(finish)<=a?1440:0);if(b-a<10)return setNotice("manualMessage","There is not enough time left for another project section.","bad");const mid=(a+Math.round((b-a)/2/5)*5)%1440,p=n=>String(n).padStart(2,"0"),midStr=`${p(Math.floor(mid/60))}:${p(mid%60)}`;manualSegmentDraft.splice(manualSegmentDraft.length-1,0,{id:uid("draftseg"),projectName:"",endTime:midStr,endISO:null});renderManualSegments()}
function buildManualSegments(start,finish){if(!manualSegmentDraft.length)return {error:"At least one project section is required."};const out=[];let cursor=new Date(start);for(let i=0;i<manualSegmentDraft.length;i++){const draft=manualSegmentDraft[i],name=String(draft.projectName||"").trim();if(!name)return {error:`Project ${i+1} needs a name.`};let end;if(i===manualSegmentDraft.length-1)end=new Date(finish);else{if(!draft.endTime)return {error:`Project ${i+1} needs an end time.`};end=draft.endISO?new Date(draft.endISO):localDateTime($("#manualDate").value,draft.endTime);while(end<=cursor&&!draft.endISO)end.setDate(end.getDate()+1);if(!(end>cursor))return {error:`Project ${i+1} must end after it starts.`};if(end>=finish)return {error:`Project ${i+1} must end before the workday finish.`}}const p=ensureProject(name);out.push({id:draft.id?.startsWith("seg-")?draft.id:uid("seg"),start:cursor.toISOString(),stop:end.toISOString(),projectId:p.id,projectName:p.name,createdAt:nowISO()});cursor=new Date(end)}return {segments:out}}
async function saveManualDay(){const date=$("#manualDate").value,startTime=$("#manualStart").value,finishTime=$("#manualFinish").value,breakMin=Number($("#manualBreak").value)||0,mode=$("#manualDistanceMode").value;if(!date||!startTime||!finishTime){setNotice("manualMessage","Date, start and finish are required.","bad");return}let start=(manualEditDayId&&manualOriginalTimestamps&&date===manualOriginalTimestamps.date&&startTime===manualOriginalTimestamps.startTime)?new Date(manualOriginalTimestamps.startISO):localDateTime(date,startTime),finish=(manualEditDayId&&manualOriginalTimestamps&&date===manualOriginalTimestamps.date&&finishTime===manualOriginalTimestamps.finishTime)?new Date(manualOriginalTimestamps.stopISO):localDateTime(date,finishTime);if(!start||!finish){setNotice("manualMessage","Invalid date or time.","bad");return}if(finish<=start)finish.setDate(finish.getDate()+1);if(finish-start>24*3600000){setNotice("manualMessage","Workday cannot exceed 24 hours.","bad");return}const built=buildManualSegments(start,finish);if(built.error){setNotice("manualMessage",built.error,"bad");return}const existing=manualEditDayId?state.history.find(x=>x.id===manualEditDayId):null,day=existing?deepCopy(existing):blankDay(date);day.date=date;day.start=start.toISOString();day.stop=finish.toISOString();day.breakMin=breakMin;day.startSource=existing?.startSource||"manual-history";day.stopSource=existing?.stopSource||"manual-history";day.status="confirmed";day.manuallyAdded=existing?.manuallyAdded??true;day.segments=built.segments;const work=locationById($("#manualWork").value);day.workplaceId=work?.type==="work"?work.id:null;if(mode==="auto"){const calc=await manualDistancePreview();if(!calc)return;day.startHomeId=calc.h1.id;day.endHomeId=calc.h2.id;day.workplaceId=calc.w.id;day.commuteOut={fromId:calc.h1.id,toId:calc.w.id,from:calc.h1.name,to:calc.w.name,km:calc.out.km,source:calc.out.source,at:day.start};day.commuteBack={fromId:calc.w.id,toId:calc.h2.id,from:calc.w.name,to:calc.h2.name,km:calc.back.km,source:calc.back.source,at:day.stop}}else if(mode==="manual"){const km=Number($("#manualKm").value);if(!Number.isFinite(km)||km<0){setNotice("manualMessage","Enter valid total kilometres.","bad");return}day.startHomeId=null;day.endHomeId=null;day.commuteOut={fromId:null,toId:work?.id||null,from:"Manual total",to:work?.name||"Work",km,source:"manual kilometres",at:day.start};day.commuteBack=null}else if(mode==="none"){day.startHomeId=null;day.endHomeId=null;day.commuteOut=null;day.commuteBack=null}else if(mode==="keep"&&!existing){setNotice("manualMessage","There are no existing kilometres to keep.","bad");return}const err=coverageError(day);if(err){setNotice("manualMessage",err,"bad");return}if(existing){saveSafetySnapshot("Before editing workday");const ix=state.history.findIndex(x=>x.id===existing.id);state.history[ix]=day}else state.history.push(day);state.history.sort((a,b)=>new Date(a.start)-new Date(b.start));persist();writeBackupToFolder(true);renderAll();const msg=existing?`Saved changes to ${fmtDate(day.start)}.`:`Added ${fmtDate(day.start)}, ${fmtTime(day.start)}–${fmtTime(day.stop)}.`;resetManualEditor();setNotice("manualMessage",msg,"good")}
function saveSettings(){const r=Number($("#defaultRadius").value);if(!Number.isFinite(r)||r<30){setNotice("settingsMessage","Default radius must be at least 30 m.","bad");return}state.settings.startFrom=$("#startFrom").value;state.settings.startUntil=$("#startUntil").value;state.settings.finishFrom=$("#finishFrom").value;state.settings.finishUntil=$("#finishUntil").value;state.settings.defaultRadius=r;state.settings.routingProvider=$("#routingProvider").value;state.settings.orsKey=$("#orsKey").value.trim();state.settings.strongReminders=$("#strongReminders").checked;state.routeCache={};persist();renderAll();setNotice("settingsMessage","Settings saved. Route cache cleared.","good")}

function simulationSelection(){return {h:locationById($("#simHome").value),w:locationById($("#simWork").value)}}
function simAtHome(){const {h}=simulationSelection();if(h?.type!=="home")return setNotice("simMessage","Choose a home first.","bad");currentPosition={lat:h.lat,lon:h.lon};updatePresence(h,"simulation");renderStatus(h,"simulation");setNotice("simMessage",`Simulated position set to ${h.name}.`,"good")}
function simArrive(){const {h,w}=simulationSelection();if(h?.type!=="home"||w?.type!=="work")return setNotice("simMessage","Choose both a home and a workplace.","bad");currentPosition={lat:w.lat,lon:w.lon};state.presence.currentId=h.id;state.presence.currentType="home";state.presence.currentName=h.name;state.presence.lastHomeId=h.id;persist();setNotice("simMessage",`Simulating ${h.name} → ${w.name}.`,"good");processPosition(currentPosition,{source:"simulation",force:true,forcePreviousId:h.id})}
function simLeave(){const {w}=simulationSelection();if(w?.type!=="work")return setNotice("simMessage","Choose a workplace.","bad");const d=getToday();if(!d.start||d.stop)return setNotice("simMessage","Start a running work session first.","bad");state.presence.currentId=w.id;state.presence.currentType="work";state.presence.currentName=w.name;state.presence.lastWorkId=w.id;persist();const pos={lat:w.lat+(w.radius+300)/111320,lon:w.lon};currentPosition=pos;setNotice("simMessage",`Simulating departure from ${w.name}.`,"good");processPosition(pos,{source:"simulation",force:true,forcePreviousId:w.id})}
function simReturn(){const {h,w}=simulationSelection();if(h?.type!=="home"||w?.type!=="work")return setNotice("simMessage","Choose both a home and a workplace.","bad");const live=state.currentDay&&state.currentDay.start&&!state.currentDay.commuteBack?state.currentDay:null,pending=pendingReturnDay(),target=live||pending;if(!target)return setNotice("simMessage","There is no current or recently confirmed workday waiting for a return-home route.","bad");const origin=locationById(target.workplaceId)||w;if(origin?.type!=="work")return setNotice("simMessage","The pending workday has no saved workplace.","bad");state.presence.currentId=origin.id;state.presence.currentType="work";state.presence.currentName=origin.name;state.presence.lastWorkId=origin.id;persist();currentPosition={lat:h.lat,lon:h.lon};setNotice("simMessage",`Simulating ${origin.name} → ${h.name}.`,"good");processPosition(currentPosition,{source:"simulation",force:true,forcePreviousId:origin.id})}

$("#attentionStrip").addEventListener("click",jumpToAttention);
$("#historyShowOlder").addEventListener("click",()=>{historyLimit+=60;renderHistory()});
$("#historyShowDays").addEventListener("click",()=>showHistoryMode("days"));
$("#historyShowWeek").addEventListener("click",()=>showHistoryMode("week"));
$("#weekPrevious").addEventListener("click",()=>{weekSheetAnchor=mondayOfWeek(weekSheetAnchor||new Date());weekSheetAnchor.setDate(weekSheetAnchor.getDate()-7);renderWeekSheet()});
$("#weekNext").addEventListener("click",()=>{weekSheetAnchor=mondayOfWeek(weekSheetAnchor||new Date());weekSheetAnchor.setDate(weekSheetAnchor.getDate()+7);renderWeekSheet()});
$("#repeatPreviousDay").addEventListener("click",repeatPreviousWorkday);
$("#weekNow").addEventListener("click",()=>{weekSheetAnchor=mondayOfWeek(new Date());renderWeekSheet()});
function finishWeekNumberEdit(apply){
  const editor=$("#weekInlineEdit"),input=$("#weekInlineNumber"),heading=$("#weekHeading");
  if(editor.classList.contains("hidden"))return;
  if(apply){
    const year=isoWeekData(mondayOfWeek(weekSheetAnchor||new Date())).year;
    const week=Number(input.value);
    const lastWeek=isoWeekData(mondayOfWeek(new Date(year,11,28,12))).week;
    if(input.value.trim()===""||!Number.isInteger(week)||week<1||week>lastWeek){
      input.setCustomValidity("Choose a week between 1 and "+lastWeek);
      input.reportValidity();
      input.focus();
      return;
    }
    const monday=mondayOfWeek(new Date(year,0,4,12));
    monday.setDate(monday.getDate()+7*(week-1));
    weekSheetAnchor=monday;
  }
  input.setCustomValidity("");
  editor.classList.add("hidden");
  heading.classList.remove("hidden");
  if(apply)renderWeekSheet();
}
$("#weekHeading").addEventListener("click",()=>{
  const anchor=mondayOfWeek(weekSheetAnchor||new Date()),{year,week}=isoWeekData(anchor);
  const input=$("#weekInlineNumber");
  input.value=String(week);
  input.max=String(isoWeekData(mondayOfWeek(new Date(year,11,28,12))).week);
  input.setCustomValidity("");
  $("#weekHeading").classList.add("hidden");
  $("#weekInlineEdit").classList.remove("hidden");
  input.focus();
  input.select();
});
$("#weekInlineEdit").addEventListener("submit",e=>{e.preventDefault();finishWeekNumberEdit(true)});
$("#weekInlineNumber").addEventListener("input",e=>e.target.setCustomValidity(""));
$("#weekInlineNumber").addEventListener("keydown",e=>{
  if(e.key==="Escape"){e.preventDefault();finishWeekNumberEdit(false)}
});
$("#weekInlineNumber").addEventListener("blur",e=>{
  if(e.relatedTarget&&$("#weekInlineEdit").contains(e.relatedTarget))return;
  finishWeekNumberEdit(true);
});
$("#weekProjectSelect").addEventListener("change",e=>{weekProjectFilter=e.target.value;renderWeekSheet()});
$("#weekTableBody").addEventListener("click",e=>{
  const tr=e.target.closest("tr[data-date]");if(!tr)return;
  const found=state.history.filter(d=>(d.date||localDateKey(new Date(d.start)))===tr.dataset.date);
  if(found.length===1){showHistoryMode("days");beginEditDay(found[0].id)}
  else if(found.length>1){showHistoryMode("days");$("#historyList").querySelector('[data-day-id="'+found[0].id+'"]')?.scrollIntoView({behavior:"smooth",block:"center"})}
  else if(state.currentDay?.date===tr.dataset.date){window.__activateWorkClockView?.("today")}
});

wireHold($("#mainHold"),()=>{
  const d=getToday(),arrival=state.workGeofences?.arrive,departure=state.workGeofences?.leave;
  const recentToday=event=>event?.at>0&&localDateKey(new Date(event.at))===localDateKey();
  if(!d.start){
    if(recentToday(arrival)&&locationById(arrival.placeId)?.type==="work"){
      const gps=recentWorkTime("start");if(gps)applyStart(gps,"android-geofence");
      else showTimeChoice("start","Arrival was over five minutes ago. When did you start?");
    }else applyStart(nowISO(),"manual-hold");
  }else if(!d.stop){
    const gps=recentToday(departure)?recentWorkTime("stop"):null;
    if(gps&&new Date(gps)>new Date(d.start))requestStop(gps,"android-geofence");
    else showTimeChoice("stop","When did you actually finish?");
  }
});
wireHold($("#confirmDayHold"),confirmToday);wireHold($("#saveCurrentHome"),()=>addCurrentLocation("home"));wireHold($("#saveCurrentWork"),()=>addCurrentLocation("work"));wireHold($("#manualSaveHold"),saveManualDay);wireHold($("#clearHistory"),()=>{saveSafetySnapshot("Before clearing history");state.history=[];if(manualEditDayId)resetManualEditor();persist();renderHistory();renderAttention();setNotice("mainMessage","All confirmed history cleared.","good")});
$("#endProject").addEventListener("click",endProjectNow);$("#saveProjectModal").addEventListener("click",saveProjectNaming);$("#cancelProjectModal").addEventListener("click",cancelProjectNaming);$("#projectModalInput").addEventListener("keydown",e=>{if(e.key==="Enter"){e.preventDefault();saveProjectNaming()}});
$("#strongReminders").addEventListener("change",e=>{
  state.settings.strongReminders=e.target.checked;
  persist();
  syncStrongReminders();
  const status=$("#workAlertTestStatus");
  status.classList.add("hidden");
});
$("#testStrongReminders").addEventListener("click",testStrongReminders);
$("#editStart").addEventListener("click",()=>showTimeChoice("start","Change today's start time."));$("#editStop").addEventListener("click",()=>showTimeChoice("stop","Change today's finish time."));$("#clearDraft").addEventListener("click",clearToday);$("#enableLocation").addEventListener("click",requestLocation);$("#enableNotifications").addEventListener("click",enableNotifications);$("#testNotification").addEventListener("click",testNotification);$("#closeTimeModal").addEventListener("click",hideTimeChoice);$("#confirmCustomTime").addEventListener("click",confirmCustomTime);$("#timeModal").addEventListener("click",e=>{if(e.target===$("#timeModal"))hideTimeChoice()});
$("#fillCurrentLocation").addEventListener("click",()=>{if(!currentPosition)return setNotice("locationEditorMessage","No current GPS position available.","bad");$("#locLat").value=currentPosition.lat;$("#locLon").value=currentPosition.lon;setNotice("locationEditorMessage","Filled current GPS coordinates.","good")});$("#saveLocation").addEventListener("click",saveLocationEditor);$("#cancelLocationEdit").addEventListener("click",resetLocationEditor);$("#saveSettings").addEventListener("click",saveSettings);$("#clearRouteCache").addEventListener("click",()=>{state.routeCache={};persist();setNotice("settingsMessage","Route cache cleared.","good")});
$("#rompslompConnect").addEventListener("click",rompslompConnect);
$("#rompslompDisconnect").addEventListener("click",rompslompDisconnect);
$("#rompslompLoadCompanies").addEventListener("click",rompslompLoadCompanies);
$("#rompslompRefreshCustomers").addEventListener("click",rompslompLoadCustomers);
$("#rompslompCompany").addEventListener("change",async e=>{const r=rompslompData();r.companyId=e.target.value||null;r.companyName=r.companies.find(c=>c.id===r.companyId)?.name||null;r.customers=[];persist();renderExportView();if(r.companyId)await rompslompLoadCustomers()});
$("#rompslompMappings").addEventListener("change",e=>{const select=e.target.closest("select[data-rompslomp-project]");if(select)saveRompslompMapping(select.dataset.rompslompProject,select.value)});
$("#rompslompPeriod").addEventListener("change",e=>{const r=rompslompData();r.period=e.target.value;if(r.period!=="custom")rompslompApplyPeriod(r.period);persist();renderExportView()});
$("#rompslompFrom").addEventListener("change",updateRompslompDateRange);
$("#rompslompTo").addEventListener("change",updateRompslompDateRange);
$("#rompslompExportButton").addEventListener("click",exportRompslompHours);
$("#rompslompExportHistory").addEventListener("click",e=>{const button=e.target.closest("button[data-rompslomp-reset]");if(!button)return;const r=rompslompData(),item=r.exportHistory.find(x=>String(x.segmentId)===button.dataset.rompslompReset);if(!item||!(item.status==="uncertain"||item.status==="sending"))return;if(!confirm(uiText("I checked Rompslomp and this entry is not there. Allow WorkClock to retry it?")))return;if(item.hourId){item.status="exported";item.lastError=null}else r.exportHistory=r.exportHistory.filter(x=>x!==item);persist();renderExportView()});
$("#enableNativeBackground").addEventListener("click",()=>{WorkClockAndroid.requestBackgroundTracking();setNotice("nativeTrackingHelp","Follow the Android permission screens, then reopen WorkClock. Choose Allow all the time where available.");});
// Native updater status is displayed in Settings.
const updateBox=$("#updatesSetting"),updateButton=$("#checkUpdates"),installButton=$("#installUpdate");
window.__WorkClockUpdateStatus=function(info){
  if(!info)return;
  const message=String(info.message||"");
  const stateName=String(info.state||"");
  if(stateName==="error")localStorage.removeItem("workclock-update-checked-at");
  setNotice("updateMessage",message,stateName==="error"||stateName==="migration"?"bad":stateName==="current"?"good":undefined);
  updateButton.disabled=stateName==="checking"||stateName==="downloading"||stateName==="installing";
  installButton.classList.toggle("hidden",stateName!=="available");
  installButton.disabled=stateName!=="available";
};
$("#updateVersion").textContent=`Installed: WorkClock ${WorkClockAndroid.appVersion()}`;
updateButton.addEventListener("click",()=>WorkClockAndroid.checkForUpdates());
installButton.addEventListener("click",()=>WorkClockAndroid.installUpdate());
// Check once on launch; the updater performs HTTP/network work off the UI thread.
const lastUpdateCheck=Number(localStorage.getItem("workclock-update-checked-at")||0);
if(!lastUpdateCheck||Date.now()-lastUpdateCheck>24*3600000){
  setTimeout(()=>{WorkClockAndroid.checkForUpdates();localStorage.setItem("workclock-update-checked-at",String(Date.now()))},1500);
}

$("#languageSelect").addEventListener("change",e=>{
  window.WorkClockI18n.setLanguage(e.target.value, true);
  renderAll();
  if(document.querySelector(".view.active")?.dataset.view === "history" && weekSheetMode === "week")renderWeekSheet();
});
window.addEventListener("workclock-language-change",()=>{
  if(document.querySelector(".view.active")?.dataset.view === "history" && weekSheetMode === "week")renderWeekSheet();
});
$("#rhythmGuideDismiss").addEventListener("click",()=>setRhythmMode("dismissed"));
$("#rhythmGuideSkip").addEventListener("click",()=>{
  if(rhythmStep()!=="place")return;
  try{localStorage.setItem(RHYTHM_SKIP_PLACE_KEY,"yes")}catch(e){console.warn("Could not store skipped setup",e)}
  renderRhythmGuide();
});
$("#rhythmGuideAction").addEventListener("click",()=>{
  const step=rhythmStep();
  if(step==="place")window.__activateWorkClockView?.("places");
  else if(step==="saved"){
    window.__activateWorkClockView?.("history");
    showHistoryMode("week");
  }
});
$("#rhythmGuideReplay").addEventListener("click",()=>{
  // Replay always starts with a fresh optional setup choice, without deleting user data.
  try{localStorage.removeItem(RHYTHM_SKIP_PLACE_KEY)}catch(e){}
  setRhythmMode("active");
  window.__activateWorkClockView?.("today");
});
$("#restoreSnapshot").addEventListener("click",restoreSafetySnapshot);
$("#chooseBackupFolder").addEventListener("click",()=>WorkClockAndroid.selectBackupFolder());
$("#exportBackup").addEventListener("click",exportWorkClockBackup);
$("#importBackup").addEventListener("click",importWorkClockBackup);
$("#simAtHome").addEventListener("click",simAtHome);$("#simArriveWork").addEventListener("click",simArrive);$("#simLeaveWork").addEventListener("click",simLeave);$("#simReturnHome").addEventListener("click",simReturn);$("#manualDistanceMode").addEventListener("change",updateManualModeUI);$("#manualCalculate").addEventListener("click",manualDistancePreview);$("#addManualSegment").addEventListener("click",addManualSegmentSplit);$("#cancelManualEdit").addEventListener("click",resetManualEditor);$("#manualStart").addEventListener("change",renderManualSegments);$("#manualFinish").addEventListener("change",renderManualSegments);

wireProjectPicker($("#projectModalInput"),$("#projectPickerList"));
resetLocationEditor();resetManualEditor();syncStrongReminders();syncNativeWorkStatus();maybeDailySnapshot();renderAll();showFolderBackupStatus();refreshPermissionUI();syncAndroidEvents();
function manageVisibleTimer(){
  if(document.hidden){if(timerInterval!==null){clearInterval(timerInterval);timerInterval=null}return}
  updateTimer();
  if(timerInterval===null)timerInterval=setInterval(updateTimer,1000);
}
document.addEventListener("visibilitychange",manageVisibleTimer);
window.__WorkClockTimerResume=manageVisibleTimer;
manageVisibleTimer();

})();
