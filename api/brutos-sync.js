// Agrega eventos crus (sinais) da Segware por filial/mes e grava em eventos_brutos.
// GET ?companyId=..&startDate=ISO&endDate=ISO&mes=YYYY-MM[&eventCode=1130]
const MAP={3244:"SERVIS CEAR\u00c1",3247:"SECOPI PIAU\u00cd",3249:"SERVIS MARANH\u00c3O",3251:"SERVIS AMAZONAS",6699:"Maver Monitoramento",3246:"1 P3 SOLUCOES",7127:"2 PROGUARD",10635:"4 PRIORIDADE",8021:"OVERTEC",11339:"EMPRESA SEGWARE 11339",12403:"HISEG BAHIA"};
async function authed(req){
  const url=(process.env.SUPABASE_URL||"").replace(/\/$/,""), anon=process.env.SUPABASE_ANON;
  if(!url||!anon) return false;
  const sk=req.headers["x-sync-key"];
  if(sk){ try{ const r=await fetch(url+"/rest/v1/rpc/segware_chave_ok",{method:"POST",headers:{apikey:anon,Authorization:"Bearer "+anon,"Content-Type":"application/json"},body:JSON.stringify({k:String(sk)})}); return r.ok && (await r.json())===true; }catch(e){ return false; } }
  const tok=String(req.headers.authorization||"").replace(/^Bearer /,"");
  if(!tok) return false;
  try{ const r=await fetch(url+"/auth/v1/user",{headers:{apikey:anon,Authorization:"Bearer "+tok}}); return r.ok; }catch(e){ return false; }
}
export default async function handler(req,res){
  if(!(await authed(req))) return res.status(401).json({error:"nao autorizado"});
  let tk=String(process.env.SEGWARE_TOKEN||"").replace(/[\r\n\t]+/g,"").trim();
  if(!tk) return res.status(500).json({error:"SEGWARE_TOKEN ausente"});
  const auth=tk.startsWith("Bearer ")?tk:"Bearer "+tk;
  const companyId=String(req.query.companyId||""), startDate=req.query.startDate, endDate=req.query.endDate, mes=String(req.query.mes||""), eventCode=String(req.query.eventCode||"1130");
  if(!companyId||!startDate||!endDate||!/^\d{4}-\d{2}$/.test(mes)) return res.status(400).json({error:"params: companyId,startDate,endDate,mes(YYYY-MM)"});
  const t0=new Date(startDate).getTime(), t1=new Date(endDate).getTime(), STEP=6*3600*1000;
  if(!(t1>t0)) return res.status(400).json({error:"intervalo invalido"});
  const wins=[]; for(let t=t0;t<t1;t+=STEP){ wins.push([new Date(t).toISOString(), new Date(Math.min(t+STEP,t1)).toISOString()]); }
  async function cnt(a,b){ const r=await fetch("https://api.segware.com.br/v1/events?startDate="+a+"&endDate="+b+"&companyId="+companyId+"&eventCode="+eventCode,{headers:{Authorization:auth,Accept:"application/json"}}); if(!r.ok) throw new Error("seg "+r.status); const j=await r.json(); return Array.isArray(j)?j.length:0; }
  let total=0; const BATCH=8;
  try{
    for(let i=0;i<wins.length;i+=BATCH){
      const part=await Promise.all(wins.slice(i,i+BATCH).map(w=>cnt(w[0],w[1])));
      for(const c of part) total+=c;
    }
  }catch(e){ return res.status(502).json({error:"falha Segware: "+String(e.message)}); }
  const filial=MAP[companyId]||companyId;
  const row={ chave:companyId+"|"+mes, codigo_cliente:null, filial, nome_cliente:filial, semana:mes+"-01", qtd_bruto:total, updated_at:new Date().toISOString() };
  const url=(process.env.SUPABASE_URL||"").replace(/\/$/,""), anon=process.env.SUPABASE_ANON;
  const up=await fetch(url+"/rest/v1/eventos_brutos?on_conflict=chave",{method:"POST",headers:{apikey:anon,Authorization:"Bearer "+anon,"Content-Type":"application/json",Prefer:"resolution=merge-duplicates,return=minimal"},body:JSON.stringify([row])});
  if(!up.ok) return res.status(500).json({error:"upsert "+up.status, detalhe:(await up.text()).slice(0,200)});
  return res.status(200).json({companyId, filial, mes, total, janelas:wins.length});
}
