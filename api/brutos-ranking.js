// Ranking de clientes por sinais crus (so monitoramento ativo). Resolve so o topo (rapido).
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
  let tk=String(process.env.SEGWARE_TOKEN||"").replace(/[\r\n\t]+/g,"").trim(); if(!tk) return res.status(500).json({error:"SEGWARE_TOKEN ausente"});
  const auth=tk.startsWith("Bearer ")?tk:"Bearer "+tk;
  const companyId=String(req.query.companyId||""), startDate=req.query.startDate, endDate=req.query.endDate, mes=String(req.query.mes||""), eventCode=String(req.query.eventCode||"1130");
  // modo sondagem: ver campos da conta e formas de lookup
  if(req.query.probe){
    const id=String(req.query.probe);
    const out={};
    for(const p of ["/v2/accounts/"+id, "/v2/accounts?id="+id, "/v2/accounts?accountId="+id, "/v2/accounts?companyId="+companyId+"&size=1"]){
      try{ const r=await fetch("https://api.segware.com.br"+p,{headers:{Authorization:auth,Accept:"application/json"}}); const t=await r.text(); out[p]={status:r.status, body:t.slice(0,500)}; }catch(e){ out[p]={err:String(e.message)}; }
    }
    return res.status(200).json(out);
  }
  if(!companyId||!startDate||!endDate||!/^\d{4}-\d{2}$/.test(mes)) return res.status(400).json({error:"params"});
  const t0=new Date(startDate).getTime(), t1=new Date(endDate).getTime(), STEP=6*3600*1000;
  const wins=[]; for(let t=t0;t<t1;t+=STEP){ wins.push([new Date(t).toISOString(), new Date(Math.min(t+STEP,t1)).toISOString()]); }
  const cnt={};
  async function win(a,b){ const r=await fetch("https://api.segware.com.br/v1/events?startDate="+a+"&endDate="+b+"&companyId="+companyId+"&eventCode="+eventCode,{headers:{Authorization:auth,Accept:"application/json"}}); if(!r.ok) throw new Error("ev "+r.status); const j=await r.json(); if(Array.isArray(j)) for(const e of j){ const k=e.accountId; if(k!=null) cnt[k]=(cnt[k]||0)+1; } }
  try{ for(let i=0;i<wins.length;i+=18){ await Promise.all(wins.slice(i,i+18).map(w=>win(w[0],w[1]))); } }catch(e){ return res.status(502).json({error:"events: "+String(e.message)}); }
  let top=Object.keys(cnt).map(a=>({a, q:cnt[a]})).sort((x,y)=>y.q-x.q).slice(0,120);
  // resolver nome+status so do topo (lookup individual, em lote)
  const info={};
  async function resolve(id){ try{ const r=await fetch("https://api.segware.com.br/v2/accounts/"+id,{headers:{Authorization:auth,Accept:"application/json"}}); if(!r.ok){ info[id]={}; return; } const a=await r.json(); const st=String(a.status||a.accountStatus||a.situation||"").toUpperCase(); const ativo = (a.active===true)||(a.enabled===true)||/ATIV|ACTIVE|ENABLED|HABILIT/.test(st) || (a.active===undefined && a.enabled===undefined && st===""); info[id]={code:a.accountCode||a.code||String(id), name:a.name||a.fantasyName||a.tradeName||a.companyName||"", ativo}; }catch(e){ info[id]={}; } }
  for(let i=0;i<top.length;i+=20){ await Promise.all(top.slice(i,i+20).map(t=>resolve(t.a))); }
  const filial=MAP[companyId]||companyId;
  let rows=top.map(t=>({aid:t.a, qtd:t.q, ...(info[t.a]||{})})).filter(r=>r.ativo).slice(0,50);
  const out=rows.map(r=>({ chave:companyId+"|"+mes+"|"+r.aid, company_id:companyId, filial, mes, codigo_cliente:r.code||String(r.aid), nome_cliente:r.name||"", qtd:r.qtd, updated_at:new Date().toISOString() }));
  const url=(process.env.SUPABASE_URL||"").replace(/\/$/,""), anon=process.env.SUPABASE_ANON;
  const H={apikey:anon,Authorization:"Bearer "+anon,"Content-Type":"application/json"};
  await fetch(url+"/rest/v1/brutos_ranking?company_id=eq."+companyId+"&mes=eq."+mes,{method:"DELETE",headers:H});
  if(out.length){ const up=await fetch(url+"/rest/v1/brutos_ranking",{method:"POST",headers:{...H,Prefer:"return=minimal"},body:JSON.stringify(out)}); if(!up.ok) return res.status(500).json({error:"upsert "+up.status, det:(await up.text()).slice(0,160)}); }
  return res.status(200).json({companyId, filial, mes, clientes:out.length, avaliados:top.length, top:out.slice(0,5).map(r=>({nome:r.nome_cliente,qtd:r.qtd})) });
}
