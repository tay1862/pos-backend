import {call,friendly,micros,decimal,money,scaledProduct,ApiError} from './api.js';
import {icon,doodle} from './icons.js';
import {readLocalDraft,writeLocalDraft,clearLocalDraft} from './local-drafts.js';

// A one-use invitation exists only in this module's memory. Fragment links
// keep it out of HTTP logs; query links are recognized for old invitations.
function takeInvitation(){
 const clean=new URL(location.href);
 const hash=new URLSearchParams(clean.hash.slice(1));
 const keys=['token','invite'];
 const tokens=keys.flatMap(key=>[...hash.getAll(key),...clean.searchParams.getAll(key)]);
 if(!tokens.length)return {token:null,error:false};
 for(const key of keys){hash.delete(key);clean.searchParams.delete(key);}
 clean.hash=hash.toString();
 history.replaceState(history.state,'',clean.pathname+clean.search+clean.hash);
 const token=tokens.length===1&&/^[a-zA-Z0-9_-]{32,256}$/.test(tokens[0])?tokens[0]:null;
 return {token,error:!token};
}
const receivedInvite=takeInvitation();
let inviteToken=receivedInvite.token;
receivedInvite.token=null;
let inviteView=inviteToken?'new':receivedInvite.error?'invalid':null;
let activatedEmail='';
let edgeIdentity=null;
let inviteLink='';
let staffData=null;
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
 capabilities:null, ticketRun:null,checkoutRun:null,navEpoch:0, orderType:'DINE_IN', draftLabel:'', catalogRecords:[], businessDate:'', readySeen:new Set(), readyInitialized:false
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
const navDefs=[['tickets','ບິນ','tickets'],['menu','ເມນູ','menu'],['kitchen','ຄົວ','kitchen'],['ready','ພ້ອມເສີບ','check'],['cashier','ຈັດການ','pay']];
const headings={ready:['','ພ້ອມເສີບ',''],tickets:['OPEN TICKETS','ບິນຄ້າງ','ຄົ້ນຫາຊື່ Ticket ຫຼືເລີ່ມຮັບອໍເດີໃໝ່.'],menu:['ORDER MENU','ເລືອກເມນູ','ກົດໃສ່ເມນູເພື່ອເພີ່ມລາຍການ.'],kitchen:['KITCHEN DISPLAY','ຈໍຄົວ','ຈັດການທີລະລາຍການ ແລະ ສະຖານີ.'],cashier:['CHECKOUT','ຄິດເງິນ','ກວດຍອດກ່ອນຢືນຢັນເງິນສົດ.']};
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
 if(id==='kitchen')return can('kitchen.update')||(!can('kitchen.serve')&&can('kitchen.view'));
 if(id==='ready')return can('kitchen.serve');
 return can('payments.create','tickets.close','catalog.manage');
}
function brandHeader(){return `<header class="top">${brand()}<div class="top-actions">${state.demo?'<span class="tag warn">DEMO</span>':edgeIdentity?'<span class="tag warn">STAGING</span>':''}${state.user?`<span class="who">${esc(state.user.name||state.user.email)}</span><button class="icon-btn" data-action="settings" aria-label="ຕັ້ງຄ່າ">${icon('wifi')}</button>`:''}</div></header>`;}
function authPage(){
 return `<div class="shell">${brandHeader()}<main id="content" class="login-grid">
  <section class="card login-art"><img src="./icon.svg" alt=""><span class="eyebrow">KANGHAN VALLEY</span><h1>ຮ້ານຍິ້ມໄດ້</h1><p>ຮັບອໍເດີ, ຈັດຄົວ, ຄິດເງິນໃນບ່ອນດຽວ</p></section>
  <form class="card login-form" data-form="login"><span class="eyebrow">STAFF SIGN IN</span><h2>ເຂົ້າລະບົບ</h2>
  ${err(state.err)}<div class="banner error" data-form-error role="alert" hidden></div>
  ${edgeIdentity?`<p>Cloudflare Access: <strong>${esc(edgeIdentity.email)}</strong></p>`:`<label>ອີເມວ<input name="email" type="email" autocomplete="username" required placeholder="name@example.com" value="${esc(activatedEmail)}"></label>
  <label>ລະຫັດຜ່ານ<input name="password" type="password" autocomplete="current-password" minlength="8" required></label>`}
  <button class="btn primary" type="submit">ເຂົ້າໃຊ້ Supson</button>
  ${edgeIdentity?.mayBootstrap?button('ຕັ້ງຮ້ານທົດລອງ','edge-setup','ghost'):''}
  ${button('ລອງແບບສາທິດ · Demo','demo','ghost')}<small>Demo ບໍ່ສົ່ງອໍເດີ ຫຼືບັນທຶກການເງິນຈິງ.</small></form>
 </main><dialog id="dialog" aria-labelledby="dialog-title"></dialog></div>`;
}
function venuePage(){
 return `<div class="shell">${brandHeader()}<main id="content" class="login-grid"><section class="card login-art"><img src="./icon.svg" alt=""><h1>Supson POS</h1><p>ກຽມຮ້ານກ່ອນເລີ່ມງານ</p></section>
 <section class="card login-form"><span class="eyebrow">WORKSPACE</span><h2>ເລືອກຮ້ານແລະສາຂາ</h2>${err(state.err)}
 ${state.orgs.length?choose('ຮ້ານ','venue-org',[{id:'',name:'ເລືອກຮ້ານ'},...state.orgs],state.org?.id):warn('ບໍ່ພົບຮ້ານທີ່ບັນຊີນີ້ເຂົ້າໄດ້. ໃຫ້ຜູ້ຈັດການກວດສິດ.')}
 ${state.org?(state.locations.length?choose('ສາຂາ','venue-location',[{id:'',name:'ເລືອກສາຂາ'},...state.locations]):warn('ບໍ່ພົບສາຂາທີ່ໃຊ້ງານໄດ້.')):''}
 ${state.org?.isOwner?button('ຈັດການທີມແລະສາຂາ','staff','primary'):''}
 ${button('ໂຫຼດລາຍການຮ້ານໃໝ່','venue-reload','ghost','refresh')}</section></main><dialog id="dialog" aria-labelledby="dialog-title"></dialog></div>`;
}
function hero(){const h=headings[state.tab];return `<section class="hero"><div><h1>${state.tab==='cashier'?'ຈັດການ':h[1]}</h1><small>${esc(state.location?.name??'')}</small></div>${doodle(state.tab==='menu'?1:state.tab==='kitchen'||state.tab==='ready'?2:0)}</section>`;}
function showTickets(){
 const rows=state.tickets.filter(t=>[t.label,t.number].some(x=>String(x??'').toLowerCase().includes(state.search.trim().toLowerCase())));
 return `<div class="toolbar"><div class="search">${icon('search')}<input id="query" type="search" aria-label="ຄົ້ນຫາບິນ" placeholder="ຄົ້ນຫາບິນ" value="${esc(state.search)}"></div>
 ${state.tab==='tickets'&&permittedTab('menu')?button('ບິນໃໝ່','new','primary','plus'):''}
 <button type="button" class="icon-btn" data-action="reload" aria-label="ໂຫຼດໃໝ່">${icon('refresh')}</button></div>
 <div id="ticket-results">${ticketRows(rows)}</div>`;
}
function ticketRows(rows=state.tickets.filter(t=>[t.label,t.number].some(x=>String(x??'').toLowerCase().includes(state.search.trim().toLowerCase())))){
 return rows.length?`<div class="stack ticket-list">${rows.map(t=>`<button class="ticket" data-action="open" data-id="${esc(t.id)}"><span class="ticket-bubble">${icon('tickets')}</span><span><strong>${esc(name(t))}</strong><small>${esc(t.number)} · ${t.context==='TAKEAWAY'?'ກັບບ້ານ':'ນັ່ງກິນ'}</small></span>${icon('arrow')}</button>`).join('')}</div>`:empty(state.search?'ບໍ່ພົບບິນຕາມການຄົ້ນຫາ':'ຍັງບໍ່ມີບິນຄ້າງ',state.search?'ລອງຄົ້ນຫາຊື່ອື່ນ.':'ບິນຈະປາກົດຢູ່ນີ້ເມື່ອບັນທຶກອໍເດີ.');
}
function orderItemRow(item){
 const fmt=[item.productNameSnapshot,item.variantNameSnapshot].filter(Boolean);const label=new Set(fmt);
 return `<div class="line"><div class="line-details"><strong>${esc([...label].join(' · '))}</strong><br><small>${esc(decimal(micros(item.quantity)))} × ${esc(describeMoney(item.unitPrice))}</small>${item.note?`<div class="small-note">${esc(item.note)}</div>`:''}${optionNames(item).length?`<div class="small-note">${esc(optionNames(item).join(' · '))}</div>`:''}${state.detail?.ticket?.status==='OPEN'&&can('tickets.cancel','orders.items.cancel','orders.cancel','refunds.create')?button('ຍົກເລີກຈານ','cancel-dish','ghost','',`data-id="${esc(item.id)}"`):''}</div></div>`;
}
function activeLines(){return state.detail?.items?.filter(x=>x.active!==false)??[];}
function showDetail(){
 const d=state.detail;if(!d)return '';
 const isCash=state.tab==='cashier';
 const pending=state.checkoutRun?.id===d.ticket.id?state.checkoutRun:null;
 const receipt=state.receipt?.id===d.ticket.id?state.receipt:null;
 const bills=d.bills?.filter(b=>b.status!=='VOIDED')??[];
 const due=bills.filter(b=>!b.settled&&!b.refunded&&(b.status==='DRAFT'||b.status==='ISSUED'));
 const blockers=bills.length&&!pending&&!receipt;
 return `<section class="card stack">
 <div class="inline">${button('ກັບຄືນ','detail-back','ghost','arrow')}<span class="tag ${d.ticket.status==='CLOSED'?'good':''}">${esc(d.ticket.status)}</span></div>
 <div><h2>${esc(name(d.ticket))}</h2><small>${esc(d.ticket.number)}</small></div>
 <div>${activeLines().map(orderItemRow).join('')||'<small>ຍັງບໍ່ມີລາຍການ</small>'}</div>
 ${!isCash&&d.ticket.status==='OPEN'?`<div class="wrap">${can('tickets.update')?button('ເພີ່ມອາຫານ','edit-menu','primary','plus')+button('ປ່ຽນຊື່','rename','ghost','edit'):''}${can('kitchen.dispatch')?button('ສົ່ງຄົວ','dispatch','accent','kitchen'):''}</div>`:''}
 ${isCash&&can('payments.create')&&d.ticket.status==='OPEN'&&(pending||(!receipt&&!blockers))&&activeLines().length?`<div class="wrap">${button(pending?'ສືບຕໍ່ຄິດເງິນ':'ກວດຍອດບິນ','prepare-pay','primary','pay')}</div>`:''}
 ${isCash&&can('payments.create')&&d.ticket.status==='OPEN'&&!bills.length&&!pending&&!receipt&&activeLines().length?`<div class="wrap">${button('ແຍກ 2 ບິນ','split-bill','ghost','tickets')}${can('discounts.apply')?button('ສ່ວນຫຼຸດ','discount-bill','ghost','pay'):''}</div>`:''}
 ${isCash&&can('tickets.update')&&d.ticket.status==='OPEN'?button('ຍ້າຍບິນ','rename','ghost','edit'):''}
 ${isCash?bills.map(b=>`<div class="line"><span>${esc(b.number||'ບິນ')} · ${esc(describeMoney(b.total))}</span><div class="wrap">${due.includes(b)&&!pending?button('ຮັບເງິນ','prepare-pay','primary','pay',`data-id="${esc(b.id)}"`):b.settled||b.refunded?button('ໃບຮັບເງິນ','open-receipt','ghost','print',`data-id="${esc(b.id)}"`):''}</div></div>`).join(''):''}
 ${isCash&&!receipt&&bills.length&&!due.length&&can('tickets.close')&&d.ticket.status==='OPEN'?button('ປິດບິນ','close-paid','primary','check'):''}
 ${receipt&&isCash?`<div class="wrap">${button('ເບິ່ງໃບບິນ','receipt','accent','print')}${d.ticket.status==='OPEN'&&can('tickets.close')&&!due.length?button('ປິດ Ticket','close-paid','ghost','check'):''}</div>`:''}
 </section>`;
}
function categoryBar(){return `<div class="chips" aria-label="ໝວດເມນູ">${[{id:'',name:'ທັງໝົດ'},...state.categories].map(c=>`<button class="chip" type="button" data-action="category" data-id="${esc(c.id)}" aria-pressed="${c.id===state.cat}">${esc(c.name)}</button>`).join('')}</div>`;}
function showMenu(){
 const rows=state.catalog.filter(x=>!x.soldOut&&(!state.cat||x.categoryId===state.cat));
 const cart=[...state.cart.values()];
 const total=cart.reduce((sum,r)=>sum+scaledProduct(r.price,String(r.qty)),0n);
 return `<div class="order-layout"><section>${state.edit?`<div class="toolbar">${button('ກັບບິນ','menu-back','ghost','arrow')}<span class="tag">${esc(name(state.edit.ticket))}</span></div>`:''}
 ${categoryBar()}<div class="product-grid">${rows.map((p,i)=>`<button class="product" data-action="add" data-id="${esc(p.id)}" ${state.ticketRun?'disabled':''}><figure>${doodle(i)}</figure><span class="product-text"><strong>${esc(p.name)}</strong><small>${esc(describeMoney(p.price))}</small></span></button>`).join('')}</div>
 ${rows.length?'':empty('ຍັງບໍ່ມີເມນູ','ໃຫ້ຜູ້ຈັດການກວດເມນູ, variant ແລະລາຄາ.')}
 ${cart.length?`<button type="button" id="mini-cart" class="btn primary mini-cart" data-action="view-cart" aria-label="ເບິ່ງອໍເດີ ທັງໝົດ ${cart.reduce((a,b)=>a+b.qty,0)} ລາຍການ">${icon('cart')}<span>ອໍເດີ · ${cart.reduce((a,b)=>a+b.qty,0)}</span><strong>${esc(describeMoney(decimal(total)))}</strong></button>`:''}
 </section><aside class="cart card" id="cart-summary" tabindex="-1" aria-label="ສະຫຼຸບອໍເດີ"><div class="inline section-title"><h2>ອໍເດີ</h2><span class="tag">${cart.reduce((a,b)=>a+b.qty,0)}</span></div>
 ${cart.length?cart.map(x=>`<div class="line"><div class="line-details"><strong>${esc(x.name)}</strong><br><small>${esc(describeMoney(x.price))}</small>${x.note||x.modifierNames?.length?`<div class="small-note">${esc([...(x.modifierNames||[]),x.note].filter(Boolean).join(' · '))}</div>`: ''}${button('ໝາຍເຫດ','edit-cart-line','ghost compact','',`data-id="${esc(x.cartId||x.id)}"`)}</div><div class="counter"><button class="icon-btn" data-action="remove" data-id="${esc(x.cartId||x.id)}" aria-label="ຫຼຸດ ${esc(x.name)}" ${state.ticketRun?'disabled':''}>${icon('minus')}</button><b>${x.qty}</b><button class="icon-btn" data-action="add" data-id="${esc(x.cartId||x.id)}" aria-label="ເພີ່ມ ${esc(x.name)}" ${state.ticketRun?'disabled':''}>${icon('plus')}</button></div></div>`).join(''):'<small>ຍັງບໍ່ມີຂອງໃນກະຕ່າ</small>'}
 ${cart.length?`<div class="line"><span>ຍອດປະມານກ່ອນພາສີ</span><strong>${esc(describeMoney(decimal(total)))}</strong></div>`:''}
 ${state.ticketRun?warn('ມີອໍເດີລໍຖ້າການຢືນຢັນ. ສືບຕໍ່ລາຍການເດີມກ່ອນເລີ່ມໃໝ່.'):''}
 <div class="footer-action">${button(state.ticketRun?'ສືບຕໍ່ບັນທຶກ':state.edit?'ບັນທຶກລາຍການເພີ່ມ':'ບັນທຶກ Ticket','save-order','primary wide','check',cart.length||state.ticketRun?'':'disabled')}</div>
 </aside></div>`;
}
function elapsed(when){const ms=Date.now()-new Date(when).valueOf();return Number.isFinite(ms)?Math.max(0,Math.floor(ms/60000))+' ນາທີ':'';}
function kitchenRows(){
 const ready=state.tab==='ready';
 const jobs=state.jobs.filter(j=>(!state.stationFilter||j.stationId===state.stationFilter||ready)&&(!ready||state.kItems.some(i=>i.kitchenJobId===j.id&&i.status==='READY')));
 return jobs.length?`<div class="kitchen-grid">${jobs.map(job=>{
   const items=state.kItems.filter(i=>i.kitchenJobId===job.id&&(ready?i.status==='READY':i.status!=='SERVED'));
   return `<article class="card kjob"><header><div><h3>${esc(job.ticketLabel||job.ticketNumber||'Ticket')}</h3><small>${esc(job.stationName||'ຄົວ')} · ຮອບ ${esc(job.dispatchNumber??'')}</small></div><small>${esc(elapsed(job.createdAt))}</small></header>
   ${items.map(i=>{const n=i.status==='QUEUED'?'PREPARING':i.status==='PREPARING'?'READY':'SERVED';const more=micros(i.quantity)>1000000n;
   const title=[...new Set([i.productName,i.name].filter(Boolean))].join(' · ')||'ລາຍການອາຫານ';
   const action=n==='SERVED'?'ເສີບແລ້ວ':n==='READY'?'ພ້ອມເສີບ':'ເລີ່ມເຮັດ';
   return `<div class="line ${i.status==='CANCELLED'?'k-cancelled':''}"><div class="line-details"><strong>${esc(decimal(micros(i.quantity)))}× ${esc(title)}</strong><br>${i.note?`<small>${esc(i.note)}</small><br>`:''}${optionNames(i).length?`<small>${esc(optionNames(i).join(' · '))}</small><br>`:''}<small class="tag ${i.status==='READY'?'good':i.status==='PREPARING'?'work':'warn'}">${esc(stages[i.status]||i.status)}</small></div>${i.status!=='CANCELLED'&&(n==='SERVED'?(job.canServe??can('kitchen.serve','kitchen.update')):(job.canUpdate??can('kitchen.update')))?`<div class="stack">${button(action,'transition',i.status==='READY'?'accent':'ghost','',`data-id="${esc(i.id)}" data-next="${n}"`)}
    ${more?button(action+' 1','transition','ghost','',`data-id="${esc(i.id)}" data-next="${n}" data-qty="1"`):''}</div>`:''}</div>`;}).join('')}</article>`;
 }).join('')}</div>`:empty(ready?'ຍັງບໍ່ມີຈານພ້ອມເສີບ':'ຄົວວ່າງແລ້ວ','');
}
function showKitchen(){
 const options=[...new Map([...state.stations,...state.jobs.map(j=>({id:j.stationId,name:j.stationName}))].filter(x=>x.id&&x.name).map(x=>[x.id,x])).values()];
 return `<div class="toolbar">${state.tab==='ready'?button('ເປີດສຽງເຕືອນ','enable-ready-alert','ghost','check'):choose('ສະຖານີ','station-filter',[{id:'',name:'ທຸກສະຖານີ'},...options],state.stationFilter)}${button('ໂຫຼດຄິວ','reload','ghost','refresh')}</div><div id="kitchen-results">${kitchenRows()}</div>${state.kNext?button('ໂຫຼດຄິວຕໍ່','k-more','ghost'):''}`;
}
function statusLines(){
 return `${state.network?'':warn('ອອບລາຍ. ຍັງບໍ່ຢືນຢັນອໍເດີ ຫຼື ການຈ່າຍເງິນຈົນກວ່າຈະເຊື່ອມຄືນ.')}${state.demo?warn('ໂໝດສາທິດ: ທຸກອໍເດີ ແລະຍອດເງິນເປັນຂໍ້ມູນຈຳລອງ.') :''}${err(state.pageErr)}${state.draftWarning&&state.tab==='menu'?warn(state.draftWarning):''}${note(state.notice)}`;
}
function render(){
 cartObserver?.disconnect();
 if(state.first){app.innerHTML='<main class="loading">Supson POS · ກຳລັງໂຫຼດ…</main>';return;}
 if(inviteView){app.innerHTML=invitationPage();return;}
 if(!state.user){app.innerHTML=authPage();return;}
 if(state.tab==='staff'&&state.org){app.innerHTML=staffPage();return;}
 if(!state.location){app.innerHTML=venuePage();return;}
 const n=navDefs.filter(x=>permittedTab(x[0])); const content=!n.length?empty('ບໍ່ມີສິດ POS','ກະລຸນາກວດສິດກັບຜູ້ຈັດການ.'):state.tab==='staff'?showStaff():state.tab==='menu'?showMenu():['kitchen','ready'].includes(state.tab)?showKitchen():state.detail?showDetail():state.tab==='cashier'?managementBar()+showTickets():showTickets();
 app.innerHTML=`<div class="shell">${brandHeader()}<nav class="nav" aria-label="Supson POS">${n.map(([id,label,i])=>`<button data-action="nav" data-id="${id}" ${state.tab===id?'aria-current="page"':''}>${icon(i)}<span ${id==='ready'?'id="ready-next"':''}>${id==='ready'&&state.readyBadge&&state.tab!=='ready'?label+' · ໃໝ່':label}</span></button>`).join('')}</nav><main class="main" id="content">${hero()}${statusLines()}${content}</main><dialog id="dialog" aria-labelledby="dialog-title"></dialog></div>`;
 const mini=el('mini-cart'),cart=el('cart-summary');
 if(mini&&cart&&'IntersectionObserver' in window){
  cartObserver=new IntersectionObserver(([entry])=>{mini.hidden=entry.isIntersecting;},{rootMargin:'0px 0px -110px 0px'});cartObserver.observe(cart);
 }

}

