// Local/in-memory Workers only. Never connects to an owner instance or device.
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {build} from 'esbuild';
import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import {activeRules} from '../packages/core/rules.ts';
import {DAY} from '../packages/core/policy.ts';

await mkdir('.local/stress-tests',{recursive:true});
await build({entryPoints:['tests/runtime-worker.ts'],outfile:'.local/stress-tests/worker.js',bundle:true,format:'esm',platform:'neutral',mainFields:['module','main'],conditions:['workerd','worker','browser'],external:['cloudflare:workers','node:*'],target:'es2023'});
const instance=new Miniflare(convertV4MiniflareOptions({modules:true,scriptPath:'.local/stress-tests/worker.js',compatibilityDate:'2026-10-01',compatibilityFlags:['nodejs_compat','global_fetch_strictly_public'],durableObjects:{USERS:{className:'UserState',useSQLite:true},DIRECTORY:{className:'Directory',useSQLite:true}},kvNamespaces:['OAUTH_KV'],bindings:{PUBLIC_ORIGIN:'https://bud-stress.example',OWNER_GITHUB_ID:'1'}}));
let checks=0;
const largePolicy=process.argv.includes('--large-policy');
const fixtureRules=largePolicy?Array.from({length:50},(_,i)=>({kind:'mac_app',bundleId:'dev.bud.fixture'+i})):[{kind:'android_app',packageId:'dev.bud.testtarget'}];
const samples=[];
async function call(method,...args) {
  const start=performance.now();
  const response=await instance.dispatchFetch('https://test.example/',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({method,args})});
  const result=await response.json();
  samples.push(performance.now()-start);
  return result;
}
async function ok(method,...args) {const result=await call(method,...args);assert.equal(result.ok,true,result.error);return result.value;}
try {
  const baseline=await ok('dashboard');
  // WebAuthn's asynchronous hashing must not roll back concurrent writes.
  const mixed=await Promise.all(Array.from({length:16},async(_,i)=>Promise.all([
    ok('beginWebauthn','login','challenge-'+i,'/'),
    ok('saveProfile',{id:'race-'+i,name:'Race '+i,rules:fixtureRules})
  ])));
  const raced=await ok('dashboard');
  assert.equal(raced.profiles.length,baseline.profiles.length+16);
  assert.equal(raced.version,baseline.version+16);
  for(let i=0;i<mixed.length;i++) {
    const challenge=await ok('takeWebauthn',mixed[i][0].binding,'login');
    assert.equal(challenge.challenge,'challenge-'+i);
  }
  checks+=18;
  // Concurrent profile creation respects the cap without losing winners.
  const overflow=await Promise.all(Array.from({length:64},(_,i)=>call('saveProfile',{id:'cap-'+i,name:'Cap '+i,rules:fixtureRules})));
  assert.equal(overflow.filter(x=>x.ok).length,3);
  const capped=await ok('dashboard');
  assert.equal(capped.profiles.length,20);assert.equal(capped.version,raced.version+3);checks+=3;
  const pairing=await ok('newPairing');
  const claims=await Promise.all(Array.from({length:64},(_,i)=>call('pair',{code:pairing.code,name:'Claim '+i,platform:largePolicy?'macos':'android'})));
  assert.equal(claims.filter(x=>x.ok).length,1);checks++;
  const device=claims.find(x=>x.ok).value;
  await ok('acknowledge',device.deviceId,{version:(await ok('dashboard')).version,policyVersion:3});
  const now=Date.now(),start=new Date(now+DAY).toISOString();
  const request={profileId:'race-0',startsAt:start,endsAt:new Date(now+DAY+60_000).toISOString(),timeZone:'UTC',deviceIds:[device.deviceId],idempotencyKey:'retry'};
  const beforeRetry=await ok('dashboard');
  const retries=await Promise.all(Array.from({length:64},()=>ok('createSession',request)));
  assert.equal(new Set(retries.map(x=>x.session.id)).size,1);
  assert.equal((await ok('dashboard')).version,beforeRetry.version+1);checks+=2;
  const conflict=await call('createSession',{...request,endsAt:new Date(now+DAY+120_000).toISOString()});
  assert.equal(conflict.ok,false);assert.match(conflict.error,/different session/);checks++;
  // Fill the advertised 1,000-interval sanity bound using atomic batches.
  for(let offset=1;offset<1000;offset+=50) {
    const count=Math.min(50,1000-offset);
    await ok('createBlocks',{idempotencyKey:'capacity-'+offset,timeZone:'UTC',blocks:Array.from({length:count},()=>({profile:'race-0',start,minutes:1,devices:[device.deviceId]}))},'assistant');
  }
  const full=await ok('dashboard');
  assert.equal(full.sessions.length,1000);assert.equal(new Set(full.sessions.map(x=>x.id)).size,1000);checks+=2;
  const rejected=await call('createBlocks',{idempotencyKey:'capacity-overflow',blocks:[{profile:'race-0',start,minutes:1,devices:[device.deviceId]}]},'assistant');
  assert.equal(rejected.ok,false);
  const unchanged=await ok('dashboard');assert.equal(unchanged.version,full.version);assert.deepEqual(unchanged.sessions,full.sessions);checks+=3;
  const snapshots=await Promise.all(Array.from({length:largePolicy?8:32},()=>ok('deviceState',device.deviceId)));
  for(const snapshot of snapshots) {
    assert.equal(snapshot.sessions.length,1000);
    assert.equal(snapshot.version,full.version);
    assert.equal(activeRules(snapshot.sessions,device.deviceId,now+DAY+30_000).length,fixtureRules.length,'Overlapping intervals collapse to their effective targets');
    assert.equal(activeRules(snapshot.sessions,device.deviceId,now+DAY+60_000).length,0,'All cached deadlines expire exactly');
  }
  checks+=snapshots.length*4;
  const durations=samples.toSorted((a,b)=>a-b),percentile=p=>Math.round(durations[Math.floor((durations.length-1)*p)]);
  const snapshotBytes=Buffer.byteLength(JSON.stringify(snapshots[0]));
  console.log(JSON.stringify({checks,requests:samples.length,intervals:full.sessions.length,rulesPerInterval:fixtureRules.length,snapshotBytes,nativeFrameFits:snapshotBytes<=1048576,localLatencyMs:{p50:percentile(.5),p95:percentile(.95),max:Math.round(durations.at(-1))},scope:'isolated local single-owner correctness; not production throughput or device enforcement'},null,2));
} finally {await instance.dispose();}
