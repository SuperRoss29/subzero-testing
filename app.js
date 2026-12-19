const $ = id => document.getElementById(id);
// Public configuration comes from the backend; private keys stay on the server.
let pushBusy=false,pushRevision=0,pushKey=null,pushRegistration=null;
function notificationSupport(){return 'Notification' in window&&'serviceWorker' in navigator&&'PushManager' in window;}
function urlBase64ToUint8Array(value){const padding='='.repeat((4-value.length%4)%4);return Uint8Array.from(atob((value+padding).replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0));}
async function boundedFetch(url,options={},ms=10000){
 const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),ms);
 try{return await fetch(url,{...options,signal:controller.signal});}finally{clearTimeout(timer);}
}
async function getPushRegistration(){
 if(pushRegistration?.active)return pushRegistration;
 pushRegistration=await Promise.race([navigator.serviceWorker.ready,new Promise((_,reject)=>setTimeout(()=>reject(new Error('Device setup is still loading. Refresh SubZero.')),7000))]);
 return pushRegistration;
}
async function pushRequest(payload,token=session?.access_token){
 if(!token)throw new Error('Sign in first.');
 const response=await boundedFetch(SUPABASE_URL+'/functions/v1/register-push',{method:'POST',headers:{apikey:publishableKey,Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(payload)});
 const result=await response.json().catch(()=>({}));if(!response.ok)throw new Error(result.error||'Notification request failed.');return result;
}
function keyMatches(sub,key){
 const existing=sub?.options?.applicationServerKey;if(!existing)return true;
 const a=new Uint8Array(existing),b=urlBase64ToUint8Array(key);return a.length===b.length&&a.every((v,i)=>v===b[i]);
}
async function updateNotificationStatus(){
 if(pushBusy)return;
 const revision=++pushRevision,status=$('notificationStatus'),on=$('enableNotifications'),off=$('disableNotifications');
 on.hidden=true;off.hidden=true;on.disabled=false;off.disabled=false;
 if(!notificationSupport()){status.textContent='On iPhone, add SubZero to your Home Screen and open it from there to enable reminders.';return;}
 if(!cloudMode||!session||recoveryMode){status.textContent='Sign in to receive reminders on this device.';return;}
 if(Notification.permission==='denied'){status.textContent='Notifications are blocked in device settings.';return;}
 const token=session.access_token;status.textContent='Checking this device…';
 try{
  const [reg,response]=await Promise.all([getPushRegistration(),boundedFetch(SUPABASE_URL+'/functions/v1/register-push',{headers:{apikey:publishableKey},cache:'no-store'})]);
  const config=await response.json();
  if(!response.ok||!/^[A-Za-z0-9_-]{87}$/.test(config.publicKey))throw new Error('Reminders temporarily unavailable.');
  const sub=await reg.pushManager.getSubscription();
  let connected=false;
  if(sub&&keyMatches(sub,config.publicKey)&&Notification.permission==='granted'){
   connected=(await pushRequest({action:'status',endpoint:sub.endpoint},token)).connected===true;
  }
  if(revision!==pushRevision||!session||token!==session.access_token)return;
  pushKey=config.publicKey;status.textContent=connected?'Reminders enabled on this device.':'Reminders are off on this device.';
  on.hidden=connected;off.hidden=!connected&&!sub;
 }catch(e){if(revision===pushRevision)status.textContent='Could not check reminders. Refresh to retry.';}
}
async function stopDevicePush(token){
 if(!notificationSupport())return true;
 try{
  const reg=await navigator.serviceWorker.getRegistration(),sub=await reg?.pushManager.getSubscription();
  if(!sub)return true;
  let serverStopped=false,browserStopped=false;
  if(token){try{serverStopped=(await pushRequest({action:'disconnect',endpoint:sub.endpoint},token)).success===true;}catch{}}
  try{browserStopped=await sub.unsubscribe()||!(await reg.pushManager.getSubscription());}catch{}
  return serverStopped||browserStopped;
 }catch{return false;}
}
$('enableNotifications').addEventListener('click',async()=>{
 if(pushBusy||!session||!cloudMode||!pushKey||!pushRegistration)return;
 const status=$('notificationStatus'),on=$('enableNotifications'),off=$('disableNotifications');
 pushBusy=true;++pushRevision;on.disabled=true;off.disabled=true;let success=false;
 try{
  const permission=Notification.permission==='granted'?'granted':await Notification.requestPermission();
  if(permission!=='granted')throw new Error('Notification permission was not granted.');
  let sub=await pushRegistration.pushManager.getSubscription();
  if(sub&&!keyMatches(sub,pushKey)){
   if(!confirm('Refresh the notification connection on this device?'))throw new Error('Connection unchanged.');
   await sub.unsubscribe();sub=null;
  }
  if(!sub)sub=await pushRegistration.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:urlBase64ToUint8Array(pushKey)});
  if(!await ensureSession())throw new Error('Sign in again.');
  if(!(await pushRequest({...sub.toJSON(),action:'connect'})).success)throw new Error('Could not register this device.');
  try{localStorage.removeItem('subzero-vapid-public-key-v1');}catch{}
  success=true;showToast('Renewal reminders enabled.');
 }catch(e){status.textContent=e?.message||'Could not enable reminders.';}
 finally{pushBusy=false;on.disabled=false;off.disabled=false;if(success)void updateNotificationStatus();}
});
$('disableNotifications').addEventListener('click',async()=>{
 if(pushBusy)return;
 pushBusy=true;++pushRevision;const off=$('disableNotifications');off.disabled=true;
 const stopped=await stopDevicePush(session?.access_token);pushBusy=false;off.disabled=false;
 if(stopped){showToast('Reminders turned off.');void updateNotificationStatus();}
 else $('notificationStatus').textContent='Could not turn off reminders. Try again or disable them in device settings.';
});
const KEY = 'subzero-subscriptions-v1';
// Public project URL. Paste only your Supabase PUBLISHABLE key into the setup field.
const SUPABASE_URL = 'https://nekelfgwoitfjjyvjvmf.supabase.co';
const CONFIG_KEY = 'subzero-public-supabase-key';
const SESSION_KEY = 'subzero-supabase-session';
let publishableKey = 'sb_publishable_wklGVcOhLvCREBWK6Hxr5Q_SZlTJm2Z';
let session = null;
let cloudMode = false;
let localBackup = [];
let recoveryMode = false;
let recoveryAccessToken = null;
let passwordChangeMode=false;
const authHeaders = (token=null) => ({'apikey':publishableKey, 'Content-Type':'application/json', ...(token?{'Authorization':'Bearer '+token}:{})});
async function api(path, opts={}) {
 const res=await fetch(SUPABASE_URL+path,{...opts,headers:{...authHeaders(session?.access_token),...(opts.headers||{})}});
 const body=await res.text();let data;try{data=body?JSON.parse(body):null;}catch{data=body;}
 if(!res.ok)throw new Error(data?.msg||data?.message||data?.error_description||data?.error||'Request failed ('+res.status+')');
 return data;
}
function authMessage(msg){$('authStatus').textContent=msg;}
function keySetup(){return Boolean(publishableKey&&publishableKey.startsWith('sb_publishable_'));}
try{localStorage.removeItem(CONFIG_KEY);}catch{}
function mapRow(r){return {id:r.id,name:r.name,price:Number(r.price),frequency:r.billing_cycle,date:r.renewal_date,category:r.category||'Other'};}
function cloudRow(s){return {id:s.id,user_id:session.user.id,name:s.name,price:s.price,billing_cycle:s.frequency,renewal_date:s.date,category:s.category};}
async function refreshSession(){
 if(!session?.refresh_token)return false;
 try{const fresh=await api('/auth/v1/token?grant_type=refresh_token',{method:'POST',body:JSON.stringify({refresh_token:session.refresh_token})});session=fresh;localStorage.setItem(SESSION_KEY,JSON.stringify(session));return true;}catch{return false;}
}
async function ensureSession(){if(!session)return false;if(session.expires_at && Date.now()/1000 > session.expires_at-60){if(!await refreshSession()){await signOut();throw new Error('Session expired. Please sign in again.');}}return true;}
async function cloudLoad(){
 await ensureSession();const rows=await api('/rest/v1/subscriptions?select=*&order=created_at.asc');
 subscriptions=rows.map(mapRow);cloudMode=true;render();updateAuthUI();
 authMessage('Signed in as '+session.user.email+'. Your subscriptions sync across devices.');
}
function updateAuthUI(){
 $('authTitle').textContent=cloudMode?'Cloud sync enabled':'Cloud sync (optional)';
 $('signOutBtn').hidden=!cloudMode;$('authToggle').hidden=cloudMode;if(!recoveryMode)$('authForm').hidden=true;$('changePasswordBtn').hidden=!cloudMode;
 $('captchaPanel').hidden=$('authForm').hidden; if(!$('captchaPanel').hidden)renderCaptcha();
 $('importBtn').hidden=!cloudMode||!localBackup.length;
 $('deleteAccountBtn').hidden=!cloudMode;
 void updateNotificationStatus();
}
async function signOut(){
 const token=session?.access_token;
 $('signOutBtn').disabled=true;$('authToggle').disabled=true;
 let pushStopped=true,revoked=true;
 try{
  if(token){
   pushStopped=await stopDevicePush(token);
   try{const response=await boundedFetch(SUPABASE_URL+'/auth/v1/logout?scope=local',{method:'POST',headers:authHeaders(token)},6000);revoked=response.ok||response.status===401;}catch{revoked=false;}
  }
 }finally{
  session=null;cloudMode=false;recoveryMode=false;passwordChangeMode=false;recoveryAccessToken=null;++pushRevision;
  try{localStorage.removeItem(SESSION_KEY);}catch{}
  $('authPassword').value='';$('newPassword').value='';$('confirmPassword').value='';$('resetForm').hidden=true;
  subscriptions=readLocal();render();updateAuthUI();
  $('signOutBtn').disabled=false;$('authToggle').disabled=false;
  authMessage(!pushStopped?'Signed out. Disable notifications in device settings if they continue.':!revoked?'Signed out on this device. Server sign-out could not be confirmed.':'Signed out. Showing this browser’s saved subscriptions.');
 }
}
$('deleteAccountBtn').addEventListener('click',async()=>{
 if(!cloudMode||!session)return;
 if(!confirm('Permanently delete your SubZero cloud account, synced subscriptions and registered devices? This cannot be undone. Browser-only subscriptions will remain on this device.'))return;
 if(prompt('Type DELETE MY ACCOUNT to confirm:')!=='DELETE MY ACCOUNT')return;
 const button=$('deleteAccountBtn');button.disabled=true;
 try{
  if(!await ensureSession())throw new Error('Please sign in again.');
  const result=await api('/functions/v1/delete-account',{method:'POST',body:JSON.stringify({confirmation:'DELETE MY ACCOUNT'})});
  if(!result?.success)throw new Error('Account deletion was not confirmed.');
  await stopDevicePush(null);
  session=null;cloudMode=false;recoveryMode=false;passwordChangeMode=false;
  try{localStorage.removeItem(SESSION_KEY);}catch{}
  subscriptions=readLocal();render();updateAuthUI();
  authMessage('Cloud account deleted. Browser-only subscriptions remain on this device.');
 }catch(e){authMessage('Could not delete account: '+e.message);}
 finally{button.disabled=false;}
});

