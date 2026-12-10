import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import OpenAI from 'openai';
import pg from 'pg';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import crypto from 'node:crypto';

const { Pool } = pg;
const app = express();
const port = Number(process.env.PORT || 8080);
const pool = process.env.DATABASE_URL ? new Pool({ connectionString: process.env.DATABASE_URL, ssl: process.env.PGSSLMODE === 'disable' ? false : { rejectUnauthorized: false } }) : null;
const openai = process.env.OPENAI_API_KEY ? new OpenAI({ apiKey: process.env.OPENAI_API_KEY }) : null;
const jwtSecret = process.env.JWT_SECRET || '';
const setupKey = process.env.DEERA_SETUP_KEY || '';
const appToken = process.env.DEERA_APP_TOKEN || '';

app.disable('x-powered-by');
app.use(helmet());
const allowedOrigins=(process.env.ALLOWED_ORIGINS||'').split(',').map(x=>x.trim()).filter(Boolean);
app.use(cors({ origin:(origin,callback)=>callback(null,!origin||origin==='null'||allowedOrigins.includes(origin)), methods:['GET','POST','PUT','OPTIONS'], allowedHeaders:['Content-Type','Authorization'] }));
app.use(express.json({ limit:'2mb' }));
app.use('/api/', rateLimit({ windowMs:60_000, limit:60, standardHeaders:'draft-7', legacyHeaders:false }));

const ready = () => Boolean(pool && jwtSecret.length >= 32);
function legacyToken(req) {
  const supplied=(req.headers.authorization||'').replace(/^Bearer\\s+/i,'');
  return Boolean(appToken && supplied.length===appToken.length && crypto.timingSafeEqual(Buffer.from(supplied),Buffer.from(appToken)));
}
async function auth(req,res,next) {
  if (legacyToken(req)) { req.user={ id:null, orgId:'legacy', role:'owner' }; return next(); }
  if (!ready()) return res.status(503).json({error:'database_not_configured'});
  try {
    const token=(req.headers.authorization||'').replace(/^Bearer\\s+/i,'');
    const claims=jwt.verify(token,jwtSecret);
    const result=await pool.query('SELECT id, org_id, role, active FROM users WHERE id=$1',[claims.sub]);
    const user=result.rows[0];
    if(!user || !user.active) return res.status(401).json({error:'unauthorized'});
    req.user={id:user.id,orgId:user.org_id,role:user.role};
    next();
  } catch { return res.status(401).json({error:'unauthorized'}); }
}
function requireOwner(req,res,next){if(req.user?.role!=='owner'&&req.user?.role!=='admin')return res.status(403).json({error:'forbidden'});next()}
function fail(res,error,status=400){return res.status(status).json({error})}

app.get('/health', async (_req,res)=>{
 let db=false; if(pool){try{await pool.query('SELECT 1');db=true}catch{}}
 res.json({ok:true,service:'Deera API',databaseConfigured:Boolean(pool),databaseReady:db,authenticationReady:ready(),aiConfigured:Boolean(openai),shippingAdapterFramework:true});
});

app.post('/api/auth/register-owner', async(req,res)=>{
 if(!ready()) return fail(res,'database_not_configured',503);
 if(!setupKey || req.body?.setupKey!==setupKey) return fail(res,'invalid_setup_key',403);
 const email=String(req.body?.email||'').trim().toLowerCase();
 const password=String(req.body?.password||'');
 const businessName=String(req.body?.businessName||'Deera').trim().slice(0,120);
 if(!/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(email)||password.length<12) return fail(res,'valid_email_and_12_char_password_required');
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  const count=await client.query('SELECT count(*)::int AS n FROM organizations');
  if(count.rows[0].n>0) {await client.query('ROLLBACK');return fail(res,'owner_already_registered',409)}
  const org=(await client.query('INSERT INTO organizations(name) VALUES($1) RETURNING id',[businessName])).rows[0];
  const hash=await bcrypt.hash(password,12);
  const user=(await client.query("INSERT INTO users(org_id,email,password_hash,role) VALUES($1,$2,$3,'owner') RETURNING id,org_id,role,email",[org.id,email,hash])).rows[0];
  await client.query('COMMIT');
  const token=jwt.sign({sub:user.id,orgId:user.org_id,role:user.role},jwtSecret,{expiresIn:'30d',issuer:'deera-api'});
  res.status(201).json({token,user:{id:user.id,email:user.email,role:user.role},organization:{id:org.id,name:businessName}});
 }catch(e){await client.query('ROLLBACK');if(e.code==='23505')return fail(res,'email_already_exists',409);console.error(e);return fail(res,'registration_failed',500)}finally{client.release()}
});

