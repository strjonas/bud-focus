// LOCAL TEST HARNESS ONLY. Not a deployment entry point. Never expose publicly.
import {UserState} from '../apps/server/user-state.ts';
import {Directory} from '../apps/server/directory.ts';
import realWorker,{defaultHandler} from '../apps/server/index.ts';
import {userState,type Env} from '../apps/server/types.ts';
import {RELEASE_FILES} from '../packages/core/version.ts';
export {UserState,Directory};
export default {
  async fetch(request:Request,env:Env,ctx:ExecutionContext){
    if(request.method==='GET' && new URL(request.url).pathname==='/events') {
      return defaultHandler.fetch(new Request(env.PUBLIC_ORIGIN+'/device/events',request),env,ctx);
    }
    const {method,args=[]}=await request.json() as {method:string;args:unknown[]};
    if(method==='http'||method==='oauth') {
      const [path,init]=args as [string,RequestInit];
      const testEnv={...env,ASSETS:{fetch:async (request:Request) => {
        const asset=new URL(request.url).pathname;
        if(asset==='/')return new Response('<div id="root"></div>',{headers:{'Content-Type':'text/html'}});
        if(asset==='/_downloads/'+RELEASE_FILES.android.file)return new Response('test-package',{headers:{'Content-Type':'application/octet-stream'}});
        return new Response('Missing test asset',{status:404});
      }}} as Env;
      const response=await (method==='oauth'?realWorker:defaultHandler).fetch(new Request(env.PUBLIC_ORIGIN+path,init),testEnv,ctx);
      const text=await response.text();let body:unknown=text;
      if(response.headers.get('Content-Type')?.includes('application/json'))body=JSON.parse(text);
      return Response.json({ok:true,value:{status:response.status,body,headers:Object.fromEntries(response.headers)}});
    }
    const allowed=['dashboard','saveProfile','deleteProfile','createSession','createSchedule','changeSession','createBlocks','changeSeries','uploadCatalog','saveDeviceProfile','deleteDeviceProfile','createDeviceSession','receipt','newPairing','pair','authenticateDevice','deviceState','acknowledge','revokeDevice','beginLogin','finishLogin','newLogin','login','logout','beginWebauthn','takeWebauthn'];
    if(!allowed.includes(method))return new Response('Test method not allowed',{status:400});
    const stub=userState(env) as unknown as Record<string,(...args:unknown[])=>Promise<unknown>>;
    try{return Response.json({ok:true,value:await stub[method](...args)});}catch(e){return Response.json({ok:false,error:e instanceof Error?e.message:'Error'});}
  },
};
