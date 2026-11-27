import type { Env } from './types.ts';
import { stateFor } from './accounts.ts';
let cached: {token:string;expiresAt:number;email:string} | undefined;
function b64(bytes: Uint8Array) {return btoa(String.fromCharCode(...bytes)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');}
async function accessToken(key: {client_email:string;private_key:string}): Promise<string> {
  if (cached && cached.email===key.client_email && cached.expiresAt>Date.now()+60_000) return cached.token;
  const now=Math.floor(Date.now()/1000),encoder=new TextEncoder();
  const header=b64(encoder.encode(JSON.stringify({alg:'RS256',typ:'JWT'})));
  const body=b64(encoder.encode(JSON.stringify({iss:key.client_email,scope:'https://www.googleapis.com/auth/firebase.messaging',aud:'https://oauth2.googleapis.com/token',iat:now,exp:now+3600})));
  const raw=atob(key.private_key.replace(/-----[^-]+-----|\s/g,''));
  const cryptoKey=await crypto.subtle.importKey('pkcs8',Uint8Array.from(raw,c=>c.charCodeAt(0)),{name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'},false,['sign']);
  const sig=await crypto.subtle.sign('RSASSA-PKCS1-v1_5',cryptoKey,encoder.encode(header+'.'+body));
  const response=await fetch('https://oauth2.googleapis.com/token',{method:'POST',body:new URLSearchParams({grant_type:'urn:ietf:params:oauth:grant-type:jwt-bearer',assertion:header+'.'+body+'.'+b64(new Uint8Array(sig))})});
  if (!response.ok) throw new Error('FCM authorization failed');
  const result=await response.json() as {access_token:string;expires_in:number};
  cached={token:result.access_token,expiresAt:Date.now()+result.expires_in*1000,email:key.client_email};return cached.token;
}
export async function notifyAndroid(env: Env, account: string) {
  if (!env.FCM_SERVICE_ACCOUNT) return;
  const state=stateFor(env,account),devices=await state.pushDevices();
  if(!devices.length)return;
  const key=JSON.parse(env.FCM_SERVICE_ACCOUNT) as {client_email:string;private_key:string;project_id:string};
  let token:string;
  try{token=await accessToken(key);}catch{
    await Promise.all(devices.map(d=>state.recordPushAttempt(d.id,'failed',undefined,'authorization_failed')));return;
  }
  await Promise.all(devices.map(async d=>{
    const response=await fetch(`https://fcm.googleapis.com/v1/projects/${encodeURIComponent(key.project_id)}/messages:send`,{
      method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
      body:JSON.stringify({message:{token:d.token,data:{type:'policy_changed'},android:{priority:'high',ttl:'300s'}}}),
    });
    let reason:string|undefined;
    if(!response.ok){
      const result=await response.json().catch(()=>({})) as {error?:{status?:string;details?:{reason?:string}[]}};
      const candidate=result.error?.details?.find(d=>d.reason)?.reason||result.error?.status;
      if(candidate&&/^[A-Z_]{1,64}$/.test(candidate))reason=candidate;
    }
    await state.recordPushAttempt(d.id,response.ok?'accepted':'failed',response.status,reason);
  }));
}
