export class ApiError extends Error {
 constructor(code,message,status,requestId){super(message);this.code=code;this.status=status;this.requestId=requestId;}
}
const messages={
 invalid_credentials:'ອີເມວ ຫຼື ລະຫັດບໍ່ຖືກ',
 forbidden:'ບັນຊີນີ້ບໍ່ມີສິດເຮັດລາຍການ',
 unauthenticated:'ກະລຸນາເຂົ້າລະບົບໃໝ່',
 version_conflict:'ຂໍ້ມູນຖືກແກ້ຈາກອີກເຄື່ອງ. ໂຫຼດລ່າສຸດແລ້ວລອງໃໝ່.',
 ticket_has_active_kitchen_jobs:'ຍັງມີອາຫານບໍ່ທັນເສີບ. ກົດເສີບແລ້ວກ່ອນປິດ Ticket.',
 network:'ຕິດຕໍ່ເຊີບເວີບໍ່ໄດ້. ກວດເຄືອຂ່າຍ.',
 no_menu:'ບໍ່ພົບເມນູທີ່ຂາຍໄດ້'
};
export const friendly=(e)=>messages[e.code]??e.message??'ມີບັນຫາໃນການໃຊ້ງານ';
export async function call(path,{method='GET',body,org,key,signal}={}){
 const headers={};
 if(org)headers['X-Organization-Id']=org;
 if(key)headers['Idempotency-Key']=key;
 if(body!==undefined)headers['Content-Type']='application/json';
 let response;
 try {response=await fetch('/api/v1'+path,{method,headers,credentials:'same-origin',cache:'no-store',body:body===undefined?undefined:JSON.stringify(body),signal:signal??AbortSignal.timeout(12000)});}
 catch {throw new ApiError('network',messages.network,0);}
 let json;try{json=await response.json();}catch{throw new ApiError('invalid_response','Server ບໍ່ໄດ້ສົ່ງຂໍ້ມູນ JSON',response.status);}
 if(!response.ok){throw new ApiError(json?.error?.code??'unknown',json?.error?.message??response.statusText,response.status,json?.requestId);}
 return json.data;
}
export function micros(v){
 const raw=String(v);
 if(!/^\d+(\.\d{1,6})?$/.test(raw))throw new Error('Invalid decimal amount');
 const [a,b='']=raw.split('.');
 return BigInt(a)*1000000n+BigInt(b.padEnd(6,'0'));
}
export function decimal(v){
 const whole=v/1000000n, remainder=String(v%1000000n).padStart(6,'0').replace(/0+$/,'');
 return whole.toString()+(remainder?'.'+remainder:'');
}
export function money(v,currency='LAK'){
 const [whole,fraction]=decimal(micros(v)).split('.');
 return whole.replace(/\B(?=(\d{3})+(?!\d))/g,',')+(fraction?'.'+fraction:'')+(currency==='LAK'?' ₭':' '+currency);
}
export const scaledProduct=(v,q)=>micros(v)*micros(q)/1000000n;
