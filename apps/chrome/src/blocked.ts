import type {FocusSession} from '../../../packages/core/policy.ts';
import {activeRules,matchingWebRule,permittedQuick,sessionRules} from '../../../packages/core/rules.ts';
import {BLOCK_SCREEN_CSS,renderBlockScreen} from '../../../packages/core/blockscreen.ts';
import {dayBands,nowFraction} from '../../../packages/core/day.ts';
import {localParts} from '../../../packages/core/time.ts';
import {quickState,ruleKey,withoutOpen,cooldownLeft} from './quick.ts';
type State={deviceId:string;sessions:FocusSession[];blockScreen?:Record<string,string>};
let original=new URL(location.href).searchParams.get('url');
const style=document.createElement('style');style.textContent=BLOCK_SCREEN_CSS;document.head.appendChild(style);
const root=document.querySelector('#root') as HTMLElement;let drawn='';
async function check(){
  if(!original){const tab=await chrome.tabs.getCurrent();if(tab?.id){const saved=await chrome.storage.session.get('original:'+tab.id);original=saved['original:'+tab.id] as string|undefined||null;}}
  const {state}=await chrome.storage.local.get('state') as {state?:State};
  const now=Date.now(),quick=await quickState(),all=state?activeRules(state.sessions,state.deviceId,now):[];
  const valid=!!original&&/^https?:\/\//.test(original);
  const matches=valid?all.filter(r=>matchingWebRule(original!,[r])):[];
  const rule=matches[0];
  const permission=permittedQuick(matches);
  // Ended, excepted or opened briefly: go back to the page.
  if(!rule||!matchingWebRule(original!,withoutOpen(all,quick,now))){
    await chrome.runtime.sendMessage({type:'refresh'});
    if(valid)location.replace(original!);return;
  }
  const zone=Intl.DateTimeFormat().resolvedOptions().timeZone;
  const holding=state!.sessions.filter(s=>s.status!=='ended'&&Date.parse(s.startsAt)<=now&&now<Date.parse(s.endsAt)&&s.deviceIds.includes(state!.deviceId)&&sessionRules(s,now).some(r=>matchingWebRule(original!,[r])))
    .sort((a,b)=>Date.parse(b.endsAt)-Date.parse(a.endsAt))[0];
  const cooldownLeftMs=Math.max(0,...matches.map(r=>cooldownLeft(quick[ruleKey(r)],r,now)));
  const key=[holding?.id,holding?.revision,Math.floor(now/30_000),Math.ceil(cooldownLeftMs/60_000),JSON.stringify(permission),JSON.stringify(state!.blockScreen||{})].join();
  if(key===drawn)return;drawn=key;
  const host=new URL(original!).hostname.replace(/^www\./,'');
  const {back,open}=renderBlockScreen(root,{
    goal:holding?.goal||holding?.profileName||'Focus',until:holding?Date.parse(holding.endsAt):now,now,zone,
    bands:dayBands(state!.sessions.filter(s=>s.deviceIds.includes(state!.deviceId)),localParts(now,zone).date,zone),nowFraction:nowFraction(now,zone),
    target:host,...(permission?{quick:{minutes:permission.minutes,cooldownLeftMs}}:{}),
  },state!.blockScreen||{});
  back.addEventListener('click',()=>{if(history.length>1)history.back();else void chrome.tabs.update({url:'chrome://newtab/'});});
  open?.addEventListener('click',()=>void chrome.runtime.sendMessage({type:'quick_open',key:ruleKey(rule)}).then(r=>{if(r?.ok)location.replace(original!);}));
}
setInterval(()=>void check(),1000);void check();
