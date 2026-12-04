import {call,friendly,micros,decimal,money,scaledProduct,ApiError} from './api.js';
import {icon,doodle} from './icons.js';

const app=document.querySelector('#app');
const el=(id)=>document.getElementById(id);
const esc=(v='')=>String(v??'').replace(/[&<>"']/g,x=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[x]));
const uid=()=>crypto.randomUUID?.()??Array.from(crypto.getRandomValues(new Uint8Array(16)),(x)=>x.toString(16).padStart(2,'0')).join('');
const read=(key)=>{try{return JSON.parse(sessionStorage.getItem('supson:'+key))}catch{return null}};
const write=(key,obj)=>{try{if(obj===null)sessionStorage.removeItem('supson:'+key);else sessionStorage.setItem('supson:'+key,JSON.stringify(obj));}catch{}};
const blankData=()=>({orgs:[],locations:[],tickets:[],catalog:[],categories:[],stations:[],jobs:[],kItems:[],kNext:null,detail:null});
const state={
 ...blankData(), user:null,demo:false,first:true,org:null,location:null,tab:'tickets',cat:'',search:'',stationFilter:'',
 cart:new Map(), edit:null,err:'',notice:'',busy:false,pageErr:'',kPerm:true,receipt:null,network:navigator.onLine,
 capabilities:null, ticketRun:null,checkoutRun:null,navEpoch:0
};
let demo=null;
let cartObserver;
const can=(...keys)=>state.demo||state.org?.isOwner||keys.some(k=>state.capabilities?.includes(k));
const orgQuery=(path,options={})=>call(path,{...options,org:state.org.id});
const setContext=(org,location)=>{state.org=org;state.location=location;write('venue',org&&location?{org:org.id,location:location.id}:null);};
const stateSimple=(obj)=>{Object.assign(state,obj);};
const opKey=(kind)=>[kind,state.user?.id,state.org?.id,state.location?.id].join(':');
const storeTicket=(x)=>{state.ticketRun=x;if(!state.demo)write(opKey('order'),x);};
const storeCheckout=(x)=>{state.checkoutRun=x;if(!state.demo)write(opKey('checkout'),x);};
const setReceipt=(x)=>{state.receipt=x;if(!state.demo)write(opKey('receipt'),x);};
const currency=()=>state.org?.baseCurrency||'LAK';
const name=(t)=>t?.label||t?.number||'Ticket';
const stages={QUEUED:'ລໍຖ້າ',PREPARING:'ກຳລັງເຮັດ',READY:'ພ້ອມເສີບ',SERVED:'ເສີບແລ້ວ',CANCELLED:'ຍົກເລີກ'};
const navDefs=[['tickets','ບິນຄ້າງ','tickets'],['menu','ເມນູ','menu'],['kitchen','ຈໍຄົວ','kitchen'],['cashier','ຄິດເງິນ','pay']];
const headings={tickets:['OPEN TICKETS','ບິນຄ້າງ','ຄົ້ນຫາຊື່ Ticket ຫຼືເລີ່ມຮັບອໍເດີໃໝ່.'],menu:['ORDER MENU','ເລືອກເມນູ','ກົດໃສ່ເມນູເພື່ອເພີ່ມລາຍການ.'],kitchen:['KITCHEN DISPLAY','ຈໍຄົວ','ຈັດການທີລະລາຍການ ແລະ ສະຖານີ.'],cashier:['CHECKOUT','ຄິດເງິນ','ກວດຍອດກ່ອນຢືນຢັນເງິນສົດ.']};
const button=(text,action,kind='',glyph='',attrs='')=>`<button type="button" class="btn ${kind}" data-action="${action}" ${attrs}>${glyph?icon(glyph):''}${esc(text)}</button>`;
const err=(s,id='')=>s?`<div class="banner error" role="alert" ${id?'id="'+id+'"':''}>${esc(s)}</div>`:'';
const note=(s)=>s?`<div class="banner success" role="status">${esc(s)}</div>`:'';
const warn=(s)=>`<div class="banner">${esc(s)}</div>`;
const empty=(title,desc,action='')=>`<section class="blank">${doodle(1)}<h3>${esc(title)}</h3><p>${esc(desc)}</p>${action}</section>`;
const brand=()=>`<div class="brand"><img src="./icon.svg" alt=""><span>Supson POS</span></div>`;
const choose=(label,elementId,options,selected='')=>`<label>${label}<select id="${elementId}">${options.map(x=>`<option value="${esc(x.id)}" ${x.id===selected?'selected':''}>${esc(x.name)}</option>`).join('')}</select></label>`;
const currentPage=()=>document.querySelector('dialog[open]');
function announce(s){el('announcement').textContent=s;}
function describe(e){return friendly(e)+(e.requestId?' · ID: '+e.requestId:'');}
function showDialog(title,content){
 let dlg=el('dialog'); if(dlg.open)dlg.close();
 dlg.innerHTML=`<div class="inline"><h2 id="dialog-title">${esc(title)}</h2><button type="button" class="icon-btn" data-action="dialog-close" aria-label="ປິດ">${icon('close')}</button></div>${content}`;
 dlg.showModal();
}
function formError(f,e){const box=f.querySelector('[data-form-error]');if(box){box.textContent=describe(e);box.hidden=false;}announce(describe(e));}
function describeMoney(x){try{return money(x,currency());}catch{return '—';}}
function permittedTab(id){
 if(id==='tickets')return can('tickets.view');
 if(id==='menu')return can('tickets.create','tickets.update');
 if(id==='kitchen')return can('kitchen.view','kitchen.update','kitchen.serve');
 return can('payments.create','tickets.close');
}
function brandHeader(){return `<header class="top">${brand()}<div class="top-actions">${state.demo?'<span class="tag warn">DEMO</span>':''}${state.user?`<span class="who">${esc(state.user.name||state.user.email)}</span><button class="icon-btn" data-action="settings" aria-label="ຕັ້ງຄ່າ">${icon('wifi')}</button>`:''}</div></header>`;}
function authPage(){
 return `<div class="shell">${brandHeader()}<main id="content" class="login-grid">
  <section class="card login-art"><img src="./icon.svg" alt=""><span class="eyebrow">KANGHAN VALLEY</span><h1>ຮ້ານຍິ້ມໄດ້</h1><p>ຮັບອໍເດີ, ຈັດຄົວ, ຄິດເງິນໃນບ່ອນດຽວ</p></section>
  <form class="card login-form" data-form="login"><span class="eyebrow">STAFF SIGN IN</span><h2>ເຂົ້າລະບົບ</h2>
  ${err(state.err)}<div class="banner error" data-form-error role="alert" hidden></div>
  <label>ອີເມວ<input name="email" type="email" autocomplete="username" required placeholder="name@example.com"></label>
  <label>ລະຫັດຜ່ານ<input name="password" type="password" autocomplete="current-password" minlength="8" required></label>
  <button class="btn primary" type="submit">ເຂົ້າໃຊ້ Supson</button>
  ${button('ລອງແບບສາທິດ · Demo','demo','ghost')}<small>Demo ບໍ່ສົ່ງອໍເດີ ຫຼືບັນທຶກການເງິນຈິງ.</small></form>
 </main><dialog id="dialog" aria-labelledby="dialog-title"></dialog></div>`;
}
function venuePage(){
 return `<div class="shell">${brandHeader()}<main id="content" class="login-grid"><section class="card login-art"><img src="./icon.svg" alt=""><h1>Supson POS</h1><p>ກຽມຮ້ານກ່ອນເລີ່ມງານ</p></section>
 <section class="card login-form"><span class="eyebrow">WORKSPACE</span><h2>ເລືອກຮ້ານແລະສາຂາ</h2>${err(state.err)}
 ${state.orgs.length?choose('ຮ້ານ','venue-org',[{id:'',name:'ເລືອກຮ້ານ'},...state.orgs],state.org?.id):warn('ບໍ່ພົບຮ້ານທີ່ບັນຊີນີ້ເຂົ້າໄດ້. ໃຫ້ຜູ້ຈັດການກວດສິດ.')}
 ${state.org?(state.locations.length?choose('ສາຂາ','venue-location',[{id:'',name:'ເລືອກສາຂາ'},...state.locations]):warn('ບໍ່ພົບສາຂາທີ່ໃຊ້ງານໄດ້.')):''}
 ${button('ໂຫຼດລາຍການຮ້ານໃໝ່','venue-reload','ghost','refresh')}</section></main><dialog id="dialog" aria-labelledby="dialog-title"></dialog></div>`;
}
function hero(){const h=headings[state.tab];return `<section class="hero"><div><span class="eyebrow">${h[0]}</span><h1>${h[1]}</h1><p>${h[2]}</p></div>${doodle(state.tab==='menu'?1:state.tab==='kitchen'?2:0)}</section>`;}
function showTickets(){
 const rows=state.tickets.filter(t=>[t.label,t.number].some(x=>String(x??'').toLowerCase().includes(state.search.trim().toLowerCase())));
 return `<div class="toolbar"><div class="search">${icon('search')}<input id="query" type="search" aria-label="ຄົ້ນຫາບິນ" placeholder="ຄົ້ນຫາຊື່ Ticket" value="${esc(state.search)}"></div>
 ${state.tab==='tickets'&&permittedTab('menu')?button('Ticket ໃໝ່','new','primary','plus'):''}
 <button type="button" class="icon-btn" data-action="reload" aria-label="ໂຫຼດໃໝ່">${icon('refresh')}</button></div>
 <div id="ticket-results">${ticketRows(rows)}</div>`;
}
function ticketRows(rows=state.tickets.filter(t=>[t.label,t.number].some(x=>String(x??'').toLowerCase().includes(state.search.trim().toLowerCase())))){
 return rows.length?`<div class="stack ticket-list">${rows.map(t=>`<button class="ticket" data-action="open" data-id="${esc(t.id)}"><span class="ticket-bubble">${icon('tickets')}</span><span><strong>${esc(name(t))}</strong><small>${esc(t.number)} · OPEN</small></span>${icon('arrow')}</button>`).join('')}</div>`:empty(state.search?'ບໍ່ພົບບິນຕາມການຄົ້ນຫາ':'ຍັງບໍ່ມີບິນຄ້າງ',state.search?'ລອງຄົ້ນຫາຊື່ອື່ນ.':'ບິນຈະປາກົດຢູ່ນີ້ເມື່ອບັນທຶກອໍເດີ.');
}
function orderItemRow(item){
 const fmt=[item.productNameSnapshot,item.variantNameSnapshot].filter(Boolean);const label=new Set(fmt);
 return `<div class="line"><div class="line-details"><strong>${esc([...label].join(' · '))}</strong><br><small>${esc(decimal(micros(item.quantity)))} × ${esc(describeMoney(item.unitPrice))}</small></div></div>`;
}
function activeLines(){return state.detail?.items?.filter(x=>x.active!==false)??[];}
function showDetail(){
 const d=state.detail;if(!d)return '';
 const isCash=state.tab==='cashier';
 const pending=state.checkoutRun?.id===d.ticket.id?state.checkoutRun:null;
 const receipt=state.receipt?.id===d.ticket.id?state.receipt:null;
 const blockers=d.bills?.some(b=>b.status!=='VOIDED')&&!pending&&!receipt;
 return `<section class="card stack">
 <div class="inline">${button('ກັບຄືນ','detail-back','ghost','arrow')}<span class="tag ${d.ticket.status==='CLOSED'?'good':''}">${esc(d.ticket.status)}</span></div>
 <div><h2>${esc(name(d.ticket))}</h2><small>${esc(d.ticket.number)}</small></div>
 <div>${activeLines().map(orderItemRow).join('')||'<small>ຍັງບໍ່ມີລາຍການ</small>'}</div>
 ${!isCash&&d.ticket.status==='OPEN'?`<div class="wrap">${can('tickets.update')?button('ເພີ່ມອາຫານ','edit-menu','primary','plus')+button('ປ່ຽນຊື່','rename','ghost','edit'):''}${can('kitchen.dispatch')?button('ສົ່ງຄົວ','dispatch','accent','kitchen'):''}</div>`:''}
 ${isCash&&can('payments.create')&&d.ticket.status==='OPEN'&&!receipt&&!blockers&&activeLines().length?`<div class="wrap">${button(pending?'ສືບຕໍ່ຄິດເງິນ':'ກວດຍອດບິນ','prepare-pay','primary','pay')}</div>`:''}
 ${blockers&&isCash?warn('ມີໃບແຈ້ງໜີ້ເກົ່າຈາກອີກເຄື່ອງ. ກວດກັບຜູ້ຈັດການກ່ອນຮັບເງິນ. ບໍ່ສ້າງບິນຊ້ຳ.'):''}
 ${receipt&&isCash?`<div class="wrap">${button('ເບິ່ງໃບບິນ','receipt','accent','print')}${d.ticket.status==='OPEN'&&can('tickets.close')?button('ປິດ Ticket','close-paid','ghost','check'):''}</div>`:''}
 </section>`;
}
function categoryBar(){return `<div class="chips" aria-label="ໝວດເມນູ">${[{id:'',name:'ທັງໝົດ'},...state.categories].map(c=>`<button class="chip" type="button" data-action="category" data-id="${esc(c.id)}" aria-pressed="${c.id===state.cat}">${esc(c.name)}</button>`).join('')}</div>`;}
function showMenu(){
 const rows=state.catalog.filter(x=>!state.cat||x.categoryId===state.cat);
 const cart=[...state.cart.values()];
 const total=cart.reduce((sum,r)=>sum+scaledProduct(r.price,String(r.qty)),0n);
 return `<div class="order-layout"><section>${state.edit?`<div class="toolbar">${button('ກັບບິນ','menu-back','ghost','arrow')}<span class="tag">${esc(name(state.edit.ticket))}</span></div>`:''}
 ${categoryBar()}<div class="product-grid">${rows.map((p,i)=>`<button class="product" data-action="add" data-id="${esc(p.id)}" ${state.ticketRun?'disabled':''}><figure>${doodle(i)}</figure><span class="product-text"><strong>${esc(p.name)}</strong><small>${esc(describeMoney(p.price))}</small></span></button>`).join('')}</div>
 ${rows.length?'':empty('ຍັງບໍ່ມີເມນູ','ໃຫ້ຜູ້ຈັດການກວດເມນູ, variant ແລະລາຄາ.')}
 ${cart.length?`<button type="button" id="mini-cart" class="btn primary mini-cart" data-action="view-cart" aria-label="ເບິ່ງອໍເດີ ທັງໝົດ ${cart.reduce((a,b)=>a+b.qty,0)} ລາຍການ">${icon('cart')}<span>ອໍເດີ · ${cart.reduce((a,b)=>a+b.qty,0)}</span><strong>${esc(describeMoney(decimal(total)))}</strong></button>`:''}
 </section><aside class="cart card" id="cart-summary" tabindex="-1" aria-label="ສະຫຼຸບອໍເດີ"><div class="inline section-title"><h2>ອໍເດີ</h2><span class="tag">${cart.reduce((a,b)=>a+b.qty,0)}</span></div>
 ${cart.length?cart.map(x=>`<div class="line"><div class="line-details"><strong>${esc(x.name)}</strong><br><small>${esc(describeMoney(x.price))}</small></div><div class="counter"><button class="icon-btn" data-action="remove" data-id="${esc(x.id)}" aria-label="ຫຼຸດ ${esc(x.name)}" ${state.ticketRun?'disabled':''}>${icon('minus')}</button><b>${x.qty}</b><button class="icon-btn" data-action="add" data-id="${esc(x.id)}" aria-label="ເພີ່ມ ${esc(x.name)}" ${state.ticketRun?'disabled':''}>${icon('plus')}</button></div></div>`).join(''):'<small>ຍັງບໍ່ມີຂອງໃນກະຕ່າ</small>'}
 ${cart.length?`<div class="line"><span>ຍອດປະມານກ່ອນພາສີ</span><strong>${esc(describeMoney(decimal(total)))}</strong></div>`:''}
 ${state.ticketRun?warn('ມີອໍເດີລໍຖ້າການຢືນຢັນ. ສືບຕໍ່ລາຍການເດີມກ່ອນເລີ່ມໃໝ່.'):''}
 <div class="footer-action">${button(state.ticketRun?'ສືບຕໍ່ບັນທຶກ':state.edit?'ບັນທຶກລາຍການເພີ່ມ':'ບັນທຶກ Ticket','save-order','primary wide','check',cart.length||state.ticketRun?'':'disabled')}</div>
 </aside></div>`;
}
function elapsed(when){const ms=Date.now()-new Date(when).valueOf();return Number.isFinite(ms)?Math.max(0,Math.floor(ms/60000))+' ນາທີ':'';}
function kitchenRows(){
 const jobs=state.jobs.filter(j=>!state.stationFilter||j.stationId===state.stationFilter);
 return jobs.length?`<div class="kitchen-grid">${jobs.map(job=>{
   const items=state.kItems.filter(i=>i.kitchenJobId===job.id&&!['SERVED','CANCELLED'].includes(i.status));
   return `<article class="card kjob"><header><div><h3>${esc(job.ticketLabel||job.ticketNumber||'Ticket')}</h3><small>${esc(job.stationName||'ຄົວ')} · #${esc(job.dispatchNumber??'')}</small></div><small>${esc(elapsed(job.createdAt))}</small></header>
   ${items.map(i=>{const n=i.status==='QUEUED'?'PREPARING':i.status==='PREPARING'?'READY':'SERVED';const more=micros(i.quantity)>1000000n;
   const title=[...new Set([i.productName,i.name].filter(Boolean))].join(' · ')||'ລາຍການອາຫານ';
   const action=n==='SERVED'?'ເສີບແລ້ວ':n==='READY'?'ພ້ອມເສີບ':'ເລີ່ມເຮັດ';
   return `<div class="line"><div class="line-details"><strong>${esc(decimal(micros(i.quantity)))}× ${esc(title)}</strong><br><small class="tag ${i.status==='READY'?'good':i.status==='PREPARING'?'work':'warn'}">${esc(stages[i.status]||i.status)}</small></div>${(n==='SERVED'?can('kitchen.serve','kitchen.update'):can('kitchen.update'))?`<div class="stack">${button(action,'transition',i.status==='READY'?'accent':'ghost','',`data-id="${esc(i.id)}" data-next="${n}"`)}
    ${more?button(action+' 1','transition','ghost','',`data-id="${esc(i.id)}" data-next="${n}" data-qty="1"`):''}</div>`:''}</div>`;}).join('')}</article>`;
 }).join('')}</div>`:empty('ຄົວວ່າງແລ້ວ','ອໍເດີໃໝ່ຈະຂຶ້ນຢູ່ນີ້ເມື່ອກົດສົ່ງຄົວ.');
}
function showKitchen(){
 const options=[...new Map([...state.stations,...state.jobs.map(j=>({id:j.stationId,name:j.stationName}))].filter(x=>x.id&&x.name).map(x=>[x.id,x])).values()];
 return `<div class="toolbar">${choose('ສະຖານີ','station-filter',[{id:'',name:'ທຸກສະຖານີ'},...options],state.stationFilter)}${button('ໂຫຼດຄິວ','reload','ghost','refresh')}</div><div id="kitchen-results">${kitchenRows()}</div>${state.kNext?button('ໂຫຼດຄິວຕໍ່','k-more','ghost'):''}`;
}
function statusLines(){
 return `${state.network?'':warn('ອອບລາຍ. ຍັງບໍ່ຢືນຢັນອໍເດີ ຫຼື ການຈ່າຍເງິນຈົນກວ່າຈະເຊື່ອມຄືນ.')}${state.demo?warn('ໂໝດສາທິດ: ທຸກອໍເດີ ແລະຍອດເງິນເປັນຂໍ້ມູນຈຳລອງ.') :''}${err(state.pageErr)}${note(state.notice)}`;
}
function render(){
 cartObserver?.disconnect();
 if(state.first){app.innerHTML='<main class="loading">Supson POS · ກຳລັງໂຫຼດ…</main>';return;}
 if(!state.user){app.innerHTML=authPage();return;}
 if(!state.location){app.innerHTML=venuePage();return;}
 const n=navDefs.filter(x=>permittedTab(x[0])); const content=!n.length?empty('ບໍ່ມີສິດ POS','ກະລຸນາກວດສິດກັບຜູ້ຈັດການ.'):state.tab==='menu'?showMenu():state.tab==='kitchen'?showKitchen():state.detail?showDetail():showTickets();
 app.innerHTML=`<div class="shell">${brandHeader()}<nav class="nav" aria-label="Supson POS">${n.map(([id,label,i])=>`<button data-action="nav" data-id="${id}" ${state.tab===id?'aria-current="page"':''}>${icon(i)}${label}</button>`).join('')}</nav><main class="main" id="content">${hero()}${statusLines()}${content}</main><dialog id="dialog" aria-labelledby="dialog-title"></dialog></div>`;
 const mini=el('mini-cart'),cart=el('cart-summary');
 if(mini&&cart&&'IntersectionObserver' in window){
  cartObserver=new IntersectionObserver(([entry])=>{mini.hidden=entry.isIntersecting;},{rootMargin:'0px 0px -110px 0px'});cartObserver.observe(cart);
 }

}

async function tickets(){state.tickets=(state.demo?demo.tickets:await orgQuery('/tickets?status=OPEN')).filter(t=>t.locationId===state.location.id&&t.status==='OPEN');}
async function readDetail(id){
 if(state.demo){const row=demo.tickets.find(t=>t.id===id);return {ticket:{...row},order:{id:row.orderId,ticketId:id},items:demo.items.filter(x=>x.orderId===row.orderId),bills:[]};}
 return orgQuery('/tickets/'+encodeURIComponent(id));
}
async function getKitchen(append=false){
 const q=new URLSearchParams({locationId:state.location.id});if(state.stationFilter)q.set('stationId',state.stationFilter);if(append&&state.kNext)q.set('cursor',state.kNext);
 const data=state.demo?{jobs:demo.jobs,items:demo.kItems}:await orgQuery('/kitchen-jobs?'+q);
 const jobs=data.jobs.filter(j=>j.locationId===state.location.id&& (state.demo?data.items.some(i=>i.kitchenJobId===j.id&&!['SERVED','CANCELLED'].includes(i.status)):true));
 state.jobs=append?[...new Map([...state.jobs,...jobs].map(x=>[x.id,x])).values()]:jobs;
 state.kItems=append?[...new Map([...state.kItems,...data.items].map(x=>[x.id,x])).values()]:data.items;
 state.kNext=data.nextCursor||null;
}
async function getMenu(){
 if(state.demo){state.categories=demo.categories;state.catalog=demo.catalog;return;}
 const [cats,products,variants,lists]=await Promise.all(['categories','products','variants','price-lists'].map(x=>orgQuery('/catalog/'+x)));
 const list=lists.find(x=>x.default&&x.active&&x.currency===currency());if(!list){state.categories=cats;state.catalog=[];return;}
 const prices=await orgQuery('/catalog/price-list-items?priceListId='+encodeURIComponent(list.id));
 const byProduct=new Map(products.filter(x=>x.active).map(x=>[x.id,x]));
 const byPrice=new Map(prices.filter(x=>x.active).map(x=>[x.variantId,x.price]));
 state.categories=cats.filter(x=>x.active);
 state.catalog=variants.filter(x=>x.active&&byProduct.has(x.productId)&&byPrice.has(x.id)).map(x=>{
  const p=byProduct.get(x.productId); return {id:x.id,name:p.name===x.name?p.name:p.name+' · '+x.name,categoryId:p.categoryId,price:byPrice.get(x.id)};
 });
}
async function getStations(){state.stations=(state.demo?demo.stations:await orgQuery('/kitchen-stations')).filter(x=>x.active!==false&&x.locationId===state.location.id);}
async function loadVenue(){
 if(!state.demo){
  try {const pos=await orgQuery('/organization');state.capabilities=Array.isArray(pos?.permissions)?pos.permissions:null;}catch(e){if(!state.org?.isOwner)throw e;state.capabilities=null;}
  try{await getStations();}catch(e){if(e.status!==403)throw e;}
  state.ticketRun=read(opKey('order'));state.checkoutRun=read(opKey('checkout'));state.receipt=read(opKey('receipt'));
 }
 state.cart=new Map((state.ticketRun?.lines||[]).map(x=>[x.id,x]));
 await openTab(permittedTab('tickets')?'tickets':permittedTab('kitchen')?'kitchen':'menu');
}
async function openTab(tab,keepDetail=false){
 if(!permittedTab(tab))return;
 state.navEpoch++;state.tab=tab;state.pageErr='';state.notice='';
 if(!keepDetail){state.detail=null;state.search='';}
 try{if(tab==='menu')await getMenu();else if(tab==='kitchen')await getKitchen();else if(!state.detail)await tickets();}catch(e){state.pageErr=describe(e);}
 render();
}
async function chooseOrg(id,locationId){
 state.err='';state.org=state.orgs.find(o=>o.id===id)??null;
 stateSimple({location:null,locations:[],stations:[],stationFilter:'',capabilities:null,cart:new Map(),detail:null,edit:null,search:''});
 if(!state.org){render();return;}
 try{state.locations=(await orgQuery('/locations')).filter(x=>x.active!==false);
 const location=state.locations.find(x=>x.id===locationId)||(state.locations.length===1?state.locations[0]:null);
 if(location){setContext(state.org,location);await loadVenue();return;}
 }catch(e){state.err=describe(e);}
 render();
}
async function loadOrganizations(){
 state.orgs=(await call('/organizations')).filter(x=>!x.membershipStatus||x.membershipStatus==='ACTIVE');
 const saved=read('venue');const intended=state.orgs.find(x=>x.id===saved?.org)||(state.orgs.length===1?state.orgs[0]:null);
 if(intended)await chooseOrg(intended.id,saved?.location);else render();
}
function demoSetup(){
 const cid=['meals','snacks','drinks'];const location={id:'demo-venue',name:'Kanghan Valley · Demo'};
 demo={tickets:[],items:[],jobs:[],kItems:[],stations:[{id:'demo-station',name:'ຄົວຫຼັກ',locationId:location.id}],
  categories:[{id:cid[0],name:'ອາຫານ'},{id:cid[1],name:'ຂອງກິນຫຼິ້ນ'},{id:cid[2],name:'ເຄື່ອງດື່ມ'}],
  catalog:[['ເຂົ້າຜັດ','28000',0],['ໄກ່ທອດ','45000',0],['ຊີ້ນດາດ','75000',0],['ມັນຝຣັ່ງທອດ','23000',1],['ລູກຊີ້ນ','18000',1],['ຊາໝາກນາວ','15000',2],['ນ້ຳເຢັນ','6000',2],['ກາເຟເຢັນ','22000',2]].map(([name,price,i],j)=>({id:'demo-'+j,name,price,categoryId:cid[i]}))};
 stateSimple({...blankData(),demo:true,first:false,user:{id:'demo',name:'Demo'},org:{id:'demo',name:'Kanghan Valley',baseCurrency:'LAK',isOwner:true},location,capabilities:null,cart:new Map(),edit:null,ticketRun:null,checkoutRun:null,receipt:null,pageErr:'',notice:''});
 state.stations=demo.stations;
 return openTab('tickets');
}
async function refresh(){
 if(state.tab==='kitchen')await getKitchen();
 else if(state.detail)state.detail=await readDetail(state.detail.ticket.id);
 else if(state.tab==='menu')await getMenu();
 else await tickets();
}
function mutationHint(){if(!navigator.onLine&&!state.demo)throw new ApiError('network','Offline',0);}
function validateLabel(value){const label=value.trim();if(!label||label.length>72)throw new Error('ໃສ່ຊື່ Ticket 1–72 ຕົວອັກສອນ');return label;}
function modalOrder(){
 if(state.ticketRun){return saveOrder(state.ticketRun);}
 if(!state.cart.size)return;
 const opts=state.stations.length?choose('ສະຖານີຄົວ','send-station',[{id:'',name:'ບັນທຶກຢ່າງດຽວ'},...state.stations],state.stations.length===1?state.stations[0].id:''):'';
 showDialog('ບັນທຶກອໍເດີ',`<form data-form="save-order">${state.edit?`<p>${esc(name(state.edit.ticket))}</p>`:'<label>ຊື່ Ticket<input name="label" maxlength="72" placeholder="ເຊັ່ນ ໂຕະ 07" required autofocus></label>'}${opts}<div class="banner error" data-form-error role="alert" hidden></div><button type="submit" class="btn primary">ຢືນຢັນບັນທຶກ</button></form>`);
}
async function saveOrder(run){
 mutationHint();storeTicket(run);
 if(state.demo){
  let row=run.id?demo.tickets.find(t=>t.id===run.id):null;
  if(!row){row={id:uid(),locationId:state.location.id,label:run.label,number:'DEMO-'+String(demo.tickets.length+1).padStart(3,'0'),status:'OPEN',version:1,orderId:uid()};demo.tickets.unshift(row);}
  run.id=row.id;run.order=row.orderId;
  for(const line of run.lines){
    const item={id:uid(),orderId:row.orderId,variantId:line.id,quantity:String(line.qty),unitPrice:line.price,productNameSnapshot:line.name,variantNameSnapshot:line.name,active:true,dispatched:'0'};
    demo.items.push(item);line.result=item.id;
  }
 }else{
  if(!run.id){
   const made=await orgQuery('/tickets',{method:'POST',key:run.key,body:{locationId:state.location.id,context:'DINE_IN',paymentTiming:'POSTPAY',label:run.label}});
   run.id=made.ticket.id;run.order=made.order.id;storeTicket(run);
  }
  for(const line of run.lines)if(!line.result){
   const saved=await orgQuery('/orders/'+run.order+'/items',{method:'POST',key:line.key,body:{variantId:line.id,quantity:String(line.qty)}});
   line.result=saved.id;storeTicket(run);
  }
 }
 if(run.station){
  try{await dispatch(run.order,run.station,run.dispatchKey,run.lines.map(l=>({orderItemId:l.result,quantity:String(l.qty)})));}
  catch(e){if(e.code!=='nothing_to_dispatch'&&e.code!=='kitchen_nothing_to_dispatch')throw e;}
 }
 state.cart.clear();state.edit=null;storeTicket(null);
 state.detail=await readDetail(run.id);state.tab='tickets';state.notice=run.station?'ບັນທຶກແລະສົ່ງຄົວແລ້ວ':'ບັນທຶກແລ້ວ';announce(state.notice);render();
}
async function dispatch(order,station,key,items){
 mutationHint();
 if(!state.demo){await orgQuery('/orders/'+order+'/kitchen-dispatches',{method:'POST',key,body:{stationId:station,...(items?{items}:{})}});return;}
 const t=demo.tickets.find(x=>x.orderId===order), candidates=demo.items.filter(x=>x.orderId===order&&(items?items.some(i=>i.orderItemId===x.id):true)&&micros(x.quantity)>micros(x.dispatched));
 if(!candidates.length)throw new Error('ບໍ່ມີອາຫານໃໝ່ໃຫ້ສົ່ງ');
 const job={id:uid(),ticketId:t.id,ticketLabel:name(t),ticketNumber:t.number,stationId:station,stationName:'ຄົວຫຼັກ',locationId:t.locationId,dispatchNumber:demo.jobs.length+1,createdAt:new Date().toISOString()};
 demo.jobs.push(job);
 for(const i of candidates){
  const qty=micros(i.quantity)-micros(i.dispatched);i.dispatched=i.quantity;
  demo.kItems.push({id:uid(),kitchenJobId:job.id,orderItemId:i.id,name:i.variantNameSnapshot,quantity:decimal(qty),status:'QUEUED',version:1});
 }
}
async function updateKitchen(id,status,quantity){
 mutationHint();const item=state.kItems.find(x=>x.id===id);if(!item)throw new Error('ບໍ່ພົບລາຍການ');
 if(state.demo){
  const real=demo.kItems.find(i=>i.id===id);
  if(quantity&&micros(quantity)<micros(real.quantity)){
    const remain=decimal(micros(real.quantity)-micros(quantity));real.quantity=remain;real.version++;
    demo.kItems.push({...real,id:uid(),status,quantity,version:1});
  }else{real.status=status;real.version++;}
 }else{await orgQuery('/kitchen-job-items/'+id+'/transitions',{method:'POST',body:{status,version:item.version,...(quantity?{quantity}:{})}});}
 await getKitchen();render();
}
function receiptBody(item){
 const cart=item.lines.map(x=>x.name+' × '+x.quantity).join('\n');
 return ['SUPSON POS',item.label,item.number||item.id,cart,'ຍອດຮັບເງິນສົດ: '+money(item.total,item.currency)].join('\n');
}
function showReceipt(){
 const r=state.receipt;if(!r)return;
 showDialog('ໃບຮັບເງິນ',`<p class="description">ສົ່ງໃຫ້ Supson Print ທີ່ເຄື່ອງ Android ຂອງແຄຊເຊຍ.</p><pre class="receipt">${esc(receiptBody(r))}</pre><div class="wrap">${!state.demo&&navigator.share?button('ສົ່ງໄປ Supson Print','share','primary','print'):''}${!state.demo?button('ສຳເນົາໃບບິນ','copy','ghost'):''}</div><p id="receipt-status" role="status" class="muted"></p>`);
}
async function continuePayment(){
 mutationHint();
 if(!state.detail||!activeLines().length)return;
 const id=state.detail.ticket.id;
 if(state.checkoutRun&&state.checkoutRun.id!==id)throw new Error('ຍັງມີບິນອື່ນລໍຖ້າກວດສອບຢູ່ໃນເຄື່ອງນີ້.');
 const lines=activeLines().map(x=>({id:x.id,quantity:x.quantity,name:x.productNameSnapshot===x.variantNameSnapshot?x.productNameSnapshot:x.productNameSnapshot+' · '+x.variantNameSnapshot}));
 const run=state.checkoutRun??{id,key:uid(),payKey:uid(),lines,order:state.detail.order.id};
 if(!run.bill&&!state.demo){
  if(state.detail.bills.some(x=>x.status!=='VOIDED')&&!state.checkoutRun)throw new Error('ບິນນີ້ມີລາຍການຄິດເງິນແລ້ວ. ກວດກັບແຄຊເຊຍກ່ອນຮັບຊ້ຳ.');
  storeCheckout(run);
  run.bill=await orgQuery('/orders/'+run.order+'/bills',{method:'POST',key:run.key,body:{items:run.lines.map(x=>({orderItemId:x.id,quantity:x.quantity}))}});
  storeCheckout(run);
 }
 if(state.demo)run.bill={id:uid(),status:'ISSUED',total:decimal(activeLines().reduce((a,x)=>a+scaledProduct(x.unitPrice,x.quantity),0n)),currency:currency(),number:'DEMO RECEIPT'};
 if(run.bill.status==='VOIDED')throw new Error('ບິນນີ້ຖືກຍົກເລີກ. ຕ້ອງກວດກ່ອນຮັບເງິນ.');
 storeCheckout(run);
 showDialog('ຢືນຢັນເງິນສົດ',`<form data-form="pay"><p>${esc(name(state.detail.ticket))} · ${run.lines.length} ລາຍການ</p><p class="total">${esc(money(run.bill.total,run.bill.currency))}</p><p>ກົດຢືນຢັນເມື່ອຮັບເງິນສົດຄົບເທົ່ານັ້ນ.</p><div class="banner error" data-form-error role="alert" hidden></div><button type="submit" class="btn primary">ຢືນຢັນຮັບເງິນສົດ</button></form>`);
}
async function recordPayment(){
 mutationHint();
 const run=state.checkoutRun;if(!run?.bill||state.detail?.ticket.id!==run.id)throw new Error('ບໍ່ພົບບິນທີ່ລໍຖ້າ');
 let bill=run.bill;
 if(!state.demo){
   if(bill.status==='DRAFT'){
    const latest=await readDetail(run.id);const fresh=latest.bills.find(x=>x.id===bill.id);
    if(!fresh||fresh.status==='VOIDED')throw new Error('ບິນບໍ່ພ້ອມຮັບເງິນ.');
    bill=fresh.status==='ISSUED'?fresh:await orgQuery('/bills/'+bill.id+'/issue',{method:'POST'});
    run.bill=bill;storeCheckout(run);
   }
   await orgQuery('/bills/'+bill.id+'/payments',{method:'POST',key:run.payKey,body:{method:'CASH',amount:bill.total}});
 }
 setReceipt({id:run.id,number:bill.number,label:name(state.detail.ticket),total:bill.total,currency:bill.currency,lines:run.lines.map(({name,quantity})=>({name,quantity:decimal(micros(quantity))}))});
 storeCheckout(null);state.notice='ບັນທຶກຮັບເງິນແລ້ວ. ການພິມເປັນຂັ້ນຕອນແຍກ.';announce(state.notice);render();showReceipt();
}
async function closePaid(){
 mutationHint();
 const fresh=await readDetail(state.detail.ticket.id);
 if(state.demo){
   if(demo.jobs.filter(j=>j.ticketId===fresh.ticket.id).some(j=>demo.kItems.some(i=>i.kitchenJobId===j.id&&!['CANCELLED','SERVED'].includes(i.status))))throw new ApiError('ticket_has_active_kitchen_jobs','',409);
   const row=demo.tickets.find(t=>t.id===fresh.ticket.id);row.status='CLOSED';row.version++;
 }else await orgQuery('/tickets/'+fresh.ticket.id+'/close',{method:'POST',body:{version:fresh.ticket.version}});
 state.detail=await readDetail(fresh.ticket.id);state.notice='ປິດ Ticket ແລ້ວ.';render();
}

async function perform(action,node){
 const id=node.dataset.id;
 switch(action){
  case 'demo':await demoSetup();break;
  case 'venue-reload':await loadOrganizations();break;
  case 'settings':showDialog('ການຕັ້ງຄ່າ',`<div class="stack"><p>${esc(state.location?.name||state.user?.email||'Supson')}</p><p>iPhone: Safari → Share → Add to Home Screen.</p>${state.demo?'':button('ປ່ຽນຮ້ານ/ສາຂາ','switch-venue','ghost')}${button('ອອກຈາກລະບົບ','logout','danger')}</div>`);break;
  case 'switch-venue':state.org=null;state.location=null;write('venue',null);render();break;
  case 'logout':
   if(!state.demo)await call('/auth/logout',{method:'POST'});
   write('venue',null);stateSimple({...blankData(),user:null,demo:false,first:false,org:null,location:null,tab:'tickets',cart:new Map(),edit:null,receipt:null,ticketRun:null,checkoutRun:null,err:'',search:'',stationFilter:''});render();break;
  case 'dialog-close':el('dialog').close();break;
  case 'nav':await openTab(id);break;
  case 'new':if(!state.ticketRun){state.cart.clear();state.edit=null;}await openTab('menu');break;
  case 'reload':state.pageErr='';await refresh();render();break;
  case 'open':state.detail=await readDetail(id);render();break;
  case 'detail-back':await openTab(state.tab);break;
  case 'menu-back':state.detail=state.edit;state.edit=null;state.tab='tickets';render();break;
  case 'edit-menu':if(state.ticketRun)throw new Error('ສືບຕໍ່ບັນທຶກອໍເດີເກົ່າກ່ອນ');state.edit=state.detail;state.cart.clear();await openTab('menu',true);break;
  case 'category':state.cat=id;render();break;
  case 'add':case 'remove':{
   if(state.ticketRun)return;
   const old=state.cart.get(id);const p=old||state.catalog.find(x=>x.id===id);if(!p)return;
   const q=(old?.qty||0)+(action==='add'?1:-1);
   if(q>99){announce('ສູງສຸດ 99 ຕໍ່ລາຍການ');return;}
   if(q<=0)state.cart.delete(id);else state.cart.set(id,{...p,qty:q});render();
   const next=[...document.querySelectorAll('[data-action="'+action+'"]')].find(x=>x.dataset.id===id);next?.focus({preventScroll:true});break;
  }
  case 'save-order':await modalOrder();break;
  case 'view-cart':{const c=el('cart-summary');c?.focus({preventScroll:true});c?.scrollIntoView({block:'center',behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth'});break;}
  case 'rename':
   showDialog('ປ່ຽນຊື່ Ticket',`<form data-form="rename"><label>ຊື່ Ticket<input name="label" required maxlength="72" value="${esc(name(state.detail.ticket))}"></label><div class="banner error" data-form-error role="alert" hidden></div><button type="submit" class="btn primary">ບັນທຶກຊື່</button></form>`);break;
  case 'dispatch':
   if(!state.stations.length)await getStations();
   if(!state.stations.length)throw new Error('ຍັງບໍ່ໄດ້ຕັ້ງສະຖານີຄົວ.');
   showDialog('ສົ່ງຄົວ',`<form data-form="dispatch">${choose('ສະຖານີຄົວ','send-station',state.stations)}<div class="banner error" data-form-error role="alert" hidden></div><button type="submit" class="btn primary">ຢືນຢັນສົ່ງຄົວ</button></form>`);break;
  case 'transition':await updateKitchen(id,node.dataset.next,node.dataset.qty);break;
  case 'k-more':await getKitchen(true);render();break;
  case 'prepare-pay':await continuePayment();break;
  case 'receipt':showReceipt();break;
  case 'close-paid':await closePaid();break;
  case 'share':{
   if(state.demo||!navigator.share||!state.receipt)return;
   const data={title:'Supson POS receipt',text:'SUPSON-RECEIPT/1\n'+receiptBody(state.receipt)};
   try{await navigator.share(data);el('receipt-status').textContent='ສົ່ງແລ້ວ, ລໍຖ້າແຄຊເຊຍກົດພິມໃນ Supson Print.';}
   catch(e){if(e.name!=='AbortError')el('receipt-status').textContent='ສົ່ງບໍ່ສຳເລັດ. ລອງກົດສຳເນົາໃບບິນ.';}
   break;
  }
  case 'copy':{
   if(state.demo||!state.receipt)return;
   try{await navigator.clipboard.writeText('SUPSON-RECEIPT/1\n'+receiptBody(state.receipt));el('receipt-status').textContent='ສຳເນົາແລ້ວ. ວາງໃນ Supson Print.';}
   catch{const box=document.querySelector('.receipt');const range=document.createRange();range.selectNodeContents(box);getSelection()?.removeAllRanges();getSelection()?.addRange(range);el('receipt-status').textContent='ຄັດລອກຂໍ້ຄວາມທີ່ເລືອກນີ້ໄດ້.';}
   break;
  }
 }
}
app.addEventListener('click',async e=>{
 const node=e.target.closest('[data-action]');if(!node||state.busy||node.disabled)return;
 const action=node.dataset.action;
 const ephemeral=['settings','dialog-close','category','add','remove','rename','receipt','share','copy','view-cart'].includes(action);
 if(!ephemeral){state.busy=true;node.disabled=true;}
 try{await perform(action,node);}
 catch(e){state.pageErr=describe(e);announce(state.pageErr);if(!currentPage())render();else{let box=currentPage().querySelector('[data-form-error]');if(box){box.hidden=false;box.textContent=state.pageErr;}}}
 finally{if(!ephemeral){state.busy=false;node.disabled=false;}}
});
app.addEventListener('input',e=>{if(e.target.id==='query'){state.search=e.target.value;el('ticket-results').innerHTML=ticketRows();}});
app.addEventListener('change',async e=>{
 if(state.busy)return;
 const {id,value}=e.target;
 try{
 if(id==='venue-org')await chooseOrg(value);
 if(id==='venue-location'&&value){setContext(state.org,state.locations.find(x=>x.id===value));await loadVenue();}
 if(id==='station-filter'){state.stationFilter=value;await getKitchen();render();}
 }catch(e){state.pageErr=state.err=describe(e);render();}
});
app.addEventListener('submit',async e=>{
 const form=e.target.closest('[data-form]');if(!form)return;e.preventDefault();if(state.busy)return;
 let b=form.querySelector('button[type=submit]');if(b)b.disabled=true;state.busy=true;const dat=new FormData(form);
 const box=form.querySelector('[data-form-error]');if(box)box.hidden=true;
 try{
  switch(form.dataset.form){
   case 'login':{const account=await call('/auth/login',{method:'POST',body:{email:String(dat.get('email')).trim(),password:String(dat.get('password'))}});state.user=account.user;state.err='';await loadOrganizations();break;}
   case 'save-order':{const base=state.edit;
    await saveOrder({...(base?{id:base.ticket.id,order:base.order.id}:{label:validateLabel(String(dat.get('label')||''))}),key:uid(),station:el('send-station')?.value||'',dispatchKey:uid(),lines:[...state.cart.values()].map(x=>({...x,key:uid()}))});break;}
   case 'rename':{
    mutationHint();const d=state.detail.ticket;const label=validateLabel(String(dat.get('label')||''));
    if(state.demo){const row=demo.tickets.find(t=>t.id===d.id);row.label=label;row.version++;demo.jobs.filter(j=>j.ticketId===row.id).forEach(j=>{j.ticketLabel=label;});}
    else await orgQuery('/tickets/'+d.id,{method:'PATCH',body:{label,version:d.version}});
    state.detail=await readDetail(d.id);state.notice='ປ່ຽນຊື່ Ticket ແລ້ວ';render();break;
   }
   case 'dispatch':{
    const station=el('send-station').value;
    const mapKey='dispatch:'+state.org.id+':'+state.detail.order.id+':'+station;
    const key=form.dataset.key||read(mapKey)||uid();
    form.dataset.key=key;if(!state.demo)write(mapKey,key);
    await dispatch(state.detail.order.id,station,key);
    if(!state.demo)write(mapKey,null);state.notice='ສົ່ງຄົວແລ້ວ';render();break;
   }
   case 'pay':await recordPayment();break;
  }
 }catch(e){
  if(form.dataset.form==='save-order'&&state.ticketRun){state.pageErr=describe(e);state.tab='menu';render();}
  else if(form.dataset.form==='login'&&state.user){state.err=describe(e);render();}
  else formError(form,e);
 }finally{state.busy=false;if(b)b.disabled=false;}
});
function connection(){state.network=navigator.onLine;announce(state.network?'ເຊື່ອມຄືນແລ້ວ':'ຂາດການເຊື່ອມຕໍ່');if(!state.busy&&!currentPage()&&!app.contains(document.activeElement))render();}
window.addEventListener('online',connection);window.addEventListener('offline',connection);
setInterval(async()=>{
 if(state.demo||!state.location||state.busy||currentPage()||document.hidden||!navigator.onLine||['menu'].includes(state.tab)||state.detail||state.kNext)return;
 const active=document.activeElement;
 if(app.contains(active)&&active.matches('input,button,select'))return;
 const epoch=state.navEpoch;
 try{if(state.tab==='kitchen')await getKitchen();else await tickets();if(epoch===state.navEpoch){const box=el(state.tab==='kitchen'?'kitchen-results':'ticket-results');if(box)box.innerHTML=state.tab==='kitchen'?kitchenRows():ticketRows();}}catch{}
},5000);
async function boot(){
 state.first=false;render();
 try{const session=await call('/auth/session');if(session?.user){state.user=session.user;await loadOrganizations();}}
 catch(e){if(e.status!==401&&e.status!==404){state.err=describe(e);render();}}
}
if('serviceWorker' in navigator&&window.isSecureContext)window.addEventListener('load',()=>navigator.serviceWorker.register('./sw.js').catch(()=>{}));
boot();