async function tickets(){state.tickets=(state.demo?demo.tickets:await orgQuery('/tickets?status=OPEN&locationId='+encodeURIComponent(state.location.id))).filter(t=>t.locationId===state.location.id&&t.status==='OPEN');}
async function readDetail(id){
 if(state.demo){const row=demo.tickets.find(t=>t.id===id);return {ticket:{...row},order:{id:row.orderId,ticketId:id},items:demo.items.filter(x=>x.orderId===row.orderId),bills:[]};}
 return orgQuery('/tickets/'+encodeURIComponent(id));
}
async function getKitchen(append=false){
 const orgId=state.org.id, locationId=state.location.id, epoch=state.navEpoch;
 const q=new URLSearchParams({locationId});if(state.tab==='kitchen'&&state.stationFilter)q.set('stationId',state.stationFilter);if(append&&state.kNext)q.set('cursor',state.kNext);
 const data=state.demo?{jobs:demo.jobs,items:demo.kItems}:await orgQuery('/kitchen-jobs?'+q);
 if(state.org?.id!==orgId||state.location?.id!==locationId||state.navEpoch!==epoch)return;
 const jobs=data.jobs.filter(j=>j.locationId===locationId&& (state.demo?data.items.some(i=>i.kitchenJobId===j.id&&!['SERVED','CANCELLED'].includes(i.status)):true));
 state.jobs=append?[...new Map([...state.jobs,...jobs].map(x=>[x.id,x])).values()]:jobs;
 state.kItems=append?[...new Map([...state.kItems,...data.items].map(x=>[x.id,x])).values()]:data.items;
 state.kNext=data.nextCursor||null;
 if(state.tab==='ready'){notifyReady(data.items);state.readyBadge=false;}
}
async function catalogPages(path,query={}){
 const rows=[],org=state.org.id;
 for(let page=1;page;){
  const data=await call('/catalog/'+path+'?'+new URLSearchParams({...query,page:String(page),limit:'500'}),{envelope:true,org});
  rows.push(...data.data);
  const next=data.nextPage;
  if(next==null)break;
  if(!Number.isSafeInteger(next)||next<=page||next>10000)throw new Error('ໂຫຼດເມນູບໍ່ຄົບ. ລອງໃໝ່.');
  page=next;
 }
 return rows;
}
async function getMenu(){
 if(state.demo){state.categories=demo.categories;state.catalog=demo.catalog;return;}
 const [cats,products,variants,lists]=await Promise.all([catalogPages('categories'),catalogPages('products'),catalogPages('variants'),orgQuery('/catalog/price-lists')]);
 const list=lists.find(x=>x.default&&x.active&&x.currency===currency());if(!list){state.categories=cats;state.catalog=[];return;}
 const prices=await catalogPages('price-list-items',{priceListId:list.id});
 state.catalogRecords=products;state.variantRecords=variants;state.priceRecords=prices;
 const byProduct=new Map(products.filter(x=>x.active).map(x=>[x.id,x]));
 const byPrice=new Map(prices.filter(x=>x.active).map(x=>[x.variantId,x.price]));
 state.categories=cats.filter(x=>x.active);
 state.catalog=variants.filter(x=>x.active&&byProduct.has(x.productId)&&byPrice.has(x.id)).map(x=>{
  const p=byProduct.get(x.productId); return {id:x.id,name:p.name===x.name?p.name:p.name+' · '+x.name,categoryId:p.categoryId,price:byPrice.get(x.id),productId:p.id,modifiers:p.modifiers||[],soldOut:p.soldOut===true};
 });
}
async function getStations(){state.stations=(state.demo?demo.stations:await orgQuery('/kitchen-stations')).filter(x=>x.active!==false&&x.locationId===state.location.id);}
async function loadVenue(){
 if(!state.demo){
  try {const pos=await orgQuery('/organization');state.capabilities=Array.isArray(pos?.permissions)?pos.permissions:null;state.shop={phone:pos.receiptPhone,logoUrl:pos.receiptLogoUrl};}catch(e){if(!state.org?.isOwner)throw e;state.capabilities=null;}
  try{await getStations();}catch(e){if(e.status!==403)throw e;}
  await getPrintPermission();
  state.ticketRun=read(opKey('order'));state.checkoutRun=read(opKey('checkout'));state.receipt=read(opKey('receipt'));
 }
 state.cart=new Map((state.ticketRun?.lines||[]).map(x=>[x.cartId||x.id,x]));
 if(!state.ticketRun&&!state.demo)await restoreDraft();
 void pollReady();
 await openTab(permittedTab('tickets')?'tickets':permittedTab('kitchen')?'kitchen':'menu');
}
async function openTab(tab,keepDetail=false){
 if(!permittedTab(tab))return;
 state.navEpoch++;state.tab=tab;state.pageErr='';state.notice='';
 if(!keepDetail){state.detail=null;state.search='';}
 try{if(tab==='menu')await getMenu();else if(['kitchen','ready'].includes(tab))await getKitchen();else if(!state.detail)await tickets();}catch(e){state.pageErr=describe(e);}
 render();
}
async function chooseOrg(id,locationId){
 state.err='';state.org=state.orgs.find(o=>o.id===id)??null;
 stateSimple({location:null,locations:[],stations:[],stationFilter:'',capabilities:null,cart:new Map(),detail:null,edit:null,search:'',draftLabel:'',orderType:'DINE_IN',draftWarning:'',readySeen:new Set(),readyInitialized:false,readyBadge:false,finance:null,businessDate:'',printer:null,shop:null});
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
 if(['kitchen','ready'].includes(state.tab))await getKitchen();
 else if(state.detail)state.detail=await readDetail(state.detail.ticket.id);
 else if(state.tab==='menu')await getMenu();
 else await tickets();
}
function mutationHint(){if(!navigator.onLine&&!state.demo)throw new ApiError('network','Offline',0);}
function validateLabel(value){const label=value.trim();if(!label||label.length>72)throw new Error('ໃສ່ຊື່ Ticket 1–72 ຕົວອັກສອນ');return label;}
function modalOrder(){
 if(state.ticketRun){return saveOrder(state.ticketRun);}
 if(!state.cart.size)return;
 const opts=`<label class="check-row"><input type="checkbox" name="send" checked> ສົ່ງໄປສະຖານີ</label>`;
 showDialog('ບັນທຶກອໍເດີ',`<form data-form="save-order">${state.edit?`<p>${esc(name(state.edit.ticket))}</p>`:`${choose('ປະເພດ','order-type',[{id:'DINE_IN',name:'ນັ່ງກິນ'},{id:'TAKEAWAY',name:'ກັບບ້ານ'}],state.orderType)}<label>ຊື່ບິນ<input name="label" maxlength="72" placeholder="ເຊັ່ນ ໂຕະ 07" value="${esc(state.draftLabel)}" required autofocus></label>`}${opts}${formWarning}<button type="submit" class="btn primary">ບັນທຶກ</button></form>`);
}
async function saveOrder(run){
 mutationHint();storeTicket(run);
 if(state.demo){
  let row=run.id?demo.tickets.find(t=>t.id===run.id):null;
  if(!row){row={id:uid(),locationId:state.location.id,label:run.label,context:run.orderType||'DINE_IN',number:'DEMO-'+String(demo.tickets.length+1).padStart(3,'0'),status:'OPEN',version:1,orderId:uid()};demo.tickets.unshift(row);}
  run.id=row.id;run.order=row.orderId;
  for(const line of run.lines){
    const item={id:uid(),orderId:row.orderId,variantId:line.id,quantity:String(line.qty),unitPrice:line.price,productNameSnapshot:line.name,variantNameSnapshot:line.name,note:line.note??'',modifierSnapshots:line.modifierNames?.map(name=>({name}))??[],active:true,dispatched:'0'};
    demo.items.push(item);line.result=item.id;
  }
 }else{
  if(!run.id){
   const made=await orgQuery('/tickets',{method:'POST',key:run.key,body:{locationId:state.location.id,context:run.orderType||'DINE_IN',paymentTiming:'POSTPAY',label:run.label}});
   run.id=made.ticket.id;run.order=made.order.id;storeTicket(run);
  }
  for(const line of run.lines)if(!line.result){
   const saved=await orgQuery('/orders/'+run.order+'/items',{method:'POST',key:line.key,body:{variantId:line.id,quantity:String(line.qty),...(line.note?{note:line.note}:{}),...(line.modifierOptionIds?.length?{modifierOptionIds:line.modifierOptionIds}:{})}});
   line.result=saved.id;storeTicket(run);
  }
 }
 let routeProblem=null;
 if(run.send||run.station){
  try{await dispatch(run.order,run.station,run.dispatchKey,run.lines.map(l=>({orderItemId:l.result,quantity:String(l.qty)})));}
  catch(e){if(e.code==='category_station_unmapped')routeProblem=e;else if(e.code!=='nothing_to_dispatch'&&e.code!=='kitchen_nothing_to_dispatch')throw e;}
 }
 state.cart.clear();state.edit=null;state.draftLabel='';state.orderType='DINE_IN';if(!state.demo)clearLocalDraft(draftScope());storeTicket(null);
 state.detail=await readDetail(run.id);state.tab='tickets';state.pageErr=routeProblem?describe(routeProblem):'';state.notice=!routeProblem&&(run.send||run.station)?'ບັນທຶກແລະສົ່ງຄົວແລ້ວ':'ບັນທຶກແລ້ວ';announce(state.notice);render();
}
async function dispatch(order,station,key,items){
 mutationHint();
 if(!state.demo){await orgQuery('/orders/'+order+'/kitchen-dispatches',{method:'POST',key,body:{...(station?{stationId:station}:{}),...(items?{items}:{})}});return;}
 const t=demo.tickets.find(x=>x.orderId===order), candidates=demo.items.filter(x=>x.orderId===order&&(items?items.some(i=>i.orderItemId===x.id):true)&&micros(x.quantity)>micros(x.dispatched));
 if(!candidates.length)throw new Error('ບໍ່ມີອາຫານໃໝ່ໃຫ້ສົ່ງ');
 station=station||demo.stations[0].id;
 const job={id:uid(),ticketId:t.id,ticketLabel:name(t),ticketNumber:t.number,stationId:station,stationName:'ຄົວຫຼັກ',locationId:t.locationId,dispatchNumber:demo.jobs.length+1,createdAt:new Date().toISOString()};
 demo.jobs.push(job);
 for(const i of candidates){
  const qty=micros(i.quantity)-micros(i.dispatched);i.dispatched=i.quantity;
  demo.kItems.push({id:uid(),kitchenJobId:job.id,orderItemId:i.id,name:i.variantNameSnapshot,note:i.note,modifierSnapshots:i.modifierSnapshots,quantity:decimal(qty),status:'QUEUED',version:1});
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
function paymentLabels(method){
 return {CASH:'ເງິນສົດ',TRANSFER:'ເງິນໂອນ',MIXED:'ສົດ + ໂອນ'}[method]||method;
}
function receiptBody(item){
 const lines=(item.items||item.lines||[]).flatMap(x=>[[x.name,x.variant&&x.variant!==x.name?x.variant:null].filter(Boolean).join(' · ')+' × '+decimal(micros(x.quantity))+(x.total?'  '+money(x.total,item.currency):''),[...optionNames(x),x.note].filter(Boolean).join(' · ')]);
 const tenders=(item.tenders||[{method:'CASH',amount:item.total}]).map(x=>paymentLabels(x.method)+': '+money(x.amount,item.currency));
 const day=item.paidAt?new Date(item.paidAt).toLocaleString('lo-LA',{timeZone:'Asia/Vientiane'}):'';
 return [item.organizationName||'SUPSON POS',item.locationName,item.organizationPhone,day,item.ticketLabel||item.label,item.billNumber||item.number||item.id,...lines,item.discountTotal&&micros(item.discountTotal)>0n?'ຫຼຸດ: '+money(item.discountTotal,item.currency):'',item.taxTotal&&micros(item.taxTotal)>0n?'VAT: '+money(item.taxTotal,item.currency):'', 'ລວມ: '+money(item.total,item.currency),...tenders,item.receivedBy?'ຜູ້ຮັບເງິນ: '+item.receivedBy:''].filter(Boolean).join('\n');
}
function showReceipt(){
 const r=state.receipt;if(!r)return;
 const printAllowed=devicePrinting()&&!r.refunded;
 if(printAllowed)packetCache={receipt:r,logo:''};
 showDialog('ໃບຮັບເງິນ',`${r.refunded?warn('ບິນນີ້ຄືນເງິນແລ້ວ'):''}<pre class="receipt">${esc(receiptBody(r))}</pre><div class="wrap">${printAllowed&&navigator.share?button('ສົ່ງໄປ Supson Print','share','primary','print',r.logoUrl?'disabled':''):''}${printAllowed?button('ສຳເນົາ (ແອັບເກົ່າ, ບໍ່ມີໂລໂກ້)','copy','ghost'):''}</div><p id="receipt-status" role="status" class="muted"></p>`);
 if(printAllowed)preparePacketLogo(r,'share');
}
async function continuePayment(selectedBill,discount){
 mutationHint();
 if(!state.detail||!activeLines().length)return;
 const id=state.detail.ticket.id;
 if(state.checkoutRun&&state.checkoutRun.id!==id)throw new Error('ຍັງມີບິນອື່ນລໍຖ້າກວດສອບຢູ່ໃນເຄື່ອງນີ້.');
 if(selectedBill&&state.checkoutRun?.bill?.id&&selectedBill!==state.checkoutRun.bill.id)throw new Error('ມີບິນແຍກອື່ນທີ່ລໍຢືນຢັນໃນເຄື່ອງນີ້.');
 const lines=activeLines().map(x=>({id:x.id,quantity:x.quantity,name:x.productNameSnapshot===x.variantNameSnapshot?x.productNameSnapshot:x.productNameSnapshot+' · '+x.variantNameSnapshot}));
 const candidates=state.detail.bills?.filter(x=>!x.settled&&!x.refunded&&(x.status==='DRAFT'||x.status==='ISSUED'))||[];
 const existing=selectedBill?candidates.find(x=>x.id===selectedBill):candidates.length===1?candidates[0]:null;
 if(candidates.length>1&&!selectedBill&&!state.checkoutRun)throw new Error('ເລືອກບິນແຍກທີ່ຈະຮັບເງິນ.');
 const run=state.checkoutRun??{id,key:uid(),payKey:uid(),lines,order:state.detail.order.id,bill:existing,discount};
 if(!run.bill&&!state.demo){
  if(state.detail.bills.some(x=>x.status!=='VOIDED')&&!state.checkoutRun)throw new Error('ບິນນີ້ມີລາຍການຄິດເງິນແລ້ວ. ກວດກ່ອນຮັບຊ້ຳ.');
  storeCheckout(run);
  run.bill=await orgQuery('/orders/'+run.order+'/bills',{method:'POST',key:run.key,body:{items:run.lines.map(x=>({orderItemId:x.id,quantity:x.quantity})),...(run.discount?{discount:run.discount}:{})}});
  storeCheckout(run);
 }
 if(state.demo&&!run.bill)run.bill={id:uid(),status:'ISSUED',total:decimal(activeLines().reduce((a,x)=>a+scaledProduct(x.unitPrice,x.quantity),0n)),currency:currency(),number:'DEMO RECEIPT'};
 if(run.bill.status==='VOIDED')throw new Error('ບິນນີ້ຖືກຍົກເລີກ.');
 storeCheckout(run);
 const frozen=run.payment;const free=micros(run.bill.total)===0n;
 const defaultMethod=frozen?(frozen.tenders.length===2?'MIXED':(frozen.tenders[0]?.method||'CASH')):'CASH';
 showDialog('ຮັບເງິນ',`<form data-form="pay">
 <p>${esc(name(state.detail.ticket))} ${run.bill.number?' · '+esc(run.bill.number):''}</p><p class="total">${esc(money(run.bill.total,run.bill.currency))}</p>
 ${frozen?warn('ມີການຮັບເງິນຄ້າງ. ສືບຕໍ່ດ້ວຍຍອດເດີມ; ຢ່າຮັບເງິນອີກ.') :''}
 <fieldset ${free?'hidden':''} ${frozen||free?'disabled':''}>${choose('ວິທີຈ່າຍ','pay-method',['CASH','TRANSFER','MIXED'].map(id=>({id,name:paymentLabels(id)})),defaultMethod)}
 <label id="cash-input" hidden>ຍອດສົດ (₭)<input name="cashAmount" inputmode="decimal" maxlength="20" pattern="[0-9]+([.][0-9]{1,6})?" value="${esc(frozen?.tenders.find(t=>t.method==='CASH')?.amount||'')}"></label>
 <p id="mixed-balance" hidden role="status"></p>
 <label id="transfer-confirm" class="check-row" hidden><input name="transferConfirmed" type="checkbox" ${frozen?.transferConfirmed?'checked':''}> ກວດເງິນໂອນເຂົ້າແລ້ວ</label>
 </fieldset>${!state.demo&&!(state.detail.bills||[]).filter(x=>x.status!=='VOIDED').some(x=>x.id!==run.bill.id)&&!frozen?button('ເບິ່ງໃບແຈ້ງຍອດ','preview-bill','ghost','print'):''}${free?'<p>ບິນຟຣີ ບໍ່ຕ້ອງຮັບເງິນ.</p>':''}${formWarning}<button type="submit" class="btn primary">${frozen?'ສືບຕໍ່':free?'ຢືນຢັນບິນຟຣີ':'ຢືນຢັນຮັບເງິນ'}</button></form>`);
 syncTenderControls(el('pay-method'));
}
function syncTenderControls(select){
 if(!select)return;
 const method=select.value, mixed=method==='MIXED', transfer=method!=='CASH';
 el('cash-input').hidden=!mixed;el('mixed-balance').hidden=!mixed;
 el('cash-input').querySelector('input').required=mixed&&!select.disabled;
 el('transfer-confirm').hidden=!transfer;
 const checkbox=el('transfer-confirm').querySelector('input');
 checkbox.required=transfer&&!select.disabled;
 if(!transfer)checkbox.checked=false;
 if(mixed)showMixedBalance(el('cash-input').querySelector('input'));
}
function showMixedBalance(input){
 const p=el('mixed-balance');if(!p||!state.checkoutRun)return;
 try{
  const remaining=micros(state.checkoutRun.bill.total)-micros(input.value);
  p.textContent=remaining>0n?'ໂອນ: '+describeMoney(decimal(remaining)):'ຍອດສົດຕ້ອງໜ້ອຍກວ່າຍອດລວມ';
 }catch{p.textContent='ໃສ່ຍອດສົດເພື່ອຄິດຍອດໂອນ';}
}
async function recordPayment(data){
 mutationHint();
 const run=state.checkoutRun;if(!run?.bill||state.detail?.ticket.id!==run.id)throw new Error('ບໍ່ພົບບິນທີ່ລໍຖ້າ');
 let bill=run.bill;
 let receipt=null;
 if(!run.payment){
  const method=el('pay-method').value;
  const transferConfirmed=data.has('transferConfirmed');
  if(method!=='CASH'&&!transferConfirmed)throw new Error('ກວດຍອດໂອນເຂົ້າກ່ອນ.');
  const total=micros(bill.total);
  const cash=method==='CASH'?total:method==='MIXED'?micros(String(data.get('cashAmount')||'')):0n;
  if(method==='MIXED'&&(cash<=0n||cash>=total))throw new Error('ໃສ່ຍອດສົດນ້ອຍກວ່າຍອດບິນ ແລະຫຼາຍກວ່າ 0.');
  run.payment={tenders:total===0n?[]:[...(method==='TRANSFER'?[]:[{method:'CASH',amount:decimal(cash)}]),...(method==='CASH'?[]:[{method:'TRANSFER',amount:decimal(total-cash)}])],transferConfirmed};
  storeCheckout(run);
 }
 if(!state.demo){
   if(bill.status==='DRAFT'){
    const latest=await readDetail(run.id);const fresh=latest.bills.find(x=>x.id===bill.id);
    if(!fresh||fresh.status==='VOIDED')throw new Error('ບິນບໍ່ພ້ອມຮັບເງິນ.');
    bill=fresh.status==='DRAFT'?await orgQuery('/bills/'+bill.id+'/issue',{method:'POST'}):fresh;
    run.bill=bill;storeCheckout(run);
   }
   // Edge staging opens a fresh PostgreSQL connection. Keep the same saved
   // idempotency key and give this one settlement request time to finish.
   const result=await orgQuery('/bills/'+bill.id+'/payments',{
    method:'POST',key:run.payKey,body:run.payment,
    ...(edgeIdentity?{signal:AbortSignal.timeout(40000)}:{})
   });
   receipt=result.receipt??await orgQuery('/bills/'+bill.id+'/receipt');
 }else receipt={ticketId:run.id,number:bill.number,label:name(state.detail.ticket),total:bill.total,currency:bill.currency,lines:run.lines,tenders:run.payment.tenders};
 if(!state.demo)await getPrintPermission();
 setReceipt({...receipt,id:run.id});
 storeCheckout(null);
 if(!state.demo)state.detail=await readDetail(run.id);
 state.notice='ບັນທຶກຮັບເງິນແລ້ວ';announce(state.notice);render();showReceipt();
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
  case 'manage-menu':await showManageMenu();break;
  case 'edit-product':showEditProduct(id);break;
  case 'routing':await showRouting();break;
  case 'vat':await showVat();break;
  case 'stock':await showStock();break;
  case 'count-stock':await showCountSetup();break;
  case 'new-warehouse':showDialog('ເພີ່ມສາງ',`<form data-form="new-warehouse"><label>ຊື່ສາງ<input name="name" required maxlength="100"></label><label>ລະຫັດ<input name="code" required maxlength="32" pattern="[a-zA-Z0-9]+" placeholder="MAIN"></label>${formSubmit()}</form>`);break;
  case 'loyverse':showLoyverse();break;
  case 'reports':await showReports();break;
  case 'receipts':await showReceiptHistory();break;
  case 'open-receipt':await openReceipt(id);break;
  case 'refund':await showRefund(id);break;
  case 'discount-bill':showDiscount();break;
  case 'split-bill':showSplitBill();break;
  case 'cancel-dish':showCancelDish(id);break;
  case 'day-close':await showDayClose();break;
  case 'cash-move':showCashMove();break;
  case 'close-form':showCloseForm();break;
  case 'demo':await demoSetup();break;
  case 'venue-reload':await loadOrganizations();break;
  case 'invite-existing':inviteView='existing';render();break;
  case 'invite-new':inviteView='new';render();break;
  case 'invite-signout':await call('/auth/logout',{method:'POST'});state.user=null;inviteView='existing';render();break;
  case 'invite-exit':{
   inviteToken=null;inviteView=null;render();
   if(state.user&&!state.orgs.length)await loadOrganizations();break;
  }
  case 'staff':await openStaff();break;
  case 'staff-back':{
   staffData=null;inviteLink='';state.tab='tickets';
   if(state.location)await openTab(permittedTab('tickets')?'tickets':'kitchen');
   else await chooseOrg(state.org.id);
   break;
  }
  case 'staff-assign':await showAssignments(id);break;
  case 'staff-deactivate':confirmDeactivate(id);break;
  case 'receipt-settings':await showReceiptSettings();break;
  case 'staff-role':showRole();break;
  case 'staff-location':showLocation();break;
  case 'staff-menu':showMenuSetup();break;
  case 'staff-station':showStationSetup();break;
  case 'staff-invite':showCreateInvite();break;
  case 'invite-copy':await copyInvite();break;
  case 'invite-revoke':showRevokeInvite(id);break;
  case 'designate-print':await showDesignatePrinter();break;
  case 'print-device':switchPrinting();break;
  case 'preview-bill':showBillPreview();break;
  case 'share-preview':{
   if(devicePrinting()&&navigator.share&&receiptPreview){
    try{await navigator.share({title:'Supson POS · NOT PAID',text:printPacket(receiptPreview,{preview:true})});}
    catch(e){if(e.name!=='AbortError')el('receipt-status').textContent='ສົ່ງບໍ່ສຳເລັດ.';}
   }
   break;
  }
  case 'settings':showDialog('ການຕັ້ງຄ່າ',`<div class="stack"><p>${esc(state.location?.name||state.user?.email||'Supson')}</p><p>iPhone: Safari → Share → Add to Home Screen.</p>${!state.demo&&state.location&&state.printer?.canPrint&&can('payments.create')&&/Android/i.test(navigator.userAgent)?button(devicePrinting()?'ປິດການພິມໃນເຄື່ອງນີ້':'ໃຊ້ເປັນເຄື່ອງພິມ','print-device','ghost','print'):''}${state.demo?'':(state.org?.isOwner?button('ຈັດການທີມແລະສາຂາ','staff','primary'):'')+button('ປ່ຽນຮ້ານ/ສາຂາ','switch-venue','ghost')}${button('ອອກຈາກລະບົບ','logout','danger')}</div>`);break;
  case 'switch-venue':state.navEpoch++;state.org=null;state.location=null;state.finance=null;state.printer=null;write('venue',null);render();break;
  case 'logout':
   if(!state.demo){await call('/auth/logout',{method:'POST'});if(state.location)clearLocalDraft(draftScope());}
   write('venue',null);stateSimple({...blankData(),user:null,demo:false,first:false,org:null,location:null,tab:'tickets',cart:new Map(),edit:null,receipt:null,ticketRun:null,checkoutRun:null,err:'',search:'',stationFilter:''});render();break;
  case 'dialog-close':el('dialog').close();break;
  case 'nav':await openTab(id);break;
  case 'new':if(!state.ticketRun&&state.edit){state.cart.clear();state.edit=null;}await openTab('menu');break;
  case 'reload':state.pageErr='';await refresh();render();break;
  case 'open':state.detail=await readDetail(id);render();break;
  case 'detail-back':await openTab(state.tab);break;
  case 'menu-back':state.detail=state.edit;state.edit=null;state.tab='tickets';render();break;
  case 'edit-menu':if(!state.edit&&state.cart.size)throw new Error('ບັນທຶກອໍເດີຮ່າງກ່ອນເພີ່ມໃສ່ບິນອື່ນ.');if(state.ticketRun)throw new Error('ສືບຕໍ່ບັນທຶກອໍເດີເກົ່າກ່ອນ');state.edit=state.detail;state.cart.clear();await openTab('menu',true);break;
  case 'category':state.cat=id;render();break;
  case 'add':case 'remove':{
   if(state.ticketRun)return;
   const old=state.cart.get(id);const product=state.catalog.find(x=>x.id===id);
   if(action==='add'&&product?.modifiers?.length&&!node.closest('.counter')){showLineOptions(product);break;}
   const p=old||product;if(!p||p.soldOut)return;
   const q=(old?.qty||0)+(action==='add'?1:-1);
   if(q>99){announce('ສູງສຸດ 99 ຕໍ່ລາຍການ');return;}
   if(q<=0)state.cart.delete(id);else state.cart.set(id,{...p,cartId:id,qty:q});persistDraft();render();
   const next=[...document.querySelectorAll('[data-action="'+action+'"]')].find(x=>x.dataset.id===id);next?.focus({preventScroll:true});break;
  }
  case 'save-order':await modalOrder();break;
  case 'edit-cart-line':{const line=state.cart.get(id);if(line)showLineOptions(state.catalog.find(p=>p.id===line.id)||line,line);break;}
  case 'edge-setup':
   if(!edgeIdentity?.mayBootstrap)break;
   showDialog('ຕັ້ງຮ້ານທົດລອງ', `<form data-form="edge-setup"><label>ຊື່ຂອງເຈົ້າ<input name="name" required maxlength="120"></label><label>ຊື່ຮ້ານທົດລອງ<input name="shop" required maxlength="120"></label><label>ລະຫັດຕັ້ງຄ່າ<input name="setupToken" type="password" required minlength="32" maxlength="256" autocomplete="off"></label>${formWarning}<button type="submit" class="btn primary">ສ້າງຮ້ານທົດລອງ</button></form>`);
   break;
  case 'enable-ready-alert':await enableReadyAlerts();break;
  case 'view-cart':{const c=el('cart-summary');c?.focus({preventScroll:true});c?.scrollIntoView({block:'center',behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth'});break;}
  case 'rename':
   showDialog('ປ່ຽນຊື່ Ticket',`<form data-form="rename"><label>ຊື່ Ticket<input name="label" required maxlength="72" value="${esc(name(state.detail.ticket))}"></label><div class="banner error" data-form-error role="alert" hidden></div><button type="submit" class="btn primary">ບັນທຶກຊື່</button></form>`);break;
  case 'dispatch':
   showDialog('ສົ່ງຄົວ',`<form data-form="dispatch"><p>ສົ່ງລາຍການໃໝ່ຕາມໝວດເມນູ.</p><div class="banner error" data-form-error role="alert" hidden></div><button type="submit" class="btn primary">ຢືນຢັນສົ່ງຄົວ</button></form>`);break;
  case 'transition':await updateKitchen(id,node.dataset.next,node.dataset.qty);break;
  case 'k-more':await getKitchen(true);render();break;
  case 'prepare-pay':await continuePayment(id);break;
  case 'receipt':showReceipt();break;
  case 'close-paid':await closePaid();break;
  case 'share':{
   if(!devicePrinting()||!navigator.share||!state.receipt||state.receipt.refunded)return;
   const data={title:'Supson POS receipt',text:printPacket(state.receipt)};
   try{await navigator.share(data);el('receipt-status').textContent='ສົ່ງແລ້ວ, ລໍຖ້າກົດພິມໃນ Supson Print.';}
   catch(e){if(e.name!=='AbortError')el('receipt-status').textContent='ສົ່ງບໍ່ສຳເລັດ. ລອງກົດສຳເນົາໃບບິນ.';}
   break;
  }
  case 'copy':{
   if(!devicePrinting()||!state.receipt||state.receipt.refunded)return;
   try{await navigator.clipboard.writeText(printPacket(state.receipt,{legacy:true}));el('receipt-status').textContent='ສຳເນົາແລ້ວ. ວາງໃນ Supson Print.';}
   catch{document.querySelector('.receipt-copy')?.remove();const input=document.createElement('textarea');input.readOnly=true;input.rows=5;input.className='receipt-copy';input.setAttribute('aria-label','ຂໍ້ຄວາມໃບບິນ Supson Print');input.value=printPacket(state.receipt,{legacy:true});el('receipt-status').textContent='ຄັດລອກຂໍ້ຄວາມທີ່ເລືອກນີ້ໄດ້.';el('receipt-status').after(input);input.focus();input.select();}
   break;
  }
 }
}
app.addEventListener('click',async e=>{
 const node=e.target.closest('[data-action]');if(!node||state.busy||node.disabled)return;
 const action=node.dataset.action;
 const ephemeral=['settings','dialog-close','category','add','remove','rename','receipt','share','share-preview','copy','view-cart'].includes(action);
 if(!ephemeral){state.busy=true;node.disabled=true;}
 try{await perform(action,node);}
 catch(e){state.pageErr=describe(e);announce(state.pageErr);if(!currentPage())render();else{let box=currentPage().querySelector('[data-form-error]');if(box){box.hidden=false;box.textContent=state.pageErr;}}}
 finally{if(!ephemeral){state.busy=false;node.disabled=false;}}
});
app.addEventListener('input',e=>{if(e.target.id==='query'){state.search=e.target.value;el('ticket-results').innerHTML=ticketRows();}if(e.target.matches('[data-form=save-order] [name=label]')){state.draftLabel=e.target.value;persistDraft();}if(e.target.name==='cashAmount')showMixedBalance(e.target);});
app.addEventListener('change',async e=>{
 if(state.busy)return;
 const {id,value}=e.target;
 try{
 if(id==='order-type'){state.orderType=value;persistDraft();}
 if(id==='pay-method')syncTenderControls(e.target);
 if(id==='discount-type'){const amount=document.querySelector('[data-form=discount-bill] [name=discount]');amount.required=value!=='COMP';amount.closest('label').hidden=value==='COMP';}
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
   case 'login':{const account=await call('/auth/login',{method:'POST',body:edgeIdentity?{}:{email:String(dat.get('email')).trim(),password:String(dat.get('password'))}});state.user=account.user;state.err='';await loadOrganizations();break;}
   case 'edge-setup':{
    if(!edgeIdentity?.mayBootstrap)throw new Error('Cloudflare Access administrator required');
    const email=edgeIdentity.email,name=String(dat.get('name')).trim(),shop=String(dat.get('shop')).trim();
    const bootstrapToken=String(dat.get('setupToken'));
    await call('/platform/bootstrap-admin',{method:'POST',body:{email,name,bootstrapToken}}).catch(e=>{if(e.code!=='bootstrap_locked')throw e;});
    await call('/auth/login',{method:'POST',body:{}});
    const made=await call('/platform/organizations',{method:'POST',body:{name:shop,slug:'supson-staging-'+uid().replaceAll('-','').slice(0,12),ownerEmail:email,ownerName:name}});
    const token=new URLSearchParams(new URL(made.ownerInvitation.url).hash.slice(1)).get('token');
    await call('/auth/accept-invitation',{method:'POST',body:{token,email,name}});
    location.reload();
    break;
   }
   case 'accept-invite':
   case 'accept-existing':await acceptInvite(form,dat);break;
   case 'staff-assign':await saveAssignments(form,dat);break;
   case 'staff-deactivate':{
    if(!dat.has('confirmed'))throw new Error('ຢືນຢັນກ່ອນ.');
    await orgQuery('/employees/'+encode(form.dataset.id)+'/deactivate',{method:'POST'});
    state.notice='ປິດບັນຊີແລ້ວ';await refreshStaff();break;
   }
   case 'designate-print':{
    await orgQuery(branchPath()+'/receipt-printer',{method:'PUT',body:{employeeId:el('printer-employee').value||null}});
    await showDesignatePrinter();announce('ບັນທຶກສິດພິມແລ້ວ');break;
   }
   case 'receipt-settings':{
    const logo=datString(dat,'logo');
    if(logo&&!/^\/pos\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_.-]+\.(?:png|jpg|jpeg|webp|svg)$/i.test(logo))throw new Error('ໃສ່ທີ່ຢູ່ໂລໂກ້ພາຍໃນ /pos/ ເທົ່ານັ້ນ.');
    const result=await orgQuery('/organization',{method:'PATCH',body:{receiptPhone:datString(dat,'phone')||null,receiptLogoUrl:logo||null,version:Number(form.dataset.version)}});
    state.shop={phone:result.receiptPhone,logoUrl:result.receiptLogoUrl};
    await showReceiptSettings();announce('ບັນທຶກແລ້ວ');break;
   }
   case 'staff-create-invite':await createStaffInvite(dat);break;
   case 'staff-create-role':await createTeamRole(dat);break;
   case 'staff-create-location':await createStaffLocation(dat);break;
   case 'staff-create-menu':await createMenuSetup(dat);break;
   case 'staff-create-station':await createStationSetup(dat);break;
   case 'staff-revoke-invite':await revokeStaffInvite(form.dataset.id);break;
   case 'line-options':saveLineOptions(form,dat);break;
   case 'save-order':{const base=state.edit;
    await saveOrder({...(base?{id:base.ticket.id,order:base.order.id}:{label:validateLabel(String(dat.get('label')||''))}),key:uid(),orderType:state.orderType,send:dat.has('send'),dispatchKey:uid(),lines:[...state.cart.values()].map(x=>({...x,key:uid()}))});break;}
   case 'rename':{
    mutationHint();const d=state.detail.ticket;const label=validateLabel(String(dat.get('label')||''));
    if(state.demo){const row=demo.tickets.find(t=>t.id===d.id);row.label=label;row.version++;demo.jobs.filter(j=>j.ticketId===row.id).forEach(j=>{j.ticketLabel=label;});}
    else await orgQuery('/tickets/'+d.id,{method:'PATCH',body:{label,version:d.version}});
    state.detail=await readDetail(d.id);state.notice='ປ່ຽນຊື່ Ticket ແລ້ວ';render();break;
   }
   case 'dispatch':{
    const station='';
    const mapKey='dispatch:'+state.org.id+':'+state.detail.order.id+':'+station;
    const key=form.dataset.key||read(mapKey)||uid();
    form.dataset.key=key;if(!state.demo)write(mapKey,key);
    await dispatch(state.detail.order.id,station,key);
    if(!state.demo)write(mapKey,null);state.notice='ສົ່ງຄົວແລ້ວ';render();break;
   }
   case 'edit-product':await saveProduct(form,dat);break;
   case 'routing':{
    await orgQuery('/kitchen-routing',{method:'PUT',body:{locationId:state.location.id,categoryId:form.dataset.id,stationId:form.querySelector('select').value||null}});
    announce('ບັນທຶກສະຖານີແລ້ວ');await showRouting();break;
   }
   case 'vat':{
    const mode=el('vat-mode').value,ratePercent=datString(dat,'rate');
    if(['INCLUSIVE','EXCLUSIVE'].includes(mode)&&!ratePercent)throw new Error('ໃສ່ອັດຕາ VAT ທີ່ຢືນຢັນແລ້ວ.');
    await orgQuery('/catalog/vat-settings',{method:'POST',body:{mode,effectiveDate:datString(dat,'effectiveDate'),...(['INCLUSIVE','EXCLUSIVE'].includes(mode)?{ratePercent}:{})}});
    await showVat();announce('ບັນທຶກ VAT ແລ້ວ');break;
   }
   case 'stock-count':await prepareCount(dat);break;
   case 'post-count':if(dat.has('confirmed'))await postCount();break;
   case 'new-warehouse':await orgQuery('/warehouses',{method:'POST',body:{locationId:state.location.id,name:datString(dat,'name'),code:datString(dat,'code')}});await showCountSetup();break;
   case 'stock':await orgQuery('/catalog/stock-settings',{method:'PATCH',body:{enabled:dat.has('enabled')}});await showStock();announce('ບັນທຶກສະຕັອກແລ້ວ');break;
   case 'loyverse-preview':await previewLoyverse(dat.get('csvFile'));break;
   case 'loyverse-import':{
    if(!importRun||!dat.has('confirmed'))throw new Error('ກວດໄຟລ໌ແລະຢືນຢັນກ່ອນ.');
    const result=await orgQuery('/catalog/loyverse/import',{method:'POST',body:importRun});
    importRun=null;showDialog('ນຳເຂົ້າແລ້ວ',`<p>${esc(result.productsCreated??0)} ເມນູ · ${esc(result.variantsCreated??0)} ລາຍການ</p>`);break;
   }
   case 'reports':await showReports(datString(dat,'from'),datString(dat,'to'));break;
   case 'receipts-date':await showReceiptHistory(datString(dat,'businessDate'));break;
   case 'refund':{
    mutationHint();const body={reason:datString(dat,'reason'),confirmed:dat.has('confirmed')};
    await orgQuery('/bills/'+encode(form.dataset.id)+'/refund',{method:'POST',key:keyForForm(form,body),body});
    await showReceiptHistory();announce('ບັນທຶກຄືນເງິນແລ້ວ');break;
   }
   case 'discount-bill':showDiscount();break;
  case 'split-bill':await submitSplit(form,dat);break;
   case 'cancel-dish':await cancelDish(form,dat);break;
   case 'day-date':await showDayClose(datString(dat,'businessDate'));break;
   case 'cash-move':case 'close-form':await saveDayMutation(form.dataset.form,form,dat);break;
   case 'pay':await recordPayment(dat);break;
  }
 }catch(e){
  if(form.dataset.form==='save-order'&&state.ticketRun){state.pageErr=describe(e);state.tab='menu';render();}
  else if(form.dataset.form==='login'&&state.user){state.err=describe(e);render();}
  else formError(form,e);
 }finally{state.busy=false;if(b)b.disabled=false;}
});
function connection(){state.network=navigator.onLine;announce(state.network?'ເຊື່ອມຄືນແລ້ວ':'ຂາດການເຊື່ອມຕໍ່');if(!state.busy&&!currentPage()&&!app.contains(document.activeElement))render();}
window.addEventListener('online',connection);window.addEventListener('offline',connection);
window.addEventListener('hashchange',()=>{
 const next=takeInvitation();
 if(!next.token&&!next.error)return;
 inviteLink='';state.navEpoch++;
 inviteToken=next.token;
 inviteView=next.error?'invalid':state.user?'existing':'new';
 render();
});

setInterval(async()=>{
 if(state.tab==='staff'||inviteView||state.demo||!state.location||state.busy||currentPage()||document.hidden||!navigator.onLine||['menu'].includes(state.tab)||state.detail||state.kNext)return;
 const active=document.activeElement;
 if(app.contains(active)&&active.matches('input,button,select'))return;
 const epoch=state.navEpoch;
 try{if(['kitchen','ready'].includes(state.tab))await getKitchen();else await tickets();if(epoch===state.navEpoch){const kitchen=['kitchen','ready'].includes(state.tab);const box=el(kitchen?'kitchen-results':'ticket-results');if(box)box.innerHTML=kitchen?kitchenRows():ticketRows();}}catch{}
},5000);
async function boot(){
 try{const mode=await call('/auth/mode');if(mode?.mode==='CLOUDFLARE_ACCESS')edgeIdentity=mode;}catch{}
 state.first=false;render();
 try{const session=await call('/auth/session');if(session?.user){state.user=session.user;if(inviteView){if(inviteView==='new')inviteView='existing';render();}else await loadOrganizations();}}
 catch(e){if(e.status!==401&&e.status!==404){state.err=describe(e);render();}}
}
document.addEventListener('close',event=>{if(event.target.id==='dialog'&&inviteLink){inviteLink='';event.target.replaceChildren();}},true);
if('serviceWorker' in navigator&&window.isSecureContext)window.addEventListener('load',()=>navigator.serviceWorker.register('./sw.js').catch(()=>{}));

function invitationPage(){
 const existing=inviteView==='existing',complete=inviteView==='done',invalid=inviteView==='invalid';
 let fields='';
 if(complete)fields=`<section class="card login-form"><h2>ເປີດໃຊ້ບັນຊີແລ້ວ</h2><p>ຕອບຮັບຄຳເຊີນແລ້ວ. ${state.user?'ເປີດ Supson ເພື່ອເລືອກຮ້ານ.':'ເຂົ້າລະບົບດ້ວຍອີເມວຮັບຄຳເຊີນ.'}</p>${button(state.user?'ເປີດ Supson POS':'ໄປໜ້າເຂົ້າລະບົບ','invite-exit','primary')}</section>`;
 else if(invalid)fields=`<section class="card login-form"><h2>ລິ້ງຄຳເຊີນບໍ່ຖືກຕ້ອງ</h2><p>ໃຫ້ຜູ້ຈັດການສົ່ງລິ້ງທີ່ຄົບຖ້ວນໃຫ້ໃໝ່.</p>${button('ກັບໜ້າເຂົ້າລະບົບ','invite-exit','ghost')}</section>`;
 else {
  const signed=existing&&state.user;
  const instruction=edgeIdentity?'ໃຊ້ອີເມວດຽວກັບ Cloudflare Access.':existing?'ໃຊ້ອີເມວດຽວກັບທີ່ຜູ້ຈັດການສົ່ງຄຳເຊີນ.':'ຢືນຢັນອີເມວທີ່ຮັບຄຳເຊີນ ແລະສ້າງລະຫັດຜ່ານ.';
  fields=`<form class="card login-form" data-form="${existing?'accept-existing':'accept-invite'}"><h2>${existing?'ຕອບຮັບດ້ວຍບັນຊີເດີມ':'ສ້າງບັນຊີຈາກຄຳເຊີນ'}</h2><p>${instruction}</p><div class="banner error" data-form-error role="alert" hidden></div>
  ${edgeIdentity?`<p class="tag">${esc(edgeIdentity.email)}</p>`:signed?`<p class="tag">ບັນຊີປັດຈຸບັນ: ${esc(state.user.email)}</p>`:'<label>ອີເມວຮັບຄຳເຊີນ<input name="email" type="email" autocomplete="username" required></label>'}
  ${existing?'':'<label>ຊື່ທີ່ໃຊ້ໃນຮ້ານ<input name="name" autocomplete="name" maxlength="100" required></label>'}
  ${signed||edgeIdentity?'':`<label>ລະຫັດຜ່ານ<input name="password" type="password" autocomplete="${existing?'current-password':'new-password'}" minlength="${existing?8:12}" maxlength="128" required></label>`}
  ${existing||edgeIdentity?'':'<label>ຢືນຢັນລະຫັດຜ່ານ<input name="password-confirm" type="password" autocomplete="new-password" minlength="12" maxlength="128" required></label>'}
  <button class="btn primary" type="submit">${existing?'ຕອບຮັບຄຳເຊີນ':'ສ້າງບັນຊີແລະຕອບຮັບ'}</button>
  <div class="wrap">${edgeIdentity?'':signed?button('ໃຊ້ບັນຊີອື່ນ','invite-signout','ghost'):button(existing?'ຂ້ອຍຍັງບໍ່ມີບັນຊີ':'ຂ້ອຍມີບັນຊີແລ້ວ',existing?'invite-new':'invite-existing','ghost')}${button('ຍົກເລີກ','invite-exit','ghost')}</div>
  </form>`;
 }
 return `<div class="shell">${brandHeader()}<main id="content" class="login-grid"><section class="card login-art"><img src="./icon.svg" alt=""><span class="eyebrow">STAFF INVITATION</span><h1>ຍິນດີຕ້ອນຮັບ</h1><p>ເຂົ້າຮ່ວມທີມລົງບັນຊີ Supson POS</p></section>${fields}</main><dialog id="dialog" aria-labelledby="dialog-title"></dialog></div>`;
}
async function acceptInvite(form,data){
 mutationHint();
 if(!inviteToken)throw new Error('ບໍ່ພົບຄຳເຊີນ. ກະລຸນາເປີດລິ້ງຕົ້ນສະບັບໃໝ່.');
 const existing=form.dataset.form==='accept-existing';
 let email=edgeIdentity?.email??(existing&&state.user?state.user.email:String(data.get('email')||'').trim().toLowerCase());
 const password=String(data.get('password')||'');
 if(!email)throw new Error('ກະລຸນາພິມອີເມວຮັບຄຳເຊີນ');
 const body={token:inviteToken,email};
 if(edgeIdentity){
   const given=String(data.get('name')||state.user?.name||'').trim();if(given)body.name=given;
 }else if(existing){
   if(!state.user){const signed=await call('/auth/login',{method:'POST',body:{email,password}});state.user=signed.user;form.querySelector('[name=password]').value='';}
 }else{
   if(password!==data.get('password-confirm'))throw new Error('ລະຫັດຢືນຢັນບໍ່ກົງກັນ');
   const given=String(data.get('name')||'').trim();if(!given)throw new Error('ກະລຸນາໃສ່ຊື່ຂອງເຈົ້າ');
   body.name=given;body.password=password;
 }
 const res=await call('/auth/accept-invitation',{method:'POST',body});
 if(!res?.accepted)throw new Error('ຍັງບໍ່ຢືນຢັນການຕອບຮັບ. ກວດກັບຜູ້ຈັດການກ່ອນ.');
 inviteToken=null;inviteView='done';activatedEmail=res.user?.email||email;form.reset();
 announce('ຕອບຮັບຄຳເຊີນສຳເລັດ');render();
}
const staffTemplates=[
 {name:'Waiter',display:'ພະນັກງານເສີບ',description:'Open Tickets, send orders, and serve finished dishes; no payments.',permissions:['catalog.view','tickets.view','tickets.create','tickets.update','kitchen.dispatch','kitchen.view','kitchen.serve']},
 {name:'Kitchen',display:'ພະນັກງານຄົວ',description:'Kitchen display and preparation only; no payments.',permissions:['kitchen.view','kitchen.update']},
 {name:'Manager',display:'ຜູ້ຈັດການ',description:'Catalog, checkout, full refunds, daily close and reporting.',permissions:[]}
];
function staffPage(){
 return `<div class="shell">${brandHeader()}<main id="content" class="main"><section class="hero"><div><span class="eyebrow">STAFF SETUP</span><h1>ທີມງານ Supson</h1><p>${esc(state.org.name)} · ຈັດການສາຂາ, ບົດບາດ ແລະຄຳເຊີນ</p></div>${doodle(2)}</section>
 ${err(state.pageErr)}${note(state.notice)}<div class="toolbar">${button('ກັບຄືນ','staff-back','ghost','arrow')}${button('ສ້າງຄຳເຊີນ','staff-invite','primary','plus',staffRoles().length&&staffData?.locations?.length?'':'disabled')}${button('ເພີ່ມບົດບາດ','staff-role','ghost','plus')}${button('ເພີ່ມສາຂາ','staff-location','ghost','plus')}</div>${showStaff()}${shopSetupCard()}</main><dialog id="dialog" aria-labelledby="dialog-title"></dialog></div>`;
}
function staffRoles(){
 return (staffData?.roles??[]).filter(r=>!r.system&&!['owner','cashier'].includes(String(r.name).toLowerCase()));
}
function showStaff(){
 if(!staffData)return empty('ກຳລັງໂຫຼດທີມງານ','ລໍຖ້າລາຍຊື່ຈາກເຊີບເວີ.');
 const l=staffData.locations.length;
 const roles=staffRoles();
 return `<div class="staff-columns"><section class="card stack"><h2>ຄຳເຊີນພະນັກງານ</h2><p class="description muted">Supson ສ້າງລິ້ງໃຫ້ເຈົ້າສົ່ງແບບສ່ວນຕົວ; ບໍ່ສົ່ງອີເມວອັດຕະໂນມັດ.</p>
 ${(!l||!roles.length)?warn('ສ້າງສາຂາ ແລະຢ່າງນ້ອຍ 1 ບົດບາດກ່ອນເຊີນ.'):''}
 ${staffData.invites.length?staffData.invites.map(r=>`<div class="line"><div class="line-details"><strong>${esc(r.displayName||r.email)}</strong><br><small>${esc(r.email)} · ${esc(r.status)}</small></div>${r.status==='PENDING'?button('ຍົກເລີກ','invite-revoke','ghost','',`data-id="${esc(r.id)}"`):''}</div>`).join(''):'<p class="muted">ຍັງບໍ່ມີຄຳເຊີນ</p>'}
 </section><section class="card stack"><h2>ທີມປັດຈຸບັນ</h2><p class="muted">${l} ສາຂາ · ${roles.length} ບົດບາດໃຊ້ເຊີນໄດ້</p>
 ${staffData.employees.map(r=>`<div class="line"><strong>${esc(r.displayName)}</strong><small class="tag ${r.active?'good':''}">${r.active?'ໃຊ້ງານ':'ປິດ'}</small>${r.active&&r.userId!==state.user.id?`<div class="wrap">${button('ສິດ','staff-assign','ghost','edit',`data-id="${esc(r.id)}"`)}${button('ປິດ','staff-deactivate','danger','',`data-id="${esc(r.id)}"`)}</div>`:''}</div>`).join('')||'<p class="muted">ຍັງບໍ່ມີລາຍຊື່ພະນັກງານ</p>'}
 </section></div>`;
}
async function openStaff(){
 if(state.demo||!state.org?.isOwner)throw new Error('ສະເພາະເຈົ້າຂອງຮ້ານທີ່ຈັດການຄຳເຊີນໄດ້');
 state.tab='staff';state.pageErr='';state.notice='';staffData=null;render();
 try{await refreshStaff();}catch(e){state.pageErr=describe(e);render();}
}
async function refreshStaff(draw=true){
 const [locations,roles,employees,invites]=await Promise.all(['/locations','/roles','/employees','/staff-invitations'].map(path=>orgQuery(path)));
 staffData={locations:locations.filter(x=>x.active!==false),roles,employees,invites};if(draw)render();
}
const formWarning='<div class="banner error" data-form-error role="alert" hidden></div>';
function showCreateInvite(){
 const options=staffRoles().map(r=>({id:r.id,name:r.name}));if(!options.length||!staffData.locations.length)throw new Error('ເພີ່ມບົດບາດ ແລະສາຂາກ່ອນ');
 showDialog('ສ້າງຄຳເຊີນພະນັກງານ',`<form data-form="staff-create-invite"><label>ຊື່ພະນັກງານ<input name="displayName" autocomplete="off" required maxlength="100"></label><label>ອີເມວ<input name="email" type="email" autocomplete="off" required></label>
 ${checkboxes('ໜ້າທີ່','roleIds',options)}${choose('ສາຂາ','staff-location-id',staffData.locations,state.location?.id)}
 ${formWarning}<button type="submit" class="btn primary">ສ້າງລິ້ງຄຳເຊີນ</button></form>`);
}
async function createStaffInvite(data){
 mutationHint();const email=String(data.get('email')||'').trim(),displayName=String(data.get('displayName')||'').trim();
 const roleIds=data.getAll('roleIds'),loc=el('staff-location-id').value;
 if(!email||!displayName||!roleIds.length||!loc)throw new Error('ກວດໃຫ້ຄົບ: ຊື່, ອີເມວ, ສາຂາ ແລະບົດບາດ');
 const res=await orgQuery('/staff-invitations',{method:'POST',body:{email,displayName,locationIds:[loc],roleIds}});
 state.notice='ສ້າງຄຳເຊີນແລ້ວ';try{await refreshStaff(false);}catch{}
 render();
 const url=new URL(res.url,location.origin);
 if(url.origin!==location.origin||!['https:','http:'].includes(url.protocol)||url.username||url.password)throw new Error('ຕັ້ງຄ່າ URL ຄຳເຊີນໃຫ້ໃຊ້ origin ດຽວກັບ Supson.');
 const fragment=new URLSearchParams(url.hash.slice(1));
 const raw=fragment.get('token')||url.searchParams.get('token');
 if(!raw||!(/^[A-Za-z0-9_-]{32,256}$/.test(raw)))throw new Error('ລິ້ງຄຳເຊີນທີ່ server ສົ່ງມາບໍ່ຖືກຕ້ອງ.');
 // Only supply a same-origin /pos fragment link; never a token query.
 const safe=new URL('./',location.href);safe.search='';safe.hash=new URLSearchParams({token:raw}).toString();
 showDialog('ຄຳເຊີນພ້ອມສົ່ງ',`<div class="stack"><p>ສົ່ງລິ້ງນີ້ສ່ວນຕົວຫາ ${esc(res.email)}. ລິ້ງໃຊ້ໄດ້ຄັ້ງດຽວ ແລະຈະບໍ່ສະແດງອີກຫຼັງຈາກປິດ.</p><label>ລິ້ງຄຳເຊີນ<input id="invitation-link" type="text" readonly autocomplete="off"></label>
 ${button('ສຳເນົາລິ້ງ','invite-copy','primary')}<p id="invite-copy-state" aria-live="polite"></p></div>`);
 inviteLink=safe.href;el('invitation-link').value=inviteLink;
}
async function copyInvite(){
 if(!inviteLink)return;
 try{await navigator.clipboard.writeText(inviteLink);el('invite-copy-state').textContent='ສຳເນົາລິ້ງແລ້ວ.';}
 catch{el('invitation-link').select();el('invite-copy-state').textContent='ຄັດລອກລິ້ງຈາກຂໍ້ຄວາມທີ່ເລືອກ.';}
}
function showRole(){
 const used=new Set((staffData?.roles??[]).map(x=>x.name));
 const templates=staffTemplates.filter(r=>!used.has(r.name));
 if(!templates.length){showDialog('ບົດບາດພ້ອມແລ້ວ','<p>ມີທັງສາມບົດບາດແລ້ວ: ເສີບ, ຄົວ ແລະຜູ້ຈັດການ.</p>');return;}
 showDialog('ເພີ່ມບົດບາດພື້ນຖານ',`<form data-form="staff-create-role">${choose('ບົດບາດ','role-template',templates.map(x=>({id:x.name,name:x.display})))}<p class="description">ໃຫ້ສະເພາະສິດທີ່ຈຳເປັນ: ເສີບບໍ່ຮັບເງິນ, ຄົວເບິ່ງຄິວຄົວ, ຜູ້ຈັດການຮັບ ແລະຄືນເງິນໄດ້.</p>
 ${formWarning}<button type="submit" class="btn primary">ສ້າງບົດບາດ</button></form>`);
}
async function createTeamRole(){
 mutationHint();const template=staffTemplates.find(x=>x.name===el('role-template').value);
 if(!template)throw new Error('ເລືອກບົດບາດກ່ອນ');
 await orgQuery('/roles',{method:'POST',body:{name:template.name,description:template.description,permissionCodes:template.permissions}});
 state.notice='ເພີ່ມບົດບາດແລ້ວ';await refreshStaff();
}
function showLocation(){
 showDialog('ເພີ່ມສາຂາ',`<form data-form="staff-create-location"><label>ຊື່ສາຂາ<input name="name" required maxlength="100"></label><label>ລະຫັດສາຂາ<input name="code" required maxlength="32" pattern="[A-Za-z0-9]+" placeholder="MAIN"></label>
 ${formWarning}<button type="submit" class="btn primary">ສ້າງສາຂາ</button></form>`);
}
async function createStaffLocation(data){
 mutationHint();const name=String(data.get('name')||'').trim();if(!name)throw new Error('ກະລຸນາໃສ່ຊື່ສາຂາ');
 await orgQuery('/locations',{method:'POST',body:{name,code:String(data.get('code')||'').trim(),timezone:'Asia/Vientiane',defaultPaymentTiming:'POSTPAY'}});
 state.notice='ເພີ່ມສາຂາແລ້ວ';await refreshStaff();
}
function showRevokeInvite(id){
 const row=staffData?.invites.find(x=>x.id===id);if(!row||row.status!=='PENDING')return;
 showDialog('ຢືນຢັນຍົກເລີກຄຳເຊີນ',`<form data-form="staff-revoke-invite" data-id="${esc(id)}"><p>ລິ້ງຂອງ ${esc(row.email)} ຈະໃຊ້ບໍ່ໄດ້ອີກ.</p>${formWarning}<button type="submit" class="btn danger">ຍົກເລີກຄຳເຊີນ</button></form>`);
}
async function revokeStaffInvite(id){
 mutationHint();await orgQuery('/staff-invitations/'+encodeURIComponent(id),{method:'DELETE'});
 state.notice='ຍົກເລີກຄຳເຊີນແລ້ວ';await refreshStaff();
}

function shopSetupCard(){
 return `<section class="card stack shop-setup"><h2>ກຽມເມນູ ແລະຄົວ</h2><p class="description muted">ຕັ້ງຄ່າລາຍການແທ້ຂອງຮ້ານ. ບໍ່ມີຂໍ້ມູນ Demo.</p><div class="wrap">${button('ເພີ່ມເມນູລາຄາກີບ','staff-menu','primary','menu',state.org.baseCurrency==='LAK'?'':'disabled')}${button('ເພີ່ມສະຖານີຄົວ','staff-station','ghost','kitchen',staffData?.locations?.length?'':'disabled')}</div></section>`;
}
function showMenuSetup(){
 showDialog('ເພີ່ມເມນູລາຄາກີບ',`<form data-form="staff-create-menu"><label>ຊື່ໝວດ<input name="category" required maxlength="72"></label><label>ຊື່ອາຫານ<input name="name" required maxlength="100"></label><label>ລາຄາຕໍ່ຈານ (₭)<input name="price" inputmode="numeric" required maxlength="12" pattern="[0-9]+"></label><label class="check-row"><input name="taxable" type="checkbox"> ຄິດ VAT</label>
 ${formWarning}<button class="btn primary" type="submit">ບັນທຶກເມນູ</button></form>`);
}
const sameName=(a,b)=>a.normalize('NFC').trim().toLowerCase()===b.normalize('NFC').trim().toLowerCase();
function uniqueRecord(rows,predicate){
 const hits=rows.filter(predicate);
 if(hits.length>1)throw new Error('ພົບຂໍ້ມູນຊ້ຳ. ກວດເມນູກ່ອນບັນທຶກ.');
 if(hits[0]?.active===false)throw new Error('ພົບຂໍ້ມູນຊື່ດຽວກັນທີ່ປິດຢູ່. ບໍ່ໄດ້ສ້າງຊ້ຳ.');
 return hits[0];
}
async function createMenuSetup(data){
 mutationHint();
 if(!can('catalog.manage')||state.org.baseCurrency!=='LAK')throw new Error('ຕ້ອງມີສິດຈັດເມນູ ແລະຮ້ານຕ້ອງໃຊ້ LAK.');
 const category=String(data.get('category')||'').normalize('NFC').trim();
 const name=String(data.get('name')||'').normalize('NFC').trim();
 const price=String(data.get('price')||'').trim();
 if(!category||!name||!/^\d{1,12}$/.test(price)||BigInt(price)<1n)throw new Error('ກວດຊື່ໝວດ, ຊື່ອາຫານ ແລະລາຄາເປັນກີບ.');
 const get=(path)=>orgQuery('/catalog/'+path);
 const post=(path,body)=>orgQuery('/catalog/'+path,{method:'POST',body});
 const [cats,units,lists,products]=await Promise.all([get('categories?search='+encodeURIComponent(category)),get('units'),get('price-lists'),get('products?search='+encodeURIComponent(name))]);
 let cat=uniqueRecord(cats,x=>sameName(x.name,category));
 let product=uniqueRecord(products,x=>sameName(x.name,name));
 if(product&&(!cat||product.categoryId!==cat.id))throw new Error('ພົບເມນູຊື່ນີ້ໃນອີກໝວດ. ໃຊ້ຊື່ອື່ນ.');
 let unit=uniqueRecord(units,x=>x.code.toUpperCase()==='DISH');
 let list=uniqueRecord(lists,x=>x.default&&x.active&&x.currency==='LAK');
 let variant=product?uniqueRecord(await get('variants?productId='+encodeURIComponent(product.id)),x=>sameName(x.name,name)):null;
 if(list&&variant){
  const old=(await get('price-list-items?priceListId='+encodeURIComponent(list.id))).find(x=>x.variantId===variant.id);
  if(old){if(old.active&&micros(old.price)===micros(price)){state.notice='ເມນູນີ້ພ້ອມຂາຍແລ້ວ: '+name;render();return;}throw new Error('ເມນູນີ້ມີລາຄາຢູ່ແລ້ວ. ການເພີ່ມເມນູບໍ່ປ່ຽນລາຄາເກົ່າ.');}
 }
 // Look up each named record before creating; retrying an interrupted setup
 // can recover already saved pieces without repeating successful writes.
 if(!cat)cat=await post('categories',{name:category});
 if(!unit&&!variant)unit=await post('units',{code:'DISH',name:'ຈານ',symbol:'ຈານ',precision:0,quantityStep:'1'});
 if(!list)list=await post('price-lists',{name:'ລາຄາໜ້າຮ້ານ LAK',currency:'LAK',default:true});
 if(!product)product=await post('products',{name,categoryId:cat.id,type:'PREPARED',taxable:data.has('taxable'),trackInventory:false});
 if(!variant)variant=await post('variants',{name,productId:product.id,unitId:unit.id});
 await post('price-list-items',{priceListId:list.id,variantId:variant.id,price:BigInt(price).toString(),serviceChargeEligible:false});
 state.notice='ເມນູພ້ອມຂາຍ: '+name;render();
}
function showStationSetup(){
 if(!state.location&&!staffData?.locations?.length)throw new Error('ຕ້ອງສ້າງສາຂາກ່ອນ.');
 showDialog('ເພີ່ມສະຖານີຄົວ',`<form data-form="staff-create-station">${choose('ສາຂາ','setup-station-location',staffData?.locations??[state.location],state.location?.id)}<label>ຊື່ຄົວ<input name="name" required maxlength="72"></label><label>ລະຫັດຄົວ<input name="code" required pattern="[A-Za-z0-9]+" maxlength="32" placeholder="HOT"></label>${formWarning}<button class="btn primary" type="submit">ບັນທຶກສະຖານີ</button></form>`);
}
async function createStationSetup(data){
 mutationHint();
 const locationId=el('setup-station-location').value;
 const name=String(data.get('name')||'').trim();
 const code=String(data.get('code')||'').trim().toUpperCase();
 if(!can('kitchen.stations.manage')||!locationId||!name||!code)throw new Error('ກວດຊື່ຄົວ, ລະຫັດ ແລະສາຂາກ່ອນ.');
 const existing=uniqueRecord(await orgQuery('/kitchen-stations'),x=>x.locationId===locationId&&x.code===code);
 if(existing&&existing.name!==name)throw new Error('ລະຫັດຄົວນີ້ໃຊ້ແລ້ວ.');
 if(!existing)await orgQuery('/kitchen-stations',{method:'POST',body:{locationId,name,code}});
 state.notice='ສະຖານີຄົວພ້ອມໃຊ້: '+name;render();
}
function optionNames(item){
 const variants=item.modifierSnapshots??item.modifiers??[];
 return Array.isArray(variants)?variants.map(x=>typeof x==='string'?x:x?.name).filter(Boolean):[];
}
function draftScope(){
 return {organizationId:state.org?.id,userId:state.user?.id,locationId:state.location?.id};
}
function persistDraft(){
 if(state.demo||!state.location||state.edit||state.ticketRun)return;
 if(!state.cart.size&&!state.draftLabel){clearLocalDraft(draftScope());return;}
 writeLocalDraft(draftScope(),{label:state.draftLabel,orderType:state.orderType,items:[...state.cart.values()].map(r=>({
  productVariantId:r.id,quantity:String(r.qty),...(r.note?{note:r.note}:{}),...(r.modifierOptionIds?.length?{modifierOptionIds:r.modifierOptionIds}:{})
 }))});
}
async function restoreDraft(){
 const d=readLocalDraft(draftScope());if(!d)return;
 state.draftLabel=d.label;state.orderType=d.orderType;
 // Prices and eligibility must be refreshed from the API, never from the draft.
 try{await getMenu();}catch{return;}
 let skipped=0;
 for(const item of d.items){
  const product=state.catalog.find(p=>p.id===item.productVariantId&&!p.soldOut);
  if(!product){skipped++;continue;}
  const options=new Set(item.modifierOptionIds||[]);
  const configured=(product.modifiers||[]).filter(x=>options.has(x.id));
  if(configured.length!==options.size){skipped++;continue;}
  const row=makeLine(product,configured,item.note||'',Number(item.quantity));
  if(!Number.isInteger(row.qty)||row.qty<1||row.qty>99){skipped++;continue;}
  state.cart.set(row.cartId,row);
 }
 if(skipped)state.draftWarning='ມີລາຍການຮ່າງທີ່ຂາຍບໍ່ໄດ້ ຫຼືປ່ຽນເມນູ. ກວດອໍເດີກ່ອນສົ່ງ.';
}
function makeLine(p,configured,note,qty){
 const modifierOptionIds=configured.map(x=>x.id).sort();
 const price=decimal(micros(p.price)+configured.reduce((n,x)=>n+micros(x.price),0n));
 const cartId=!note&&!modifierOptionIds.length?p.id:JSON.stringify([p.id,modifierOptionIds,note]);
 return {...p,cartId,price,qty,note,modifierOptionIds,modifierNames:configured.map(x=>x.name)};
}
function showLineOptions(product,line){
 showDialog(product.name,`<form data-form="line-options" data-variant="${esc(product.id)}" data-line="${esc(line?.cartId||line?.id||'')}">
 ${product.modifiers?.length?`<fieldset><legend>ເພີ່ມ</legend>${product.modifiers.map(x=>`<label class="check-row"><input type="checkbox" name="choice" value="${esc(x.id)}" ${line?.modifierOptionIds?.includes(x.id)?'checked':''}> ${esc(x.name)} ${micros(x.price)>0n?' · '+esc(describeMoney(x.price)):''}</label>`).join('')}</fieldset>`:''}
 <label>ໝາຍເຫດ<textarea name="note" maxlength="250" rows="2">${esc(line?.note||'')}</textarea></label>${formWarning}<button type="submit" class="btn primary">ບັນທຶກ</button></form>`);
}
function saveLineOptions(form,data){
 if(state.ticketRun)return;
 const old=state.cart.get(form.dataset.line);const p=state.catalog.find(x=>x.id===form.dataset.variant);
 if(!p||p.soldOut)throw new Error('ລາຍການນີ້ຂາຍບໍ່ໄດ້');
 const choices=new Set(data.getAll('choice'));const configured=(p.modifiers||[]).filter(x=>choices.has(x.id));
 const row=makeLine(p,configured,String(data.get('note')||'').trim(),old?.qty||1);
 const other=state.cart.get(row.cartId);
 if(other&&row.cartId!==form.dataset.line)row.qty+=other.qty;
 if(row.qty>99)throw new Error('ສູງສຸດ 99 ຕໍ່ລາຍການ');
 if(old)state.cart.delete(form.dataset.line);
 state.cart.set(row.cartId,row);persistDraft();render();
}
let alertAudio;
async function enableReadyAlerts(){
 const AC=window.AudioContext||window.webkitAudioContext;
 if(AC){alertAudio??=new AC();await alertAudio.resume();playReadyTone();}
 navigator.vibrate?.(75);
 announce('ເປີດແຈ້ງເຕືອນຕອນແອັບເປີດຢູ່');
}
function playReadyTone(){
 if(alertAudio?.state!=='running')return;
 const t=alertAudio.currentTime;
 const wave=alertAudio.createOscillator(), gain=alertAudio.createGain();
 wave.frequency.setValueAtTime(700,t);wave.frequency.setValueAtTime(880,t+.1);
 gain.gain.setValueAtTime(.10,t);gain.gain.exponentialRampToValueAtTime(.001,t+.23);
 wave.connect(gain).connect(alertAudio.destination);wave.start(t);wave.stop(t+.24);
}
function notifyReady(items){
 const ready=items.filter(i=>i.status==='READY');
 const added=ready.filter(i=>!state.readySeen.has(i.id));
 for(const x of ready)state.readySeen.add(x.id);
 if(!state.readyInitialized){state.readyInitialized=true;return;}
 if(!added.length)return;
 announce('ມີອາຫານພ້ອມເສີບ');
 navigator.vibrate?.([100,60,100]);playReadyTone();
 if(state.tab!=='ready'){state.readyBadge=true;if(el('ready-next'))el('ready-next').textContent='ພ້ອມເສີບ · ໃໝ່';}
}
let pollingReady=false;
async function pollReady(){
 if(pollingReady||state.demo||!state.location||!can('kitchen.serve')||document.hidden||!navigator.onLine||inviteView)return;
 const org=state.org.id,locationId=state.location.id,who=state.user.id;
 pollingReady=true;
 try{
  const data=await orgQuery('/kitchen-jobs?'+new URLSearchParams({locationId}));
  if(state.org?.id===org&&state.location?.id===locationId&&state.user?.id===who)notifyReady(data.items);
 }catch{}finally{pollingReady=false;}
}
setInterval(pollReady,5000);

function managementBar(){
 return `<section class="card stack"><div class="wrap">${state.demo?'':[
 can('payments.create')?button('ໃບຮັບເງິນ','receipts','ghost','print')+button('ປິດຍອດ','day-close','ghost','check'):'',
 can('catalog.manage')?button('ຈັດເມນູ','manage-menu','ghost','menu')+button('ນຳເຂົ້າ CSV','loyverse','ghost')+button('ສະຕັອກ','stock','ghost'):'',
 can('kitchen.stations.manage')?button('ສົ່ງໄປສະຖານີ','routing','ghost','kitchen'):'',
 can('reports.view','payments.create')?button('ລາຍງານ','reports','ghost','tickets'):'',
 state.org?.isOwner?button('VAT','vat','ghost')+button('ຕັ້ງໃບບິນ','receipt-settings','ghost','print')+button('ສິດພິມ','designate-print','ghost','print')+button('ທີມງານ','staff','ghost'):''
 ].join('')}</div></section>`;
}
const encode=encodeURIComponent;
const branchPath=()=>'/locations/'+encode(state.location.id);
function today(){
 const tz=state.location?.timezone||'Asia/Vientiane';
 const parts=new Intl.DateTimeFormat('en-CA',{timeZone:tz,year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date());
 return ['year','month','day'].map(k=>parts.find(x=>x.type===k)?.value).join('-');
}
const selectedDate=()=>state.businessDate||today();
const dateInput=(value=selectedDate(),name='businessDate',label='ວັນທີ')=>`<label>${label}<input type="date" name="${name}" value="${esc(value)}" required></label>`;
const formSubmit=(label='ບັນທຶກ')=>formWarning+`<button type="submit" class="btn primary">${label}</button>`;
const amountInput=(name,label,value='',signed=false)=>`<label>${label}<input name="${name}" inputmode="decimal" maxlength="20" pattern="${signed?'-?':''}[0-9]+([.][0-9]{1,6})?" value="${esc(value)}" required></label>`;
const reasonInput=(required=false)=>`<label>ເຫດຜົນ<textarea rows="2" maxlength="500" name="reason" ${required?'required':''}></textarea></label>`;
const requireConfirm=(label='ຂ້ອຍກວດຂໍ້ມູນແລ້ວ')=>`<label class="check-row"><input name="confirmed" type="checkbox" required> ${label}</label>`;
const datString=(d,k)=>String(d.get(k)||'').trim();
const signedMicros=(v)=>String(v).startsWith('-')?-micros(String(v).slice(1)):micros(v);
const das=(amount)=>{const v=String(amount??'0');return v.startsWith('-')?'−'+describeMoney(v.slice(1)):describeMoney(v);};
function managerRequired(){if(!can('payments.create'))throw new ApiError('forbidden','',403);}
function keyForForm(form,body){
 const serialized=JSON.stringify(body);
 if(form.dataset.sameBody===serialized&&form.dataset.writeKey)return form.dataset.writeKey;
 form.dataset.sameBody=serialized;return form.dataset.writeKey=uid();
}
async function showReceiptHistory(date=selectedDate()){
 managerRequired();state.businessDate=date;
 const rows=await orgQuery(branchPath()+'/receipts?businessDate='+encode(date));
 showDialog('ໃບຮັບເງິນ',`<form data-form="receipts-date" class="inline-form">${dateInput(date)}${formSubmit('ຄົ້ນຫາ')}</form><div class="stack long-list">
 ${rows.map(r=>`<div class="line"><div><strong>${esc(r.ticketLabel||r.ticketNumber||r.billNumber)}</strong><br><small>${esc(r.billNumber)} · ${esc(das(r.total))}</small></div>${button('ເບິ່ງ','open-receipt','ghost','print',`data-id="${esc(r.billId)}"`)}${can('refunds.create','refunds.manage','payments.refund')&&!r.refunded&&r.status!=='REFUNDED'?button('ຄືນເງິນ','refund','danger','',`data-id="${esc(r.billId)}"`):''}</div>`).join('')||'<p>ບໍ່ພົບໃບຮັບເງິນ</p>'}</div>`);
}
async function openReceipt(id){
 await getPrintPermission();
 const r=await orgQuery('/bills/'+encode(id)+'/receipt');
 setReceipt({...r,id:r.ticketId});showReceipt();
}
async function showRefund(id){
 const bill=await orgQuery('/bills/'+encode(id)+'/receipt');
 showDialog('ຄືນເງິນເຕັມບິນ',`<form data-form="refund" data-id="${esc(id)}"><p>${esc(bill.billNumber)} · ${esc(das(bill.total))}</p>
 <p>${bill.tenders.map(x=>esc(paymentLabels(x.method)+': '+das(x.amount))).join(' · ')}</p>
 ${reasonInput(true)}${requireConfirm('ຢືນຢັນຄືນເຕັມບິນ')}${formSubmit('ຄືນເງິນ')}</form>`);
}
function showDiscount(){
 if(state.demo)throw new Error('ສ່ວນຫຼຸດໃຊ້ໃນໂໝດຮ້ານ.');
 showDialog('ສ່ວນຫຼຸດ',`<form data-form="discount-bill">${choose('ປະເພດ','discount-type',[{id:'AMOUNT',name:'ກີບ'},{id:'PERCENT',name:'ເປີເຊັນ'},{id:'COMP',name:'ຟຣີທັງບິນ'}])}
 ${amountInput('discount','ຈຳນວນ')}${reasonInput(true)}${formSubmit('ກວດຍອດ')}</form>`);
}
function showSplitBill(){
 if(state.demo)throw new Error('ການແຍກບິນມີໃນໂໝດຮ້ານ.');
 const lines=activeLines();
 if(!lines.length)return;
 showDialog('ແຍກເປັນ 2 ບິນ',`<form data-form="split-bill"><p>ໃສ່ຈຳນວນສຳລັບບິນ 1. ທີ່ເຫຼືອໄປບິນ 2.</p>${lines.map(x=>amountInput('line:'+x.id,esc(x.productNameSnapshot)+' · '+decimal(micros(x.quantity)),'0')).join('')}${formSubmit('ສ້າງ 2 ບິນ')}</form>`);
}
async function submitSplit(form,d){
 const first=[],second=[];
 for(const line of activeLines()){
  const qty=micros(line.quantity), taken=micros(datString(d,'line:'+line.id));
  if(taken>qty)throw new Error('ຈຳນວນເກີນທີ່ສັ່ງ.');
  if(taken)first.push({orderItemId:line.id,quantity:decimal(taken)});
  if(qty>taken)second.push({orderItemId:line.id,quantity:decimal(qty-taken)});
 }
 if(!first.length||!second.length)throw new Error('ໃຫ້ທັງສອງບິນມີລາຍການ.');
 const body={first,second};
 await orgQuery('/orders/'+encode(state.detail.order.id)+'/bills/split',{method:'POST',key:keyForForm(form,body),body});
 state.detail=await readDetail(state.detail.ticket.id);state.notice='ແຍກ 2 ບິນແລ້ວ';render();
}
function showCancelDish(id){
 const line=activeLines().find(x=>x.id===id);
 if(!line)return;
 showDialog('ຍົກເລີກຈານ',`<form data-form="cancel-dish" data-id="${esc(id)}"><p>${esc(line.productNameSnapshot)} · ${esc(decimal(micros(line.quantity)))}</p>${reasonInput(true)}${requireConfirm('ຢືນຢັນຍົກເລີກລາຍການນີ້')}${formSubmit('ຍົກເລີກຈານ')}</form>`);
}
async function cancelDish(form,d){
 mutationHint();const body={reason:datString(d,'reason'),confirmed:d.has('confirmed')};
 if(!state.demo)await orgQuery('/orders/'+encode(state.detail.order.id)+'/items/'+encode(form.dataset.id)+'/cancel',{method:'POST',key:keyForForm(form,body),body});
 else {const line=demo.items.find(x=>x.id===form.dataset.id);if(line)line.active=false;for(const item of demo.kItems.filter(x=>x.orderItemId===form.dataset.id))item.status='CANCELLED';}
 state.detail=await readDetail(state.detail.ticket.id);state.notice='ຍົກເລີກອາຫານແລ້ວ';render();
}
function metrics(rows){
 return `<dl class="metrics">${rows.map(([title,value])=>`<div><dt>${esc(title)}</dt><dd>${esc(value)}</dd></div>`).join('')}</dl>`;
}
async function showDayClose(date=''){
 managerRequired();
 const day=await orgQuery(branchPath()+'/day-close'+(date?'?businessDate='+encode(date):''));
 date=day.businessDate;state.businessDate=date;
 state.finance=day;
 const open=day.pendingTickets??[];
 const latest=day.corrections?.at(-1)||day.close;
 showDialog('ປິດຍອດປະຈຳມື້',`<form data-form="day-date" class="inline-form">${dateInput(date)}${formSubmit('ເບິ່ງ')}</form>
 ${metrics([['ເງິນທອນເລີ່ມ',das(day.openingCash)],['ເງິນເຂົ້າ / ອອກ',das(day.cashIn)+' / '+das(day.cashOut)],['ຮັບສົດ / ໂອນ',das(day.cashSales)+' / '+das(day.transferSales)],['ຄືນສົດ / ໂອນ',das(day.cashRefunds)+' / '+das(day.transferRefunds)],['ສົດທີ່ຄວນມີ',das(day.expectedCash)],['ໂອນທີ່ຄວນໄດ້',das(day.expectedTransfer)],['ບິນຈ່າຍ / ຄືນເງິນ',String(day.billCount)+' / '+String(day.refundCount)],['ບິນຄ້າງ',String(open.length)]])}
 ${open.length?warn(open.map(x=>x.label||x.number).join(' · ')):''}
 ${latest?metrics([['ສົດນັບ / ໂອນກວດ',das(latest.actualCash)+' / '+das(latest.actualTransfer)],['ຜົນຕ່າງສົດ / ໂອນ',das(latest.cashDifference)+' / '+das(latest.transferDifference)],['ຈຳນວນການແກ້ໄຂ',String(day.corrections?.length||0)]]):''}
 ${day.movements?.length?`<details><summary>ປະຫວັດເງິນເຂົ້າ/ອອກ</summary>${day.movements.map(x=>`<p class="small-note">${esc((({OPENING:'ເງິນທອນ',IN:'ເຂົ້າ',OUT:'ອອກ'})[x.kind]||x.kind)+' · '+das(x.amount)+' · '+(x.reason||''))}</p>`).join('')}</details>`:''}
 ${day.refunds?.length?`<details><summary>ປະຫວັດຄືນເງິນ</summary>${day.refunds.map(x=>`<p class="small-note">${esc((x.reason||'')+' · '+(x.createdAt||''))}</p>`).join('')}</details>`:''}
 ${day.corrections?.length?`<details><summary>ປະຫວັດແກ້ຍອດ</summary>${[day.close,...day.corrections].filter(Boolean).map(x=>`<p class="small-note">${esc(das(x.actualCash)+' / '+das(x.actualTransfer)+' · '+(x.reason||'')+' · '+(x.createdAt||''))}</p>`).join('')}</details>`:''}
 <div class="wrap">${!latest?button('ເງິນທອນ/ເຂົ້າ/ອອກ','cash-move','ghost','pay'):''}${button(latest?'ແກ້ຍອດ':'ຢືນຢັນປິດຍອດ','close-form','primary','check')}</div>`);
}
function showCashMove(){
 showDialog('ເຄື່ອນເງິນສົດ',`<form data-form="cash-move">${choose('ປະເພດ','cash-kind',[{id:'OPENING',name:'ເງິນທອນເລີ່ມມື້'},{id:'IN',name:'ເພີ່ມສົດ'},{id:'OUT',name:'ເອົາສົດອອກ'}])}
 ${amountInput('amount','ຈຳນວນ (₭)')}${reasonInput()}${requireConfirm()}${formSubmit()}</form>`);
}
function showCloseForm(){
 const day=state.finance;if(!day)return;
 const close=day.corrections?.at(-1)||day.close;
 showDialog(close?'ແກ້ຍອດປິດ':'ປິດຍອດ',`<form data-form="close-form">
 <p>${esc(day.businessDate)} · ${esc(state.location.name)}</p>
 ${amountInput('actualCash','ນັບເງິນສົດ (₭)',close?.actualCash)}
 ${amountInput('actualTransfer','ເງິນໂອນທີ່ກວດແລ້ວ (₭)',close?.actualTransfer,true)}
 ${reasonInput(!!close)}${requireConfirm()}${formSubmit(close?'ບັນທຶກການແກ້ໄຂ':'ປິດຍອດ')}</form>`);
}
async function saveDayMutation(kind,form,d){
 mutationHint();
 const reason=datString(d,'reason');
 const confirmed=d.has('confirmed');
 const selected=el('cash-kind')?.value;
 const extra=kind==='cash-move'?{kind:selected,amount:datString(d,'amount')}:{actualCash:datString(d,'actualCash'),actualTransfer:datString(d,'actualTransfer')};
 const path=kind==='cash-move'?'/cash-movements':state.finance?.close?'/day-close/corrections':'/day-close';
 if(kind==='cash-move'&&selected!=='OPENING'&&!reason)throw new Error('ໃສ່ເຫດຜົນການເຄື່ອນເງິນ.');
 if(kind==='close-form'&&!reason&&(signedMicros(extra.actualCash)!==signedMicros(state.finance.expectedCash)||signedMicros(extra.actualTransfer)!==signedMicros(state.finance.expectedTransfer)))throw new Error('ຍອດບໍ່ກົງ. ໃສ່ເຫດຜົນ.');
 const body={...extra,businessDate:state.finance.businessDate,confirmed,...(reason?{reason}:{})};
 await orgQuery(branchPath()+path,{method:'POST',key:keyForForm(form,body),body});
 await showDayClose(body.businessDate);
}

async function showManageMenu(){
 if(!can('catalog.manage')||state.demo)return;
 await getMenu();
 showDialog('ຈັດເມນູ',`<div class="stack"><div class="wrap">${button('ເພີ່ມເມນູ','staff-menu','primary','plus')}</div><div class="long-list">
 ${state.catalog.map(p=>`<div class="line"><div><strong>${esc(p.name)}</strong><br><small>${esc(das(p.price))} ${p.soldOut?'· ໝົດ':''}</small></div>${button('ແກ້','edit-product','ghost','edit',`data-id="${esc(p.id)}"`)}</div>`).join('')||'<p>ຍັງບໍ່ມີເມນູ</p>'}
 </div></div>`);
}
function showEditProduct(id){
 const p=state.catalog.find(x=>x.id===id), product=state.catalogRecords.find(x=>x.id===p?.productId);
 if(!p||!product)return;
 showDialog('ແກ້ເມນູ',`<form data-form="edit-product" data-id="${esc(id)}">
 <label>ຊື່<input name="name" value="${esc(product.name)}" maxlength="100" required></label>
 ${choose('ໝວດ','product-category',[{id:'',name:'ບໍ່ມີໝວດ'},...state.categories],product.categoryId||'')}
 ${amountInput('price','ລາຄາ (₭)',p.price)}
 <div class="wrap"><label class="check-row"><input name="soldOut" type="checkbox" ${product.soldOut?'checked':''}> ໝົດ</label>
 <label class="check-row"><input name="taxable" type="checkbox" ${product.taxable?'checked':''}> ຄິດ VAT</label>
 <label class="check-row"><input name="trackInventory" type="checkbox" ${product.trackInventory?'checked':''}> ນັບສະຕັອກ</label></div>
 <label>ຕົວເລືອກເພີ່ມ<textarea name="modifiers" rows="3" maxlength="1200" placeholder="ເພີ່ມໄຂ່ | 5000">${esc((product.modifiers||[]).map(x=>x.name+' | '+x.price).join('\n'))}</textarea></label>
 <small>ໃສ່ «ຊື່ | ລາຄາເພີ່ມ» ເທື່ອລະແຖວ; ໃສ່ 0 ຖ້າບໍ່ເສຍເງິນ.</small>${formSubmit()}</form>`);
}
async function saveProduct(form,d){
 const item=state.catalog.find(x=>x.id===form.dataset.id), p=state.catalogRecords.find(x=>x.id===item?.productId);
 const price=state.priceRecords?.find(x=>x.variantId===item?.id&&x.active);
 if(!p||!price)throw new Error('ເມນູຖືກປ່ຽນ. ເປີດໃໝ່.');
 const names=new Set();
 const modifiers=datString(d,'modifiers').split('\n').filter(x=>x.trim()).map(line=>{
  const [n,v='',...extra]=line.split('|');
  const name=n.trim(), amount=v.trim()||'0';
  if(!name||name.length>72||extra.length||names.has(name)||!/^[0-9]+([.][0-9]{1,6})?$/.test(amount))throw new Error('ຕົວເລືອກໃຫ້ໃສ່ ຊື່ | ລາຄາ, ບໍ່ໃຫ້ຊື່ຊ້ຳ.');
  names.add(name);
  return {id:p.modifiers?.find(x=>x.name===name)?.id||uid(),name,price:amount};
 });
 const cat=el('product-category').value;
 const body={name:datString(d,'name'),...(cat?{categoryId:cat}:{}),soldOut:d.has('soldOut'),taxable:d.has('taxable'),trackInventory:d.has('trackInventory'),modifiers,version:p.version};
 const updated=await orgQuery('/catalog/products/'+encode(p.id),{method:'PATCH',body});
 Object.assign(p,updated);
 if(micros(price.price)!==micros(datString(d,'price'))){
  const updatedPrice=await orgQuery('/catalog/price-list-items/'+encode(price.id),{method:'PATCH',body:{price:datString(d,'price'),version:price.version}});
  Object.assign(price,updatedPrice);
 }
 await showManageMenu();announce('ບັນທຶກເມນູແລ້ວ');
}
async function showRouting(){
 await getStations();
 const [cats,routes]=await Promise.all([catalogPages('categories'),orgQuery('/kitchen-routing?locationId='+encode(state.location.id))]);
 showDialog('ສົ່ງໄປສະຖານີ',`<div class="stack long-list">${cats.filter(x=>x.active!==false).map(cat=>`<form data-form="routing" data-id="${esc(cat.id)}" class="inline-form">
 ${choose(esc(cat.name),'station-'+esc(cat.id),[{id:'',name:'ຍັງບໍ່ກຳນົດ'},...state.stations],routes.find(r=>r.categoryId===cat.id)?.stationId||'')}
 ${formSubmit()}</form>`).join('')||'<p>ເພີ່ມໝວດເມນູກ່ອນ</p>'}
 ${button('ເພີ່ມສະຖານີ','staff-station','ghost','kitchen')}</div>`);
}
const vatModes=[{id:'PENDING',name:'ລໍຖ້າຢືນຢັນ'},{id:'NOT_REGISTERED',name:'ບໍ່ຈົດ VAT'},{id:'INCLUSIVE',name:'ລວມ VAT ໃນລາຄາ'},{id:'EXCLUSIVE',name:'ບວກ VAT ຈາກລາຄາ'}];
async function showVat(){
 const data=await orgQuery('/catalog/vat-settings');
 showDialog('VAT',`<form data-form="vat">
 <p>ປັດຈຸບັນ: ${esc(vatModes.find(x=>x.id===data.current?.mode)?.name||'ລໍຖ້າຢືນຢັນ')}</p>
 ${choose('ສະຖານະ','vat-mode',vatModes,data.current?.mode||'PENDING')}
 <label>ອັດຕາ (%)<input name="rate" inputmode="decimal" maxlength="12" value="${esc(data.current?.ratePercent||'')}"></label>
 ${dateInput(data.businessDate,'effectiveDate','ເລີ່ມໃຊ້')}${formSubmit()}</form>
 ${data.upcoming?.length?`<div class="stack">${data.upcoming.map(x=>`<small>${esc(x.effectiveDate+' · '+(vatModes.find(v=>v.id===x.mode)?.name||x.mode)+(x.ratePercent?' · '+x.ratePercent+'%':''))}</small>`).join('')}</div>`:''}`);
}
async function showStock(){
 const stock=await orgQuery('/catalog/stock-settings');
 showDialog('ສະຕັອກ',`<form data-form="stock"><label class="check-row"><input type="checkbox" name="enabled" ${stock.enabled?'checked':''}> ເປີດການນັບສະຕັອກ</label>
 <small>ນັບດ້ວຍມືຕາມເມນູ. ຂາຍແລ້ວຍັງບໍ່ຕັດສະຕັອກເອງ.</small>${formSubmit()}</form>${stock.enabled&&can('inventory.manage')?button('ນັບສະຕັອກ','count-stock','ghost'):''}`);
}
let importRun=null;
function showLoyverse(){
 importRun=null;
 showDialog('ນຳເຂົ້າ Loyverse',`<form data-form="loyverse-preview"><label>ໄຟລ໌ Item List CSV<input name="csvFile" type="file" accept=".csv,text/csv" required></label><small>ກວດຕົວຢ່າງກ່ອນ. ບໍ່ນຳເຂົ້າປະຫວັດການຂາຍ.</small>${formSubmit('ກວດໄຟລ໌')}</form>`);
}
async function previewLoyverse(file){
 if(!file||!file.size||file.size>500000)throw new Error('ເລືອກ CSV ຂະໜາດບໍ່ເກີນ 500 KB.');
 const csv=await file.text();
 const result=await orgQuery('/catalog/loyverse/preview',{method:'POST',body:{csv}});
 const errors=Array.isArray(result.errors)?result.errors:[];
 const rows=Array.isArray(result.rows)?result.rows:[];
 importRun={csv,previewToken:result.previewToken};
 showDialog('ກວດໄຟລ໌ Loyverse',`<form data-form="loyverse-import"><p>${rows.length} ລາຍການ · ${errors.length} ຂໍ້ຜິດພາດ</p>
 ${errors.length?`<ul class="long-list">${errors.slice(0,30).map(x=>`<li>${esc(typeof x==='string'?x:x.message||JSON.stringify(x))}</li>`).join('')}</ul>`:''}
 ${rows.length?`<ul class="long-list">${rows.slice(0,15).map(x=>`<li>${esc(x.name||x.productName||x.itemName||'')} · ${esc(x.price||'')}</li>`).join('')}</ul>`:''}
 ${!errors.length&&rows.length&&result.previewToken?requireConfirm('ຢືນຢັນນຳເຂົ້າ')+formSubmit('ນຳເຂົ້າ'):''}</form>`);
}
async function showReports(from=today(),to=today()){
 const r=await orgQuery('/reports/operations?'+new URLSearchParams({locationId:state.location.id,from,to}));
 const list=(label,rows,format)=>`<details><summary>${label}</summary><ul class="long-list">${rows?.map(x=>`<li>${esc(format(x))}</li>`).join('')||'<li>ບໍ່ມີຂໍ້ມູນ</li>'}</ul></details>`;
 showDialog('ລາຍງານ',`<form data-form="reports" class="inline-form">${dateInput(from,'from','ຈາກ')}${dateInput(to,'to','ເຖິງ')}${formSubmit('ເບິ່ງ')}</form>
 <div class="stack">
 ${list('ຍອດຂາຍຕາມມື້',r.daily,x=>x.businessDate+' · '+x.billCount+' ບິນ · '+das(x.salesTotal)+' · VAT '+das(x.taxTotal)+' · ຫຼຸດ '+das(x.discountTotal))}
 ${list('ຮັບເງິນຕາມປະເພດ',r.tenders,x=>paymentLabels(x.method)+' · '+das(x.received)+' · ຄືນ '+das(x.refunded))}
 ${list('ເມນູຂາຍດີ',r.popular,x=>x.productName+' · '+x.quantity+' · '+das(x.amount))}
 ${list('ຊ່ວງໂມງ',r.busyHours,x=>String(x.hour).padStart(2,'0')+':00 · '+x.billCount+' ບິນ · '+das(x.salesTotal))}
 ${list('ເວລາຄົວ',r.kitchen,x=>x.stationName+' · '+x.completedPortions+' ຈານ · '+x.averageSeconds+' ວິນາທີ')}
 ${list('ຄືນເງິນ',r.refunds,x=>das(x.amount)+' · '+paymentLabels(x.method)+' · '+x.reason)}
 ${state.org?.isOwner?`<p class="muted">ກຳໄລ: ຍັງບໍ່ຄິດຈົນກວ່າມີຂໍ້ມູນຕົ້ນທຶນ.</p>`:''}
 </div>`);
}

const roleNames={Manager:'ຜູ້ຈັດການ',Waiter:'ພະນັກງານເສີບ',Kitchen:'ພະນັກງານຄົວ'};
const checkboxes=(legend,name,rows,selected=[])=>`<fieldset><legend>${legend}</legend>${rows.map(r=>`<label class="check-row"><input name="${name}" type="checkbox" value="${esc(r.id)}" ${selected.includes(r.id)?'checked':''}> ${esc(roleNames[r.name]||r.name)}</label>`).join('')||'<small>ບໍ່ມີ</small>'}</fieldset>`;
async function showAssignments(id){
 const row=staffData?.employees.find(x=>x.id===id);
 if(!row||!state.org?.isOwner)return;
 const stations=await orgQuery('/kitchen-stations');
 const branches=new Map(staffData.locations.map(l=>[l.id,l.name]));
 const picks=stations.filter(x=>x.active!==false).map(s=>({...s,name:(branches.get(s.locationId)||'')+' · '+s.name}));
 showDialog(row.displayName,`<form data-form="staff-assign" data-id="${esc(id)}">
 ${checkboxes('ໜ້າທີ່','roles',staffRoles(),row.roleIds)}
 ${checkboxes('ສາຂາ','locations',staffData.locations,row.locationIds)}
 ${checkboxes('ສະຖານີທີ່ແກ້ໄຂໄດ້','stations',picks,row.stationIds)}
 ${formSubmit()}</form>`);
}
async function saveAssignments(form,d){
 const row=staffData.employees.find(x=>x.id===form.dataset.id);
 const roleIds=d.getAll('roles'), locationIds=d.getAll('locations'),stationIds=d.getAll('stations');
 if(!roleIds.length||!locationIds.length)throw new Error('ເລືອກຢ່າງນ້ອຍ 1 ໜ້າທີ່ ແລະ 1 ສາຂາ.');
 const stations=await orgQuery('/kitchen-stations');
 if(stationIds.some(id=>!locationIds.includes(stations.find(s=>s.id===id)?.locationId)))throw new Error('ສະຖານີຕ້ອງຢູ່ໃນສາຂາຂອງພະນັກງານ.');
 if(stationIds.length&&!staffRoles().some(r=>r.name==='Kitchen'&&roleIds.includes(r.id)))throw new Error('ເພີ່ມໜ້າທີ່ຄົວກ່ອນກຳນົດສະຖານີ.');
 const path='/employees/'+encode(row.id);
 await orgQuery(path+'/assignments',{method:'PATCH',body:{roleIds,locationIds}});
 await orgQuery(path+'/kitchen-stations',{method:'PUT',body:{stationIds}});
 state.notice='ບັນທຶກສິດແລ້ວ';await refreshStaff();
}
function confirmDeactivate(id){
 const row=staffData?.employees.find(x=>x.id===id);if(!row)return;
 showDialog('ປິດບັນຊີ',`<form data-form="staff-deactivate" data-id="${esc(id)}"><p>${esc(row.displayName)}</p>${requireConfirm('ຢືນຢັນປິດສິດເຂົ້າຮ້ານ')}${formSubmit('ປິດບັນຊີ')}</form>`);
}
async function showReceiptSettings(){
 const snapshot=await orgQuery('/organization');
 const org=snapshot.organization??snapshot;
 showDialog('ຕັ້ງໃບຮັບເງິນ',`<form data-form="receipt-settings" data-version="${esc(org.version)}">
 <label>ເບີໂທຮ້ານ<input name="phone" type="tel" maxlength="40" value="${esc(org.receiptPhone??'')}"></label>
 <label>ໂລໂກ້ພິມ: ລິ້ງ /pos/ ໃນເຊີບເວີຮ້ານ<input name="logo" maxlength="500" value="${esc(org.receiptLogoUrl??'')}"></label>
 ${formSubmit()}</form>`);
}

const printDeviceKey=()=>['supson:print-device',state.org?.id,state.location?.id].join(':');
async function getPrintPermission(){
 state.printer=null;
 if(!state.demo&&state.location&&can('payments.create')){
  try{state.printer=await orgQuery(branchPath()+'/receipt-printer');}catch{}
 }
}
async function showDesignatePrinter(){
 if(!state.org?.isOwner||!state.location)return;
 const [printer,employees,roles]=await Promise.all([orgQuery(branchPath()+'/receipt-printer'),orgQuery('/employees'),orgQuery('/roles')]);
 state.printer=printer;
 const manager=roles.find(r=>r.name==='Manager');
 const eligible=manager?employees.filter(e=>e.active&&e.roleIds?.includes(manager.id)&&e.locationIds?.includes(state.location.id)):[];
 showDialog('ກຳນົດຜູ້ພິມບິນ',`<form data-form="designate-print">${choose('ຜູ້ຈັດການ','printer-employee',[{id:'',name:'ບໍ່ກຳນົດ'},...eligible.map(e=>({id:e.id,name:e.displayName}))],printer.employeeId||'')}
 <small>ກຳນົດຜູ້ດຽວຕໍ່ສາຂາ. ຄົນນັ້ນເປີດການພິມໃນ Android ແລະຈັບຄູ່ M804.</small>${formSubmit()}</form>`);
}
function devicePrinting(){
 if(state.demo||!state.location||!state.printer?.canPrint||!can('payments.create')||!/Android/i.test(navigator.userAgent))return false;
 try{return localStorage.getItem(printDeviceKey())==='enabled';}catch{return false;}
}
function switchPrinting(){
 if(state.demo||!state.location||!state.printer?.canPrint||!can('payments.create')||!/Android/i.test(navigator.userAgent))return;
 const enabled=devicePrinting();
 try{if(enabled)localStorage.removeItem(printDeviceKey());else localStorage.setItem(printDeviceKey(),'enabled');}catch{throw new Error('ເຄື່ອງນີ້ບັນທຶກການຕັ້ງຄ່າບໍ່ໄດ້.');}
 el('dialog').close();state.notice=enabled?'ປິດການພິມໃນເຄື່ອງນີ້':'ເປີດການພິມໃນ Android ເຄື່ອງນີ້';render();
}
let packetCache;
function warmLogo(logo){
 if(!logo)return Promise.resolve(null);
 try{
  const url=new URL(logo,location.origin);
  if(url.origin!==location.origin||!url.pathname.startsWith('/pos/'))return Promise.resolve(null);
  return new Promise(resolve=>{
   const img=new Image();
   img.onload=()=>{
    try{
     const width=192,height=Math.max(1,Math.min(96,Math.round(img.naturalHeight*Math.min(192/img.naturalWidth,96/img.naturalHeight))));
     const drawWidth=Math.max(1,Math.min(width,Math.round(img.naturalWidth*Math.min(192/img.naturalWidth,96/img.naturalHeight))));
     const canvas=document.createElement('canvas');canvas.width=width;canvas.height=height;
     const ctx=canvas.getContext('2d',{willReadFrequently:true});ctx.fillStyle='white';ctx.fillRect(0,0,width,height);ctx.drawImage(img,Math.round((width-drawWidth)/2),0,drawWidth,height);
     const pixels=ctx.getImageData(0,0,width,height).data;
     const bytes=new Uint8Array(height*24);
     for(let at=0;at<width*height;at++)if(pixels[at*4]*.299+pixels[at*4+1]*.587+pixels[at*4+2]*.114<150)bytes[at>>3]|=128>>(at&7);
     resolve('LOGO/1 '+height+' '+btoa(String.fromCharCode(...bytes))+'\n');
    }catch{resolve(null);}
   };
   img.onerror=()=>resolve(null);img.src=url.href;
  });
 }catch{return Promise.resolve(null);}
}
function preparePacketLogo(receipt,action){
 if(!receipt.logoUrl)return;
 const status=el('receipt-status'), trigger=currentPage()?.querySelector('[data-action="'+action+'"]');
 if(!trigger)return;
 status.textContent='ກຳລັງໂຫຼດໂລໂກ້…';
 let timer;
 Promise.race([warmLogo(receipt.logoUrl),new Promise(resolve=>{timer=setTimeout(()=>resolve(null),1800);})]).then(logo=>{
  clearTimeout(timer);
  if(packetCache?.receipt!==receipt||!trigger.isConnected)return;
  packetCache.logo=logo||'';trigger.disabled=false;
  status.textContent=logo?'ໂລໂກ້ພ້ອມສົ່ງ':'ໂຫຼດໂລໂກ້ບໍ່ໄດ້; ຈະສົ່ງໃບບິນບໍ່ມີໂລໂກ້.';
 });
}
function printPacket(receipt,{preview=false,legacy=false}={}){
 const text=(preview?'NOT PAID / ຍັງບໍ່ຈ່າຍ\n':'')+receiptBody(receipt);
 if(legacy)return 'SUPSON-RECEIPT/1\n'+text;
 const logo=packetCache?.receipt===receipt?packetCache.logo:'';
 return 'SUPSON-RECEIPT/2\n'+(preview?'PREVIEW':'PAID')+'\n'+(logo||'')+text;
}
function showBillPreview(){
 const run=state.checkoutRun;if(!run?.bill||!state.detail)return;
 const preview={id:run.id,number:run.bill.number,label:name(state.detail.ticket),total:run.bill.total,taxTotal:run.bill.taxTotal,discountTotal:run.bill.discountTotal,currency:run.bill.currency,lines:run.lines,tenders:[],organizationName:state.org.name,organizationPhone:state.shop?.phone,logoUrl:state.shop?.logoUrl,locationName:state.location.name};
 setReceiptPreview(preview);
}
let receiptPreview=null;
function setReceiptPreview(preview){
 receiptPreview=preview;
 if(devicePrinting())packetCache={receipt:preview,logo:''};
 showDialog('ໃບແຈ້ງຍອດ · ຍັງບໍ່ຈ່າຍ',`<pre class="receipt">${esc('NOT PAID / ຍັງບໍ່ຈ່າຍ\n'+receiptBody(preview))}</pre><div class="wrap">${devicePrinting()&&navigator.share?button('ສົ່ງໄປ Supson Print','share-preview','primary','print',preview.logoUrl?'disabled':''):''}${button('ກັບໄປຮັບເງິນ','prepare-pay','ghost','pay')}</div><p id="receipt-status" role="status" class="muted"></p>`);
 if(devicePrinting())preparePacketLogo(preview,'share-preview');
}

let stockReview=null;
async function showCountSetup(){
 await getMenu();
 const warehouses=(await orgQuery('/warehouses')).filter(w=>w.active&&w.locationId===state.location.id);
 const items=state.catalog.filter(p=>state.catalogRecords.find(x=>x.id===p.productId)?.trackInventory);
 showDialog('ນັບສະຕັອກ',`${!warehouses.length?button('ເພີ່ມສາງ','new-warehouse','primary','plus'):''}
 ${!items.length?warn('ເປີດນັບສະຕັອກໃຫ້ເມນູທີ່ຈະນັບກ່ອນ.'):''}
 ${warehouses.length&&items.length?`<form data-form="stock-count">
 ${choose('ສາງ','count-warehouse',warehouses)}
 ${choose('ເມນູ','count-product',items.map(x=>({id:x.id,name:x.name})))}
 ${amountInput('quantity','ຈຳນວນນັບໄດ້')}
 <label>ໝາຍເຫດ<textarea name="notes" maxlength="250" rows="2"></textarea></label>
 ${formSubmit('ກວດກ່ອນບັນທຶກ')}</form>`:''}`);
}
async function prepareCount(d){
 const warehouseId=el('count-warehouse').value,variantId=el('count-product').value;
 const countedQuantity=decimal(micros(datString(d,'quantity')));
 const notes=datString(d,'notes');
 const inventory=await orgQuery('/inventory/on-hand?'+new URLSearchParams({warehouseId,variantId}));
 const current=inventory[0]?.quantity??'0';
 stockReview={body:{warehouseId,notes,items:[{variantId,countedQuantity}]},draft:null};
 showDialog('ຢືນຢັນນັບສະຕັອກ',`<form data-form="post-count">
 <p>${esc(state.catalog.find(p=>p.id===variantId)?.name||'')}</p>
 <p>ໃນລະບົບ: ${esc(current)} · ນັບໄດ້: ${esc(countedQuantity)}</p>
 ${requireConfirm('ຢືນຢັນຈຳນວນທີ່ນັບໄດ້')}${formSubmit('ບັນທຶກຍອດ')}</form>`);
}
async function postCount(){
 if(!stockReview)throw new Error('ກວດຈຳນວນໃໝ່ກ່ອນ.');
 stockReview.draft??=await orgQuery('/inventory/counts',{method:'POST',body:stockReview.body});
 const count=stockReview.draft;
 await orgQuery('/inventory/counts/'+encode(count.id)+'/post',{method:'POST',body:{version:count.version}});
 stockReview=null;showDialog('ບັນທຶກແລ້ວ','<p>ບັນທຶກຈຳນວນທີ່ນັບໄດ້ແລ້ວ.</p>');
}

boot();
