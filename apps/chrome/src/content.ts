import type {FocusSession} from '../../../packages/core/policy.ts';
import {activeRules,matchingWebRule} from '../../../packages/core/rules.ts';
import {withoutOpen,type QuickState} from './quick.ts';
type State={version:number;deviceId:string;sessions:FocusSession[]};
let state:State|undefined;let lastUrl='';let quick:QuickState={};
let hidden:{element:HTMLElement;value:string;priority:string}|undefined;
function check(){
  const rules=state?withoutOpen(activeRules(state.sessions,state.deviceId,Date.now()),quick,Date.now()):[];
  const blocked=!!matchingWebRule(location.href,rules);
  if(blocked){
    // Hide the viewer immediately while the background redirects it. This also
    // covers same-document navigation, which network rules alone cannot stop.
    if(document.documentElement){
      if(!hidden)hidden={element:document.documentElement,value:document.documentElement.style.getPropertyValue('visibility'),priority:document.documentElement.style.getPropertyPriority('visibility')};
      document.documentElement.style.setProperty('visibility','hidden','important');
    }
    if(lastUrl!==location.href){lastUrl=location.href;void chrome.runtime.sendMessage({type:'check_url',url:location.href});}
  }else{lastUrl='';if(hidden){
    if(hidden.value)hidden.element.style.setProperty('visibility',hidden.value,hidden.priority);else hidden.element.style.removeProperty('visibility');
    hidden=undefined;
  }}
}
async function load(){const saved=await chrome.storage.local.get(['state','quick']);state=saved.state as State|undefined;quick=(saved.quick as QuickState)||{};check();}
chrome.runtime.onMessage.addListener(message=>{if(message.type==='policy_changed')void load();});
chrome.storage.onChanged.addListener((changes,area)=>{
  if(area!=='local')return;
  if(changes.state)state=changes.state.newValue as State;
  if(changes.quick)quick=(changes.quick.newValue as QuickState)||{};
  if(changes.state||changes.quick)check();
});
document.addEventListener('visibilitychange',check);window.addEventListener('pageshow',check);
// Instagram SPA routes can change without a network request or a page load.
// The interval uses only the URL; it never reads or uploads page content.
setInterval(check,250);void load();