app.post('/api/auth/login',async(req,res)=>{
 if(!ready())return fail(res,'database_not_configured',503);
 const email=String(req.body?.email||'').trim().toLowerCase(),password=String(req.body?.password||'');
 const r=await pool.query('SELECT id,org_id,email,password_hash,role,active FROM users WHERE email=$1',[email]);
 const u=r.rows[0];if(!u||!u.active||!(await bcrypt.compare(password,u.password_hash)))return fail(res,'invalid_credentials',401);
 const token=jwt.sign({sub:u.id,orgId:u.org_id,role:u.role},jwtSecret,{expiresIn:'30d',issuer:'deera-api'});
 res.json({token,user:{id:u.id,email:u.email,role:u.role}});
});

app.get('/api/auth/me',auth,(req,res)=>res.json({user:req.user}));

// Snapshot sync is deliberately optimistic: a stale device receives 409 and must pull/resolve,
// never silently overwrite a newer copy.
app.get('/api/sync',auth,async(req,res)=>{
 if(!pool||!req.user.orgId||req.user.orgId==='legacy')return fail(res,'account_sync_requires_user_login',503);
 const r=await pool.query('SELECT version,payload,updated_at FROM sync_snapshots WHERE org_id=$1',[req.user.orgId]);
 const row=r.rows[0];res.json({version:row?.version||0,payload:row?.payload||null,updatedAt:row?.updated_at||null});
});
app.put('/api/sync',auth,async(req,res)=>{
 if(!pool||!req.user.orgId||req.user.orgId==='legacy')return fail(res,'account_sync_requires_user_login',503);
 const payload=req.body?.payload,baseVersion=Number(req.body?.baseVersion);
 if(!payload||typeof payload!=='object'||Array.isArray(payload)||!Number.isInteger(baseVersion)||baseVersion<0)return fail(res,'invalid_sync_payload');
 const encoded=JSON.stringify(payload);if(encoded.length>1_500_000)return fail(res,'sync_payload_too_large',413);
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  const current=await client.query('SELECT version FROM sync_snapshots WHERE org_id=$1 FOR UPDATE',[req.user.orgId]);
  const version=current.rows[0]?.version||0;
  if(version!==baseVersion){await client.query('ROLLBACK');return res.status(409).json({error:'sync_conflict',serverVersion:version})}
  const next=version+1;
  await client.query(`INSERT INTO sync_snapshots(org_id,version,payload,updated_by) VALUES($1,$2,$3::jsonb,$4)
    ON CONFLICT(org_id) DO UPDATE SET version=EXCLUDED.version,payload=EXCLUDED.payload,updated_by=EXCLUDED.updated_by,updated_at=now()`,
    [req.user.orgId,next,encoded,req.user.id]);
  await client.query('INSERT INTO audit_logs(org_id,user_id,action,entity,details) VALUES($1,$2,$3,$4,$5::jsonb)',
    [req.user.orgId,req.user.id,'sync.push','business_snapshot',JSON.stringify({version:next})]);
  await client.query('COMMIT');res.json({ok:true,version:next});
 }catch(e){await client.query('ROLLBACK');console.error(e);fail(res,'sync_failed',500)}finally{client.release()}
});

app.get('/api/audit',auth,requireOwner,async(req,res)=>{
 if(!pool||req.user.orgId==='legacy')return fail(res,'database_not_configured',503);
 const r=await pool.query('SELECT a.id,a.action,a.entity,a.details,a.created_at,u.email FROM audit_logs a LEFT JOIN users u ON u.id=a.user_id WHERE a.org_id=$1 ORDER BY a.created_at DESC LIMIT 100',[req.user.orgId]);
 res.json({entries:r.rows});
});

