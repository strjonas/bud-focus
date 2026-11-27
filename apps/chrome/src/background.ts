import type {FocusSession,Rule} from '../../../packages/core/policy.ts';
import {activeRules,matchingWebRule,sessionBoundaries,permittedQuick} from '../../../packages/core/rules.ts';
import {quickState,ruleKey,withoutOpen,cooldownLeft,type QuickState} from './quick.ts';
type State={version:number;deviceId:string;sessions:FocusSession[]};
let port:chrome.runtime.Port|undefined;let state:State|undefined;let updating=Promise.resolve();let quick:QuickState={};
let opening=Promise.resolve();
const blockUrl=(url:string)=>chrome.runtime.getURL('blocked.html')+'?url='+encodeURIComponent(url);
function currentRules(){return state?withoutOpen(activeRules(state.sessions,state.deviceId,Date.now()),quick,Date.now()):[];}
function escape(value:string){return value.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');}
export function regexForRule(rule:Rule):string|undefined {
  if(rule.kind!=='web_domain'&&rule.kind!=='web_path')return;
  const host=(rule.includeSubdomains?'(?:[^./]+\\.)*':'')+escape(rule.domain);
  if(rule.kind==='web_domain')return '^https?://'+host+'(?::[0-9]+)?(?:/|$)';
  const prefix=rule.pathPrefix.replace(/\/$/,'')||'/';
  return '^https?://'+host+'(?::[0-9]+)?'+escape(prefix)+(prefix==='/'?'':'(?:/|[?#]|$)');
}
async function apply(){
  quick=await quickState();
  const rules=currentRules().filter(r=>r.kind==='web_domain'||r.kind==='web_path');
  const addRules:chrome.declarativeNetRequest.Rule[]=rules.map((rule,i)=>({id:i+1,priority:1,
    action:{type:chrome.declarativeNetRequest.RuleActionType.REDIRECT,redirect:{extensionPath:'/blocked.html'}},
    condition:{regexFilter:regexForRule(rule),isUrlFilterCaseSensitive:false,resourceTypes:[chrome.declarativeNetRequest.ResourceType.MAIN_FRAME]}}));
  const previous=await chrome.declarativeNetRequest.getDynamicRules();
  await chrome.declarativeNetRequest.updateDynamicRules({removeRuleIds:previous.map(r=>r.id),addRules});
  const now=Date.now(),openEnds=state?activeRules(state.sessions,state.deviceId,now).flatMap(r=>{
    const q=quick[ruleKey(r)];
    return r.quick&&q?.openedAt?[Math.min(q.openUntil,q.openedAt+r.quick.minutes*60_000)]:[];
  }):[];
  const next=[...(state?.sessions.flatMap(sessionBoundaries)||[]),...openEnds].filter(t=>t>now).sort((a,b)=>a-b)[0];
  await chrome.alarms.clear('boundary');if(next)await chrome.alarms.create('boundary',{when:next});
  for(const tab of await chrome.tabs.query({})){
    if(!tab.id||!tab.url)continue;
    if(matchingWebRule(tab.url,rules))await chrome.tabs.update(tab.id,{url:blockUrl(tab.url)});
    else try{await chrome.tabs.sendMessage(tab.id,{type:'policy_changed'});}catch{/* Chrome internal pages have no content script. */}
  }
  if(state)port?.postMessage({type:'chrome_applied',version:state.version,policyVersion:2});
}
function update(){updating=updating.catch(()=>{}).then(apply);return updating;}
function connect(){
  if(port)return;
  try{
    const connection=chrome.runtime.connectNative('dev.bud.host');port=connection;
    connection.onMessage.addListener(async message=>{
      if(message.type!=='state')return;
      await chrome.storage.local.set({status:message.status,server:message.server});
      if(message.state){state=message.state;await chrome.storage.local.set({state});await update();}
    });
    connection.onDisconnect.addListener(()=>{port=undefined;void chrome.storage.local.set({status:'Mac helper connection lost. Cached schedules still apply.'});void chrome.alarms.create('reconnect',{delayInMinutes:0.5});});
    connection.postMessage({type:'get_state'});
  }catch{port=undefined;}
}
// Unpacked installs read files from their folder on demand, but keep the
// manifest and service worker they loaded. When the agent or Mac app rebuilds
// that folder, its build stamp changes and the extension reloads itself, so
// updates need no visit to chrome://extensions.
async function reloadIfRebuilt(){
  try{
    const onDisk=await (await fetch(chrome.runtime.getURL('manifest.json'),{cache:'no-store'})).json() as {version_name?:string};
    const loaded=chrome.runtime.getManifest().version_name;
    if(onDisk.version_name&&loaded&&onDisk.version_name!==loaded)chrome.runtime.reload();
  }catch{/* A half-written folder is checked again at the next alarm. */}
}
async function restore(){void chrome.alarms.create('rebuilt',{periodInMinutes:1});void reloadIfRebuilt();const cached=await chrome.storage.local.get(['state']);state=cached.state as State|undefined;await update();connect();}
chrome.runtime.onInstalled.addListener(()=>void restore());chrome.runtime.onStartup.addListener(()=>void restore());
chrome.alarms.onAlarm.addListener(alarm=>{if(alarm.name==='reconnect')connect();else if(alarm.name==='rebuilt')void reloadIfRebuilt();else void update();});
chrome.webNavigation.onHistoryStateUpdated.addListener(details=>{
  if(details.frameId===0&&matchingWebRule(details.url,currentRules()))void chrome.tabs.update(details.tabId,{url:blockUrl(details.url)});
});
chrome.webNavigation.onBeforeNavigate.addListener(details=>{if(details.frameId===0){
  if(matchingWebRule(details.url,currentRules()))void chrome.storage.session.set({['original:'+details.tabId]:details.url});
  void update();
}});
chrome.runtime.onMessage.addListener((message,sender,reply)=>{
  if(message.type==='check_url'&&sender.tab?.id&&typeof message.url==='string'){
    const rule=matchingWebRule(message.url,currentRules());if(rule)void chrome.tabs.update(sender.tab.id,{url:blockUrl(message.url)});reply({blocked:!!rule});
  }else if(message.type==='quick_open'&&typeof message.key==='string'){
    // Only a target whose committed rule allows quick open, and not in cooldown.
    opening=opening.catch(()=>{}).then(async()=>{
      const now=Date.now(),rules=state?activeRules(state.sessions,state.deviceId,now):[];
      if(!sender.url?.startsWith(chrome.runtime.getURL('blocked.html'))){reply({ok:false});return;}
      let original=new URL(sender.url).searchParams.get('url');
      if(!original&&sender.tab?.id){const saved=await chrome.storage.session.get('original:'+sender.tab.id);original=saved['original:'+sender.tab.id] as string||null;}
      const matching=original?rules.filter(r=>matchingWebRule(original!,[r])):[];
      const permission=permittedQuick(matching);
      const current=await quickState();
      if(!permission||!matching.some(r=>ruleKey(r)===message.key)||matching.some(r=>cooldownLeft(current[ruleKey(r)],r,now)>0)){reply({ok:false});return;}
      const openUntil=now+permission.minutes*60_000;
      for(const r of matching)current[ruleKey(r)]={openedAt:now,openUntil,cooldownUntil:openUntil+permission.cooldown*60_000};
      await chrome.storage.local.set({quick:current});
      await update();reply({ok:true});
    });
    return true;
  }else if(message.type==='refresh'){
    connect();port?.postMessage({type:'sync'});void update().then(()=>reply({ok:true}));return true;
  }
});
void restore();
