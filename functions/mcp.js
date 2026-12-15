// POST /mcp — servidor MCP (Model Context Protocol) do MeuCaixa, transporte "Streamable HTTP" sem estado.
// Deixa um assistente (Claude, pelo conector personalizado) CONSULTAR os dados da conta de quem autorizou.
//
// Como a segurança funciona — leia antes de mexer:
//  - Não existe chave de serviço aqui. O cliente chega com o token OAuth emitido pelo Supabase Auth em nome
//    do usuário (fluxo: /.well-known/oauth-protected-resource → Supabase → tela /oauth/consent do app). Este
//    arquivo só REPASSA esse token ao PostgREST; quem decide o que dá pra ler é o RLS (user_id = auth.uid()),
//    exatamente como no app. Token inválido/vencido → o PostgREST recusa → devolvemos 401.
//  - Só há ferramentas de LEITURA. Escrever pelo conector exige outro desenho (o sync do app é quem protege
//    as gravações) — não acrescente insert/update aqui sem pensar nisso.
//  - As regras de cálculo abaixo REPETEM as do app.js (monthTotals, catsFora, reembolso que abate, caixa da
//    carteira). Se mudar lá, mude aqui — senão o assistente responde um número e o app mostra outro.
const SB_URL = "https://umvtbondcihigdltspub.supabase.co";
const SB_KEY = "sb_publishable_Yw6ISMmrN_ovWPbfIEpt-w_hPauW78Y"; // pública por design (o RLS protege)
const VERSOES = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const SERVER = { name: "meucaixa", title: "MeuCaixa", version: "1.0.0" };

class Unauthorized extends Error {}

// ---------------------------------------------------------------- acesso ao banco (como o usuário)
async function rest(token, table, query) {
  const PAGE = 1000, out = [];
  for (let off = 0; off < 20000; off += PAGE) {
    const r = await fetch(`${SB_URL}/rest/v1/${table}?${query}&limit=${PAGE}&offset=${off}`, {
      headers: { apikey: SB_KEY, authorization: "Bearer " + token, accept: "application/json" },
    });
    if (r.status === 401 || r.status === 403) throw new Unauthorized();
    if (!r.ok) throw new Error(`banco respondeu ${r.status} em ${table}`);
    const rows = await r.json();
    out.push(...rows);
    if (rows.length < PAGE) break;
  }
  return out;
}
const TX_COLS = "id,tipo,iso,descricao,valor,cat,sub,conta,origem,destino,status";
const loadTx = (token, extra) => rest(token, "transactions", `select=${TX_COLS}&deleted=eq.false${extra || ""}&order=iso.desc,id.asc`);
const loadAccounts = (token) => rest(token, "accounts", "select=id,nome,sub,tipo,saldo,grupo,arquivada,ordem,fora_total&deleted=eq.false&order=ordem.asc,id.asc");
const loadCats = (token) => rest(token, "categories", "select=id,tipo,nome,parent_id,ordem,conta_no_mes&deleted=eq.false&order=ordem.asc,id.asc");
async function loadPref(token, id) {
  const r = await rest(token, "prefs", `select=value&deleted=eq.false&id=eq.${encodeURIComponent(id)}`);
  return r.length ? r[0].value : null;
}

