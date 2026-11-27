let dashboard:string|undefined;
async function render(){const {status,state,server}=await chrome.storage.local.get(['status','state','server']) as {status?:string;state?:{version:number};server?:string};document.querySelector('#status')!.textContent=typeof status==='string'?status:'Connect the Bud Mac helper to get started.';document.querySelector('#revision')!.textContent=state?'Cached schedule version '+state.version:'';
  dashboard=undefined;try{const url=new URL(server||'');if(url.protocol==='https:'&&!url.username&&!url.password)dashboard=url.origin;}catch{/* Pair the Mac first. */}
  (document.querySelector('#dashboard') as HTMLButtonElement).disabled=!dashboard;
}
document.querySelector('#sync')!.addEventListener('click',()=>{void chrome.runtime.sendMessage({type:'refresh'}).then(render);});
document.querySelector('#dashboard')!.addEventListener('click',()=>{if(dashboard)void chrome.tabs.create({url:dashboard});});
void render();
