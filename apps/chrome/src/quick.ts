import type {Rule} from '../../../packages/core/policy.ts';
import {targetKey} from '../../../packages/core/rules.ts';
// Quick open: a target with rule.quick may be opened for a few minutes, then
// cools down. State is local to this browser and never synced.
export type QuickState=Record<string,{openedAt:number;openUntil:number;cooldownUntil:number}>;
export const ruleKey=targetKey;
export async function quickState():Promise<QuickState>{return ((await chrome.storage.local.get('quick')).quick as QuickState)||{};}
/** Rules minus those currently opened. */
export function withoutOpen(rules:Rule[],quick:QuickState,now:number){return rules.filter(r=>{
  const q=quick[ruleKey(r)];
  return !r.quick||!q?.openedAt||Math.min(q.openUntil,q.openedAt+r.quick.minutes*60_000)<=now;
});}

export function cooldownLeft(q:QuickState[string]|undefined,r:Rule,now:number){
  if(!q)return 0;
  return Math.max(0,q.cooldownUntil-now,(r.quick&&q.openedAt?q.openedAt+r.quick.minutes*60_000+r.quick.cooldown*60_000:0)-now);
}
