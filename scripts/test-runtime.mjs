import {activeRules} from "../packages/core/rules.ts";
import {addDays, localParts, localTime, SERIES_HORIZON_MS} from '../packages/core/schedule.ts';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {mkdir} from 'node:fs/promises';
import {randomBytes,createHash} from 'node:crypto';
import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import {readFileSync} from 'node:fs';
// File names follow the release version, so a version bump needs no test edits.
const V=JSON.parse(readFileSync('package.json','utf8')).version,APK=`Bud-Android-${V}.apk`;
import {INITIAL_PROFILE,HOUR,DAY} from '../packages/core/policy.ts';
await mkdir('.local/runtime-tests',{recursive:true});
await build({entryPoints:['tests/runtime-worker.ts'],outfile:'.local/runtime-tests/worker.js',bundle:true,format:'esm',platform:'neutral',mainFields:['module','main'],conditions:['workerd','worker','browser'],external:['cloudflare:workers','node:*'],target:'es2023'});
const mf=new Miniflare(convertV4MiniflareOptions({modules:true,scriptPath:'.local/runtime-tests/worker.js',compatibilityDate:'2026-10-01',compatibilityFlags:['nodejs_compat','global_fetch_strictly_public'],
  durableObjects:{USERS:{className:'UserState',useSQLite:true},DIRECTORY:{className:'Directory',useSQLite:true}},kvNamespaces:['OAUTH_KV'],bindings:{PUBLIC_ORIGIN:'https://bud-test.example',OWNER_GITHUB_ID:'1',GITHUB_CLIENT_ID:'local-test',GITHUB_CLIENT_SECRET:'local-test'}}));
