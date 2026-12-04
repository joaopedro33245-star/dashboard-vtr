// TESTE TEMPORARIO - proxy GET read-only para a API Segware. REMOVER apos uso.
async function authed(req){
  const url=(process.env.SUPABASE_URL||"").replace(/\/$/,""), anon=process.env.SUPABASE_ANON;
  if(!url||!anon) return false;
  const tok=String(req.headers.authorization||"").replace(/^Bearer /,"");
  if(!tok) return false;
  try{ const r=await fetch(url+"/auth/v1/user",{headers:{apikey:anon,Authorization:"Bearer "+tok}}); return r.ok; }catch(e){ return false; }
}
export default async function handler(req,res){
  if(!(await authed(req))) return res.status(401).json({error:"nao autorizado"});
  let tk=String(process.env.SEGWARE_TOKEN||"").replace(/[\r\n\t]+/g,"").trim();
  if(!tk) return res.status(500).json({error:"SEGWARE_TOKEN ausente"});
  const path=String(req.query.path||"");
  if(!path.startsWith("/")) return res.status(400).json({error:"path deve comecar com /"});
  const base=req.query.base==="cloud"?"https://cloud.segware.com.br":"https://api.segware.com.br";
  const auth=tk.startsWith("Bearer ")?tk:"Bearer "+tk;
  try{
    const r=await fetch(base+path,{headers:{Authorization:auth,Accept:"application/json"}});
    const text=await r.text();
    let body; try{ body=JSON.parse(text); }catch(e){ body=null; }
    const out={status:r.status, isArray:Array.isArray(body)};
    if(Array.isArray(body)){ out.len=body.length; out.keys=Object.keys(body[0]||{}).slice(0,40); out.sample=body.slice(0,1); }
    else if(body&&typeof body==="object"){ out.keys=Object.keys(body).slice(0,40); out.sample=body; }
    else { out.textHead=String(text).slice(0,400); }
    res.status(200).json(out);
  }catch(e){ res.status(502).json({error:String(e.message)}); }
}