const aiTools=[
 {type:'function',name:'get_business_summary',description:'Return totals from the current Deera business snapshot.',parameters:{type:'object',properties:{},required:[],additionalProperties:false},strict:true},
 {type:'function',name:'find_low_stock_items',description:'Find items whose available quantity is at or below their configured minimum stock.',parameters:{type:'object',properties:{},required:[],additionalProperties:false},strict:true}
];
function summarize(snapshot={}){
 const invoices=Array.isArray(snapshot.invoices)?snapshot.invoices:[];
 const expenses=Array.isArray(snapshot.expenses)?snapshot.expenses:[];
 const items=Array.isArray(snapshot.items)?snapshot.items:[];
 const sales=invoices.reduce((s,x)=>s+(Number(x.total)||0),0),paid=invoices.reduce((s,x)=>s+(Number(x.paid)||0),0);
 return {invoiceCount:invoices.length,sales,paid,receivables:Math.max(0,sales-paid),expenses:expenses.reduce((s,x)=>s+(Number(x.amount)||0),0),itemsCount:items.length,currency:'EGP'};
}
app.post('/api/ai/chat',auth,async(req,res)=>{
 if(!openai)return fail(res,'ai_not_configured',503);
 const message=String(req.body?.message||'').trim();if(!message||message.length>4000)return fail(res,'invalid_message');
 let snapshot=req.body?.businessContext&&typeof req.body.businessContext==='object'?req.body.businessContext:{};
 if(pool&&req.user.orgId&&req.user.orgId!=='legacy'){
  const r=await pool.query('SELECT payload FROM sync_snapshots WHERE org_id=$1',[req.user.orgId]);
  if(r.rows[0]?.payload)snapshot=r.rows[0].payload;
 }
 const context=JSON.stringify(summarize(snapshot)).slice(0,10000);
 try{
  const instructions='أنت Deera AI، مساعد إداري باللغة العربية المصرية. اعتمد فقط على بيانات Deera المقدمة. لا تخترع أرقاماً. استخدم أدوات القراءة عند الحاجة. لا تنفذ أي تغيير أو عملية مالية أو شحن؛ جهّز اقتراحاً فقط واطلب موافقة صريحة داخل التطبيق قبل أي إجراء.';
  let response=await openai.responses.create({model:process.env.OPENAI_MODEL||'gpt-4.1-mini',instructions,tools:aiTools,input:'ملخص النشاط الحالي: '+context+'\\nسؤال المستخدم: '+message});
  for(let turn=0;turn<3;turn++){
   const calls=(response.output||[]).filter(item=>item.type==='function_call');
   if(!calls.length)break;
   const outputs=[];
   for(const call of calls){
    let result={error:'unsupported_tool'};
    try{
     if(call.name==='get_business_summary')result=summarize(snapshot);
     if(call.name==='find_low_stock_items'){
      const items=Array.isArray(snapshot.items)?snapshot.items:[];
      result={items:items.filter(item=>Number.isFinite(Number(item.quantity))&&Number(item.quantity)<=Number(item.minStock??0)).map(item=>({name:item.name,quantity:Number(item.quantity),minimum:Number(item.minStock??0)}))};
     }
    }catch{result={error:'tool_execution_failed'}}
    outputs.push({type:'function_call_output',call_id:call.call_id,output:JSON.stringify(result)});
   }
   response=await openai.responses.create({model:process.env.OPENAI_MODEL||'gpt-4.1-mini',instructions,tools:aiTools,input:outputs,previous_response_id:response.id});
  }
  res.json({answer:response.output_text||'لم أتمكن من تكوين رد واضح.'});
 }catch(e){console.error('AI failed',e?.message||e);fail(res,'ai_request_failed',502)}
});

const adapters=new Map();
export function registerShippingAdapter(providerId,adapter){
 if(!/^[a-z0-9_-]{2,50}$/.test(providerId)||!adapter||typeof adapter.createShipment!=='function'||typeof adapter.trackShipment!=='function')throw new Error('Invalid shipping adapter contract');
 adapters.set(providerId,adapter);
}
app.get('/api/shipping/providers',auth,(_req,res)=>{
 const configured=(process.env.SHIPPING_PROVIDERS_JSON||'[]');
 let config=[];try{config=JSON.parse(configured)}catch{return fail(res,'invalid_shipping_config',500)}
 res.json({providers:config.map(p=>({id:p.id,name:p.name,connected:adapters.has(p.id),capabilities:adapters.has(p.id)?['create','track']:[],status:adapters.has(p.id)?'adapter_loaded':'credentials_or_adapter_required'}))});
});
app.post('/api/shipping/:providerId/shipments',auth,async(req,res)=>{
 const adapter=adapters.get(req.params.providerId);if(!adapter)return fail(res,'shipping_adapter_not_available',501);
 if(!['owner','admin'].includes(req.user.role))return fail(res,'forbidden',403);
 try{const result=await adapter.createShipment(req.body);res.status(201).json({shipment:result})}catch(e){console.error('Shipping create failed',e?.message||e);fail(res,'shipping_provider_error',502)}
});
app.get('/api/shipping/:providerId/shipments/:trackingNumber',auth,async(req,res)=>{
 const adapter=adapters.get(req.params.providerId);if(!adapter)return fail(res,'shipping_adapter_not_available',501);
 try{res.json({shipment:await adapter.trackShipment(req.params.trackingNumber)})}catch(e){console.error('Shipping tracking failed',e?.message||e);fail(res,'shipping_provider_error',502)}
});

app.use((err,_req,res,_next)=>{console.error(err);res.status(500).json({error:'server_error'})});
app.listen(port,()=>console.log(`Deera API listening on ${port}`));
