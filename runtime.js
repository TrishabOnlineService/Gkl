// The web client must be able to read its own assets. This stops loose-file
// hosting and detects corrupt packs. It is not DRM or an access boundary.
const BUILD = '6ad8a46821d723caedac7b5f';
const PREFIX = self.registration.scope;
const ROOT = new URL('play/',PREFIX).href;
const CACHE = 'gkl-v1-' + PREFIX + '-' + BUILD;
const from64 = v => Uint8Array.from(atob(v), x => x.charCodeAt(0));
const key = crypto.subtle.importKey('raw', from64('FdOqeaMCZ1M3pEIvml1XaVn/n8OC17Gx7fD323xT9uc='), 'AES-GCM', false, ['decrypt']);
const active = new Map(), recent = new Map();
let indexPromise;
const authenticated = name => new TextEncoder().encode('GKL1/' + BUILD + '/' + name);
async function block(name) {
  if (recent.has(name)) return recent.get(name);
  if (active.has(name)) return active.get(name);
  const op = (async () => {
    const url = new URL('data/' + BUILD + '-' + name + '.pak', PREFIX);
    let cache;
    try { cache = await caches.open(CACHE); } catch { /* storage disabled */ }
    for(let attempt = 0; attempt < 2; attempt++) {
      const cached = !attempt && await cache?.match(url).catch(() => null);
      const response = cached || await fetch(url,{cache:attempt?'reload':'default'});
      if (!response.ok) throw Error('Missing game block');
      const bytes = new Uint8Array(await response.arrayBuffer());
      let data;
      try {
        data = await crypto.subtle.decrypt({name:'AES-GCM', iv:bytes.subarray(0,12),
          additionalData:authenticated(name)}, await key, bytes.subarray(12));
      } catch(e) {
        await cache?.delete(url).catch(()=>{});
        if(attempt) throw e;
        continue;
      }
      if (!cached && cache) await cache.put(url,new Response(bytes)).catch(()=>{});
      // Bound both the number and size of decoded blocks held in memory.
      if (data.byteLength <= 3000000) {
        recent.set(name,data);
        if (recent.size > 5) recent.delete(recent.keys().next().value);
      }
      return data;
    }
  })();
  active.set(name,op);
  try { return await op; } finally { active.delete(name); }
}
function index() {
  return indexPromise ||= block('index').then(data=>JSON.parse(new TextDecoder().decode(data)))
    .catch(e=>{ indexPromise=null;throw e; });
}
self.addEventListener('install',e=>e.waitUntil(index().then(()=>self.skipWaiting())));
self.addEventListener('activate',e=>e.waitUntil((async()=>{
  await self.clients.claim();
  const names = await caches.keys().catch(()=>[]);
  await Promise.all(names.filter(n=>n.startsWith('gkl-v1-'+PREFIX+'-') && n!==CACHE).map(n=>caches.delete(n)));
})()));
async function file(request, path) {
  const html = path==='index.html'||path==='privacy.html';
  const missing = () => new Response('Not found',{status:404});
  if (request.mode==='navigate' && !html) return missing();
  const table = await index();
  if(!Object.hasOwn(table,path)) return missing();
  const [name,start,size,mime] = table[path];
  const headers = new Headers({'Content-Type':mime, 'X-Content-Type-Options':'nosniff',
    'Cache-Control':'no-store','Accept-Ranges':'bytes','Cross-Origin-Resource-Policy':'same-origin'});
  let first=0, last=size-1;
  const range=request.headers.get('Range');
  if (range) {
    const m=/^bytes=(\d*)-(\d*)$/.exec(range);
    if (m) {
      first=m[1]? Number(m[1]):Math.max(0,size-Number(m[2]));
      if (m[1] && m[2]) last=Math.min(last,Number(m[2]));
    }
    if (!m || first>last || !size) return new Response(null,{status:416,headers:{'Content-Range':'bytes */'+size}});
    headers.set('Content-Range','bytes '+first+'-'+last+'/'+size);
  }
  headers.set('Content-Length',String(last-first+1));
  const content = request.method==='HEAD'?null:new Uint8Array(await block(name),start+first,last-first+1);
  return new Response(content,{status:range?206:200,headers});
}
self.addEventListener('fetch',event=>{
  const req=event.request;
  if(!['GET','HEAD'].includes(req.method)||!req.url.startsWith(ROOT)) return;
  const path=decodeURIComponent(req.url.slice(ROOT.length).split('?')[0]) || 'index.html';
  event.respondWith(file(req,path).catch(()=>req.mode==='navigate' ? Response.redirect(PREFIX+'?reload=1') :
    new Response('Game data unavailable. Reload from the website home page.',{status:503})));
});
