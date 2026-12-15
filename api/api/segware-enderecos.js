// Busca endereco/coordenada de contas na Segware por companyId. Mesmo padrao de auth dos demais endpoints.
async function authed(req){
  const url=(process.env.SUPABASE_URL||"").replace(/\/$/,""), anon=process.env.SUPABASE_ANON;
  if(!url||!anon) return false;
  const sk=req.headers["x-sync-key"];
  if(sk){ try{ const r=await fetch(url+"/rest/v1/rpc/segware_chave_ok",{method:"POST",headers:{apikey:anon,Authorization:"Bearer "+anon,"Content-Type":"application/json"},body:JSON.stringify({k:String(sk)})}); return r.ok && (await r.json())===true; }catch(e){ return false; } }
  const tok=String(req.headers.authorization||"").replace(/^Bearer /,"");
  if(!tok) return false;
  try{ const r=await fetch(url+"/auth/v1/user",{headers:{apikey:anon,Authorization:"Bearer "+tok}}); return r.ok; }catch(e){ return false; }
}
function pick(o,names){ for(const n of names){ if(o[n]!=null && o[n]!=="") return o[n]; } return null; }
function extractAddr(a){
  const street=pick(a,["address","street","logradouro","addressStreet","addressDescription"]);
  const num=pick(a,["addressNumber","number","numero","addressNum"]);
  const bairro=pick(a,["neighborhood","district","bairro","addressNeighborhood"]);
  const city=pick(a,["city","cidade","addressCity","cityName"]);
  const uf=pick(a,["state","uf","addressState","stateAbbreviation"]);
  const zip=pick(a,["zipCode","cep","postalCode","addressZipCode"]);
  const lat=pick(a,["latitude","lat","geoLat","addressLatitude"]);
  const lng=pick(a,["longitude","lng","long","geoLng","addressLongitude"]);
  const full=[street,num,bairro,city,uf].filter(Boolean).join(", ");
  return { endereco:full||null, cidade:city||null, uf:uf||null, cep:zip||null, lat:lat!=null?Number(lat):null, lng:lng!=null?Number(lng):null };
}
export default async function handler(req,res){
  if(!(await authed(req))) return res.status(401).json({error:"nao autorizado"});
  let tk=String(process.env.SEGWARE_TOKEN||"").replace(/[\r\n\t]+/g,"").trim();
  if(!tk) return res.status(500).json({error:"sem token"});
  const auth=tk.startsWith("Bearer ")?tk:"Bearer "+tk;
  const companyId=String(req.query.companyId||"");
  if(!companyId) return res.status(400).json({error:"companyId"});
  const raw=!!req.query.raw;
  const codes=String(req.query.codes||"").split(",").map(function(s){return s.trim();}).filter(Boolean);
  const want=new Set(codes);
  try{
    if(raw){
      const r=await fetch("https://api.segware.com.br/v2/accounts?companyId="+companyId+"&page=0&size=50",{headers:{Authorization:auth,Accept:"application/json"}});
      if(!r.ok) return res.status(502).json({error:"accounts "+r.status});
      const j=await r.json(); const arr=Array.isArray(j)?j:(j.content||j.data||[]);
      const first=arr[0]||null;
      return res.status(200).json({ n:arr.length, keys:first?Object.keys(first):[], first:first, amostra:first?extractAddr(first):null });
    }
    const out={}; let scanned=0;
    for(let pg=0; pg<25; pg++){
      const r=await fetch("https://api.segware.com.br/v2/accounts?companyId="+companyId+"&page="+pg+"&size=1000",{headers:{Authorization:auth,Accept:"application/json"}});
      if(!r.ok) break;
      const j=await r.json(); const arr=Array.isArray(j)?j:(j.content||j.data||[]);
      for(const a of arr){ const code=String(a.accountCode||a.code||a.id); scanned++; if(want.size===0||want.has(code)){ out[code]=extractAddr(a); } }
      if(want.size && Object.keys(out).length>=want.size) break;
      if(arr.length<1000) break;
    }
    return res.status(200).json({ scanned:scanned, encontrados:Object.keys(out).length, enderecos:out });
  }catch(e){ return res.status(502).json({error:String(e.message)}); }
}