let checks=0;
async function call(method,...args){const response=await mf.dispatchFetch('https://test.example/',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({method,args})});return response.json();}
async function ok(method,...args){const result=await call(method,...args);assert.equal(result.ok,true,result.error);checks++;return result.value;}
async function fails(method,...args){const result=await call(method,...args);assert.equal(result.ok,false,method+' unexpectedly succeeded');checks++;return result;}
try{
  assert.deepEqual((await ok('dashboard')).profiles,[INITIAL_PROFILE]);
  const pairing=await ok('newPairing');
  const attempts=await Promise.all([call('pair',{code:pairing.code,name:'Android test',platform:'android'}),call('pair',{code:pairing.code,name:'Second claimant',platform:'android'})]);
  assert.equal(attempts.filter(r=>r.ok).length,1,'pairing must be consumed once under concurrency');checks++;
  const device=attempts.find(r=>r.ok).value;
  assert.equal((await ok('authenticateDevice',device.token)).id,device.deviceId);
  await fails('authenticateDevice','forged-token');
  const socketResponse=await mf.dispatchFetch('https://test.example/events',{headers:{Upgrade:'websocket',Authorization:'Bearer '+device.token}});
  assert.equal(socketResponse.status,101,'Authenticated device notification endpoint upgrades: '+(socketResponse.status===101?'':await socketResponse.text()));checks++;
  const socket=socketResponse.webSocket;socket.accept();
  const notification=new Promise((resolve,reject)=>{
    const timeout=setTimeout(()=>reject(new Error('Device notification did not arrive')),5000);
    socket.addEventListener('message',event=>{clearTimeout(timeout);resolve(JSON.parse(event.data));},{once:true});
  });
  await ok('saveProfile',{id:'notification-check',name:'Notification check',rules:[{kind:'web_domain',domain:'example.com',includeSubdomains:true}]});
  const notice=await notification;assert.equal(notice.type,'policy_changed');
  assert.equal(notice.version,(await ok('dashboard')).version);checks++;
  socket.close();await ok('deleteProfile','notification-check');
  const dashboard=await ok('dashboard');assert.equal(JSON.stringify(dashboard).includes(device.token),false);
  const now=Date.now(),input={profileId:'social',startsAt:new Date(now).toISOString(),endsAt:new Date(now+HOUR).toISOString(),timeZone:'Europe/Berlin',deviceIds:[device.deviceId],idempotencyKey:'first'};
  const created=await ok('createSession',input);
  const ownerLogin=await ok('newLogin');
  const guiHeaders={'Content-Type':'application/json',Origin:'https://bud-test.example',Cookie:'__Host-bud-session='+ownerLogin.token,'X-Bud-CSRF':ownerLogin.csrf};
  assert.equal((await ok('http','/api/downloads/android')).status,401);
  const browserDownload=await ok('http','/api/downloads/android',{headers:{Accept:'text/html'}});
  assert.equal(browserDownload.status,302);assert.equal(browserDownload.headers.location,'/download?app=android');
  assert.equal((await ok('http','/auth/session')).body.signedIn,false);
  assert.equal((await ok('http','/auth/session',{headers:guiHeaders})).body.signedIn,true);
  const landing=await ok('http','/download?app=android');
  assert.equal(landing.status,200);assert.match(landing.body,/id="root"/);
  const browserAuthed=await ok('http','/api/downloads/android',{headers:{...guiHeaders,Accept:'text/html'}});
  assert.equal(browserAuthed.status,200);assert.equal(browserAuthed.body,'test-package');
  const browserMissing=await ok('http','/api/downloads/chrome',{headers:{...guiHeaders,Accept:'text/html'}});
  assert.equal(browserMissing.status,302);assert.equal(browserMissing.headers.location,`https://github.com/strjonas/bud-focus/releases/download/v${V}/Bud-Chrome-${V}.zip`,'Unpackaged builds come from the public release');
  const returnDownload='/download?app=android&start=1';
  const downloadAuth=await ok('http','/auth/login?next='+encodeURIComponent(returnDownload));
  assert.equal(downloadAuth.status,302);
  const downloadLogin=await ok('finishLogin',new URL(downloadAuth.headers.location).searchParams.get('state'),downloadAuth.headers['set-cookie'].split(';')[0].split('=')[1]);
  assert.equal(downloadLogin.returnPath,returnDownload,'GitHub binding retains the selected package and start intent');
  for(const invalid of ['/download?app=unknown','/download?app=android&next=https://evil.example','//evil.example','/download?app=android%0d%0aLocation:evil'])
    assert.equal((await ok('http','/auth/login?next='+encodeURIComponent(invalid))).status,400,'Only exact supported download returns are allowed');
  assert.equal((await ok('http','/api/downloads/macos-filter')).status,401);
  assert.equal((await ok('http',`/_downloads/Bud-Mac-${V}-filter.zip`,{headers:guiHeaders})).status,404);
  assert.equal((await ok('http','/api/downloads/android',{headers:{Authorization:'Bearer '+device.token}})).status,401);
  for(const path of ['/_downloads/'+APK,'/%5fdownloads/'+APK,'/_downloads%2f'+APK,'/assets/../_downloads/'+APK]) {
    assert.equal((await ok('http',path,{headers:guiHeaders})).status,404,'Private download must not leak via asset aliases');
  }
  const download=await ok('http','/api/downloads/android',{headers:guiHeaders});
  assert.equal(download.status,200);assert.equal(download.body,'test-package');
  assert.equal(download.headers['content-type'],'application/vnd.android.package-archive');
  assert.equal(download.headers['content-disposition'],`attachment; filename="${APK}"`);
  assert.equal(download.headers['cache-control'],'private, no-store');
  assert.equal((await ok('http','/api/downloads/unknown',{headers:guiHeaders})).status,404);
  assert.equal((await ok('http','/api/downloads/chrome',{headers:guiHeaders})).status,302,'Unpackaged download redirects to the public release');
  const malformed=await ok('http','/api/sessions',{method:'POST',headers:guiHeaders,body:JSON.stringify({...input,idempotencyKey:'bad-date',endsAt:'tomorrow'})});
  assert.equal(malformed.status,400);assert.match(malformed.body.message,/endsAt/,'Validation errors name the field to correct');
  const oversized=await ok('http','/api/sessions',{method:'POST',headers:guiHeaders,body:JSON.stringify({...input,idempotencyKey:'http-too-long',endsAt:new Date(now+5*HOUR).toISOString()})});
  assert.equal(oversized.status,400);assert.equal(oversized.body.error,'session_limit');
  assert.equal((await ok('http','/device/state',{headers:{Authorization:'Bearer forged'}})).status,401);
  assert.equal((await ok('http','/api/state',{headers:{Authorization:'Bearer '+device.token}})).status,401);
  assert.equal((await ok('http','/api/sessions',{method:'POST',headers:{...guiHeaders,'X-Bud-CSRF':'forged'},body:JSON.stringify(input)})).status,403);
  assert.equal((await ok('http','/api/sessions',{method:'POST',headers:guiHeaders,body:'{broken'})).status,400);
  assert.equal((await ok('http','/api/sessions',{method:'POST',headers:guiHeaders,body:'null'})).status,400);
  assert.equal((await ok('http','/api/profiles',{method:'POST',headers:guiHeaders,body:'null'})).status,400);
  assert.equal((await ok('http','/device/pair',{method:'POST',headers:{'Content-Type':'application/json'},body:'null'})).status,400);
  const registration=await ok('oauth','/oauth/register',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({client_name:'Local test assistant',redirect_uris:['https://client.example/callback'],token_endpoint_auth_method:'none',grant_types:['authorization_code','refresh_token'],response_types:['code']})});
  assert.equal(registration.status,201);
  const clientId=registration.body.client_id;
  async function authorize(scopes,coach=false){
    const verifier=randomBytes(32).toString('base64url'),challenge=createHash('sha256').update(verifier).digest('base64url');
    const params=new URLSearchParams({response_type:'code',client_id:clientId,redirect_uri:'https://client.example/callback',code_challenge:challenge,code_challenge_method:'S256',scope:scopes.join(' '),resource:'https://bud-test.example/mcp',state:'local-test-state'});
    const consent=await ok('oauth','/authorize?'+params,{headers:{Cookie:guiHeaders.Cookie}});assert.equal(consent.status,200);
    assert.equal(consent.headers['referrer-policy'],'same-origin','Browser form posts must retain the same-origin Origin header');
    assert.match(consent.headers['content-security-policy'],/form-action 'self' https:\/\/client\.example(?:;|$)/);
    assert.match(consent.headers['content-security-policy'],/script-src 'self'/,'Provider transaction headers must not drop the full page policy');
    if (!scopes.includes('focus:manage')) {
      assert.match(consent.body,/Allow scheduling and coaching/);
      assert.ok(!consent.body.includes('name="scope" value="focus:manage"'),'Ordinary Allow remains limited');
    }
    const handle=consent.body.match(/name="handle" value="([^"]+)"/)[1];
    const cookie=guiHeaders.Cookie+'; '+consent.headers['set-cookie'].split(';')[0];
    const form=new URLSearchParams({handle,decision:coach?'coach':'approve'});scopes.forEach(s=>form.append('scope',s));
    const crossSite=await ok('oauth','/authorize',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded',Origin:'https://attacker.example',Cookie:cookie},body:form.toString()});
    assert.equal(crossSite.status,403);
    const nullOrigin=await ok('oauth','/authorize',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded',Origin:'null',Cookie:cookie},body:form.toString()});
    assert.equal(nullOrigin.status,403,'Do not accept null origins as a workaround');
    const approved=await ok('oauth','/authorize',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded',Origin:'https://bud-test.example',Cookie:cookie},body:form.toString()});assert.equal(approved.status,302);
    const code=new URL(approved.headers.location).searchParams.get('code');
    const token=await ok('oauth','/oauth/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'authorization_code',client_id:clientId,code,redirect_uri:'https://client.example/callback',code_verifier:verifier,resource:'https://bud-test.example/mcp'}).toString()});assert.equal(token.status,200);
    return token.body;
  }
  let rpcId=0;
  async function rpc(token,method,params={},status=200){
    const response=await ok('oauth','/mcp',{method:'POST',headers:{Authorization:'Bearer '+token,Host:'bud-test.example','Content-Type':'application/json',Accept:'application/json, text/event-stream','MCP-Protocol-Version':'2025-11-25',...(method==='tools/call'?{'Mcp-Name':params.name}:{})},body:JSON.stringify({jsonrpc:'2.0',id:++rpcId,method,params})});
    assert.equal(response.status,status,JSON.stringify(response.body));
    if(status!==200)return response;
    if(typeof response.body==='string')return JSON.parse(response.body.split('\n').find(l=>l.startsWith('data: ')).slice(6));
    return response.body;
  }
  const readOnly=await authorize(['focus:read','offline_access']);
  assert.equal((await ok('oauth','/mcp',{method:'POST',headers:{Authorization:'Bearer '+device.token,Host:'bud-test.example','Content-Type':'application/json'},body:'{}'})).status,401);
  const escalation=await ok('oauth','/oauth/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'refresh_token',refresh_token:readOnly.refresh_token,client_id:clientId,resource:'https://bud-test.example/mcp',scope:'focus:schedule'}).toString()});
  assert.equal(escalation.status,400,'refresh must not raise granted permissions');
  const toolList=(await rpc(readOnly.access_token,'tools/list')).result.tools;assert.deepEqual(toolList.map(t=>t.name).sort(),['add_device','block','change_block','delete_profile','find_apps','get_focus_state','save_profile','style_block_screen','verify_connection']);
  assert.ok(toolList.every(t=>['readOnlyHint','destructiveHint','openWorldHint'].every(k=>typeof t.annotations?.[k]==='boolean')),'Every tool explicitly declares directory safety annotations');checks++;
  assert.ok(toolList.every(t=>t._meta?.securitySchemes?.[0]?.scopes?.includes('focus:read')),'Every tool declares its OAuth scopes for clients that link per tool');
  assert.deepEqual(toolList.find(t=>t.name==='change_block')._meta.securitySchemes[0].scopes,['focus:read','focus:manage']);
  assert.deepEqual((await rpc(readOnly.access_token,'prompts/list')).result.prompts.map(p=>p.name).sort(),['finish_setup','focus_now','focus_status','plan_focus','plan_from_calendar']);checks++;
  const focusPrompt=await rpc(readOnly.access_token,'prompts/get',{name:'focus_now',arguments:{duration:'25 minutes',goal:'Essay intro'}});
  assert.match(focusPrompt.result.messages[0].content.text,/25 minutes.*Essay intro/);
  const stateRead=await rpc(readOnly.access_token,'tools/call',{name:'get_focus_state',arguments:{}});assert.equal(stateRead.result.isError,undefined);
  assert.match(stateRead.result.content[0].text,/Coach first/,'A short coaching reminder, not the full text');
  const stateData=JSON.parse(stateRead.result.content.at(-1).text);
  assert.equal(stateData.timeZone,'Europe/Berlin');assert.equal(stateData.active[0].targets,'profile social');
  assert.match(stateData.devices[0].issues.join(' '),/Has not synced yet/,'Device problems are listed');
  assert.equal(JSON.stringify(stateData).includes('"catalog"'),false,'Full catalogs stay out of the state summary');
  const manageDenied=await rpc(readOnly.access_token,'tools/call',{name:'find_apps',arguments:{query:'tiktok'}});
  assert.match(manageDenied.result.content[0].text,/No device shares its app names/);
  const testChallenge=await rpc(readOnly.access_token,'tools/call',{name:'verify_connection',arguments:{receiptId:'denied-local'}},403);assert.match(testChallenge.headers['www-authenticate'],/scope="focus:read integration:test"/);
  const optedIn=await authorize(['focus:read'],true);
  assert.ok(optedIn.scope.includes('focus:manage'),'Explicit full-coaching consent grants management');
  assert.match((await rpc(optedIn.access_token,'tools/call',{name:'verify_connection',arguments:{receiptId:'explicit-coaching-consent'}})).result.content[0].text,/Connection works/);
  const full=await authorize(['focus:read','focus:schedule','integration:test','offline_access']);
  const receipt=await rpc(full.access_token,'tools/call',{name:'verify_connection',arguments:{receiptId:'local-oauth-test'}});
  assert.match(receipt.result.content[0].text,/Receipt “local-oauth-test”/);
  const remote=await rpc(full.access_token,'tools/call',{name:'block',arguments:{idempotencyKey:'local-mcp',timeZone:'Europe/Berlin',blocks:[{profile:'social',start:input.startsAt,end:input.endsAt,goal:'Linear algebra chapter 3',devices:[device.deviceId]}]}});
  assert.match(remote.result.content[0].text,/Committed:\nBlock .*Social \(“Linear algebra chapter 3”\)[\s\S]*Accepted by the server[\s\S]*Android test: Has not synced yet/);
  assert.equal((await ok('dashboard')).events.at(-1).actor,'assistant');
  const refreshed=await ok('oauth','/oauth/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'refresh_token',refresh_token:full.refresh_token,client_id:clientId,resource:'https://bud-test.example/mcp'}).toString()});
  assert.equal(refreshed.status,200);
  assert.equal((await ok('createSession',input)).session.id,created.session.id);
  await fails('createSession',{...input,endsAt:new Date(now+2*HOUR).toISOString()});
  await fails('createSession',{...input,idempotencyKey:'foreign',deviceIds:['other-owner-device']});
  await fails('createSession',{...input,idempotencyKey:'too-long',endsAt:new Date(now+5*HOUR).toISOString()});
  await fails('saveProfile',{id:'bad',name:'bad',rules:[{kind:'web_domain',domain:'bud-test.example'}]});
  await ok('saveProfile',{id:'social',name:'Edited social',rules:[{kind:'web_domain',domain:'example.com'}]});
  const installed=await ok('deviceState',device.deviceId);assert.deepEqual(installed.sessions[0].rules,INITIAL_PROFILE.rules);
  await ok('acknowledge',device.deviceId,{version:installed.version,accessibilityEnabled:true,exactAlarms:true});
  await fails('acknowledge',device.deviceId,{version:installed.version+1});
  const login=await ok('newLogin');assert.equal((await ok('login',login.token)).csrf,login.csrf);
  await ok('logout',login.token);assert.equal(await ok('login',login.token),null);
  const state=await ok('beginLogin','/');await fails('finishLogin',state.state,'wrong-browser');
  await ok('finishLogin',state.state,state.binding);await fails('finishLogin',state.state,state.binding);
  // V2: a new management grant is required; the old scheduling grant stays narrow.
  const manageChallenge=await rpc(full.access_token,'tools/call',{name:'save_profile',arguments:{id:'managed',name:'Managed',targets:['example.net']}},403);assert.match(manageChallenge.headers['www-authenticate'],/scope="focus:read focus:manage"/);
  const grants=await ok('oauth','/api/grants',{headers:guiHeaders});assert.equal(grants.status,200);
  assert.ok(grants.body.items.every(g=>g.clientName==='Local test assistant'),'Grants show the registered client name');
  await rpc(full.access_token,'tools/call',{name:'save_focus_profile',arguments:{id:'legacy-denied',name:'Denied',rules:[{kind:'android_app',packageId:'dev.bud.testtarget'}]}},403);
  const deniedLegacyLookup=await rpc(full.access_token,'tools/call',{name:'change_focus_session',arguments:{sessionId:'unknown',profileId:'native',action:'update',reason:'Scope guard check'}});
  assert.match(deniedLegacyLookup.error.message,/management permission/);
  const manager=await authorize(['focus:read','focus:schedule','focus:manage','integration:test','offline_access']);
  // Cached pre-0.4 calls still enter the current scoped, validated handlers.
  await ok('acknowledge',device.deviceId,{version:installed.version,policyVersion:2});
  const legacyRules=[{kind:'android_app',packageId:'dev.bud.testtarget'}];
  const legacySave=await rpc(manager.access_token,'tools/call',{name:'save_focus_profile',arguments:{id:'legacy-check',name:'Legacy check',rules:legacyRules}});
  assert.equal(legacySave.result.isError,undefined);
  const legacyStart=await rpc(manager.access_token,'tools/call',{name:'create_focus_session',arguments:{...input,profileId:'legacy-check',idempotencyKey:'legacy-start'}});
  assert.equal(legacyStart.result.isError,undefined,JSON.stringify(legacyStart));
  const legacyBlock=(await ok('dashboard')).sessions.find(x=>x.profileId==='legacy-check');
  const legacyEnd=await rpc(manager.access_token,'tools/call',{name:'change_focus_session',arguments:{sessionId:legacyBlock.id,action:'end',reason:'Disposable compatibility fixture complete'}});
  assert.equal(legacyEnd.result.isError,undefined);
  assert.equal((await ok('dashboard')).sessions.find(x=>x.id===legacyBlock.id).status,'ended');
  const exactLegacy=await rpc(manager.access_token,'tools/call',{name:'save_focus_profile',arguments:{id:'exact-legacy',name:'Exact',rules:[{kind:'web_domain',domain:'example.com',includeSubdomains:false}]}});
  assert.match(exactLegacy.error.message,/exact-host/,'Never silently broaden an old exact-host rule');
  const legacyDelete=await rpc(manager.access_token,'tools/call',{name:'delete_focus_profile',arguments:{id:'legacy-check'}});
  assert.equal(legacyDelete.result.isError,undefined);
  assert.ok(!(await ok('dashboard')).profiles.some(p=>p.id==='legacy-check'));
  checks+=6;
  const initialized=await rpc(manager.access_token,'initialize',{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'runtime',version:'1'}});assert.match(initialized.result.instructions,/focus coach/);
  const save=await rpc(manager.access_token,'tools/call',{name:'save_profile',arguments:{id:'native',name:'Test target',targets:['android:dev.bud.testtarget']}});assert.equal(save.result.isError,undefined);
  await ok('acknowledge',device.deviceId,{version:installed.version,policyVersion:2});
  // Android website blocking is offered only to app versions that report it.
  await ok('saveProfile',{id:'web-only',name:'Web only',rules:[{kind:'web_domain',domain:'example.org'}]});
  const webInput={...input,profileId:'web-only',idempotencyKey:'android-web'};
  assert.match((await fails('createSession',webInput)).error,/no supported targets/);
  await ok('acknowledge',device.deviceId,{version:installed.version,policyVersion:2,webBlocking:true});
  assert.ok((await ok('dashboard')).devices.find(d=>d.id===device.deviceId).capabilities.includes('android_browser_web_domain'));
  await ok('createSession',webInput);
  // A Mac with the opt-in system filter advertises it; old Chrome no longer blocks whole-site edits.
  const mac=await ok('pair',{code:(await ok('newPairing')).code,name:'Mac test',platform:'macos'});
  await ok('acknowledge',mac.deviceId,{version:(await ok('dashboard')).version,policyVersion:2,chromePolicyVersion:1,systemWebFilter:true});
  assert.ok((await ok('dashboard')).devices.find(d=>d.id===mac.deviceId).capabilities.includes('system_web_domain'));
  const macWeb=await ok('createSession',{...input,profileId:'web-only',deviceIds:[mac.deviceId],idempotencyKey:'mac-system-web'});
  await ok('changeSession',{sessionId:macWeb.session.id,action:'pause',minutes:5,reason:'Edit through the system filter'},'assistant');
  await ok('revokeDevice',mac.deviceId);
  await ok('uploadCatalog',device.deviceId,{apps:[{id:'dev.bud.testtarget',name:'Bud test target'},{id:'com.android.settings',name:'Settings'}]});
  const search=(await rpc(manager.access_token,'tools/call',{name:'find_apps',arguments:{query:'test target, settings'}})).result.content[0].text;
  assert.equal(search,'Bud test target: android:dev.bud.testtarget\nSettings: android:com.android.settings (protected, cannot block)');
  await fails('saveDeviceProfile',device.deviceId,{id:'unsafe-native',name:'Unsafe',apps:['com.android.settings'],reels:false});
  await fails('saveDeviceProfile',device.deviceId,{id:'guessed',name:'Guessed',apps:['org.guessed.app'],reels:false});
  await ok('saveDeviceProfile',device.deviceId,{id:'phone-created',name:'Phone-created',apps:['dev.bud.testtarget'],reels:false});
  await fails('deleteDeviceProfile',device.deviceId,'social');
  await ok('deleteDeviceProfile',device.deviceId,'phone-created');
  await fails('createDeviceSession',device.deviceId,{...input,deviceIds:['foreign'],idempotencyKey:'foreign-native'});
  const v2base={...input,profileId:'native',startsAt:new Date(Date.now()).toISOString(),endsAt:new Date(Date.now()+5*24*HOUR).toISOString(),idempotencyKey:'exam-five-days'};
  const exam=await ok('createSession',v2base);assert.equal(exam.session.revision,1);
  const imminent=await ok('createSession',{...v2base,startsAt:new Date(Date.now()+30_000).toISOString(),endsAt:new Date(Date.now()+90_000).toISOString(),idempotencyKey:'imminent-short-block'});
  const afterBrakeBlock=await ok('createSession',{...v2base,startsAt:new Date(Date.now()+5*60_000).toISOString(),endsAt:new Date(Date.now()+10*60_000).toISOString(),idempotencyKey:'after-brake'});
  const beforeBrake=await ok('dashboard');
  await fails('changeSession',{sessionId:exam.session.id,action:'pause',minutes:10,reason:'Unbounded manual pause'},'dashboard');
  await fails('changeSession',{sessionId:exam.session.id,action:'pause',minutes:2,reason:'Wrong device'},'device','foreign');
  assert.deepEqual((await ok('dashboard')).allowance,beforeBrake.allowance,'Rejected brakes do not spend the daily allowance');
  // A dashboard and phone racing must share exactly one owner allowance.
  // Legacy clients sending 5 minutes still get only the current 2-minute brake.
  const requests=await Promise.all([call('changeSession',{sessionId:exam.session.id,action:'pause',minutes:5,reason:'A short break'},'dashboard'),call('changeSession',{sessionId:exam.session.id,action:'pause',minutes:2,reason:'A phone break'},'device',device.deviceId)]);
  assert.equal(requests.filter(r=>r.ok).length,1,'Concurrent owner/device brakes spend once'); checks++;
  const pause=requests.find(r=>r.ok).value;
  assert.equal(pause.session.pauses[0].source,'dashboard');assert.equal(pause.allowance.pauseAvailable,false);
  const afterBrake=await ok('dashboard'),brakeEnd=Date.parse(pause.pausedUntil);
  assert.equal(afterBrake.version,beforeBrake.version+1,'All-block brake broadcasts one atomic version');
  for(const block of beforeBrake.sessions.filter(s=>s.status!=='ended' && Date.parse(s.endsAt)>Date.now() && Date.parse(s.startsAt)<brakeEnd)) {
    const updated=afterBrake.sessions.find(s=>s.id===block.id),p=updated.pauses.at(-1);
    assert.equal(updated.revision,(block.revision||0)+1,'Every overlapping/device block revised');
    assert.equal(p.rules,undefined,'Brake opens all targets');
    assert.ok(Date.parse(p.startsAt)>=Date.parse(block.startsAt),'Imminent pauses are valid on native clients');
    assert.ok(Date.parse(p.endsAt)<=Date.parse(block.endsAt));
    assert.ok(Date.parse(p.endsAt)-Date.parse(p.startsAt)<=120_000,'Never a legacy five-minute pause');
    const at=Math.max(Date.parse(p.startsAt),Date.now());
    for(const id of updated.deviceIds) assert.deepEqual(activeRules([updated],id,at),[]);
  }
  assert.equal(afterBrake.sessions.find(s=>s.id===afterBrakeBlock.session.id).revision,1,'Later schedules retain their commitment');
  assert.equal(afterBrake.sessions.find(s=>s.id===imminent.session.id).pauses.at(-1).endsAt,imminent.session.endsAt,'Short blocks clip to their own deadline');
  assert.ok(activeRules([pause.session],device.deviceId,brakeEnd).length,'Brake expires locally at exactly two minutes');
  await fails('changeSession',{sessionId:exam.session.id,action:'pause',minutes:5,reason:'Another short break'},'dashboard');
  await fails('changeSession',{sessionId:exam.session.id,action:'update',endsAt:new Date(Date.now()+6*24*HOUR).toISOString(),reason:'An uncoached change'},'device',device.deviceId);
  const exception=await rpc(manager.access_token,'tools/call',{name:'change_block',arguments:{id:exam.session.id,action:'pause',minutes:10,reason:'Urgent task in the selected app',targets:['Bud test target']}});assert.equal(exception.result.isError,undefined,JSON.stringify(exception.result));
  assert.match(exception.result.content[0].text,/Open: Bud test target until .*focus resumes by itself/,'Exceptions accept the app name');
  assert.equal((await ok('dashboard')).sessions.find(x=>x.id===exam.session.id).revision,3);
  await fails('changeSession',{sessionId:exam.session.id,action:'pause',minutes:10,reason:'Unknown target',rules:[{kind:'android_app',packageId:'org.other.app'}]},'assistant');
  const changed=await ok('changeSession',{sessionId:exam.session.id,action:'update',endsAt:new Date(Date.now()+6*24*HOUR).toISOString(),reason:'Exam date moved'},'assistant');assert.equal(changed.session.revision,4);
  const nativeSchedule=await ok('createBlocks',{idempotencyKey:'native-weekly-stop',timeZone:'UTC',blocks:[{profile:'native',start:new Date(Date.now()-30_000).toISOString(),minutes:30,repeat:'daily',until:new Date(Date.now()+2*DAY).toISOString().slice(0,10),devices:[device.deviceId]}]},'assistant');
  const nativeSeriesId=nativeSchedule.series[0].id;
  await fails('changeSeries',{seriesId:nativeSeriesId,action:'end',reason:'Foreign device must not spend the weekly budget'},'device','foreign');
  assert.equal((await ok('dashboard')).allowance.endAvailable,true);
  await fails('changeSeries',{seriesId:nativeSeriesId,action:'update',minutes:60,reason:'Uncoached device revision'},'device',device.deviceId);
  const nativeEnd=await ok('http','/device/change-schedule',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+device.token},body:JSON.stringify({seriesId:nativeSeriesId,action:'end',reason:'Owner used the weekly allowance on phone'})});
  assert.equal(nativeEnd.status,200);assert.equal(nativeEnd.body.series.status,'ended');
  const stopped=await ok('dashboard'); assert.equal(stopped.allowance.endAvailable,false);
  assert.ok(stopped.sessions.filter(s=>s.seriesId===nativeSeriesId).every(s=>s.status==='ended'),'Phone ends the whole series, not only its next occurrence');
  await fails('changeSession',{sessionId:exam.session.id,action:'end',reason:'Dashboard shares the phone weekly budget'},'dashboard');
  const ended=await ok('changeSession',{sessionId:exam.session.id,action:'end',reason:'Fixture complete'},'assistant');assert.equal(ended.session.status,'ended');
  const second=await ok('createSession',{...v2base,idempotencyKey:'second-exam'});await fails('changeSession',{sessionId:second.session.id,action:'end',reason:'Another manual end'},'dashboard');
  await ok('changeSession',{sessionId:second.session.id,action:'end',reason:'The commitment no longer applies'},'assistant');
  const beforeSeries=(await ok('dashboard')).sessions.length;
  await fails('createSchedule',{...input,profileId:'native',startsAt:new Date(Date.now()+29*24*HOUR).toISOString(),endsAt:new Date(Date.now()+29*24*HOUR+HOUR).toISOString(),idempotencyKey:'invalid-series',repeat:'daily',occurrences:3});assert.equal((await ok('dashboard')).sessions.length,beforeSeries,'A series must commit atomically');
  const series=await ok('createSchedule',{...input,profileId:'native',startsAt:new Date(Date.now()+2*24*HOUR).toISOString(),endsAt:new Date(Date.now()+2*24*HOUR+HOUR).toISOString(),idempotencyKey:'valid-series',repeat:'daily',occurrences:3});assert.equal(series.sessions.length,3);
  // Distant recurrence still validates duration and client horizon before storage.
  const distant = new Date(Date.now()+40*DAY).toISOString().slice(0,10)+'T22:00';
  await fails('createBlocks',{idempotencyKey:'legacy-distant-repeat',blocks:[{profile:'native',start:distant,minutes:60,repeat:'daily',devices:[device.deviceId]}]},'assistant');
  await ok('acknowledge',device.deviceId,{version:(await ok('dashboard')).version,policyVersion:3});
  await fails('createBlocks',{idempotencyKey:'huge-distant-repeat',blocks:[{profile:'native',start:distant,minutes:366*24*60+1,repeat:'daily',devices:[device.deviceId]}]},'assistant');
  const distantSeries=await ok('createBlocks',{idempotencyKey:'distant-repeat',blocks:[{profile:'native',start:distant,minutes:60,repeat:'daily',devices:[device.deviceId]}]},'assistant');
  const ds=distantSeries.series[0];
  assert.equal(ds.minutes,60);
  await ok('changeSeries',{seriesId:ds.id,action:'update',minutes:10*24*60,reason:'Long recurring commitment'},'assistant');
  const beforeInvalid=await ok('dashboard');
  await fails('changeSeries',{seriesId:ds.id,action:'update',until:'2000-01-01',reason:'Invalid end date'},'assistant');
  assert.deepEqual((await ok('dashboard')).series,beforeInvalid.series,'Failed edit is atomic');
  await fails('changeSeries',{seriesId:ds.id,action:'update',start:new Date(Date.now()+400*DAY).toISOString(),reason:'Beyond safety horizon'},'assistant');
  await ok('changeSeries',{seriesId:ds.id,action:'end',reason:'Fixture complete'},'assistant');
  // Editing a running recurrence changes future dates without duplicating today's commitment.
  const liveRepeat=await ok('createBlocks',{idempotencyKey:'running-repeat',blocks:[{profile:'native',start:new Date(Date.now()-60_000).toISOString(),minutes:60,repeat:'daily',devices:[device.deviceId]}]},'assistant');
  const liveId=liveRepeat.series[0].id;
  const currentOccurrence=(await ok('dashboard')).sessions.find(x=>x.seriesId===liveId && Date.parse(x.startsAt)<=Date.now() && Date.parse(x.endsAt)>Date.now());
  await ok('changeSeries',{seriesId:liveId,action:'update',minutes:90,reason:'Future classes are longer'},'assistant');
  const afterRepeat=(await ok('dashboard')).sessions.filter(x=>x.seriesId===liveId && x.status!=='ended');
  assert.deepEqual(afterRepeat.filter(x=>Date.parse(x.startsAt)<=Date.now() && Date.parse(x.endsAt)>Date.now()),[currentOccurrence]);
  assert.ok(afterRepeat.filter(x=>Date.parse(x.startsAt)>Date.now()).every(x=>Date.parse(x.endsAt)-Date.parse(x.startsAt)===90*60_000));
  await ok('changeSeries',{seriesId:liveId,action:'end',reason:'Fixture complete'},'assistant');
  checks+=2;
  // Always-on selective blocking, upgrade gating, and exceptions over a daily boundary.
  await ok('saveProfile',{id:'short-default',name:'Short videos',rules:[{kind:'android_feature',packageId:'com.google.android.youtube',feature:'youtube_shorts'}]});
  const defaultRequest={idempotencyKey:'always-short',timeZone:'UTC',blocks:[{profile:'short-default',start:new Date(Date.now()-DAY+120_000).toISOString(),minutes:1440,repeat:'daily',devices:[device.deviceId]}]};
  const beforeDefault=(await ok('dashboard')).version;
  await fails('createBlocks',defaultRequest,'assistant');
  assert.equal((await ok('dashboard')).version,beforeDefault,'Unsupported feature must not replace installed policy');
  await ok('acknowledge',device.deviceId,{version:beforeDefault,policyVersion:3,accessibilityEnabled:true,exactAlarms:true,shortVideoVersion:1});
  const defaults=await ok('createBlocks',defaultRequest,'assistant'),defaultSeries=defaults.series[0];
  assert.equal(defaultSeries.until,undefined,'Default blocking has no end date');
  let defaultState=await ok('dashboard');
  const defaultOccurrences=defaultState.sessions.filter(x=>x.seriesId===defaultSeries.id && x.status!=='ended').sort((a,b)=>Date.parse(a.startsAt)-Date.parse(b.startsAt));
  const holding=defaultOccurrences.find(x=>Date.parse(x.startsAt)<=Date.now() && Date.parse(x.endsAt)>Date.now());
  const nextDefault=defaultOccurrences.find(x=>Date.parse(x.startsAt)>Date.now());
  assert.equal(holding.endsAt,nextDefault.startsAt,'Daily boundaries touch without an opening');
  const allowanceBefore=defaultState.allowance;
  const opened=await ok('changeSession',{sessionId:holding.id,action:'pause',minutes:10,reason:'Need this short video for a specific task',rules:holding.rules},'assistant');
  assert.ok(Date.parse(opened.pausedUntil)>Date.parse(holding.endsAt),'Exception crosses the daily boundary');
  defaultState=await ok('dashboard');
  const pausedDefaults=defaultState.sessions.filter(x=>x.seriesId===defaultSeries.id);
  assert.equal(activeRules(pausedDefaults,device.deviceId,Date.parse(nextDefault.startsAt)+1000).length,0,'Opening survives daily rollover locally');
  assert.ok(activeRules(pausedDefaults,device.deviceId,Date.parse(opened.pausedUntil)).length,'Blocking returns exactly at the exception deadline');
  assert.deepEqual(defaultState.allowance,allowanceBefore,'Assistant exception uses no manual allowance');
  await ok('saveDeviceProfile',device.deviceId,{id:'short-default',name:'Short videos',apps:[],reels:false});
  assert.ok((await ok('dashboard')).profiles.find(p=>p.id==='short-default').rules.some(r=>r.feature==='youtube_shorts'),'Phone Instagram toggle preserves Shorts');
  await ok('changeSeries',{seriesId:defaultSeries.id,action:'end',reason:'Clean up isolated default fixture'},'assistant');
  await ok('deleteProfile','short-default');

  // Calendar-like blocks: one recurring schedule, not a block per day.
  await ok('acknowledge',device.deviceId,{version:(await ok('dashboard')).version,policyVersion:3});
  const startDay=new Date(Date.now()+3*24*HOUR).toISOString().slice(0,10);
  const nightly=await rpc(manager.access_token,'tools/call',{name:'block',arguments:{idempotencyKey:'nightly',timeZone:'Europe/Berlin',blocks:[{targets:['android:dev.bud.testtarget','instagram-reels'],start:startDay+'T22:00',end:new Date(Date.parse(startDay)+DAY).toISOString().slice(0,10)+'T07:00',repeat:'daily',goal:'Sleep',quick:{targets:['instagram-reels'],minutes:2,cooldown:10},tag:'calendar'}]}});
  assert.equal(nightly.result.isError,undefined,JSON.stringify(nightly.result));
  assert.match(nightly.result.content[0].text,/Schedule s[0-9a-f]+: .*daily 22:00–07:00/);
  let dash=await ok('dashboard');const sched=dash.series.at(-1);
  assert.equal(sched.minutes,540);
  const occurrences=dash.sessions.filter(x=>x.seriesId===sched.id).sort((a,b)=>Date.parse(a.startsAt)-Date.parse(b.startsAt));
  const horizon=Date.parse(dash.serverTime)+SERIES_HORIZON_MS;
  assert.ok(occurrences.length>=11 && occurrences.length<=12,'The current hour changes how many nightly starts fit in the horizon');
  assert.equal(localParts(Date.parse(occurrences[0].startsAt),sched.timeZone).date,startDay);
  for(let i=0;i<occurrences.length;i++) {
    const occurrence=occurrences[i],date=addDays(startDay,i);
    assert.equal(Date.parse(occurrence.startsAt),localTime(date,'22:00',sched.timeZone),'Every consecutive local night is expanded');
    assert.ok(Date.parse(occurrence.startsAt)<horizon,'No occurrence starts beyond the expansion horizon');
  }
  assert.ok(localTime(addDays(startDay,occurrences.length),'22:00',sched.timeZone)>=horizon-5000,'The last night reaches the horizon, allowing request execution time');
  assert.deepEqual(dash.sessions.find(x=>x.seriesId===sched.id).rules.find(r=>r.kind==='android_feature').quick,{minutes:2,cooldown:10});
  const view=JSON.parse((await rpc(manager.access_token,'tools/call',{name:'get_focus_state',arguments:{}})).result.content.at(-1).text);
  assert.equal(view.schedules.length,1,'A schedule is one line');assert.ok(!view.next.some(x=>x.schedule),'Its occurrences are not listed one by one');
  assert.ok(JSON.stringify(view).length<4000,'Assistant state stays small');
  const longBlock=await rpc(manager.access_token,'tools/call',{name:'block',arguments:{idempotencyKey:'long',blocks:[{profile:'native',start:new Date(Date.now()+40*24*HOUR).toISOString(),minutes:10*24*60,devices:[device.deviceId]}]}});
  assert.equal(longBlock.result.isError,undefined,'Policy-3 devices accept long, distant blocks');
  const replan=await rpc(manager.access_token,'tools/call',{name:'block',arguments:{idempotencyKey:'nightly-2',replaceTag:'calendar',timeZone:'Europe/Berlin',blocks:[{targets:['android:dev.bud.testtarget'],start:startDay+'T23:00',minutes:480,repeat:['mo','tu','we','th','fr'],tag:'calendar'}]}});
  assert.match(replan.result.content[0].text,/replaced 1 earlier blocks/);
  dash=await ok('dashboard');
  assert.ok(dash.sessions.filter(x=>x.seriesId===sched.id).every(x=>x.status==='ended'),'Replaced occurrences end explicitly');
  const weekdays=dash.series.at(-1);
  const endSched=await rpc(manager.access_token,'tools/call',{name:'change_block',arguments:{id:weekdays.id,action:'end',reason:'Calendar plan cancelled'}});
  assert.match(endSched.result.content[0].text,/Ended schedule/);
  assert.ok((await ok('dashboard')).sessions.filter(x=>x.seriesId===weekdays.id).every(x=>x.status==='ended'));
  checks+=8;
  const deviceHeaders={Authorization:'Bearer '+device.token,'Content-Type':'application/json'};
  const unicodeCatalog={apps:Array.from({length:400},(_,i)=>({id:'com.example.app'+i,name:'学'.repeat(80)}))};
  assert.equal((await ok('http','/device/catalog',{method:'POST',headers:deviceHeaders,body:JSON.stringify(unicodeCatalog)})).status,200,'Authenticated multilingual catalogs use their own bounded byte budget');
  assert.equal((await ok('http','/device/catalog',{method:'POST',headers:{...deviceHeaders,Authorization:'Bearer forged'},body:JSON.stringify(unicodeCatalog)})).status,401,'The larger catalog budget does not bypass authentication');
  assert.equal((await ok('http','/device/change-session',{method:'POST',headers:deviceHeaders,body:JSON.stringify({sessionId:series.sessions[0].id,action:'end',reason:'Attempt to spoof assistant',actor:'assistant'})})).status,400);
  await fails('changeSession',{sessionId:series.sessions[0].id,action:'end',reason:'Different device'},'device','foreign');
  await ok('acknowledge',device.deviceId,{version:series.version,policyVersion:1});
  await fails('changeSession',{sessionId:series.sessions[0].id,action:'end',reason:'Legacy client cannot accept revisions'},'assistant');
  await ok('revokeDevice',device.deviceId);await fails('authenticateDevice',device.token);await fails('deviceState',device.deviceId);
  checks+=await passkeyInstance();
  checks+=await hostedInstance();
  console.log(`${checks} isolated Worker/SQLite runtime checks passed.`);
}finally{await mf.dispose();}

// A software WebAuthn authenticator (P-256, "none" attestation) for one origin.
async function softAuthenticator(origin,handle='bud-owner'){
  const b64=b=>Buffer.from(b).toString('base64url'),sha=b=>createHash('sha256').update(b).digest();
  const head=(major,v)=>v<24?Buffer.from([major<<5|v]):v<256?Buffer.from([major<<5|24,v]):Buffer.from([major<<5|25,v>>8,v&255]);
  const cbor=v=>typeof v==='number'?(v>=0?head(0,v):head(1,-1-v)):typeof v==='string'?Buffer.concat([head(3,Buffer.byteLength(v)),Buffer.from(v)]):Buffer.isBuffer(v)?Buffer.concat([head(2,v.length),v]):
    Buffer.concat([head(5,v.length),...v.flatMap(([k,x])=>[cbor(k),cbor(x)])]);
  const {generateKeyPairSync,sign}=await import('node:crypto');
  const key=generateKeyPairSync('ec',{namedCurve:'P-256'}),jwk=key.publicKey.export({format:'jwk'}),credentialId=randomBytes(16),rpHash=sha(new URL(origin).hostname);
  const client=(type,challenge,o=origin)=>Buffer.from(JSON.stringify({type,challenge,origin:o,crossOrigin:false}));
  const auth={b64,jwk,credentialId,handle,
    registration(options){
      if(options.user?.id)auth.handle=Buffer.from(options.user.id,'base64url').toString();
      const cose=cbor([[1,2],[3,-7],[-1,1],[-2,Buffer.from(jwk.x,'base64url')],[-3,Buffer.from(jwk.y,'base64url')]]);
      const authData=Buffer.concat([rpHash,Buffer.from([0x45]),Buffer.alloc(4),Buffer.alloc(16),Buffer.from([0,16]),credentialId,cose]);
      return {id:b64(credentialId),rawId:b64(credentialId),type:'public-key',clientExtensionResults:{},response:{clientDataJSON:b64(client('webauthn.create',options.challenge)),attestationObject:b64(cbor([['fmt','none'],['attStmt',[]],['authData',authData]])),transports:['internal']}};
    },
    assertion(options,counter,o=origin,userHandle=auth.handle){
      const authData=Buffer.concat([rpHash,Buffer.from([0x05]),Buffer.from([0,0,0,counter])]),data=client('webauthn.get',options.challenge,o);
      return {id:b64(credentialId),rawId:b64(credentialId),type:'public-key',clientExtensionResults:{},response:{clientDataJSON:b64(data),authenticatorData:b64(authData),signature:b64(sign('sha256',Buffer.concat([authData,sha(data)]),key.privateKey)),userHandle:b64(Buffer.from(userHandle))}};
    }};
  return auth;
}

// A second instance without GitHub: owner sign-in by passkey from a setup link,
// exercised with a software authenticator.
async function passkeyInstance(){
  const origin='https://bud-passkey.example',setupCode=randomBytes(32).toString('base64url');
  const instance=new Miniflare(convertV4MiniflareOptions({modules:true,scriptPath:'.local/runtime-tests/worker.js',compatibilityDate:'2026-10-01',compatibilityFlags:['nodejs_compat','global_fetch_strictly_public'],
    durableObjects:{USERS:{className:'UserState',useSQLite:true},DIRECTORY:{className:'Directory',useSQLite:true}},kvNamespaces:['OAUTH_KV'],bindings:{PUBLIC_ORIGIN:origin,OWNER_SETUP_HASH:createHash('sha256').update(setupCode).digest('base64url')}}));
  let n=0;
  const call=async(method,...args)=>(await (await instance.dispatchFetch('https://test.example/',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({method,args})})).json());
  const http=async(path,init={})=>{const r=await call('http',path,init);assert.equal(r.ok,true);n++;return r.value;};
  const cookies=h=>(h['set-cookie']||'').split(/, (?=__Host-)/).map(c=>c.split(';')[0]).filter(c=>!c.endsWith('='));
  const post=(path,body,cookie='',extra={})=>http(path,{method:'POST',headers:{'Content-Type':'application/json',Origin:origin,Cookie:cookie,...extra},body:JSON.stringify(body)});
  const {registration,assertion,credentialId,jwk,b64}=await softAuthenticator(origin);
  try{
    assert.deepEqual((await http('/auth/methods')).body,{github:false,passkey:true,passkeyRegistered:false,signup:false});
    assert.equal((await post('/auth/passkey/login-options',{})).status,409,'Do not ask for a nonexistent passkey');
    assert.equal((await http('/auth/login')).status,404,'GitHub sign-in is off without its configuration');
    assert.equal((await http('/auth/dev-login')).status,404,'Dev login never works on an https origin');
    assert.equal((await post('/auth/passkey/register-options',{setupCode:'wrong'})).status,403);
    assert.equal((await post('/auth/passkey/register-options',{setupCode},'',{Origin:'https://attacker.example'})).status,403);
    const regOptions=await post('/auth/passkey/register-options',{setupCode});assert.equal(regOptions.status,200);
    assert.equal(regOptions.body.rp.id,'bud-passkey.example');
    const regCookie=cookies(regOptions.headers).join('; ');
    const registered=await post('/auth/passkey/register',{response:registration(regOptions.body),name:'Test phone'},regCookie);
    assert.equal(registered.status,200,JSON.stringify(registered.body));
    assert.equal((await http('/auth/methods')).body.passkeyRegistered,true);
    const ownerCookie=cookies(registered.headers).find(c=>c.startsWith('__Host-bud-session='));assert.ok(ownerCookie,'The setup link signs the owner in');
    const state=await http('/api/state',{headers:{Cookie:ownerCookie}});assert.equal(state.status,200);
    assert.deepEqual(state.body.passkeys.map(p=>p.name),['Test phone']);assert.equal(state.body.githubSignIn,false);assert.equal(state.body.hostedAccount,false,'The owner account is not self-deletable');
    assert.equal(JSON.stringify(state.body).includes(jwk.x),false,'Public keys stay server-side');
    assert.equal((await post('/auth/passkey/register',{response:registration(regOptions.body)},regCookie)).status,400,'A registration challenge works once');
    assert.equal((await post('/auth/passkey/register-options',{setupCode})).status,403,'A setup link works once');
    // Sign in, including the return to a pending assistant authorization.
    const loginOptions=await post('/auth/passkey/login-options',{next:'/authorize?client_id=x'});
    const loginCookie=cookies(loginOptions.headers).join('; ');
    const wrongSite=await post('/auth/passkey/login',{response:assertion(loginOptions.body,1,'https://attacker.example')},loginCookie);
    assert.equal(wrongSite.status,401,'An assertion made for another site is rejected');
    assert.equal((await post('/auth/passkey/login',{response:assertion(loginOptions.body,1)},loginCookie)).status,400,'A failed attempt still consumes the challenge');
    const again=await post('/auth/passkey/login-options',{next:'https://attacker.example/'});
    const login=await post('/auth/passkey/login',{response:assertion(again.body,2)},cookies(again.headers).join('; '));
    assert.equal(login.status,200,JSON.stringify(login.body));assert.equal(login.body.next,'/','Only local return paths are honoured');
    const session=cookies(login.headers).find(c=>c.startsWith('__Host-bud-session='));
    const csrf=(await http('/api/state',{headers:{Cookie:session}})).body.csrf;
    assert.equal((await post('/auth/passkey/register-options',{},session)).status,403,'Adding a passkey needs the CSRF token');
    assert.equal((await post('/api/remove-passkey',{id:b64(credentialId)},session,{'X-Bud-CSRF':csrf})).status,409,'The last sign-in method stays');
    // Short pairing codes: typeable, single use, and guessing voids outstanding codes.
    const pairing=await post('/api/pairings',{},session,{'X-Bud-CSRF':csrf});assert.match(pairing.body.code,/^[2-9A-HJKMNP-Z]{5}-[2-9A-HJKMNP-Z]{5}$/);
    const typed=' '+pairing.body.code.toLowerCase().replace('-',' ')+' ';
    assert.equal((await post('/device/pair',{code:typed,name:'Typed',platform:'android'})).status,200,'Codes tolerate case, spaces and dashes');
    const victim=await post('/api/pairings',{},session,{'X-Bud-CSRF':csrf});
    for(let i=0;i<20;i++)assert.equal((await post('/device/pair',{code:'WRONG-GUES'+String.fromCharCode(65+i),name:'Guess',platform:'android'})).status,403);
    assert.equal((await post('/device/pair',{code:victim.body.code,name:'Late',platform:'android'})).status,403,'Twenty wrong guesses void outstanding codes');
  }finally{await instance.dispose();}
  return n;
}