async function cloudSave(s){
 await ensureSession();
 const existing=await api('/rest/v1/subscriptions?id=eq.'+encodeURIComponent(s.id)+'&select=id');
 if(existing.length){await api('/rest/v1/subscriptions?id=eq.'+encodeURIComponent(s.id),{method:'PATCH',headers:{Prefer:'return=minimal'},body:JSON.stringify(cloudRow(s))});}
 else{await api('/rest/v1/subscriptions',{method:'POST',headers:{Prefer:'return=minimal'},body:JSON.stringify(cloudRow(s))});}
}
async function cloudDelete(id){await ensureSession();await api('/rest/v1/subscriptions?id=eq.'+encodeURIComponent(id),{method:'DELETE'});}
function readLocal(){try{const a=JSON.parse(localStorage.getItem(KEY)||'[]');return Array.isArray(a)?a:[];}catch{return [];}}

const icons = {Music:'♫',Gaming:'⌘',Software:'☁',Fitness:'✚',Shopping:'◇',Entertainment:'▶'};
const colors = {Entertainment:'#e54b55',Music:'#2acb86',Gaming:'#8d83ff',Software:'#49bde8',Fitness:'#e6a04a',Shopping:'#ed79c6',Other:'#45d7e8'};
let subscriptions = [];
let editingId = null;
let storageAvailable = true;
try { const raw=localStorage.getItem(KEY); if(raw){const data=JSON.parse(raw);if(Array.isArray(data))subscriptions=data.filter(s=>s && typeof s.name==='string' && Number.isFinite(s.price) && s.price>0 && /^\d{4}-\d{2}-\d{2}$/.test(s.date) && ['weekly','monthly','yearly'].includes(s.frequency));} } catch(e) { storageAvailable=false; }
function persist(){if(cloudMode)return;try{localStorage.setItem(KEY,JSON.stringify(subscriptions));storageAvailable=true;}catch(e){storageAvailable=false;showToast('Could not save in this browser. Export a backup.');}}
function futureDate(days){
 const p=new Intl.DateTimeFormat('en-US',{timeZone:'America/Chicago',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date());
 const get=type=>p.find(x=>x.type===type).value;
 const d=new Date(Number(get('year')),Number(get('month'))-1,Number(get('day')),12);d.setDate(d.getDate()+days);return formatDate(d);
}
function formatDate(d){return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;}
function money(n){return new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(n)}
function monthly(s){return s.price*(s.frequency==='yearly'?1/12:s.frequency==='weekly'?52/12:1)}
function dateObj(s){return new Date(s+'T12:00:00')}
function anchoredDate(anchor,months){
 const d=new Date(anchor.getFullYear(),anchor.getMonth()+months,1,12);
 const last=new Date(d.getFullYear(),d.getMonth()+1,0).getDate();
 d.setDate(Math.min(anchor.getDate(),last));return d;
}
function nextDate(s,today=dateObj(futureDate(0))){
 const anchor=dateObj(s.date);
 if(!Number.isFinite(anchor.getTime()))return today;
 if(anchor>=today)return anchor;
 if(s.frequency==='weekly'){
  const d=new Date(anchor);d.setDate(d.getDate()+7*Math.ceil(Math.round((today-anchor)/86400000)/7));return d;
 }
 const step=s.frequency==='yearly'?12:1;
 const elapsed=(today.getFullYear()-anchor.getFullYear())*12+today.getMonth()-anchor.getMonth();
 let months=Math.max(0,Math.floor(elapsed/step)*step),d=anchoredDate(anchor,months);
 if(d<today)d=anchoredDate(anchor,months+step);
 return d;
}
function advanceRenewal(s,current){
 if(s.frequency==='weekly'){const d=new Date(current);d.setDate(d.getDate()+7);return d;}
 const anchor=dateObj(s.date),months=(current.getFullYear()-anchor.getFullYear())*12+current.getMonth()-anchor.getMonth();
 return anchoredDate(anchor,months+(s.frequency==='yearly'?12:1));
}
function dateParts(d){return {day:d.getDate(),month:d.toLocaleDateString('en-US',{month:'short'})}}
function escapeHTML(v){return String(v).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))}
function showToast(message){const t=$('toast');t.textContent=message;t.classList.add('show');setTimeout(()=>t.classList.remove('show'),2600)}
let reminderWindowDays=7;
function renderReminders(){
 const today=dateObj(futureDate(0));
 const upcomingReminders=subscriptions.map(sub=>{
  const renewal=nextDate(sub);
  const days=Math.round((renewal-today)/86400000);
  return {sub,renewal,days};
 }).filter(item=>item.days>=0 && item.days<=reminderWindowDays)
 .sort((a,b)=>a.days-b.days || a.sub.name.localeCompare(b.sub.name));
 $('reminderCount').textContent='('+upcomingReminders.length+')';
 document.querySelectorAll('[data-reminder-days]').forEach(button=>{
  button.setAttribute('aria-pressed',String(Number(button.dataset.reminderDays)===reminderWindowDays));
 });
 $('reminderList').innerHTML=upcomingReminders.length?upcomingReminders.map(({sub,renewal,days})=>{
  const due=days===0?'Due today':days===1?'Due tomorrow':'Due in '+days+' days';
  return `<div class="reminder-item ${days<=1?'urgent':''}"><span class="reminder-dot" aria-hidden="true"></span><div class="reminder-copy"><b>${escapeHTML(sub.name)}</b><p>${due} · ${renewal.toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric'})}</p></div><strong>${money(sub.price)}</strong></div>`;
 }).join(''):'<p class="reminder-empty">No renewals in this time window.</p>';
}
document.querySelectorAll('[data-reminder-days]').forEach(button=>button.addEventListener('click',()=>{
 reminderWindowDays=Number(button.dataset.reminderDays);
 renderReminders();
}));
function render(){
 renderReminders();
 const m=subscriptions.reduce((a,s)=>a+monthly(s),0);
 $('monthlyTotal').textContent=money(m);$('yearlyTotal').textContent=money(m*12).replace(/\.00$/,'');$('activeCount').textContent=subscriptions.length;
 const upcoming=[...subscriptions].sort((a,b)=>nextDate(a)-nextDate(b));
 $('upcomingNote').textContent=upcoming.length?`${upcoming.length} renewal${upcoming.length===1?'':'s'} tracked`:'Add your first subscription to begin';
 const q=$('searchSubs').value.trim().toLowerCase();
 const category=$('categoryFilter').value;
 const visible=subscriptions.filter(s=>(category==='all'||s.category===category)&&(!q||s.name.toLowerCase().includes(q)||s.category.toLowerCase().includes(q)));
 const sort=$('sortSubs').value;
 visible.sort((a,b)=>sort==='name'?a.name.localeCompare(b.name):sort==='cost'?monthly(b)-monthly(a):nextDate(a)-nextDate(b));
 $('subList').innerHTML=visible.length?visible.map(s=>`<div class="sub-row"><div class="app-icon" style="color:${colors[s.category]||'var(--accent)'}">${icons[s.category]||'◈'}</div><div class="sub-info"><div class="sub-name">${escapeHTML(s.name)}</div><div class="sub-meta">${escapeHTML(s.category)} · Next: ${nextDate(s).toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric'})}</div></div><div class="sub-cost">${money(s.price)}<span>/${s.frequency==='yearly'?'year':s.frequency==='weekly'?'week':'month'}</span></div><button class="more" title="Edit ${escapeHTML(s.name)}" aria-label="Edit ${escapeHTML(s.name)}" data-edit="${escapeHTML(s.id)}">✎</button><button class="more" title="Remove ${escapeHTML(s.name)}" aria-label="Remove ${escapeHTML(s.name)}" data-remove="${escapeHTML(s.id)}">×</button></div>`).join(''):`<div class="empty"><b>${subscriptions.length?'No matching subscriptions':'No subscriptions yet'}</b>${subscriptions.length?'Try another search or category.':'Add your first recurring payment to see your monthly total here.'}<br><br>${subscriptions.length?'':'<button class="btn" id="emptyAdd">＋ Add subscription</button>'}</div>`;
 $('renewalList').innerHTML=upcoming.length?upcoming.slice(0,3).map(s=>{const p=dateParts(nextDate(s));return `<div class="renewal"><div class="datebox"><b>${p.day}</b><span>${p.month}</span></div><div class="renewal-info"><b>${escapeHTML(s.name)}</b><span>${escapeHTML(s.category)}</span></div><strong>${money(s.price)}</strong></div>`}).join(''):`<div class="renewal"><p style="color:#a9bfd4;font-size:12px">Your upcoming payments will appear here.</p></div>`;
 function expectedPayments(days){
  const today=dateObj(futureDate(0)),end=dateObj(futureDate(days-1));
  let total=0,count=0;
  for(const sub of subscriptions){
   let d=nextDate(sub),i=0;
   while(d<=end && i++<150){
    if(d>=today){total+=sub.price;count++;}
    d=advanceRenewal(sub,d);
   }
  }
  return {total,count};
 }
 const seven=expectedPayments(7),thirty=expectedPayments(30);
 $('next7Total').textContent=money(seven.total);
 $('next7Detail').textContent=seven.count+' expected payment'+(seven.count===1?'':'s');
 $('next30Total').textContent=money(thirty.total);
 $('next30Detail').textContent=thirty.count+' expected payment'+(thirty.count===1?'':'s');
 const largest=[...subscriptions].sort((a,b)=>monthly(b)-monthly(a))[0];
 $('largestCost').textContent=largest?money(monthly(largest)):money(0);
 $('largestDetail').textContent=largest?largest.name+' · monthly equivalent':'No subscriptions yet';
 const byCategory={};
 for(const sub of subscriptions)byCategory[sub.category]=(byCategory[sub.category]||0)+monthly(sub);
 const ranked=Object.entries(byCategory).sort((a,b)=>b[1]-a[1]);
 const max=ranked[0]?.[1]||1;
 $('categoryBreakdown').innerHTML=ranked.length?ranked.map(([name,value])=>`<div class="category-line"><span class="category-name">${escapeHTML(name)}</span><div class="category-track"><div class="category-fill" style="width:${Math.max(2,100*value/max)}%;background:${colors[name]||'var(--accent)'}"></div></div><span class="category-amount">${money(value)}</span></div>`).join(''):'<p class="auth-message">Add subscriptions to see your spending breakdown.</p>';
 if($('emptyAdd'))$('emptyAdd').addEventListener('click',()=>openModal());
 document.querySelectorAll('[data-edit]').forEach(b=>b.addEventListener('click',()=>openModal(b.dataset.edit)));
 document.querySelectorAll('[data-remove]').forEach(b=>b.addEventListener('click',async()=>{const s=subscriptions.find(x=>String(x.id)===b.dataset.remove);if(!s||!confirm(`Remove ${s.name}?`))return;try{if(cloudMode)await cloudDelete(s.id);subscriptions=subscriptions.filter(x=>x.id!==s.id);persist();render();showToast('Subscription removed.');}catch(e){showToast('Delete failed: '+e.message);}}));
}
function openModal(id=null){editingId=id;$('subscriptionForm').reset();const s=subscriptions.find(x=>String(x.id)===String(id));$('modalTitle').textContent=s?'Edit subscription':'Add a subscription';$('serviceName').value=s?.name||'';$('price').value=s?.price||'';$('frequency').value=s?.frequency||'monthly';$('nextDate').value=s?.date||futureDate(7);$('category').value=s?.category||'Entertainment';$('modalBackdrop').classList.add('open');$('serviceName').focus();}
function closeModal(){$('modalBackdrop').classList.remove('open');editingId=null;}
['searchSubs','categoryFilter','sortSubs'].forEach(id=>$(id).addEventListener(id==='searchSubs'?'input':'change',render));
$('addTop').addEventListener('click',()=>openModal());$('addInline').addEventListener('click',()=>openModal());$('cancelModal').addEventListener('click',closeModal);
$('modalBackdrop').addEventListener('click',e=>{if(e.target===$('modalBackdrop'))closeModal()});document.addEventListener('keydown',e=>{if(e.key==='Escape')closeModal()});
$('subscriptionForm').addEventListener('submit',async e=>{
 e.preventDefault();const name=$('serviceName').value.trim(),price=Number($('price').value),frequency=$('frequency').value,date=$('nextDate').value,category=$('category').value;
 if(!name||!Number.isFinite(price)||price<=0||!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(date)){showToast('Please check the details and try again.');return;}
 if(cloudMode&&frequency==='weekly'){showToast('Cloud database supports monthly/yearly only. Choose one of those.');return;}
 const existing=subscriptions.find(s=>String(s.id)===String(editingId));
 const item={id:existing?.id||(cloudMode?crypto.randomUUID():String(Date.now())+Math.floor(Math.random()*1000)),name,price,frequency,date,category};
 try{if(cloudMode)await cloudSave(item);if(existing)subscriptions=subscriptions.map(s=>s.id===existing.id?item:s);else subscriptions.push(item);persist();render();closeModal();showToast(existing?'Subscription updated.':'Subscription saved.');}
 catch(err){showToast('Could not save: '+err.message);}
});
// Cloudflare Turnstile uses a public site key; the secret stays in Supabase.
const TURNSTILE_SITE_KEY = '0x4AAAAAAFegmnCaLbU3MXZX';
let captchaWidgetId = null;
function renderCaptcha(){
 if($('captchaPanel').hidden || captchaWidgetId !== null || !window.turnstile)return;
 try {
  captchaWidgetId=window.turnstile.render('#turnstileWidget',{
   sitekey:TURNSTILE_SITE_KEY,theme:'dark',
   'error-callback':()=>authMessage('CAPTCHA could not load. Refresh the page and try again.'),
   'expired-callback':()=>authMessage('CAPTCHA expired. Please complete the security check again.')
  });
 }catch(err){authMessage('CAPTCHA could not load. Please refresh and try again.');}
}
window.subzeroTurnstileLoaded=renderCaptcha;
function captchaToken(){return captchaWidgetId===null?'':(window.turnstile?.getResponse?.(captchaWidgetId)||'');}
function resetCaptcha(){if(captchaWidgetId!==null && window.turnstile)window.turnstile.reset(captchaWidgetId);}
function requireCaptcha(){
 const token=captchaToken();
 if(!token){authMessage('Please complete the CAPTCHA security check first.');return null;}
 return token;
}
$('authToggle').addEventListener('click',()=>{
 if(!keySetup())return;
 $('authForm').hidden=!$('authForm').hidden;
 $('captchaPanel').hidden=$('authForm').hidden;
 renderCaptcha();
});
async function authenticate(kind){
 if(!keySetup())return;
 const email=$('authEmail').value.trim(),password=$('authPassword').value;
 if(!email||password.length<6){authMessage('Enter a valid email and your password.');return;}
 if(kind==='signup'&&password.length<12){authMessage('New accounts need a password of at least 12 characters.');return;}
 const captcha_token=requireCaptcha();if(!captcha_token)return;
 try{
  if(kind==='signup'){
   const data=await api('/auth/v1/signup',{method:'POST',body:JSON.stringify({email,password,gotrue_meta_security:{captcha_token}})});
   if(!data.access_token){authMessage('Account requested. Check your email for a confirmation link, then return and sign in.');return;}
   session=data;
  }else{
   session=await api('/auth/v1/token?grant_type=password',{method:'POST',body:JSON.stringify({email,password,gotrue_meta_security:{captcha_token}})});
  }
  localStorage.setItem(SESSION_KEY,JSON.stringify(session));$('authPassword').value='';localBackup=readLocal();await cloudLoad();
 }catch(err){authMessage('Authentication failed: '+err.message);}
 finally{resetCaptcha();}
}
$('authForm').addEventListener('submit',e=>{e.preventDefault();authenticate('signin');});
$('signupBtn').addEventListener('click',()=>authenticate('signup'));
$('forgotBtn').addEventListener('click',async()=>{
 if(!keySetup())return;
 const email=$('authEmail').value.trim();
 if(!email){authMessage('Enter your email address first, then click Forgot password?');return;}
 const captcha_token=requireCaptcha();if(!captcha_token)return;
 try{
  await api('/auth/v1/recover',{method:'POST',body:JSON.stringify({email,gotrue_meta_security:{captcha_token}})});
  authMessage('If that email has an account, a recovery email will arrive. Open its link on this website.');
 }catch(err){authMessage('Could not request recovery: '+err.message);}
 finally{resetCaptcha();}
});
$('resetForm').addEventListener('submit',async e=>{
 e.preventDefault();const pass=$('newPassword').value;
 if(pass.length<12||pass!==$('confirmPassword').value){authMessage('Passwords must match and contain at least 12 characters.');return;}
 try{
  if(passwordChangeMode){
   if(!await ensureSession())throw new Error('Sign in again.');
   await api('/auth/v1/user',{method:'PUT',body:JSON.stringify({password:pass})});
   passwordChangeMode=false;$('resetForm').hidden=true;$('newPassword').value='';$('confirmPassword').value='';
   authMessage('Password changed successfully.');return;
  }
  if(!recoveryMode||!recoveryAccessToken)throw new Error('Open a fresh recovery email.');
  const res=await boundedFetch(SUPABASE_URL+'/auth/v1/user',{method:'PUT',headers:{apikey:publishableKey,Authorization:'Bearer '+recoveryAccessToken,'Content-Type':'application/json'},body:JSON.stringify({password:pass})});
  const body=await res.json().catch(()=>({}));if(!res.ok)throw new Error(body.msg||body.message||body.error_description||'Password update failed');
  $('newPassword').value='';$('confirmPassword').value='';recoveryMode=false;recoveryAccessToken=null;$('resetForm').hidden=true;
  await signOut();
  $('authForm').hidden=false;$('captchaPanel').hidden=false;renderCaptcha();authMessage('Password changed. Sign in with your new password.');
 }catch(err){authMessage('Password update failed: '+err.message);}
});
$('changePasswordBtn').addEventListener('click',async()=>{
 if(!session||!await ensureSession()){authMessage('Please sign in again.');return;}
 passwordChangeMode=true;$('resetForm').hidden=false;$('newPassword').value='';$('confirmPassword').value='';$('newPassword').focus();
});
$('cancelPasswordBtn').addEventListener('click',()=>{
 recoveryMode=false;recoveryAccessToken=null;passwordChangeMode=false;$('resetForm').hidden=true;$('newPassword').value='';$('confirmPassword').value='';updateAuthUI();
});

