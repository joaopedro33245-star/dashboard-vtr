// Relatório: contas com o MONITORAMENTO DESABILITADO (serviço 17) dentro de janelas de horário.
// Fonte: API interna do Sigma Cloud (cloud.segware.com.br) — a única que guarda o histórico
// de habilitar/desabilitar com data/hora e quem fez. Login via SIGMA_EMAIL/SIGMA_PASS.
//
// Uso (precisa de sessão do dashboard):
//   GET  /api/contas-desabilitadas?fase=contas&companyId=3244
//        -> { contas:[{id,accountCode,tradeName,companyName,enabled}], total }
//   POST /api/contas-desabilitadas?fase=hist   body: { ids:[...], meses?:3, janelas?:[["11:00","11:15"],["23:00","23:15"]] }
//        -> { achados:[{accountCode,tradeName,companyName,quando,hora,quem,observacao,status}], checados }
//
// O serviço 17 = monitoramento de alarme. status=false = DESABILITADO.

const MASTER = "6319";
const SIGMA_BASE = "https://cloud.segware.com.br/server/api/v1/" + MASTER;

async function autorizado(req) {
  const url = (process.env.SUPABASE_URL || "").replace(/\/$/, ""), anon = process.env.SUPABASE_ANON;
  if (!url || !anon) return false;
  try {
    const auth = req.headers.authorization || "";
    if (!auth.startsWith("Bearer ")) return false;
    const r = await fetch(url + "/auth/v1/user", { headers: { apikey: anon, Authorization: auth } });
    return r.ok;
  } catch { return false; }
}

async function sigmaToken() {
  const email = (process.env.SIGMA_EMAIL || "").trim(), senha = process.env.SIGMA_PASS || "";
  if (!email || !senha) throw new Error("SIGMA_EMAIL/SIGMA_PASS não configurados no Vercel");
  const r = await fetch("https://cloud.segware.com.br/server/v3/auth", {
    method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ type: "WEB", email, password: senha }),
  });
  const t = await r.text(); let j = {}; try { j = JSON.parse(t); } catch {}
  if (!r.ok) throw new Error("Login do Sigma falhou (" + r.status + "): " + t.slice(0, 120));
  if (j && j.tempToken && !j.token) throw new Error("Usuário do Sigma exige 2FA — use um usuário dedicado sem 2FA");
  const bruto = (j && (j.token || j.accessToken || j.jwt || j.access_token || j.jwtToken)) ||
    (/^eyJ[\w-]+\.[\w-]+\./.test(t.trim().replace(/^"|"$/g, "")) ? t.trim().replace(/^"|"$/g, "") : null) ||
    r.headers.get("authorization") || r.headers.get("x-auth-token") || r.headers.get("token");
  if (!bruto) throw new Error("Login do Sigma não retornou token");
  return String(bruto).startsWith("Bearer ") ? String(bruto) : "Bearer " + bruto;
}

// roda tarefas com concorrência limitada
async function emLotes(itens, limite, fn) {
  const out = []; let i = 0;
  async function worker() { while (i < itens.length) { const k = i++; try { out[k] = await fn(itens[k], k); } catch (e) { out[k] = { _erro: e.message }; } } }
  await Promise.all(Array.from({ length: Math.min(limite, itens.length) }, worker));
  return out;
}

// enumera TODAS as contas via busca por prefixo numérico 00..99 (o search casa substring do código/nome)
async function enumerarContas(auth, companyId) {
  const H = { Authorization: auth, Accept: "application/json" };
  const prefixos = [];
  for (let a = 0; a <= 9; a++) for (let b = 0; b <= 9; b++) prefixos.push("" + a + b);
  const mapa = new Map();
  await emLotes(prefixos, 8, async (p) => {
    const r = await fetch(SIGMA_BASE + "/clientsAndAccounts?type=ACCOUNT&searchText=" + p, { headers: H });
    if (!r.ok) return; // query_limit num prefixo raro — ignora (coberto por outros)
    let arr = []; try { arr = await r.json(); } catch { return; }
    if (!Array.isArray(arr)) return;
    for (const a of arr) {
      if (a && a.type === "account" && (a.id || a.accountId)) {
        const id = a.id || a.accountId;
        if (!companyId || String(a.companyId) === String(companyId)) {
          if (!mapa.has(id)) mapa.set(id, { id, accountCode: a.accountCode, tradeName: a.tradeName, companyName: a.companyName, companyId: a.companyId, enabled: a.enabled });
        }
      }
    }
  });
  return [...mapa.values()];
}

