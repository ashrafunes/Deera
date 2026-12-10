const DEERA_API_KEY='deera_api_url';
let deeraSessionToken='';
function deeraApiBase(){return (localStorage.getItem(DEERA_API_KEY)||'').trim().replace(/\/+$/,'')}
function deeraToken(){try{if(window.AndroidBridge&&AndroidBridge.getSecret){return AndroidBridge.getSecret('api_token')||deeraSessionToken}}catch(e){}return deeraSessionToken}
function deeraSetState(id,msg){const e=document.getElementById(id);if(e)e.textContent=msg}
function deeraHeaders(){const token=deeraToken();return {'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})}}
function deeraSaveConnection(){
 const url=(document.getElementById('deeraApiUrl').value||'').trim().replace(/\\/+$/,'');
 const token=(document.getElementById('deeraAppToken').value||'').trim();
 if(url&&!/^https:\/\//i.test(url)){deeraSetState('deeraConnectionState','يجب استخدام رابط HTTPS آمن.');return}
 if(!url){deeraSetState('deeraConnectionState','أدخل رابط الخادم أولاً.');return}
 localStorage.setItem(DEERA_API_KEY,url);
 let tokenNote='';
 if(token){
  deeraSessionToken=token;
  let saved=false;
  try{if(window.AndroidBridge&&AndroidBridge.saveSecret)saved=AndroidBridge.saveSecret('api_token',token)}catch(e){}
  if(saved){deeraSessionToken='';tokenNote=' وتم حفظ رمز الاتصال مشفراً على الهاتف.'}
  else{tokenNote=' الرمز متاح لهذه الجلسة فقط؛ لم ينجح التخزين الآمن.'}
 }
 document.getElementById('deeraAppToken').value='';
 deeraSetState('deeraConnectionState','تم حفظ إعدادات الاتصال.'+tokenNote+' اختبر الاتصال للتأكد من جاهزية الخادم.');
}
async function deeraRequest(path,options={}){
 const base=deeraApiBase();if(!base)throw new Error('أدخل رابط الخادم واحفظه أولاً.');
 const response=await fetch(base+path,{...options,headers:{...deeraHeaders(),...(options.headers||{})}});
 let body={};try{body=await response.json()}catch(e){}
 if(!response.ok)throw new Error(body.message||body.error||('HTTP '+response.status));
 return body;
}
async function deeraCheckConnection(){
 deeraSetState('deeraConnectionState','جارٍ اختبار الاتصال...');
 try{const r=await fetch(deeraApiBase()+'/health');if(!r.ok)throw new Error('HTTP '+r.status);const x=await r.json();deeraSetState('deeraConnectionState','الخادم متصل. الذكاء الاصطناعي: '+(x.aiConfigured?'جاهز':'مفتاح OpenAI غير مضاف للخادم')+' — شركات الشحن: '+(x.shippingProvidersConfigured?'توجد إعدادات على الخادم':'لم يتم إعداد شركات بعد'))}
 catch(e){deeraSetState('deeraConnectionState','تعذر الاتصال: '+e.message)}
}
function deeraBusinessSummary(){
 const invoices=Array.isArray(data.invoices)?data.invoices:[];
 const expenses=Array.isArray(data.expenses)?data.expenses:[];
 const items=Array.isArray(data.items)?data.items:[];
 const total=invoices.reduce((s,x)=>s+(Number(x.total)||0),0);
 const paid=invoices.reduce((s,x)=>s+(Number(x.paid)||0),0);
 const expenseTotal=expenses.reduce((s,x)=>s+(Number(x.amount)||0),0);
 const qtyByItem={};
 invoices.forEach(inv=>(inv.lines||[]).forEach(line=>{const n=String(line.name||'');qtyByItem[n]=(qtyByItem[n]||0)+(Number(line.qty)||0)}));
 return {currency:'EGP',invoiceCount:invoices.length,salesTotal:total,collected:paid,receivables:Math.max(0,total-paid),expensesTotal:expenseTotal,netBeforeOtherCosts:total-expenseTotal,itemCount:items.length,topSoldItems:Object.entries(qtyByItem).sort((a,b)=>b[1]-a[1]).slice(0,10).map(([name,quantity])=>({name,quantity})),note:'Aggregated local business summary. Customer names and phone numbers are not included.'};
}
function deeraChatLine(who,text){
 const log=document.getElementById('deeraChatLog');if(!log)return;
 const d=document.createElement('div');d.style.cssText='padding:10px 12px;margin:7px 0;border-radius:12px;white-space:pre-wrap;line-height:1.7;background:'+(who==='user'?'#e8f0e9':'#fff')+';border:1px solid #e5e9e4';
 const b=document.createElement('b');b.textContent=who==='user'?'أنت':'Deera AI';const p=document.createElement('div');p.textContent=text;d.append(b,p);log.appendChild(d);log.scrollTop=log.scrollHeight;
}
async function deeraAskAI(){
 const input=document.getElementById('deeraAiMessage');const message=(input.value||'').trim();if(!message)return;
 input.value='';deeraChatLine('user',message);deeraChatLine('ai','جارٍ التفكير...');
 const log=document.getElementById('deeraChatLog');const pending=log.lastElementChild;
 try{const r=await deeraRequest('/api/ai/chat',{method:'POST',body:JSON.stringify({message,businessContext:deeraBusinessSummary()})});if(pending)pending.remove();deeraChatLine('ai',r.answer||'لم يصل رد من الخادم.')}
 catch(e){if(pending)pending.remove();deeraChatLine('ai','تعذر تنفيذ الطلب: '+e.message)}
}
const DEERA_COURIERS_KEY='deera_couriers_v1';
function deeraCouriers(){try{return JSON.parse(localStorage.getItem(DEERA_COURIERS_KEY)||'[]')}catch(e){return []}}
function deeraRenderCouriers(){
 const host=document.getElementById('courierList');if(!host)return;
 const list=deeraCouriers();
 if(!list.length){host.innerHTML='<div class="empty">لم تضف شركات شحن حتى الآن.</div>';return}
 host.innerHTML='';
 list.forEach((item,index)=>{
  const card=document.createElement('div');card.className='invoice-card';
  const info=document.createElement('div');const name=document.createElement('b');name.textContent=item.name;
  const note=document.createElement('div');note.className='muted';note.textContent=item.notes||'لم يتم إعداد API بعد';
  info.append(name,note);
  const del=document.createElement('button');del.className='danger';del.textContent='حذف';del.onclick=()=>{const next=deeraCouriers();next.splice(index,1);localStorage.setItem(DEERA_COURIERS_KEY,JSON.stringify(next));deeraRenderCouriers()};
  card.append(info,del);host.append(card);
 });
}
function deeraAddCourier(){
 const name=(document.getElementById('courierName').value||'').trim();
 const notes=(document.getElementById('courierNotes').value||'').trim();
 if(!name){deeraSetState('deeraShippingState','اكتب اسم شركة الشحن أولاً.');return}
 const list=deeraCouriers();if(list.some(x=>x.name.toLowerCase()===name.toLowerCase())){deeraSetState('deeraShippingState','الشركة موجودة بالفعل في القائمة.');return}
 list.push({id:'courier_'+Date.now(),name,notes,apiStatus:'not_connected'});
 localStorage.setItem(DEERA_COURIERS_KEY,JSON.stringify(list));
 document.getElementById('courierName').value='';document.getElementById('courierNotes').value='';
 deeraRenderCouriers();deeraSetState('deeraShippingState','تمت إضافة الشركة لقائمة الاختيارات. الربط التشغيلي يحتاج API رسمي لهذه الشركة.');
}

document.addEventListener('DOMContentLoaded',()=>{
 const url=document.getElementById('deeraApiUrl');if(url)url.value=deeraApiBase();
 const token=document.getElementById('deeraAppToken');if(token)token.placeholder=deeraToken()?'رمز محفوظ على الهاتف — اتركه فارغاً':'أدخل رمز اتصال الخادم';
 deeraRenderCouriers();
});


// Account login and versioned offline-first snapshot sync.
const DEERA_SYNC_VERSION_KEY='deera_sync_version_v1';
async function deeraLogin(){
 const email=(document.getElementById('deeraLoginEmail').value||'').trim();
 const password=document.getElementById('deeraLoginPassword').value||'';
 if(!email||!password){deeraSetState('deeraSyncState','أدخل البريد الإلكتروني وكلمة المرور.');return}
 deeraSetState('deeraSyncState','جارٍ تسجيل الدخول...');
 try{
  const r=await fetch(deeraApiBase()+'/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email,password})});
  const body=await r.json();if(!r.ok)throw new Error(body.error||'تعذر تسجيل الدخول');
  let saved=false;try{if(window.AndroidBridge&&AndroidBridge.saveSecret)saved=AndroidBridge.saveSecret('api_token',body.token)}catch(e){}
  if(!saved){deeraSessionToken=body.token;deeraSetState('deeraSyncState','تم تسجيل الدخول لهذه الجلسة فقط. فعّل التخزين الآمن بتثبيت التطبيق الرسمي.');}
  else deeraSetState('deeraSyncState','تم تسجيل الدخول بنجاح. يمكنك مزامنة بيانات النشاط.');
  document.getElementById('deeraLoginPassword').value='';
 }catch(e){deeraSetState('deeraSyncState','فشل تسجيل الدخول: '+e.message)}
}
async function deeraSyncPush(){
 if(!deeraToken()){deeraSetState('deeraSyncState','سجّل الدخول أولاً.');return}
 deeraSetState('deeraSyncState','جارٍ رفع نسخة البيانات...');
 try{
  const baseVersion=Number(localStorage.getItem(DEERA_SYNC_VERSION_KEY)||0);
  const r=await deeraRequest('/api/sync',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({baseVersion,payload:data})});
  localStorage.setItem(DEERA_SYNC_VERSION_KEY,String(r.version));
  deeraSetState('deeraSyncState','تم رفع البيانات بنجاح. إصدار المزامنة: '+r.version);
 }catch(e){deeraSetState('deeraSyncState',e.message.includes('sync_conflict')?'يوجد إصدار أحدث على الخادم. استورد بيانات الخادم أو راجع التعارض قبل الرفع.':'تعذر رفع البيانات: '+e.message)}
}
async function deeraSyncPull(){
 if(!deeraToken()){deeraSetState('deeraSyncState','سجّل الدخول أولاً.');return}
 if(!confirm('سيتم استبدال بيانات هذا الهاتف بالنسخة الموجودة على الخادم. هل أنشأت نسخة احتياطية محلية وتريد المتابعة؟'))return;
 deeraSetState('deeraSyncState','جارٍ تحميل نسخة الخادم...');
 try{
  const r=await deeraRequest('/api/sync');
  if(!r.payload){deeraSetState('deeraSyncState','لا توجد نسخة على الخادم بعد. استخدم رفع بيانات هذا الهاتف لأول مرة.');return}
  localStorage.setItem(KEY,JSON.stringify(r.payload));
  localStorage.setItem(DEERA_SYNC_VERSION_KEY,String(r.version));
  data={...data,...r.payload,brand:{...data.brand,...(r.payload.brand||{})}};
  renderAll();fillBrand();
  deeraSetState('deeraSyncState','تم استيراد نسخة الخادم. الإصدار: '+r.version);
 }catch(e){deeraSetState('deeraSyncState','تعذر استيراد البيانات: '+e.message)}
}
