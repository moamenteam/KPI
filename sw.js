/* First Brand — shows task notifications even when the site is closed */
self.addEventListener("install",()=>self.skipWaiting());
self.addEventListener("activate",e=>e.waitUntil(self.clients.claim()));
self.addEventListener("push",e=>{
  let d={}; try{ d=e.data.json(); }catch(_){}
  e.waitUntil(self.registration.showNotification(d.title||"First Brand",{body:d.body||"",tag:d.id||"fb",renotify:true,icon:"./app-icon.png",badge:"./app-icon.png",dir:"auto",data:{id:d.id||""}}));
});
self.addEventListener("notificationclick",e=>{
  e.notification.close();
  const url=new URL("tasks.html#"+e.notification.data.id,self.registration.scope).href;
  e.waitUntil((async()=>{
    const open=(await self.clients.matchAll({type:"window",includeUncontrolled:true})).find(c=>c.url.includes("/tasks.html"));
    if(open){ await open.focus(); try{ await open.navigate(url); return; }catch(_){} }
    return self.clients.openWindow(url);
  })());
});