function checkRecoveryLink(){
 const hash=new URLSearchParams(location.hash.slice(1));
 if(hash.get('type')!=='recovery'||!hash.get('access_token'))return false;
 recoveryAccessToken=hash.get('access_token');recoveryMode=true;passwordChangeMode=false;
 if(!keySetup()){authMessage('To reset your password, reload and enter your Supabase publishable key (not your password).');return true;}
 history.replaceState(null,'',location.pathname+location.search);
 $('resetForm').hidden=false;$('authForm').hidden=true;
 authMessage('Recovery link verified. Enter a new password below.');
 return true;
}

$('signOutBtn').addEventListener('click',signOut);
$('importBtn').addEventListener('click',async()=>{
 if(!cloudMode||!localBackup.length)return;
 const eligible=localBackup.filter(s=>['monthly','yearly'].includes(s.frequency)&&s.name&&s.price>0);
 if(!eligible.length){authMessage('No monthly/yearly browser subscriptions to import. Weekly plans need a database upgrade.');return;}
 if(!confirm('Import '+eligible.length+' subscriptions from this browser into your cloud account? Existing cloud subscriptions will be kept.'))return;
 try{await ensureSession();const payload=eligible.map(s=>cloudRow({...s,id:crypto.randomUUID()}));await api('/rest/v1/subscriptions',{method:'POST',body:JSON.stringify(payload)});localBackup=[];await cloudLoad();showToast('Browser subscriptions imported.');}
 catch(err){authMessage('Import failed: '+err.message);}
});
try{session=JSON.parse(localStorage.getItem(SESSION_KEY)||'null');}catch{session=null;}
if(!checkRecoveryLink() && session&&publishableKey){localBackup=readLocal();cloudLoad().catch(e=>{if(session){cloudMode=true;subscriptions=[];render();updateAuthUI();authMessage('Cloud data unavailable. Reconnect and refresh before making changes.');}else authMessage('Please sign in again.');});}
$('exportBtn').addEventListener('click',()=>{const csv=['Name,Price,Frequency,Next payment,Category',...subscriptions.map(s=>[s.name,s.price,s.frequency,s.date,s.category].map(v=>{let value=String(v);if(/^[\s]*[=+@-]/.test(value)||/^[\t\r\n]/.test(value))value="'"+value;return '"'+value.replace(/"/g,'""')+'"'}).join(','))].join('\r\n');const blob=new Blob([csv],{type:'text/csv;charset=utf-8;'});const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download='subzero-subscriptions.csv';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);showToast('Backup CSV downloaded.');});
render();

if('serviceWorker' in navigator&&location.protocol==='https:'){
 navigator.serviceWorker.register('./sw.js').then(()=>{void updateNotificationStatus();}).catch(()=>{void updateNotificationStatus();});
}else void updateNotificationStatus();