// A hosted deployment: anyone creates an account with a passkey. Accounts must
// stay isolated across sessions, devices, pairing, assistants and deletion.
async function hostedInstance(){
  const origin='https://bud-hosted.example',host='bud-hosted.example';
  const instance=new Miniflare(convertV4MiniflareOptions({modules:true,scriptPath:'.local/runtime-tests/worker.js',compatibilityDate:'2026-10-01',compatibilityFlags:['nodejs_compat','global_fetch_strictly_public'],
    durableObjects:{USERS:{className:'UserState',useSQLite:true},DIRECTORY:{className:'Directory',useSQLite:true}},kvNamespaces:['OAUTH_KV'],bindings:{PUBLIC_ORIGIN:origin,ACCOUNTS:'open',DOWNLOADS_URL:'off'}}));
  let n=0;
  const call=async(method,...args)=>(await (await instance.dispatchFetch('https://test.example/',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({method,args})})).json());
  const req=async(kind,path,init={})=>{const r=await call(kind,path,init);assert.equal(r.ok,true,r.error);n++;return r.value;};
  const http=(path,init)=>req('http',path,init),oauth=(path,init)=>req('oauth',path,init);
  const cookies=h=>(h['set-cookie']||'').split(/, (?=__Host-)/).map(c=>c.split(';')[0]).filter(c=>!c.endsWith('='));
  const post=(path,body,cookie='',extra={})=>http(path,{method:'POST',headers:{'Content-Type':'application/json',Origin:origin,Cookie:cookie,...extra},body:JSON.stringify(body)});
  async function signUp(label,next='/'){
    const auth=await softAuthenticator(origin,'');
    const options=await post('/auth/passkey/register-options',{signup:true,next});assert.equal(options.status,200,JSON.stringify(options.body));
    const account=Buffer.from(options.body.user.id,'base64url').toString();assert.match(account,/^u_[A-Za-z0-9_-]{22}$/,'New accounts get a random id as passkey handle');
    const done=await post('/auth/passkey/register',{response:auth.registration(options.body),name:label},cookies(options.headers).join('; '));
    assert.equal(done.status,200,JSON.stringify(done.body));assert.equal(done.body.next,next);
    const session=cookies(done.headers).find(c=>c.startsWith('__Host-bud-session='));
    assert.ok(session.startsWith('__Host-bud-session='+account+'~'),'Sessions name their account');
    const csrf=(await http('/api/state',{headers:{Cookie:session}})).body.csrf;
    return {auth,account,session,csrf,gui:{Cookie:session,'X-Bud-CSRF':csrf}};
  }
  try{
    assert.deepEqual((await http('/auth/methods')).body,{github:false,passkey:true,passkeyRegistered:true,signup:true});
    assert.equal((await http('/health')).body.accounts,'open');
    assert.equal((await post('/auth/passkey/register-options',{})).status,403,'Sign-up must be explicit');
    // An abandoned sign-up creates nothing; its challenge expires in the Directory.
    assert.equal((await post('/auth/passkey/register-options',{signup:true})).status,200);
    const a=await signUp('Ada phone','/authorize?client_id=x'),b=await signUp('Ben laptop');
    assert.notEqual(a.account,b.account);
    const stateA=(await http('/api/state',{headers:{Cookie:a.session}})).body,stateB=(await http('/api/state',{headers:{Cookie:b.session}})).body;
    assert.deepEqual(stateA.passkeys.map(p=>p.name),['Ada phone']);assert.equal(stateA.hostedAccount,true);assert.deepEqual(stateB.passkeys.map(p=>p.name),['Ben laptop']);
    // A session secret cannot be replayed against another account.
    const forged='__Host-bud-session='+b.account+'~'+a.session.split('~')[1];
    assert.equal((await http('/api/state',{headers:{Cookie:forged}})).status,401,'A session is valid only for its own account');
    assert.equal((await http('/api/state',{headers:{Cookie:'__Host-bud-session=u_AAAAAAAAAAAAAAAAAAAAAA~x'}})).status,401);
    assert.equal((await http('/api/state',{headers:{Cookie:'__Host-bud-session=../owner~x'}})).status,401,'Malformed account ids are refused');
    // Profiles are per account.
    const saved=await post('/api/profiles',{id:'ada-only',name:'Ada only',rules:[{kind:'web_domain',domain:'example.com',includeSubdomains:true}]},a.session,{'X-Bud-CSRF':a.csrf});assert.equal(saved.status,200);
    assert.equal((await http('/api/state',{headers:{Cookie:b.session}})).body.profiles.some(p=>p.id==='ada-only'),false,'Another account never sees the profile');
    // Pairing codes route to the account that created them.
    const code=(await post('/api/pairings',{},a.session,{'X-Bud-CSRF':a.csrf})).body.code;
    const paired=await post('/device/pair',{code,name:'Ada Pixel',platform:'android'});assert.equal(paired.status,200,JSON.stringify(paired.body));
    assert.ok(paired.body.token.startsWith(a.account+'~'),'Device tokens name their account');
    assert.equal((await post('/device/pair',{code,name:'Replay',platform:'android'})).status,403,'A code pairs once');
    const deviceA={Authorization:'Bearer '+paired.body.token};
    const synced=await http('/device/state',{headers:deviceA});assert.equal(synced.status,200);
    // Heartbeats: an unchanged acknowledgement is not rewritten within five minutes.
    const ack=body=>http('/device/ack',{method:'POST',headers:{...deviceA,'Content-Type':'application/json'},body:JSON.stringify(body)});
    const seen=async()=>(await http('/api/state',{headers:{Cookie:a.session}})).body.devices[0];
    assert.equal((await ack({version:synced.body.version,accessibilityEnabled:true})).status,200);
    const first=await seen();await new Promise(r=>setTimeout(r,15));
    assert.equal((await ack({version:synced.body.version,accessibilityEnabled:true})).status,200);
    assert.equal((await seen()).acknowledgedAt,first.acknowledgedAt,'An unchanged heartbeat writes nothing');
    assert.equal((await ack({version:synced.body.version,accessibilityEnabled:false})).status,200);
    const changed=await seen();assert.equal(changed.health.accessibilityEnabled,false,'A health change is saved at once');assert.notEqual(changed.acknowledgedAt,first.acknowledgedAt);
    assert.equal((await http('/device/state',{headers:{Authorization:'Bearer '+b.account+'~'+paired.body.token.split('~')[1]}})).status,401,'A device token is valid only for its own account');
    assert.equal((await http('/api/state',{headers:{Cookie:a.session}})).body.devices.length,1);
    assert.equal((await http('/api/state',{headers:{Cookie:b.session}})).body.devices.length,0);
    // Download tickets: a device can fetch Bud with only its setup link.
    const code2=(await post('/api/pairings',{},b.session,{'X-Bud-CSRF':b.csrf})).body.code;
    const ticket=await post('/device/download-ticket',{code:code2});assert.equal(ticket.status,200);
    assert.equal((await http('/get/android?ticket='+ticket.body.ticket)).body,'test-package');
    assert.equal((await http('/get/android?ticket=forgedforgedforgedforged')).status,403);
    assert.equal((await http('/get/chrome?ticket='+ticket.body.ticket)).status,404,'DOWNLOADS_URL=off reports a missing build instead of redirecting');
    assert.equal((await post('/device/download-ticket',{code:'WRONG-CODES'})).status,403);
    const guide=await http('/llms.txt');assert.match(guide.body,/https:\/\/bud-hosted\.example\/mcp/);assert.match(guide.body,/add_device/);assert.match(guide.body,/one passkey tap/);
    const installer=await http('/install/mac');assert.match(installer.body,/^#!\/bin\/sh/);assert.match(installer.body,/codesign --verify/);assert.match(installer.body,/curl -fsSL -o/,'The installer follows release redirects');
    assert.ok(installer.body.includes("ORIGIN='"+origin+"'"));
    // Wrong codes never reach an account and are limited per address.
    const statuses=[];for(let i=0;i<20;i++)statuses.push((await post('/device/pair',{code:'WRONG-GUES'+String.fromCharCode(65+i),name:'Guess',platform:'android'})).status);
    assert.equal(statuses[0],403);assert.equal(statuses.at(-1),429,'More than twenty wrong codes within ten minutes are refused');
    const validCode=(await post('/api/pairings',{},b.session,{'X-Bud-CSRF':b.csrf})).body.code;
    assert.equal((await post('/device/pair',{code:validCode,name:'Oracle',platform:'android'})).status,429,'Over the limit, even a valid code is refused, so 429 reveals nothing');
    assert.equal((await post('/device/download-ticket',{code:validCode})).status,429,'Tickets share the limit');
    assert.equal((await post('/device/pair',{code:code2,name:'Ben Mac',platform:'macos'},'',{'CF-Connecting-IP':'198.51.100.7'})).status,200,'Guessing from one address does not void other accounts\' codes or other addresses');
    // Passkey sign-in finds the account from the passkey alone.
    const loginOptions=await post('/auth/passkey/login-options',{next:'/'});
    const login=await post('/auth/passkey/login',{response:a.auth.assertion(loginOptions.body,1)},cookies(loginOptions.headers).join('; '));
    assert.equal(login.status,200,JSON.stringify(login.body));
    assert.ok(cookies(login.headers).find(c=>c.startsWith('__Host-bud-session=')).startsWith('__Host-bud-session='+a.account+'~'));
    const crossOptions=await post('/auth/passkey/login-options',{});
    const cross=await post('/auth/passkey/login',{response:a.auth.assertion(crossOptions.body,2,origin,b.account)},cookies(crossOptions.headers).join('; '));
    assert.equal(cross.status,401,'A passkey cannot sign in to an account it is not registered for');
    // Assistants act only on the account that authorized them.
    const registration=await oauth('/oauth/register',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({client_name:'Hosted test assistant',redirect_uris:['https://client.example/callback'],token_endpoint_auth_method:'none',grant_types:['authorization_code','refresh_token'],response_types:['code']})});
    const clientId=registration.body.client_id;
    const unauth=await oauth('/authorize?'+new URLSearchParams({response_type:'code',client_id:clientId,redirect_uri:'https://client.example/callback',code_challenge:'x'.repeat(43),code_challenge_method:'S256',scope:'focus:read',resource:origin+'/mcp',state:'s'}));
    assert.match(unauth.body,/create your Bud/,'Connecting without an account offers sign-up');
    async function connect(user){
      const verifier=randomBytes(32).toString('base64url'),challenge=createHash('sha256').update(verifier).digest('base64url');
      const params=new URLSearchParams({response_type:'code',client_id:clientId,redirect_uri:'https://client.example/callback',code_challenge:challenge,code_challenge_method:'S256',scope:'focus:read focus:schedule focus:manage devices:add offline_access',resource:origin+'/mcp',state:'s'});
      const consent=await oauth('/authorize?'+params,{headers:{Cookie:user.session}});assert.equal(consent.status,200);
      assert.match(consent.body,/one-time setup links/);
      const handle=consent.body.match(/name="handle" value="([^"]+)"/)[1];
      const form=new URLSearchParams({handle,decision:'approve'});['focus:read','focus:schedule','focus:manage','devices:add','offline_access'].forEach(x=>form.append('scope',x));
      const approved=await oauth('/authorize',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded',Origin:origin,Cookie:user.session+'; '+consent.headers['set-cookie'].split(';')[0]},body:form.toString()});
      assert.equal(approved.status,302);
      const token=await oauth('/oauth/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'authorization_code',client_id:clientId,code:new URL(approved.headers.location).searchParams.get('code'),redirect_uri:'https://client.example/callback',code_verifier:verifier,resource:origin+'/mcp'}).toString()});
      assert.equal(token.status,200);return token.body.access_token;
    }
    let id=0;
    const tool=async(token,name,args={},status=200)=>{
      const r=await oauth('/mcp',{method:'POST',headers:{Authorization:'Bearer '+token,Host:host,'Content-Type':'application/json',Accept:'application/json, text/event-stream','MCP-Protocol-Version':'2025-11-25','Mcp-Name':name},body:JSON.stringify({jsonrpc:'2.0',id:++id,method:'tools/call',params:{name,arguments:args}})});
      assert.equal(r.status,status,JSON.stringify(r.body));if(status!==200)return r;
      return typeof r.body==='string'?JSON.parse(r.body.split('\n').find(l=>l.startsWith('data: ')).slice(6)).result:r.body.result;
    };
    const tokenA=await connect(a),tokenB=await connect(b);
    const viewA=JSON.parse((await tool(tokenA,'get_focus_state')).content.at(-1).text),viewB=JSON.parse((await tool(tokenB,'get_focus_state')).content.at(-1).text);
    assert.ok(viewA.profiles.some(p=>p.id==='ada-only'));assert.equal(viewB.profiles.some(p=>p.id==='ada-only'),false,'An assistant sees only its account');
    assert.deepEqual(viewA.devices.map(d=>d.name),['Ada Pixel']);assert.deepEqual(viewB.devices.map(d=>d.name),['Ben Mac']);
    // The day view: linked from tools, served as an MCP App, fed through _meta.
    const rpcB=async(method,params={})=>{const r=await oauth('/mcp',{method:'POST',headers:{Authorization:'Bearer '+tokenB,Host:host,'Content-Type':'application/json',Accept:'application/json, text/event-stream','MCP-Protocol-Version':'2025-11-25'},body:JSON.stringify({jsonrpc:'2.0',id:++id,method,params})});
      return typeof r.body==='string'?JSON.parse(r.body.split('\n').find(l=>l.startsWith('data: ')).slice(6)).result:r.body.result;};
    const listed=(await rpcB('tools/list')).tools;
    assert.equal(listed.find(t=>t.name==='get_focus_state')._meta.ui.resourceUri,'ui://bud/day.html');
    assert.equal(listed.find(t=>t.name==='block')._meta.ui.resourceUri,'ui://bud/day.html');
    const view=(await rpcB('resources/read',{uri:'ui://bud/day.html'})).contents[0];
    assert.equal(view.mimeType,'text/html;profile=mcp-app');assert.match(view.text,/ui\/initialize/);
    assert.deepEqual(view._meta.ui.csp.resourceDomains,[origin]);
    const dayResult=await tool(tokenB,'get_focus_state');
    assert.equal(dayResult._meta['bud/day'].days.length,7);assert.deepEqual(dayResult._meta['bud/day'].devices.map(d=>d.name),['Ben Mac']);
    assert.equal(JSON.stringify(dayResult.content).includes('"bands"'),false,'Day bands stay out of the model-visible content');
    const added=await tool(tokenB,'add_device',{device:'android'});
    const link=JSON.parse(added.content.at(-1).text);assert.match(link.link,/\/pair#[2-9A-HJKMNP-Z]{5}-[2-9A-HJKMNP-Z]{5}$/);
    assert.match(added.content[0].text,/Accessibility/);
    const viaAssistant=await post('/device/pair',{code:link.code,name:'Ben Pixel',platform:'android'},'',{'CF-Connecting-IP':'198.51.100.8'});assert.equal(viaAssistant.status,200);
    assert.ok(viaAssistant.body.token.startsWith(b.account+'~'),'A setup link from an assistant pairs into its own account');
    const mac=await tool(tokenA,'add_device',{device:'mac'});assert.match(mac.content[0].text,/install\/mac \| sh -s -- [2-9A-HJKMNP-Z]{5}-/);
    assert.match((await tool(tokenA,'add_device',{device:'iphone'})).content[0].text,/not available yet/);
    // Export holds the account's data but no credential material.
    const exported=await http('/api/export',{headers:{Cookie:a.session}});assert.equal(exported.status,200);
    assert.ok(exported.body.profiles.some(p=>p.id==='ada-only'));assert.equal(exported.body.devices[0].name,'Ada Pixel');
    const text=JSON.stringify(exported.body);for(const secret of ['tokenHash','publicKey','pushToken','csrf'])assert.equal(text.includes(secret),false,secret+' stays out of exports');
    // Deleting an account removes its data, devices, sessions and assistant grants.
    const remove=body=>oauth('/api/delete-account',{method:'POST',headers:{'Content-Type':'application/json',Origin:origin,Cookie:a.session,'X-Bud-CSRF':a.csrf},body:JSON.stringify(body)});
    assert.equal((await remove({})).status,400,'Deletion needs explicit confirmation');
    const removed=await remove({confirm:'delete'});assert.equal(removed.status,200,JSON.stringify(removed.body));
    assert.equal((await http('/api/state',{headers:{Cookie:a.session}})).status,401);
    assert.equal((await http('/device/state',{headers:deviceA})).status,401);
    assert.equal((await tool(tokenA,'get_focus_state',{},401)).status,401,'Assistant grants end with the account');
    assert.equal((await http('/api/state',{headers:{Cookie:b.session}})).body.devices.length,2,'Other accounts are untouched');
    const again=await post('/auth/passkey/login-options',{});
    assert.equal((await post('/auth/passkey/login',{response:a.auth.assertion(again.body,3)},cookies(again.headers).join('; '))).status,401,'A deleted account\'s passkey no longer signs in');
    // Sign-ups are limited per address (five per hour, counting attempts).
    for(let i=0;i<2;i++)assert.equal((await post('/auth/passkey/register-options',{signup:true})).status,200);
    assert.equal((await post('/auth/passkey/register-options',{signup:true})).status,429,'The sixth sign-up attempt within an hour is refused');
  }finally{await instance.dispose();}
  return n;
}