const PARTES = iso => {
  const d = new Date(iso);
  const p = Object.fromEntries(new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Fortaleza", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(d).map(x => [x.type, x.value]));
  if (p.hour === "24") p.hour = "00";
  return p;
};

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (!(await autorizado(req))) return res.status(401).json({ error: "Sessão inválida — faça login no dashboard" });
  const fase = String(req.query.fase || "");
  try {
    const auth = await sigmaToken();

    if (fase === "contas") {
      const companyId = req.query.companyId ? String(req.query.companyId) : null;
      const contas = await enumerarContas(auth, companyId);
      return res.status(200).json({ total: contas.length, contas });
    }

    if (fase === "chipDiag") {
      let b = req.body || {}; if (typeof b === "string") { try { b = JSON.parse(b); } catch { b = {}; } }
      const st = String(b.searchText || "").trim();
      const H = { Authorization: auth, Accept: "application/json" };
      let arr = [];
      try { const r = await fetch(SIGMA_BASE + "/clientsAndAccounts?type=ACCOUNT&searchText=" + encodeURIComponent(st), { headers: H }); if (r.ok) arr = await r.json(); } catch (e) {}
      const out = [];
      for (const a of (Array.isArray(arr) ? arr : []).slice(0, 8)) {
        const id = a.id || a.accountId;
        let g = null; try { const rg = await fetch(SIGMA_BASE + "/accounts/" + id + "/gprs", { headers: H }); if (rg.ok) g = await rg.json(); } catch (e) {}
        out.push({ id, accountCode: a.accountCode, tradeName: a.tradeName, companyId: a.companyId, gprsKeys: g ? Object.keys(g) : null, simCard: g ? g.simCard : null, gprs: g });
      }
      return res.status(200).json({ found: (Array.isArray(arr) ? arr.length : 0), out });
    }

    if (fase === "chavesLivres") {
      const companyId = req.query.companyId ? String(req.query.companyId) : "3244";
      const need = Math.min(Number(req.query.need) || 40, 300);
      const digits = Number(req.query.digits) || 4;
      const PUB = (process.env.SEGWARE_TOKEN || "").replace(/[\r\n\t]+/g, "").trim();
      const pubH = { Authorization: PUB.startsWith("Bearer ") ? PUB : "Bearer " + PUB, Accept: "application/json" };
      let arr = [];
      try { const r = await fetch("https://api.segware.com.br/v2/accounts?companyId=" + companyId, { headers: pubH }); arr = await r.json(); } catch (e) { return res.status(200).json({ error: "fetch: " + e.message }); }
      const used = new Set((Array.isArray(arr) ? arr : []).map(a => String(a.accountCode || "").toUpperCase()));
      const max = digits >= 5 ? 99999 : 9999;
      const livres = [];
      for (let n = 1; n <= max && livres.length < need; n++) { const c = String(n).padStart(digits, "0"); if (!used.has(c)) livres.push(c); }
      return res.status(200).json({ totalContas: Array.isArray(arr) ? arr.length : 0, usadas4dig: [...used].filter(c => /^\d{4}$/.test(c)).length, livres });
    }

    if (fase === "criarConta") {
      let b = req.body || {}; if (typeof b === "string") { try { b = JSON.parse(b); } catch { b = {}; } }
      const payload = b.payload;
      if (!payload || !payload.accountDTO) return res.status(400).json({ error: "payload ausente ou sem accountDTO" });
      const PUB = (process.env.SEGWARE_TOKEN || "").replace(/[\r\n\t]+/g, "").trim();
      const pubH = { Authorization: PUB.startsWith("Bearer ") ? PUB : "Bearer " + PUB, Accept: "application/json", "Content-Type": "application/json" };
      const rc = await fetch("https://api.segware.com.br/v3/clients/withAccount", { method: "POST", headers: pubH, body: JSON.stringify(payload) });
      const txt = await rc.text(); let j = null; try { j = JSON.parse(txt); } catch {}
      return res.status(200).json({ apiStatus: rc.status, ok: rc.status >= 200 && rc.status < 300, body: j != null ? j : txt.slice(0, 600) });
    }

    if (fase === "criarContato") {
      let b = req.body || {}; if (typeof b === "string") { try { b = JSON.parse(b); } catch { b = {}; } }
      const accountId = b.accountId; const ct = b.contato;
      if (!accountId || !ct || !ct.name) return res.status(400).json({ error: "accountId/contato ausente" });
      const authc = await sigmaToken();
      const Hc = { Authorization: authc, Accept: "application/json", "Content-Type": "application/json" };
      const baseV2 = SIGMA_BASE.replace("/v1/", "/v2/");
      const payload = { name: String(ct.name).slice(0, 100), partitionPanelCode: [], contactReason: [], allPartitions: true, list: 0, priority: 0, countryCodePhone01: "55", countryCodePhone02: "55", countrySiglaPhone01: "BR", countrySiglaPhone02: "BR", phone01: ct.phone01 ? String(ct.phone01) : "", phone02: ct.phone02 ? String(ct.phone02) : "", receivesIvrWhatsappNotification: false, showUserAsContact: true, whatsappPhone01: false, whatsappPhone02: false };
      if (ct.function) payload.function = ct.function;
      const rc2 = await fetch(baseV2 + "/accounts/" + accountId + "/usersAndContacts", { method: "POST", headers: Hc, body: JSON.stringify(payload) });
      const tc = await rc2.text(); let jc = null; try { jc = JSON.parse(tc); } catch {}
      return res.status(200).json({ apiStatus: rc2.status, ok: rc2.status >= 200 && rc2.status < 300, body: jc != null ? jc : tc.slice(0, 400) });
    }

    if (fase === "criarZona") {
      let b = req.body || {}; if (typeof b === "string") { try { b = JSON.parse(b); } catch { b = {}; } }
      const accountId = b.accountId; const zona = b.zona;
      if (!accountId || !zona || !zona.code) return res.status(400).json({ error: "accountId/zona ausente" });
      const authz = await sigmaToken();
      const Hz = { Authorization: authz, Accept: "application/json", "Content-Type": "application/json" };
      const rz = await fetch(SIGMA_BASE + "/accounts/" + accountId + "/zones", { method: "POST", headers: Hz, body: JSON.stringify({ cameras: [], products: [], code: String(zona.code), name: String(zona.name || "") }) });
      const tz = await rz.text(); let jz = null; try { jz = JSON.parse(tz); } catch {}
      return res.status(200).json({ apiStatus: rz.status, ok: rz.status >= 200 && rz.status < 300, body: jz != null ? jz : tz.slice(0, 400) });
    }

    if (fase === "hist") {
      let b = req.body || {}; if (typeof b === "string") { try { b = JSON.parse(b); } catch { b = {}; } }
      const ids = Array.isArray(b.ids) ? b.ids.slice(0, 400) : [];
      if (!ids.length) return res.status(400).json({ error: "Informe ids[] (até 400 por chamada)" });
      const meses = Number(b.meses) || 3;
      const corte = Date.now() - meses * 30 * 864e5;
      const janelas = (b.janelas && b.janelas.length ? b.janelas : [["11:00", "11:15"], ["23:00", "23:15"]])
        .map(([i, f]) => [i.replace(":", ""), f.replace(":", "")]); // "1100","1115"
      const naJanela = (hhmm) => janelas.some(([i, f]) => hhmm >= i && hhmm < f);
      const H = { Authorization: auth, Accept: "application/json" };
      const achados = [];
      await emLotes(ids, 10, async (id) => {
        const r = await fetch(SIGMA_BASE + "/accounts/" + id, { headers: H });
        if (!r.ok) return;
        let j = {}; try { j = await r.json(); } catch { return; }
        const hist = Array.isArray(j.historic) ? j.historic : [];
        for (const h of hist) {
          if (h.service !== 17) continue;        // 17 = monitoramento de alarme
          if (h.status !== false) continue;       // false = DESABILITADO
          if (!h.changeDate || h.changeDate < corte) continue;
          const p = PARTES(h.changeDate);
          const hhmm = p.hour + p.minute;
          if (!naJanela(hhmm)) continue;
          achados.push({
            accountCode: j.accountCode, tradeName: j.tradeName, companyName: j.corporateName || j.tradeName,
            quando: `${p.day}/${p.month}/${p.year} ${p.hour}:${p.minute}`, hora: `${p.hour}:${p.minute}`,
            quem: h.personName || null, observacao: h.observation || null,
          });
        }
      });
      achados.sort((a, b2) => (a.quando < b2.quando ? 1 : -1));
      return res.status(200).json({ checados: ids.length, achados });
    }

    if (fase === "peek") {
      let b = req.body || {}; if (typeof b === "string") { try { b = JSON.parse(b); } catch { b = {}; } }
      const id = b.id || req.query.id;
      if (!id) return res.status(400).json({ error: "Informe id" });
      const H = { Authorization: auth, Accept: "application/json" };
      const r = await fetch(SIGMA_BASE + "/accounts/" + id, { headers: H });
      let j = {}; try { j = await r.json(); } catch {}
      return res.status(200).json({ status: r.status, keys: Object.keys(j || {}), routeId: j.routeId, route2Id: j.route2Id, enabled: j.enabled, temHistoric: Array.isArray(j.historic), histLen: Array.isArray(j.historic) ? j.historic.length : 0 });
    }

    // clientes de rotas específicas, HABILITADOS hoje, que tiveram desligamento do monitoramento (serviço 17) nos últimos N meses
    if (fase === "rotasDesliga") {
      let b = req.body || {}; if (typeof b === "string") { try { b = JSON.parse(b); } catch { b = {}; } }
      const ids = Array.isArray(b.ids) ? b.ids.slice(0, 400) : [];
      if (!ids.length) return res.status(400).json({ error: "Informe ids[] (até 400 por chamada)" });
      const meses = Number(b.meses) || 2;
      const corte = Date.now() - meses * 30 * 864e5;
      const rotas = Array.isArray(b.rotas) ? b.rotas.map(Number) : [];
      const soAtivos = b.soAtivos !== false;
      const H = { Authorization: auth, Accept: "application/json" };
      const achados = [];
      await emLotes(ids, 10, async (id) => {
        const r = await fetch(SIGMA_BASE + "/accounts/" + id, { headers: H });
        if (!r.ok) return;
        let j = {}; try { j = await r.json(); } catch { return; }
        const rid = j.routeId, r2 = j.route2Id;
        if (rotas.length && !rotas.includes(rid) && !rotas.includes(r2)) return;
        if (soAtivos && j.enabled === false) return;
        const hist = Array.isArray(j.historic) ? j.historic : [];
        let desl = null;
        for (const h of hist) {
          if (h.service !== 17) continue;
          if (h.status !== false) continue;
          if (!h.changeDate || h.changeDate < corte) continue;
          if (!desl || h.changeDate > desl.ts) { const p = PARTES(h.changeDate); desl = { ts: h.changeDate, quando: `${p.day}/${p.month}/${p.year} ${p.hour}:${p.minute}`, quem: h.personName || null, obs: h.observation || null }; }
        }
        if (!desl) return;
        achados.push({ accountCode: j.accountCode, tradeName: j.tradeName, companyName: j.corporateName || j.tradeName, routeId: rid, route2Id: r2, habilitadoHoje: j.enabled !== false, ultimoDesligamento: desl.quando, quem: desl.quem, observacao: desl.obs });
      });
      achados.sort((a, b2) => (a.ultimoDesligamento < b2.ultimoDesligamento ? 1 : -1));
      return res.status(200).json({ checados: ids.length, achados });
    }

    if (fase === "sigexplore") {
      const caminho = String(req.query.path || "");
      const H = { Authorization: auth, Accept: "application/json" };
      const r = await fetch(SIGMA_BASE + caminho, { headers: H });
      const t = await r.text();
      const de = Math.max(0, parseInt(req.query.de) || 0);
      return res.status(200).json({ status: r.status, total: t.length, de, corpo: t.slice(de, de + 100000) });
    }

    // alvo: contas das rotas X, HABILITADAS hoje, com desligamento do monitoramento (serv. 17) nos últimos N meses
    if (fase === "rotasAlvo") {
      const rotas = String(req.query.rotas || "").split(",").map(Number).filter(Boolean);
      const meses = Number(req.query.meses) || 2;
      const corte = Date.now() - meses * 30 * 864e5;
      if (!rotas.length) return res.status(400).json({ error: "Informe rotas (csv de ids)" });
      const PUB = (process.env.SEGWARE_TOKEN || "").replace(/[\r\n\t]+/g, "").trim();
      const pubH = { Authorization: PUB.startsWith("Bearer ") ? PUB : "Bearer " + PUB, Accept: "application/json" };
      let contas;
      try { const rr = await fetch("https://api.segware.com.br/v2/accounts", { headers: pubH }); contas = await rr.json(); }
      catch (e) { return res.status(504).json({ error: "Falha ao listar contas na Segware: " + e.message }); }
      if (!Array.isArray(contas)) return res.status(502).json({ error: "Resposta inesperada de /v2/accounts" });
      const alvo = contas.filter(a => (rotas.includes(a.routeId) || rotas.includes(a.route2Id)) && a.enabled !== false);
      const H = { Authorization: auth, Accept: "application/json" };
      const achados = [];
      await emLotes(alvo, 10, async (a) => {
        const r = await fetch(SIGMA_BASE + "/accounts/" + a.id, { headers: H });
        if (!r.ok) return;
        let j = {}; try { j = await r.json(); } catch { return; }
        const hist = Array.isArray(j.historic) ? j.historic : [];
        let desl = null;
        for (const h of hist) {
          if (h.service !== 17 || h.status !== false) continue;
          if (!h.changeDate || h.changeDate < corte) continue;
          if (!desl || h.changeDate > desl.ts) { const p = PARTES(h.changeDate); desl = { ts: h.changeDate, quando: `${p.day}/${p.month}/${p.year} ${p.hour}:${p.minute}`, quem: h.personName || null, obs: h.observation || null }; }
        }
        if (!desl) return;
        achados.push({ accountCode: a.accountCode, tradeName: a.tradeName, companyId: a.companyId, routeId: a.routeId, route2Id: a.route2Id, ultimoDesligamento: desl.quando, quem: desl.quem, observacao: desl.obs });
      });
      achados.sort((x, y) => (x.ultimoDesligamento < y.ultimoDesligamento ? 1 : -1));
      return res.status(200).json({ rotas, totalContas: contas.length, naRotaHabilitadas: alvo.length, achados });
    }

    // verifica um LOTE de contas: pega routeId (pública) + historic de desligamento (interna). Cliente pagina.
    if (fase === "rotasChk") {
      let b = req.body || {}; if (typeof b === "string") { try { b = JSON.parse(b); } catch { b = {}; } }
      const contas = Array.isArray(b.contas) ? b.contas.slice(0, 160) : [];
      if (!contas.length) return res.status(400).json({ error: "Informe contas[] (até 160 por chamada)" });
      const rotas = Array.isArray(b.rotas) ? b.rotas.map(Number) : [];
      const meses = Number(b.meses) || 2;
      const corte = Date.now() - meses * 30 * 864e5;
      const modo = b.modo || "deslig";
      const chip = (b.chip || "").replace(/\D/g, "");
      const chips = Array.isArray(b.chips) ? b.chips.map(x => String(x).replace(/\D/g, "")).filter(x => x.length >= 5) : [];
      const PUB = (process.env.SEGWARE_TOKEN || "").replace(/[\r\n\t]+/g, "").trim();
      const pubH = { Authorization: PUB.startsWith("Bearer ") ? PUB : "Bearer " + PUB, Accept: "application/json" };
      const H = { Authorization: auth, Accept: "application/json" };
      const achados = [];
      const falhas = [];
      await emLotes(contas, modo === "chip" ? 6 : 12, async (c) => {
        if (modo === "chip") { let g = null, gerr = false; for (let tr = 0; tr < 4 && !g; tr++) { if (tr) await new Promise(rz => setTimeout(rz, 250 * tr)); try { const rg = await fetch(SIGMA_BASE + "/accounts/" + c.id + "/gprs", { headers: H }); if (rg.ok) { g = await rg.json(); } else if (rg.status === 429 || rg.status >= 500) { gerr = true; } else { break; } } catch { gerr = true; } } const sc = g && g.simCard ? String(g.simCard).replace(/\D/g, "") : ""; if (chip && sc && (sc.includes(chip) || (sc.length >= 10 && chip.includes(sc)))) achados.push({ accountCode: c.accountCode, tradeName: c.tradeName, companyId: c.companyId, simCard: g.simCard, carrier: g.carrierName || null, connected: g.connected, enabled: c.enabled !== false }); else if (!g && gerr) falhas.push(c.id); return; }
        if (modo === "chipLote") { let g = null, gerr = false; for (let tr = 0; tr < 4 && !g; tr++) { if (tr) await new Promise(rz => setTimeout(rz, 250 * tr)); try { const rg = await fetch(SIGMA_BASE + "/accounts/" + c.id + "/gprs", { headers: H }); if (rg.ok) { g = await rg.json(); } else if (rg.status === 429 || rg.status >= 500) { gerr = true; } else { break; } } catch { gerr = true; } } const sc = g && g.simCard ? String(g.simCard).replace(/\D/g, "") : ""; if (sc) { for (const ch of chips) { if (ch && (sc.includes(ch) || (sc.length >= 10 && ch.includes(sc)))) achados.push({ chip: ch, accountCode: c.accountCode, tradeName: c.tradeName, companyId: c.companyId, simCard: g.simCard, carrier: g.carrierName || null, connected: g.connected, enabled: c.enabled !== false }); } } else if (gerr) falhas.push(c.id); return; }
        if (c.enabled === false) return;
        let pa = null;
        try { const rr = await fetch("https://api.segware.com.br/v2/accounts?accountCode=" + encodeURIComponent(c.accountCode), { headers: pubH }); const arr = await rr.json(); pa = (Array.isArray(arr) ? arr : []).find(a => a.id === c.id); } catch {}
        if (!pa) return;
        if (modo === "semRota") { if (pa.enabled === false) return; if (!pa.routeId || pa.routeId === 4093) achados.push({ accountCode: c.accountCode, tradeName: c.tradeName, routeId: pa.routeId || null, route2Id: pa.route2Id || null, enabled: true }); return; }
        if (rotas.length && !rotas.includes(pa.routeId) && !rotas.includes(pa.route2Id)) return;
        if (pa.enabled === false) return;
        if (modo === "ativos") { achados.push({ accountCode: c.accountCode, tradeName: c.tradeName, routeId: pa.routeId, route2Id: pa.route2Id, enabled: true }); return; }
        let j = {}; try { const r = await fetch(SIGMA_BASE + "/accounts/" + c.id, { headers: H }); if (!r.ok) return; j = await r.json(); } catch { return; }
        const hist = Array.isArray(j.historic) ? j.historic : [];
        let desl = null;
        for (const h of hist) {
          if (h.service !== 17 || h.status !== false) continue;
          if (!h.changeDate || h.changeDate < corte) continue;
          if (!desl || h.changeDate > desl.ts) { const p = PARTES(h.changeDate); desl = { ts: h.changeDate, quando: `${p.day}/${p.month}/${p.year} ${p.hour}:${p.minute}`, quem: h.personName || null, obs: h.observation || null }; }
        }
        if (!desl) return;
        achados.push({ accountCode: c.accountCode, tradeName: c.tradeName, routeId: pa.routeId, route2Id: pa.route2Id, ultimoDesligamento: desl.quando, quem: desl.quem, observacao: desl.obs });
      });
      return res.status(200).json({ checados: contas.length, achados, falhas: falhas.length });
    }

    if (fase === "listIds") {
      const companyId = req.query.companyId ? String(req.query.companyId) : null;
      if (!companyId) return res.status(400).json({ error: "companyId ausente" });
      const PUB = (process.env.SEGWARE_TOKEN || "").replace(/[\r\n\t]+/g, "").trim();
      const pubH = { Authorization: PUB.startsWith("Bearer ") ? PUB : "Bearer " + PUB, Accept: "application/json" };
      let arr = [];
      try { const r = await fetch("https://api.segware.com.br/v2/accounts?companyId=" + companyId, { headers: pubH }); arr = await r.json(); } catch (e) { return res.status(200).json({ error: "fetch: " + e.message }); }
      arr = Array.isArray(arr) ? arr : [];
      const onlyEn = req.query.enabled === "1";
      const meta = req.query.meta === "1";
      const todos = arr.filter(a => a && a.id);
      const sel = onlyEn ? todos.filter(a => a.enabled !== false) : todos;
      const ids = sel.map(a => a.id);
      const enabled = todos.filter(a => a.enabled !== false).length;
      const recs = meta ? sel.map(a => ({ id: a.id, code: a.accountCode, name: a.tradeName || a.name || a.fantasyName || a.companyName || "" })) : undefined;
      return res.status(200).json({ companyId, onlyEnabled: onlyEn, total: ids.length, enabled, ids, recs });
    }

    if (fase === "padronizarConfig") {
      let b = req.body || {}; if (typeof b === "string") { try { b = JSON.parse(b); } catch { b = {}; } }
      const ids = Array.isArray(b.ids) ? b.ids : [];
      if (!ids.length) return res.status(400).json({ error: "ids ausente" });
      const dry = b.dry === true;
      const H = { Authorization: auth, Accept: "application/json", "Content-Type": "application/json" };
      async function readJson(url) { for (let t = 0; t < 4; t++) { if (t) await new Promise(r => setTimeout(r, 250 * t)); try { const r = await fetch(url, { headers: H }); if (r.ok) return { ok: true, j: await r.json() }; if (r.status === 429 || r.status >= 500) continue; return { ok: false, status: r.status }; } catch (e) {} } return { ok: false, status: 0 }; }
      async function putJson(url, body) { const methods = ["PUT", "POST", "PATCH"]; for (const m of methods) { for (let t = 0; t < 3; t++) { if (t) await new Promise(r => setTimeout(r, 300 * t)); try { const r = await fetch(url, { method: m, headers: H, body: JSON.stringify(body) }); if (r.ok) return { ok: true, method: m }; if (r.status === 429 || r.status >= 500) continue; const tx = await r.text(); if (r.status === 405 || (r.status === 400 && /method_not_supported/.test(tx))) break; return { ok: false, status: r.status, msg: tx.slice(0, 400) }; } catch (e) {} } } return { ok: false, status: 0, msg: "sem metodo" }; }
      const resultados = await emLotes(ids, Number(b.conc) || 6, async (id) => {
        const r = { id };
        const g = await readJson(SIGMA_BASE + "/accounts/" + id + "/gprs");
        if (!g.ok) r.gprs = "read_fail:" + g.status;
        else if (!g.j || typeof g.j !== "object" || Object.keys(g.j).length === 0) r.gprs = "sem_gprs";
        else if (g.j.gprsModule == null || g.j.gprsModule === "") r.gprs = "sem_modulo";
        else {
          const body = Object.assign({}, g.j, { enableKeepAlive: true, keepAliveTime: 90, keepAliveToleranceTime: 0, keepAliveFailureInterval: 720 });
          if (dry) r.gprs = "dry_ok";
          else { const p = await putJson(SIGMA_BASE + "/accounts/" + id + "/gprs", body); r.gprs = p.ok ? "ok" : ("put_fail:" + p.status + (p.msg ? ":" + p.msg : "")); }
        }
        const a = await readJson(SIGMA_BASE + "/accounts/" + id + "/automaticTests");
        if (!a.ok) r.auto = "read_fail:" + a.status;
        else {
          const cur = (a.j && typeof a.j === "object" && !Array.isArray(a.j)) ? a.j : {};
          const body = Object.assign({}, cur, { accountId: id, masterCompanyId: Number(MASTER), status: true, automaticTestWithAnyEvent: true, anyEventsForAutomaticTest: true, allowArmDisarm: false, automaticTestTime: 1440, automaticTestToleranceTime: 60 });
          if (dry) { r.auto = "dry_ok"; r.autoTinhaId = cur.id != null; }
          else { const p = await putJson(SIGMA_BASE + "/accounts/" + id + "/automaticTests", body); r.auto = p.ok ? "ok" : ("put_fail:" + p.status + (p.msg ? ":" + p.msg : "")); }
        }
        return r;
      });
      const okG = resultados.filter(x => x.gprs === "ok" || x.gprs === "dry_ok").length;
      const okA = resultados.filter(x => x.auto === "ok" || x.auto === "dry_ok").length;
      const semG = resultados.filter(x => x.gprs === "sem_gprs").length;
      const semM = resultados.filter(x => x.gprs === "sem_modulo").length;
      const problemas = resultados.filter(x => !/^(ok|dry_ok|sem_gprs|sem_modulo)$/.test(String(x.gprs)) || !/^(ok|dry_ok)$/.test(String(x.auto)));
      return res.status(200).json({ dry, total: resultados.length, gprsOk: okG, autoOk: okA, semGprs: semG, semModulo: semM, problemas: problemas.slice(0, 60), amostra: resultados.slice(0, 3) });
    }


    if (fase === "checarModulo") {
      let b = req.body || {}; if (typeof b === "string") { try { b = JSON.parse(b); } catch { b = {}; } }
      const ids = Array.isArray(b.ids) ? b.ids : [];
      if (!ids.length) return res.status(400).json({ error: "ids ausente" });
      const H = { Authorization: auth, Accept: "application/json" };
      const semModulo = [], semGprs = [], readFail = [];
      await emLotes(ids, Number(b.conc) || 8, async (id) => {
        let g = null, ok = false;
        for (let t = 0; t < 4 && !ok; t++) { if (t) await new Promise(r => setTimeout(r, 250 * t)); try { const r = await fetch(SIGMA_BASE + "/accounts/" + id + "/gprs", { headers: H }); if (r.ok) { g = await r.json(); ok = true; } else if (r.status === 429 || r.status >= 500) continue; else break; } catch (e) {} }
        if (!ok) readFail.push(id);
        else if (!g || typeof g !== "object" || Object.keys(g).length === 0) semGprs.push(id);
        else if (g.gprsModule == null || g.gprsModule === "") semModulo.push(id);
        return null;
      });
      return res.status(200).json({ total: ids.length, semModulo, semGprs, readFail });
    }


    return res.status(400).json({ error: "Use fase=contas ou fase=hist" });
  } catch (e) { return res.status(500).json({ error: e.message }); }
}