// ---------------------------------------------------------------- utilitários
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const r2 = (v) => Math.round(num(v) * 100) / 100;
const norm = (s) => String(s == null ? "" : s).normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
const hojeISO = () => new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10); // horário de Brasília
const ymOk = (s) => /^\d{4}-(0[1-9]|1[0-2])$/.test(s || "");
const isoOk = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || "");
function ymAdd(ym, n) { const d = new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5, 7) - 1 + n, 1)); return d.toISOString().slice(0, 7); }
function ymRange(de, ate) { const out = []; for (let m = de; m <= ate && out.length < 36; m = ymAdd(m, 1)) out.push(m); return out; }
const ultimoDia = (ym) => new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5, 7), 0)).getUTCDate();
function emailDoToken(token) {
  try { const p = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"); return JSON.parse(atob(p)).email || null; } catch (e) { return null; }
}
// categorias de 1º nível com "conta no mês" DESLIGADO (movimento de patrimônio: reforma, aporte…) — fora do resultado
function catsFora(cats) {
  const s = new Set();
  cats.forEach((c) => { if (!c.parent_id && c.conta_no_mes === false) s.add((c.tipo === "receita" ? "receita" : "despesa") + "|" + c.nome); });
  return s;
}
const ladoTx = (t) => (t.tipo === "receita" ? "receita" : "despesa");
const txFora = (set, t) => set.size > 0 && set.has(ladoTx(t) + "|" + (t.cat || ""));
function txSaida(t) {
  const o = { data: t.iso, tipo: t.tipo, valor: r2(t.valor), descricao: t.descricao || "" };
  if (t.tipo === "transferencia") { o.de = t.origem || ""; o.para = t.destino || ""; }
  else { o.conta = t.conta || ""; o.categoria = t.cat || ""; if (t.sub) o.subcategoria = t.sub; }
  return o;
}

// ---------------------------------------------------------------- ferramentas
async function visaoGeral(token) {
  const [accs, moves, tx] = await Promise.all([
    loadAccounts(token),
    rest(token, "asset_moves", "select=conta_id,ticker,tipo,qtd,preco,iso&deleted=eq.false&order=iso.asc,id.asc"),
    rest(token, "transactions", "select=iso,conta,origem,destino&deleted=eq.false&order=iso.desc,id.asc"),
  ]);
  const ultimo = {};
  tx.forEach((t) => [t.conta, t.origem, t.destino].forEach((n) => { if (n && (!ultimo[n] || t.iso > ultimo[n])) ultimo[n] = t.iso; }));
  // carteira: caixa = saldo + efeito das compras/vendas/proventos; aplicado = custo médio do que ainda está em carteira
  const porConta = {};
  moves.forEach((m) => {
    const c = (porConta[m.conta_id] = porConta[m.conta_id] || { delta: 0, pos: {} });
    const v = num(m.qtd) * num(m.preco);
    if (m.tipo === "provento") { c.delta += v; return; }
    const p = (c.pos[m.ticker] = c.pos[m.ticker] || { qtd: 0, custo: 0 });
    if (m.tipo === "venda") { c.delta += v; const pm = p.qtd > 1e-9 ? p.custo / p.qtd : 0; p.custo -= pm * num(m.qtd); p.qtd -= num(m.qtd); }
    else { c.delta -= v; p.qtd += num(m.qtd); p.custo += v; }
  });
  const contas = accs.filter((a) => !a.arquivada).map((a) => {
    const o = { nome: a.nome, tipo: a.tipo, grupo: a.grupo === "pat" ? "patrimonio" : "financeiro", saldo: r2(a.saldo) };
    const c = porConta[a.id];
    if (c) {
      const custo = Object.values(c.pos).reduce((s, p) => s + (p.qtd > 1e-9 ? p.custo : 0), 0);
      o.caixa = r2(num(a.saldo) + c.delta); o.aplicado_a_custo = r2(custo); o.saldo = r2(o.caixa + custo);
      o.obs = "carteira de ativos: 'saldo' = caixa + aplicado pelo CUSTO; o app mostra a valor de mercado (cotação), que pode diferir";
    }
    if (a.fora_total) o.fora_do_total = true;
    if (ultimo[a.nome]) o.ultimo_lancamento = ultimo[a.nome];
    return o;
  });
  const fin = contas.filter((c) => c.grupo === "financeiro"), pat = contas.filter((c) => c.grupo === "patrimonio");
  return {
    usuario: emailDoToken(token), hoje: hojeISO(), contas,
    totais: {
      contas_financeiras: r2(fin.filter((c) => !c.fora_do_total).reduce((s, c) => s + c.saldo, 0)),
      fora_do_total: r2(fin.filter((c) => c.fora_do_total).reduce((s, c) => s + c.saldo, 0)),
      bens_e_patrimonio: r2(pat.reduce((s, c) => s + c.saldo, 0)),
      patrimonio_liquido_aproximado: r2(contas.reduce((s, c) => s + c.saldo, 0)),
    },
    contas_arquivadas: accs.filter((a) => a.arquivada).length,
    nota: "Cartão de crédito aparece com saldo negativo (fatura em aberto). 'ultimo_lancamento' mostra até quando cada conta está atualizada.",
  };
}

async function buscarLancamentos(token, a) {
  let q = "";
  if (isoOk(a.de)) q += `&iso=gte.${a.de}`;
  if (isoOk(a.ate)) q += `&iso=lte.${a.ate}`;
  if (["receita", "despesa", "reembolso", "transferencia"].includes(a.tipo)) q += `&tipo=eq.${a.tipo}`;
  let tx = await loadTx(token, q);
  const txt = norm(a.texto).split(/\s+/).filter(Boolean), conta = norm(a.conta), cat = norm(a.categoria);
  tx = tx.filter((t) => {
    if (conta && ![t.conta, t.origem, t.destino].some((n) => norm(n).includes(conta))) return false;
    if (cat && !norm(t.cat).includes(cat) && !norm(t.sub).includes(cat)) return false;
    if (txt.length) { const alvo = norm([t.descricao, t.cat, t.sub, t.conta, t.origem, t.destino].join(" ")); if (!txt.every((w) => alvo.includes(w))) return false; }
    if (a.valor_min != null && Math.abs(num(t.valor)) < num(a.valor_min)) return false;
    if (a.valor_max != null && Math.abs(num(t.valor)) > num(a.valor_max)) return false;
    return true;
  });
  const lim = Math.min(Math.max(parseInt(a.limite, 10) || 50, 1), 200);
  const soma = { receitas: 0, despesas: 0, reembolsos: 0, transferencias: 0 };
  tx.forEach((t) => { const v = Math.abs(num(t.valor)); if (t.tipo === "receita") soma.receitas += v; else if (t.tipo === "despesa") soma.despesas += v; else if (t.tipo === "reembolso") soma.reembolsos += v; else soma.transferencias += v; });
  Object.keys(soma).forEach((k) => (soma[k] = r2(soma[k])));
  return {
    encontrados: tx.length, mostrando: Math.min(tx.length, lim), soma_de_todos_os_encontrados: soma,
    periodo: tx.length ? { de: tx[tx.length - 1].iso, ate: tx[0].iso } : null,
    lancamentos: tx.slice(0, lim).map(txSaida),
    nota: "Ordenado do mais recente para o mais antigo. Despesa tem valor negativo; reembolso é um crédito que abate a despesa da categoria.",
  };
}

function resumoDeUmMes(ym, tx, fora) {
  let rec = 0, desp = 0; const cats = {}, foraCats = {}; let foraRec = 0, foraDesp = 0, transf = 0;
  tx.forEach((t) => {
    if ((t.iso || "").slice(0, 7) !== ym) return;
    const v = Math.abs(num(t.valor));
    if (t.tipo === "transferencia") { transf++; return; }
    const contrib = t.tipo === "reembolso" ? -v : v, lado = ladoTx(t);
    if (txFora(fora, t)) {
      if (lado === "receita") foraRec += v; else foraDesp += contrib;
      foraCats[lado + "|" + (t.cat || "")] = (foraCats[lado + "|" + (t.cat || "")] || 0) + contrib;
      return;
    }
    if (lado === "receita") rec += v; else desp += contrib;
    const k = lado + "|" + (t.cat || "(sem categoria)"), c = (cats[k] = cats[k] || { tipo: lado, categoria: t.cat || "(sem categoria)", total: 0, subs: {} });
    c.total += contrib; const s = t.sub || "(sem subcategoria)"; c.subs[s] = (c.subs[s] || 0) + contrib;
  });
  desp = Math.max(desp, 0);
  const lista = Object.values(cats).sort((x, y) => (x.tipo === y.tipo ? y.total - x.total : x.tipo === "receita" ? -1 : 1))
    .map((c) => ({ tipo: c.tipo, categoria: c.categoria, total: r2(c.total), subcategorias: Object.entries(c.subs).sort((x, y) => y[1] - x[1]).map(([sub, v]) => ({ sub, total: r2(v) })) }));
  const o = { mes: ym, receitas: r2(rec), despesas: r2(desp), resultado: r2(rec - desp), por_categoria: lista, transferencias_ignoradas: transf };
  if (foraRec || foraDesp) o.fora_do_resultado = { receitas: r2(foraRec), despesas: r2(foraDesp), categorias: Object.entries(foraCats).map(([k, v]) => ({ tipo: k.split("|")[0], categoria: k.split("|")[1], total: r2(v) })) };
  return o;
}
async function resumoMes(token, a) {
  const atual = hojeISO().slice(0, 7);
  const de = ymOk(a.mes) ? a.mes : atual, ate = ymOk(a.ate) && a.ate >= de ? a.ate : de;
  const meses = ymRange(de, ate), fim = meses[meses.length - 1];
  const [tx, cats] = await Promise.all([loadTx(token, `&iso=gte.${de}-01&iso=lte.${fim}-${ultimoDia(fim)}`), loadCats(token)]);
  const fora = catsFora(cats);
  const out = meses.map((m) => resumoDeUmMes(m, tx, fora));
  const res = { meses: out, nota: "Mesma régua da Visão geral do app: transferência não conta, reembolso abate a despesa, e categorias marcadas como 'fora do mês' (reforma, aporte, compra de bem) ficam em 'fora_do_resultado'." };
  if (meses.includes(atual)) res.aviso = `O mês ${atual} ainda está em andamento (hoje é ${hojeISO()}).`;
  if (out.length > 1) res.total_do_periodo = { receitas: r2(out.reduce((s, m) => s + m.receitas, 0)), despesas: r2(out.reduce((s, m) => s + m.despesas, 0)), resultado: r2(out.reduce((s, m) => s + m.resultado, 0)) };
  return res;
}

async function listarCategorias(token) {
  const cats = await loadCats(token);
  const pais = cats.filter((c) => !c.parent_id);
  const monta = (tipo) => pais.filter((c) => c.tipo === tipo).map((c) => {
    const o = { categoria: c.nome, subcategorias: cats.filter((s) => s.parent_id === c.id).map((s) => s.nome) };
    if (c.conta_no_mes === false) o.fora_do_resultado_do_mes = true;
    return o;
  });
  return { receita: monta("receita"), despesa: monta("despesa") };
}

// Relatório de temporada (Airbnb): reservas ficam em prefs.temporada (importadas do CSV de ganhos do Airbnb)
const diaN = (iso) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 864e5;
function resv(r) {
  const ajs = r.ajs || [], aj = ajs.reduce((s, x) => s + num(x.v), 0);
  const liq = num(r.liq0) + aj, taxa = Math.max(0, num(r.taxa0) - ajs.reduce((s, x) => s + num(x.t), 0));
  return { liq, taxa, bruto: liq + taxa, cancel: /cancel/i.test(r.st || "") };
}
function noitesNoMes(r, ym) {
  if (!r.i || !r.f || /cancel/i.test(r.st || "")) return 0;
  const a = Math.max(diaN(r.i), diaN(ym + "-01")), b = Math.min(diaN(r.f), diaN(ym + "-01") + ultimoDia(ym));
  return Math.max(0, b - a);
}
async function relatorioTemporada(token, a) {
  const t = await loadPref(token, "temporada");
  if (!t || !t.enabled || !(t.reservas || []).length) return { disponivel: false, motivo: "Esta conta não usa o Relatório de temporada (Airbnb) ou ainda não importou o CSV de ganhos." };
  const reservas = t.reservas, atual = hojeISO().slice(0, 7);
  const todos = reservas.flatMap((r) => [r.i, r.f, r.pago].filter(Boolean)).map((d) => d.slice(0, 7)).sort();
  const de = ymOk(a.mes) ? a.mes : todos[0], ate = ymOk(a.ate) && a.ate >= de ? a.ate : (ymOk(a.mes) ? a.mes : todos[todos.length - 1]);
  const meses = ymRange(de, ate), fim = meses[meses.length - 1];
  const [tx, cats] = await Promise.all([loadTx(token, `&iso=gte.${de}-01&iso=lte.${fim}-${ultimoDia(fim)}`), loadCats(token)]);
  const fora = catsFora(cats);
  const out = meses.map((ym) => {
    let noites = 0, liqComp = 0, liqPago = 0, estadias = 0;
    reservas.forEach((r) => {
      const v = resv(r), nm = noitesNoMes(r, ym);
      if (nm > 0) { noites += nm; if (r.n) liqComp += v.liq / r.n * nm; if ((r.i || "").slice(0, 7) === ym) estadias++; }
      if (v.cancel && (r.pago || "").slice(0, 7) === ym) liqComp += v.liq; // cancelada com valor retido: entra no mês em que foi paga
      if ((r.pago || "").slice(0, 7) === ym) liqPago += v.liq;
    });
    const m = resumoDeUmMes(ym, tx, fora), dias = ultimoDia(ym);
    const o = {
      mes: ym, noites_ocupadas: noites, dias_do_mes: dias, ocupacao_pct: Math.round(noites / dias * 100), estadias_iniciadas: estadias,
      hospedagem_liquida_por_noites_dormidas: r2(liqComp), liquido_por_noite: noites ? r2(liqComp / noites) : 0,
      hospedagem_liquida_paga_no_mes: r2(liqPago),
      despesas_lancadas: m.despesas, despesas_por_categoria: m.por_categoria.filter((c) => c.tipo === "despesa").map((c) => ({ categoria: c.categoria, total: c.total, subcategorias: c.subcategorias })),
      resultado_por_noites_dormidas: r2(liqComp - m.despesas),
    };
    if (m.fora_do_resultado) o.fora_do_resultado = m.fora_do_resultado;
    if (ym >= atual) o.aviso = ym === atual ? "mês em andamento: reservas futuras já confirmadas estão incluídas, despesas ainda incompletas" : "mês futuro: só reservas já confirmadas";
    return o;
  });
  const aReceber = reservas.filter((r) => !r.pago && !/cancel/i.test(r.st || "")).map((r) => ({ hospede: r.h || "", checkin: r.i, checkout: r.f, noites: r.n, liquido: r2(resv(r).liq), repasse_previsto: r.prev || null }));
  const res = { disponivel: true, imovel: t.nome || "", meses: out, a_receber: { total: r2(aReceber.reduce((s, r) => s + r.liquido, 0)), reservas: aReceber } };
  if (a.listar_reservas) res.reservas = reservas.filter((r) => meses.some((ym) => noitesNoMes(r, ym) > 0 || (r.pago || "").slice(0, 7) === ym))
    .map((r) => { const v = resv(r); return { hospede: r.h || "", checkin: r.i, checkout: r.f, noites: r.n, status: r.st || "", liquido: r2(v.liq), taxa_airbnb: r2(v.taxa), bruto: r2(v.bruto), pago_em: r.pago || null }; });
  res.nota = "'por_noites_dormidas' reparte cada reserva pelas noites que caem no mês (bom para medir rendimento); 'paga_no_mes' segue a data do repasse (bate com o extrato). Líquido = já sem a taxa do Airbnb.";
  return res;
}

const MES = { type: "string", pattern: "^\\d{4}-(0[1-9]|1[0-2])$", description: "Mês no formato AAAA-MM" };
const TOOLS = [
  { name: "visao_geral", title: "Contas e saldos",
    description: "Lista as contas do MeuCaixa (bancos, cartões, carteiras de investimento, imóveis e outros bens) com o saldo atual de cada uma, os totais e a data do último lançamento de cada conta. Use para perguntas como 'quanto tenho?', 'qual o saldo da conta X?' e para saber de quem é a conta conectada.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false }, run: visaoGeral },
  { name: "buscar_lancamentos", title: "Buscar lançamentos",
    description: "Procura lançamentos (receitas, despesas, reembolsos e transferências) por texto, período, conta, categoria, tipo ou faixa de valor. O texto é procurado na descrição, categoria, subcategoria e conta, sem diferenciar maiúsculas nem acentos; várias palavras = todas precisam aparecer. Devolve a contagem, a soma de tudo que foi encontrado e os lançamentos mais recentes. Use para 'quantas parcelas de X já paguei?', 'quanto gastei com Y?', 'o que caiu na conta Z em outubro?'.",
    inputSchema: { type: "object", additionalProperties: false, properties: {
      texto: { type: "string", description: "Palavras a procurar (ex.: 'arquiteta', 'condominio')" },
      de: { type: "string", description: "Data inicial AAAA-MM-DD (inclusive)" }, ate: { type: "string", description: "Data final AAAA-MM-DD (inclusive)" },
      conta: { type: "string", description: "Nome (ou parte do nome) da conta" },
      categoria: { type: "string", description: "Nome (ou parte) da categoria ou subcategoria" },
      tipo: { type: "string", enum: ["receita", "despesa", "reembolso", "transferencia"] },
      valor_min: { type: "number", description: "Valor absoluto mínimo" }, valor_max: { type: "number", description: "Valor absoluto máximo" },
      limite: { type: "integer", minimum: 1, maximum: 200, description: "Quantos lançamentos devolver (padrão 50)" } } }, run: buscarLancamentos },
  { name: "resumo_mes", title: "Resumo do mês",
    description: "Receitas, despesas e resultado de um mês (ou de um intervalo de meses, até 36), abertos por categoria e subcategoria, com a mesma régua da Visão geral do app. Sem argumentos devolve o mês atual. Use para 'como foi novembro?', 'quanto gastei por categoria?', 'compare os últimos 3 meses'.",
    inputSchema: { type: "object", additionalProperties: false, properties: { mes: MES, ate: Object.assign({}, MES, { description: "Último mês do intervalo, AAAA-MM (opcional)" }) } }, run: resumoMes },
  { name: "listar_categorias", title: "Categorias",
    description: "Árvore de categorias e subcategorias de receita e despesa da conta. Use antes de filtrar por categoria quando não souber o nome exato.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false }, run: listarCategorias },
  { name: "relatorio_temporada", title: "Relatório de temporada (Airbnb)",
    description: "Para contas de imóvel de temporada: por mês, noites ocupadas, ocupação, receita líquida de hospedagem, despesas por categoria e resultado, além do que ainda há a receber do Airbnb. Sem argumentos cobre todo o histórico. Só funciona na conta que usa o Relatório de temporada.",
    inputSchema: { type: "object", additionalProperties: false, properties: { mes: MES, ate: Object.assign({}, MES, { description: "Último mês do intervalo, AAAA-MM (opcional)" }), listar_reservas: { type: "boolean", description: "Incluir a lista de reservas do período" } } }, run: relatorioTemporada },
];
const INSTRUCOES = "MeuCaixa é o controle financeiro pessoal do usuário. Este conector é SOMENTE LEITURA e enxerga uma conta do MeuCaixa por vez (a que autorizou a conexão — 'visao_geral' diz qual). Valores em reais (BRL). Comece por 'visao_geral' quando a pergunta for sobre saldos, e por 'buscar_lancamentos' quando for sobre um gasto, pessoa ou parcela específica. Diga até que data os dados vão quando isso importar para a resposta.";

// ---------------------------------------------------------------- JSON-RPC / HTTP
const jsonH = { "content-type": "application/json", "cache-control": "no-store", "access-control-allow-origin": "*" };
const ok = (id, result) => ({ jsonrpc: "2.0", id, result });
const fail = (id, code, message) => ({ jsonrpc: "2.0", id: id === undefined ? null : id, error: { code, message } });
function naoAutorizado(request) {
  const u = new URL(request.url), origin = u.origin;
  const caminho = /^\/mcp(\/[a-z0-9_-]{1,40})?$/i.test(u.pathname) ? u.pathname : "/mcp"; // /mcp ou /mcp/<apelido>
  return new Response(JSON.stringify({ error: "unauthorized", error_description: "Conecte sua conta do MeuCaixa para usar este conector." }), {
    status: 401, headers: Object.assign({}, jsonH, { "www-authenticate": `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource${caminho}"` }),
  });
}
async function handle(msg, token) {
  if (!msg || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") return fail(msg && msg.id, -32600, "Invalid Request");
  const { id, method, params } = msg, notif = id === undefined;
  if (method === "initialize") {
    const pedido = params && params.protocolVersion;
    return ok(id, { protocolVersion: VERSOES.includes(pedido) ? pedido : VERSOES[0], capabilities: { tools: {} }, serverInfo: SERVER, instructions: INSTRUCOES });
  }
  if (notif) return null; // notifications/initialized, cancelled… nada a responder
  if (method === "ping") return ok(id, {});
  if (method === "tools/list") return ok(id, { tools: TOOLS.map((t) => ({ name: t.name, title: t.title, description: t.description, inputSchema: t.inputSchema, annotations: { title: t.title, readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } })) });
  if (method === "tools/call") {
    const t = TOOLS.find((x) => x.name === (params && params.name));
    if (!t) return fail(id, -32602, "Ferramenta desconhecida: " + (params && params.name));
    try {
      const res = await t.run(token, (params && params.arguments) || {});
      return ok(id, { content: [{ type: "text", text: JSON.stringify(res) }] });
    } catch (e) {
      if (e instanceof Unauthorized) throw e;
      return ok(id, { content: [{ type: "text", text: "Não consegui consultar o MeuCaixa agora: " + (e && e.message || "erro") }], isError: true });
    }
  }
  if (method === "resources/list") return ok(id, { resources: [] });
  if (method === "prompts/list") return ok(id, { prompts: [] });
  return fail(id, -32601, "Method not found: " + method);
}

export async function onRequestPost(context) {
  const { request } = context;
  const m = /^Bearer\s+(.+)$/i.exec(request.headers.get("authorization") || "");
  if (!m) return naoAutorizado(request);
  const token = m[1].trim();
  let body;
  try { body = await request.json(); } catch (e) { return new Response(JSON.stringify(fail(null, -32700, "Parse error")), { status: 400, headers: jsonH }); }
  try {
    const lote = Array.isArray(body), msgs = lote ? body : [body];
    // valida o token UMA vez por requisição quando ninguém vai ao banco (initialize/tools/list): sem isso um
    // token vencido só seria percebido na primeira consulta, e o cliente não renovaria a tempo
    if (!msgs.some((x) => x && x.method === "tools/call") && msgs.some((x) => x && x.id !== undefined)) await rest(token, "accounts", "select=id");
    const out = [];
    for (const x of msgs) { const r = await handle(x, token); if (r) out.push(r); }
    if (!out.length) return new Response(null, { status: 202, headers: { "cache-control": "no-store" } });
    return new Response(JSON.stringify(lote ? out : out[0]), { headers: jsonH });
  } catch (e) {
    if (e instanceof Unauthorized) return naoAutorizado(request);
    return new Response(JSON.stringify(fail(null, -32603, "Internal error")), { status: 500, headers: jsonH });
  }
}
// sem stream servidor→cliente nem sessão: GET/DELETE não se aplicam (a especificação manda responder 405)
export function onRequestGet(context) {
  if (!(context.request.headers.get("authorization") || "")) return naoAutorizado(context.request);
  return new Response(null, { status: 405, headers: { allow: "POST, OPTIONS" } });
}
export function onRequestDelete() { return new Response(null, { status: 405, headers: { allow: "POST, OPTIONS" } }); }
export function onRequestOptions() {
  return new Response(null, { status: 204, headers: { "access-control-allow-origin": "*", "access-control-allow-methods": "POST, OPTIONS", "access-control-allow-headers": "authorization, content-type, mcp-protocol-version, mcp-session-id, accept", "access-control-max-age": "86400" } });
}
