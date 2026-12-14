/* =========================================================================
   Meu Caixa — protótipo de app de finanças (HTML/CSS/JS puro, sem build)
   Estrutura:
     1. Tokens de cor
     2. Dados de exemplo (contas, transações, extrato p/ conciliação, categorias)
     3. Helpers (formatação, ícones SVG)
     4. Componentes de UI (badge, valor monetário, KPI)
     5. Gráficos desenhados em SVG (barras, rosca, área)
     6. Telas (views) — cada aba é uma função que devolve HTML
     7. Modal "nova transação" — campos mudam conforme o tipo
     8. Estado + renderização + eventos
   A "sugestão" da conciliação aprende com o histórico do próprio usuário
   (learnBuild/learnSuggest), com regras por palavra-chave como rede de segurança.
   ========================================================================= */

/* ---------- 1. tokens ---------- */
const C = {
  receita: "#2E9E6B",   // pinho — entra
  despesa: "#C24A38",   // oxblood — sai
  transfer: "#7C89A0",  // ardósia — neutro
  reembolso: "#9070B4", // violeta discreto
  patrimonio: "#B0863A",// latão
  brand: "#A8823C",     // latão (acento único)
};
const donutPalette = ["#A8823C", "#2E9E6B", "#7C89A0", "#C24A38", "#9070B4", "#5E7D6A", "#B9A24B", "#8A6D4F"];

/* dados reais do Orçamento Fácil (dados.js) — cai nos mocks se ausente */
const OF = (typeof window !== "undefined" && window.OF_DATA) ? window.OF_DATA : null;
const REF_LABEL = OF ? OF.refMonthLabel : "Julho";

/* ---------- 2. dados ---------- */
// ⚠️ O mock abaixo é APENAS fallback de desenvolvimento (com `dados.js`/OF_DATA). Em produção o modelo
// começa VAZIO e só é preenchido por `applyModel()` com o que veio do servidor/IndexedDB. Motivo (bug real,
// 23/09/2026): com o mock em memória, um `saveState()` disparado ANTES do `applyModel` gravava o snapshot
// com os dados falsos e o sync os empurrava pro servidor como lançamentos genuínos — uma conta real
// amanheceu com "Pró-labore", "iFood" e "Carro — Honda City". Sem payload falso, o acidente não existe.

const monthly = OF ? OF.monthly : [
  { mes: "Fev", receita: 14200, despesa: 9800 },
  { mes: "Mar", receita: 15100, despesa: 10400 },
  { mes: "Abr", receita: 13800, despesa: 11200 },
  { mes: "Mai", receita: 16500, despesa: 9600 },
  { mes: "Jun", receita: 15300, despesa: 12100 },
  { mes: "Jul", receita: 15800, despesa: 8900 },
];

const patrimonioSerie = OF ? OF.patrimonioSerie : [
  { mes: "Fev", valor: 132000 },
  { mes: "Mar", valor: 136500 },
  { mes: "Abr", valor: 138000 },
  { mes: "Mai", valor: 143800 },
  { mes: "Jun", valor: 147000 },
  { mes: "Jul", valor: 151590 },
];

const despesaPorCat = OF ? OF.despesaPorCat : [
  { nome: "Moradia", valor: 2690 },
  { nome: "Alimentação", valor: 1980 },
  { nome: "Transporte", valor: 1120 },
  { nome: "Impostos & Contab.", valor: 890 },
  { nome: "Saúde", valor: 760 },
  { nome: "Lazer", valor: 640 },
  { nome: "Educação", valor: 450 },
  { nome: "Pessoal", valor: 370 },
];

const accounts = OF ? OF.accounts : [];

const catTree = OF ? OF.catTree : { receita: [], despesa: [] };
const initialTx = OF ? OF.tx : [];

accounts.forEach((a, i) => { if (a.arquivada === undefined) a.arquivada = false; a.ordem = i; });
// movimentos de ativos (compra/venda) das contas de investimento — a posição/preço-médio é derivada
const assetMoves = [];
const netWorth = () => accounts.filter((a) => !a.arquivada).reduce((s, a) => s + acctTotal(a), 0);
const patrimonioLiquido = accounts.reduce((s, a) => s + a.saldo, 0);
const receitasMes = OF ? OF.receitasMes : 15800;
const despesasMes = OF ? OF.despesasMes : 8900;

/* ---------- investimentos: cotações (brapi) + posições derivadas dos movimentos ---------- */
// Preço da B3 direto do navegador: brapi.dev/api/quote/list responde com CORS liberado e sem token
// (1 request devolve {stock, close} de ~toda a B3 — ações, ETFs e FIIs). Cache em localStorage p/
// funcionar offline; nunca inventa preço (ticker ausente → posição fica sem cotação = usa o custo).
const QUOTES = {}; // { TICKER: preço }
let quotesTs = 0;  // epoch ms da última atualização bem-sucedida
function loadQuotesCache() {
  try { const j = JSON.parse(localStorage.getItem("mc_quotes") || "null"); if (j && j.map) { Object.assign(QUOTES, j.map); quotesTs = j.ts || 0; } } catch (e) {}
}
async function fetchQuotes() {
  try {
    const r = await fetch("https://brapi.dev/api/quote/list?limit=10000");
    if (!r.ok) return false;
    const j = await r.json();
    (j.stocks || []).forEach((s) => { if (s && s.stock && s.close != null) QUOTES[String(s.stock).toUpperCase()] = Math.round(s.close * 100) / 100; });
    quotesTs = Date.now();
    try { localStorage.setItem("mc_quotes", JSON.stringify({ ts: quotesTs, map: QUOTES })); } catch (e) {}
    return true;
  } catch (e) { return false; }
}
const assetPrice = (ticker) => { const p = QUOTES[String(ticker || "").toUpperCase()]; return typeof p === "number" && isFinite(p) ? p : null; };

// Histórico de cotação (fechamento mensal) via /api/history/{ticker} — Function serverless que faz
// proxy do Yahoo (o navegador não alcança direto: CORS/rate-limit). Mapa {TICKER: {ym: close}}.
const PRICE_HIST = {}; // { TICKER: { "2026-01": 60.1, ... } }
let histTs = 0;
function loadHistCache() {
  try { const j = JSON.parse(localStorage.getItem("mc_hist") || "null"); if (j && j.map) { Object.assign(PRICE_HIST, j.map); histTs = j.ts || 0; } } catch (e) {}
}
function saveHistCache() { try { localStorage.setItem("mc_hist", JSON.stringify({ ts: histTs, map: PRICE_HIST })); } catch (e) {} }
// busca a série mensal de cada ticker em carteira (só os que faltam ou estão velhos). Falha silenciosa
// por ticker — sem histórico, o cálculo cai no custo (nunca inventa preço).
async function fetchHistory(force) {
  const tickers = [...new Set(assetMoves.map((m) => String(m.ticker || "").toUpperCase()).filter(Boolean))];
  const stale = Date.now() - histTs > 6 * 3600 * 1000;
  const alvo = tickers.filter((t) => force || stale || !PRICE_HIST[t]);
  if (!alvo.length) return false;
  let ok = false;
  await Promise.all(alvo.map(async (t) => {
    try {
      const r = await fetch(`/api/history/${encodeURIComponent(t)}?range=3y&interval=1mo`);
      if (!r.ok) return;
      const j = await r.json();
      if (Array.isArray(j.series) && j.series.length) { const m = {}; j.series.forEach(([ym, close]) => { m[ym] = close; }); PRICE_HIST[t] = m; ok = true; }
    } catch (e) {}
  }));
  if (ok) { histTs = Date.now(); saveHistCache(); }
  return ok;
}
// cotação do ticker ao fim do mês `ym`: usa o fechamento daquele mês; se faltar, o mês anterior mais
// próximo disponível; senão a cotação atual; retorna null se não há nada (aí o chamador usa o custo).
function histPriceAt(ticker, ym) {
  const h = PRICE_HIST[String(ticker || "").toUpperCase()];
  if (h) {
    if (h[ym] != null) return h[ym];
    const keys = Object.keys(h).filter((k) => k <= ym).sort();
    if (keys.length) return h[keys[keys.length - 1]];
  }
  const now = assetPrice(ticker);
  return now != null ? now : null;
}
const CLASSE_LABEL = { acao: "Ação", etf: "ETF", fii: "FII", rf: "Renda fixa", caixa: "Caixa", outro: "Outro" };
// classificação POR TICKER (objetivo/liquidez + setor + segmento), guardada em prefs (sincroniza).
// "objetivo" é ortogonal à classe: ex., um ETF pode ser marcado como Caixa. Serve à visão de liquidez
// e às pizzas de composição. setor/segmento são texto livre (com sugestões).
const OBJETIVOS = [
  { key: "caixa", label: "Caixa / liquidez", cor: "#7C89A0" },
  { key: "rf_curto", label: "Reserva / RF curto", cor: "#5E9E7E" },
  { key: "rf_longo", label: "RF longo prazo", cor: "#8A7A5C" },
  { key: "acoes", label: "Ações / longo prazo", cor: "#3E7CB1" },
  { key: "fii", label: "FIIs / renda", cor: "#B0863A" },
  { key: "exterior", label: "Exterior", cor: "#A65B4E" },
  { key: "outro", label: "Outro", cor: "#9A9B8C" },
];
const OBJ_LABEL = OBJETIVOS.reduce((o, x) => (o[x.key] = x.label, o), {});
const OBJ_COR = OBJETIVOS.reduce((o, x) => (o[x.key] = x.cor, o), {});
// objetivo padrão derivado da classe do ativo (o usuário pode sobrescrever por ticker)
function objetivoDefault(classe) {
  return { acao: "acoes", etf: "acoes", fii: "fii", rf: "rf_longo", caixa: "caixa" }[classe] || "outro";
}
const assetTagsAll = () => (state.prefs && state.prefs.assetTags) || {};
// tags de um ticker, com objetivo default pela classe informada
function assetTag(ticker, classe) {
  const t = assetTagsAll()[String(ticker || "").toUpperCase()] || {};
  return { objetivo: t.objetivo || objetivoDefault(classe), setor: t.setor || "", segmento: t.segmento || "" };
}
function setAssetTag(ticker, patch) {
  const tk = String(ticker || "").toUpperCase(); if (!tk) return;
  const all = Object.assign({}, assetTagsAll());
  const cur = Object.assign({}, all[tk] || {});
  ["objetivo", "setor", "segmento"].forEach((k) => { if (patch[k] != null) { const v = String(patch[k]).trim(); if (v) cur[k] = v; else delete cur[k]; } });
  if (Object.keys(cur).length) all[tk] = cur; else delete all[tk];
  state.prefs.assetTags = all;
}
// palette p/ fatias dinâmicas (setor/segmento, cujos valores não são fixos)
const PIE_PALETTE = ["#3E7CB1", "#B0863A", "#5E9E7E", "#A65B4E", "#8A7A5C", "#7C89A0", "#C6A24E", "#6D8891", "#9A6A8C", "#7E9A6A", "#B5776A", "#5C7A99"];
// renda fixa / caixa: sem cotação de bolsa → valor atual é digitado à mão (marcação), guardado por
// conta+ticker em prefs. Aporte = compra; resgate = venda (o efeito no caixa segue o ledger normal).
const semCotacaoClasse = (classe) => classe === "rf" || classe === "caixa";
const rfValores = () => (state.prefs && state.prefs.rfValores) || {};
const rfKey = (contaId, ticker) => `${contaId}|${String(ticker || "").toUpperCase()}`;
function rfValor(contaId, ticker) { const v = rfValores()[rfKey(contaId, ticker)]; return v && v.valor != null ? { valor: numOr0(v.valor), iso: v.iso || "" } : null; }
function setRfValor(contaId, ticker, valor, iso) {
  const all = Object.assign({}, rfValores()), k = rfKey(contaId, ticker);
  if (valor == null || valor === "" || !isFinite(numOr0(valor))) delete all[k];
  else all[k] = { valor: numOr0(valor), iso: iso || TODAY_ISO };
  state.prefs.rfValores = all;
}
const hasHoldings = () => assetMoves.length > 0;
const temAtivos = (a) => a && assetMoves.some((m) => m.contaId === a.id);

// Posição atual por ticker numa conta, derivada dos movimentos (custo médio ponderado).
// compra: soma qtd e custo. venda: reduz qtd pelo PM atual (custo médio), realiza ganho.
function computePositions(contaId) {
  const moves = assetMoves.filter((m) => m.contaId === contaId)
    .slice().sort((a, b) => String(a.iso || "").localeCompare(String(b.iso || "")));
  const pos = {};
  moves.forEach((m) => {
    const k = String(m.ticker || "?").toUpperCase();
    const o = pos[k] || (pos[k] = { ticker: k, nome: m.nome || "", classe: m.classe || "", qtd: 0, custo: 0, realizado: 0, proventos: 0, aportado: 0, rf: false });
    if (m.nome) o.nome = m.nome;
    if (m.classe) o.classe = m.classe;
    const q = numOr0(m.qtd), pr = numOr0(m.preco);
    if (m.tipo === "provento") {
      o.proventos += q * pr; // provento: dinheiro recebido (qtd=1, preco=valor), não mexe em qtd/custo
    } else if (semCotacaoClasse(o.classe)) {
      // renda fixa / caixa: sem qtd/PM/cotação. Aporte soma ao aplicado; resgate abate pelo valor.
      o.rf = true;
      if (m.tipo === "venda") { o.custo -= pr; o.aportado -= pr; } else { o.custo += pr; o.aportado += pr; }
    } else if (m.tipo === "venda") {
      const pm = o.qtd > 0 ? o.custo / o.qtd : 0;
      const qv = Math.min(q, o.qtd); // não vende mais do que tem
      o.custo -= pm * qv; o.qtd -= qv; o.realizado += (pr - pm) * qv;
    } else {
      o.qtd += q; o.custo += pr * q; o.aportado += pr * q;
    }
  });
  return Object.values(pos).map((o) => {
    const isRF = o.rf;
    const pm = (!isRF && o.qtd > 0) ? o.custo / o.qtd : 0;            // preço médio SEM proventos (custo puro)
    const pmProv = (!isRF && o.qtd > 0) ? (o.custo - o.proventos) / o.qtd : 0; // PM ajustado pelos proventos
    const price = isRF ? null : assetPrice(o.ticker);
    const manual = isRF ? rfValor(contaId, o.ticker) : null;         // valor atual manual (marcação RF)
    let cot, valor, semCot;
    if (price != null) { cot = price; valor = o.qtd * cot; semCot = false; }
    else if (manual) { valor = manual.valor; cot = 0; semCot = false; }          // RF marcado a valor atual
    else if (isRF) { valor = o.custo; cot = 0; semCot = false; }                  // RF sem marcação: vale o aplicado
    else { cot = pm; valor = o.qtd * pm; semCot = true; }                         // ação sem cotação: usa o custo
    const ganho = valor - o.custo;                        // resultado SEM proventos (não-realizado)
    const ganhoProv = ganho + o.proventos;                // resultado COM proventos
    return Object.assign({}, o, {
      isRF, pm, pmProv, cotacao: price, valor, investido: o.custo,
      valorManual: manual ? manual.valor : null, valorManualIso: manual ? manual.iso : "",
      ganho, ganhoPct: o.custo > 0 ? (ganho / o.custo) * 100 : 0,
      ganhoProv, ganhoProvPct: o.custo > 0 ? (ganhoProv / o.custo) * 100 : 0,
      semCotacao: semCot,
    });
  }).filter((o) => o.isRF ? Math.abs(o.custo) > 1e-6 : Math.abs(o.qtd) > 1e-9)
    .sort((a, b) => b.valor - a.valor);
}
// Conta de investimento = CAIXA + INVESTIDO (nada é sobrescrito; tudo derivado ao vivo):
//   investido  = Σ valor de mercado dos ativos (qtd × cotação)
//   cashDelta  = efeito das compras/vendas no caixa (compra sai −, venda entra +)
//   caixa      = saldo transacional (aportes/saques) + cashDelta  → dinheiro parado na corretora
//   total      = caixa + investido  → é o que vale a conta (entra no patrimônio)
// Para conta sem ativos, investido e cashDelta são 0 ⇒ total == saldo (comportamento normal).
function invInvestido(a) { return a ? computePositions(a.id).reduce((s, p) => s + p.valor, 0) : 0; }
function invCashDelta(a) {
  if (!a) return 0;
  // compra sai (−), venda e provento entram (+) no caixa da corretora
  return assetMoves.filter((m) => m.contaId === a.id)
    .reduce((s, m) => s + (m.tipo === "venda" || m.tipo === "provento" ? 1 : -1) * numOr0(m.qtd) * numOr0(m.preco), 0);
}
const carteiraCaixa = (a) => numOr0(a && a.saldo) + invCashDelta(a);
function acctTotal(a) { return a ? Math.round((numOr0(a.saldo) + invCashDelta(a) + invInvestido(a)) * 100) / 100 : 0; }

/* helpers de conta / drill */
const acctById = (id) => accounts.find((a) => a.id === id);
const acctByName = (nome) => accounts.find((a) => a.nome === nome);
// aplica (sign=+1) ou reverte (sign=-1) o efeito de UM lançamento no saldo das contas afetadas.
// Chamado só em ações do app (criar/editar/excluir/conciliar) — o saldo é guardado, não recalculado.
function applyTxToBalance(tx, sign) {
  if (!tx) return;
  // conta de patrimônio: transferir dinheiro pra ela é ALOCAR — mexe no alocado também
  // (mantém a relação Valor atual = Valor alocado + Custos).
  const bump = (a, delta) => { if (!a) return; a.saldo += delta; if ((a.tipo === "patrimonio" || a.tipo === "imovel") && a.alocado != null) a.alocado += delta; };
  if (tx.tipo === "transferencia") {
    const amt = Math.abs(tx.valor);
    bump(acctByName(tx.origem), -sign * amt);
    bump(acctByName(tx.destino), sign * amt);
  } else {
    const c = acctByName(tx.conta);
    if (c) c.saldo += sign * tx.valor; // tx.valor já assinado (despesa negativa, receita/reembolso positiva)
  }
}
const acctTx = (nome) => state.tx.filter((t) => t.conta === nome || t.origem === nome || t.destino === nome);
// valor do lançamento sob a ótica DESTA conta (transferência: saída se origem, entrada se destino)
function txValorConta(t, nome) {
  if (t.tipo === "transferencia") return t.destino === nome ? Math.abs(t.valor) : -Math.abs(t.valor);
  return t.valor;
}
// quebra de categorias de um mês/tipo (mock: distribui o total do mês pelas proporções conhecidas)
// categorias reais de um mês (ym "YYYY-MM") por tipo — receita pura / despesa líquida de reembolso
function drillCats(ym, tipo) { return byCat(tipo, ym); }
// resumo de TODOS os meses com dados (mais recente primeiro)
function allMonthsSummary() {
  return txMonths().slice().reverse().map((ym) => ({
    ym, label: monthLabel(ym + "-01"),
    receita: byCat("receita", ym).reduce((s, d) => s + d.valor, 0),
    despesa: byCat("despesa", ym).reduce((s, d) => s + d.valor, 0),
  }));
}

const TIPOS = {
  receita: { label: "Receita", cor: C.receita, icon: "trending-up" },
  despesa: { label: "Despesa", cor: C.despesa, icon: "trending-down" },
  transferencia: { label: "Transferência", cor: C.transfer, icon: "transfer" },
  reembolso: { label: "Reembolso", cor: C.reembolso, icon: "undo" },
};
const ACCT_ICON = { banco: "landmark", cartao: "credit-card", dinheiro: "banknote", invest: "invest", patrimonio: "car", imovel: "landmark" };
// descrição de cada tipo de conta (usada nos modais e na ajuda da aba Contas)
const TIPO_INFO = {
  banco: { label: "Conta / banco", desc: "Conta corrente, poupança, banco digital ou dinheiro em espécie. Saldo = soma dos seus lançamentos." },
  invest: { label: "Investimento", desc: "Corretora/carteira. Só aqui você lança ativos (ações, ETFs, FIIs): a conta passa a separar caixa e o valor a mercado dos ativos, sem precisar lançar valorização à mão." },
  cartao: { label: "Cartão de crédito", desc: "Fatura do cartão (costuma ficar negativa). Na conciliação, o pagamento da fatura vira transferência automática; saldo negativo conta como passivo no patrimônio." },
  patrimonio: { label: "Patrimônio (bem)", desc: "Carro, imóvel, bens. Mostra Valor alocado · Custos · Valor atual. Comprar o bem não é despesa: você transfere o dinheiro pra cá e ele vira patrimônio." },
  imovel: { label: "Imóvel de renda", desc: "Imóvel alugado, gerido na aba Imóveis. O total = caixa operacional (aluguéis − despesas) + valor de mercado. Aluguéis e despesas são lançamentos normais desta conta." },
};
const tipoHintHTML = (tipo) => `<p class="fld-hint" data-tipo-hint>${(TIPO_INFO[tipo] || TIPO_INFO.banco).desc}</p>`;
const PAGE = {
  dashboard: ["Visão geral", "Como está seu dinheiro em Julho de 2026"],
  patrimonial: ["Visão patrimonial", "Cockpit · consolidado em BRL"],
  imoveis: ["Imóveis", "Aluguéis, inquilinos, contratos e rentabilidade"],
  temporada: ["Relatório", "Resultado do imóvel de temporada, mês a mês"],
  contas: ["Contas", "Saldos e alocações de patrimônio"],
  transacoes: ["Transações", "Receitas, despesas, transferências e reembolsos"],
  conciliacao: ["Conciliação", "Importe o extrato e confirme as sugestões"],
  categorias: ["Categorias", "Estrutura de receitas e despesas"],
  historico: ["Histórico", "Toda alteração registrada, por dia — como um diário de mudanças"],
  config: ["Configurações", "Sua conta, segurança e dados"],
  admin: ["Admin", "Visão administrativa · todos os usuários do app"],
};
/* ---------- DIAGNÓSTICO (sempre ligado, custo desprezível) ----------
   Existe porque um travamento real (08/10/2026) não deixava rastro: o Safari matava a aba
   ("Esta página web foi recarregada devido a um problema") SEM nenhum erro no console. Sem medir
   render/laço/tamanho, a investigação virava adivinhação. `mcDiag()` no console imprime tudo. */
const MC_LOG = [];
// O log é GRAVADO EM localStorage a cada evento (com folga de 300ms). Isso é o ponto principal: quando o
// Safari mata a aba por memória, o console é apagado junto e a investigação fica sem nada. Ao reabrir, o
// log da sessão anterior está em `mc_log_prev` — é ele que conta o que aconteceu nos segundos finais.
let _mcSalvaT = null;
function mcPersiste() {
  clearTimeout(_mcSalvaT);
  _mcSalvaT = setTimeout(() => { try { localStorage.setItem("mc_log", JSON.stringify(MC_LOG.slice(-150))); } catch (e) {} }, 300);
}
function mclog(evt, dados) {
  const t = Math.round(performance.now());
  MC_LOG.push({ t, evt, ...dados });
  if (MC_LOG.length > 400) MC_LOG.shift();
  mcPersiste();
  try { console.log(`[MeuCaixa ${t}ms] ${evt}`, dados || ""); } catch (e) {}
}
// no arranque: guarda o log da sessão passada antes de começar a nova
(function () {
  try {
    const ant = localStorage.getItem("mc_log");
    if (ant) localStorage.setItem("mc_log_prev", ant);
    localStorage.removeItem("mc_log");
  } catch (e) {}
})();
// erros que não passam pelo render (handlers, promessas) também entram no log
window.addEventListener("error", (e) => mclog("ERRO JS", { msg: String(e.message || ""), arq: String(e.filename || "").slice(-28), linha: e.lineno }));
window.addEventListener("unhandledrejection", (e) => mclog("PROMESSA REJEITADA", { msg: String((e.reason && e.reason.message) || e.reason || "").slice(0, 160) }));
// a aba foi descarregada (inclui a morte por memória): marca o fim pra sabermos onde parou
window.addEventListener("pagehide", () => { try { MC_LOG.push({ t: Math.round(performance.now()), evt: "pagehide (aba saindo)" }); localStorage.setItem("mc_log", JSON.stringify(MC_LOG.slice(-150))); } catch (e) {} });
// detector de laço: muitos renders em pouco tempo = algo está se re-chamando
const _rend = [];
function mcRenderTick(ms, info) {
  const agora = performance.now();
  _rend.push(agora);
  while (_rend.length && agora - _rend[0] > 3000) _rend.shift();
  if (_rend.length >= 8) {
    try { console.warn(`[MeuCaixa] LAÇO DE RENDER: ${_rend.length} renders em 3s`, info); } catch (e) {}
    MC_LOG.push({ t: Math.round(agora), evt: "LAÇO DE RENDER", renders3s: _rend.length, ...info });
    _rend.length = 0;
  }
  if (ms > 250) { try { console.warn(`[MeuCaixa] render LENTO: ${ms}ms`, info); } catch (e) {} }
}
// cronômetro de qualquer ação
function mcTime(nome, fn) {
  const t0 = performance.now();
  try { return fn(); }
  finally { const ms = Math.round(performance.now() - t0); if (ms > 60) mclog(nome, { ms }); }
}
window.mcDiag = async function () {
  const info = { versaoApp: APP_VERSION || "(?)", url: location.href,
    aba: state.tab, conciliacaoAtiva: !!state.imported, itensRecon: state.recon ? state.recon.length : 0,
    cardsDesenhados: document.querySelectorAll("[data-recon-id]").length, editando: state.editing || null,
    paginaRecon: state.reconPage || 0, nosNoDOM: document.getElementsByTagName("*").length,
    tamanhoHTML_KB: elView ? Math.round(elView.innerHTML.length / 1024) : 0,
    lancamentos: state.tx.length, contas: accounts.length,
    categorias: catTree.receita.length + catTree.despesa.length,
    imoveisLigado: typeof imvEnabled === "function" ? imvEnabled() : null,
    ultimoErro: state._erro || null };
  try { info.sync = await Store.diag(); } catch (e) { info.sync = "sem diag: " + e.message; }
  const linhas = (arr) => arr.map((l) => `${l.t}ms ${l.evt} ${JSON.stringify(Object.fromEntries(Object.entries(l).filter(([k]) => k !== "t" && k !== "evt")))}`).join("\n");
  let antes = "(nenhum)";
  try { const p = localStorage.getItem("mc_log_prev"); if (p) antes = linhas(JSON.parse(p)); } catch (e) {}
  const txt = "=== MeuCaixa diag ===\n" + JSON.stringify(info, null, 2) +
    "\n\n=== SESSÃO ANTERIOR (antes do travamento) ===\n" + antes +
    "\n\n=== sessão atual ===\n" + linhas(MC_LOG);
  console.log(txt);
  try { await navigator.clipboard.writeText(txt); console.log("[MeuCaixa] copiado para a área de transferência"); } catch (e) {}
  return info;
};
const APP_VERSION = (() => { try { const s = [...document.scripts].find((x) => /app\.js/.test(x.src)); const m = s && s.src.match(/v=(\d+)/); return m ? m[1] : ""; } catch (e) { return ""; } })();

/* ---------- 3. helpers ---------- */
// nunca deixa um valor ausente/NaN derrubar a tela inteira (uma conta de patrimônio sem `alocado`
// gravado, por exemplo, estourava `viewContas` e a aba Contas ficava em branco).
// texto indo pra dentro de um atributo HTML (value="…"): sem escapar, uma descrição/nome com aspas
// truncava o input e injetava markup no meio do modal.
const attr = (s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const numOr0 = (n) => (typeof n === "number" && isFinite(n) ? n : (isFinite(parseFloat(n)) ? parseFloat(n) : 0));
const fmt = (n) => numOr0(n).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const fmtShort = (n) => "R$ " + Math.abs(numOr0(n)).toLocaleString("pt-BR", { maximumFractionDigits: 0 });
// valor compacto p/ eixos e rótulos de barra: 850 · 9,3k · 12k · 1,2M (sem "R$", pra caber no gráfico)
const fmtCompact = (n) => {
  const v = Math.abs(numOr0(n));
  if (v >= 1e6) return (v / 1e6).toLocaleString("pt-BR", { maximumFractionDigits: 1 }) + "M";
  if (v >= 1e4) return Math.round(v / 1e3) + "k";
  if (v >= 1e3) return (v / 1e3).toLocaleString("pt-BR", { maximumFractionDigits: 1 }) + "k";
  return v.toLocaleString("pt-BR", { maximumFractionDigits: 0 });
};
const fmtNum = (n) => Math.abs(numOr0(n)).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const TODAY_ISO = new Date().toISOString().slice(0, 10); // data real de hoje (default de nova transação, chips Hoje/Ontem)
const parseValor = (s) => parseFloat(String(s || "").replace(/\./g, "").replace(",", ".")) || 0;
const dataBR = (iso) => { const [, m, d] = (iso || TODAY_ISO).split("-"); return `${d}/${m}`; };
const dataFullBR = (iso) => { const p = String(iso || "").split("-"); return p.length === 3 ? `${p[2]}/${p[1]}/${p[0]}` : ""; };
const isoPlusDays = (iso, n) => { const d = new Date((iso || TODAY_ISO) + "T12:00:00"); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); };

const ICON = {
  "layout": '<rect x="3" y="3" width="7" height="9" rx="1"/><rect x="14" y="3" width="7" height="5" rx="1"/><rect x="14" y="12" width="7" height="9" rx="1"/><rect x="3" y="16" width="7" height="5" rx="1"/>',
  "trash": '<path d="M3 6h18"/><path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><line x1="10" y1="11" x2="10" y2="17"/><line x1="14" y1="11" x2="14" y2="17"/>',
  "key": '<circle cx="7.5" cy="15.5" r="4.5"/><path d="m10.5 12.5 8-8"/><path d="m16 4.5 3 3"/><path d="m13.5 7 2.5 2.5"/>',
  "lock": '<rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
  "settings": '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.6a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>',
  "download": '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>',
  "shield": '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><polyline points="9 12 11 14 15 10"/>',
  "log-out": '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/>',
  "rotate": '<path d="M21 12a9 9 0 1 1-3-6.7"/><polyline points="21 3 21 9 15 9"/>',
  "history": '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><polyline points="3 3 3 8 8 8"/><polyline points="12 7 12 12 15 14"/>',
  "wallet": '<path d="M3 7a2 2 0 0 1 2-2h13a1 1 0 0 1 1 1v2"/><path d="M3 7v10a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7a1 1 0 0 0-1-1H5a2 2 0 0 1-2-2z"/><circle cx="16.5" cy="13" r="1.1" fill="currentColor" stroke="none"/>',
  "transfer": '<polyline points="16 3 21 8 16 13"/><line x1="21" y1="8" x2="4" y2="8"/><polyline points="8 11 3 16 8 21"/><line x1="3" y1="16" x2="20" y2="16"/>',
  "checklist": '<path d="M9 6h11"/><path d="M9 12h11"/><path d="M9 18h11"/><path d="m4 6 1 1 2-2"/><path d="m4 12 1 1 2-2"/><path d="m4 18 1 1 2-2"/>',
  "folder-tree": '<rect x="3" y="4" width="5" height="5" rx="1"/><path d="M11 6.5h9"/><path d="M11 12h9"/><path d="M11 17.5h9"/><path d="M7 8v10h4"/><path d="M7 13.5h4"/>',
  "plus": '<line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>',
  "trending-up": '<polyline points="3 17 9 11 13 15 21 7"/><polyline points="15 7 21 7 21 13"/>',
  "trending-down": '<polyline points="3 7 9 13 13 9 21 17"/><polyline points="15 17 21 17 21 11"/>',
  "undo": '<path d="M3 8a9 9 0 1 0 2.5-5.5"/><polyline points="3 2 3 8 9 8"/>',
  "building": '<path d="M6 21V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v16"/><path d="M4 21h16"/><rect x="10" y="15" width="4" height="6"/><line x1="9" y1="8" x2="9.01" y2="8"/><line x1="15" y1="8" x2="15.01" y2="8"/><line x1="9" y1="11.5" x2="9.01" y2="11.5"/><line x1="15" y1="11.5" x2="15.01" y2="11.5"/>',
  "credit-card": '<rect x="3" y="5" width="18" height="14" rx="2"/><line x1="3" y1="10" x2="21" y2="10"/><line x1="7" y1="15" x2="11" y2="15"/>',
  "landmark": '<line x1="3" y1="21" x2="21" y2="21"/><line x1="3" y1="10" x2="21" y2="10"/><polyline points="5 6 12 3 19 6"/><line x1="5" y1="10" x2="5" y2="21"/><line x1="9.5" y1="10" x2="9.5" y2="21"/><line x1="14.5" y1="10" x2="14.5" y2="21"/><line x1="19" y1="10" x2="19" y2="21"/>',
  "car": '<path d="M5 13l1.6-4.7A2 2 0 0 1 8.5 7h7a2 2 0 0 1 1.9 1.3L19 13"/><path d="M4 13h16v4a1 1 0 0 1-1 1h-1a1 1 0 0 1-1-1v-1H7v1a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1z"/><circle cx="7.5" cy="15.5" r="1"/><circle cx="16.5" cy="15.5" r="1"/>',
  "invest": '<ellipse cx="12" cy="6" rx="7" ry="3"/><path d="M5 6v6c0 1.7 3.1 3 7 3s7-1.3 7-3V6"/><path d="M5 12v6c0 1.7 3.1 3 7 3s7-1.3 7-3v-6"/>',
  "banknote": '<rect x="3" y="6" width="18" height="12" rx="2"/><circle cx="12" cy="12" r="2.4"/><line x1="6" y1="12" x2="6.5" y2="12"/><line x1="17.5" y1="12" x2="18" y2="12"/>',
  "check": '<polyline points="20 6 9 17 4 12"/>',
  "pencil": '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>',
  "x": '<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>',
  "upload": '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 9 12 4 17 9"/><line x1="12" y1="4" x2="12" y2="16"/>',
  "sparkles": '<path d="M12 3l1.7 4.3L18 9l-4.3 1.7L12 15l-1.7-4.3L6 9l4.3-1.7z"/><path d="M18.5 14l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z"/>',
  "chevron-down": '<polyline points="6 9 12 15 18 9"/>',
  "arrow-right": '<line x1="4" y1="12" x2="18" y2="12"/><polyline points="13 7 18 12 13 17"/>',
  "circle-alert": '<circle cx="12" cy="12" r="9"/><line x1="12" y1="8" x2="12" y2="13"/><circle cx="12" cy="16.3" r="0.6" fill="currentColor" stroke="none"/>',
  "coins": '<circle cx="9" cy="9" r="6"/><path d="M15.5 5.2a6 6 0 1 1 0 13.6"/>',
  "home": '<path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V21h14V9.5"/>',
  "utensils": '<path d="M5 3v8a3 3 0 0 0 6 0V3M8 3v18"/><path d="M17 3c-1.5 0-2.5 2-2.5 5s1 4 2.5 4v9"/>',
  "receipt": '<path d="M5 3h14v18l-2.5-1.5L14 21l-2-1.5L10 21l-2.5-1.5L5 21z"/><path d="M9 8h6M9 12h6"/>',
  "heart": '<path d="M20.8 6.6a5 5 0 0 0-7.1 0L12 8.3l-1.7-1.7a5 5 0 1 0-7.1 7.1L12 21l8.8-8.8a5 5 0 0 0 0-7.1z"/>',
  "play-circle": '<circle cx="12" cy="12" r="9"/><path d="M10 9l5 3-5 3z"/>',
  "book": '<path d="M3 8l9-4 9 4-9 4z"/><path d="M7 10v5c0 1.5 5 3 5 3s5-1.5 5-3v-5"/>',
  "user": '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 4-6 8-6s8 2 8 6"/>',
  "briefcase": '<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>',
  "tag": '<path d="M3 12V4a1 1 0 0 1 1-1h8l9 9-9 9z"/><circle cx="7.5" cy="7.5" r="1.3"/>',
  "chevron-up": '<polyline points="18 15 12 9 6 15"/>',
  "sliders": '<line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/><line x1="1" y1="14" x2="7" y2="14"/><line x1="9" y1="8" x2="15" y2="8"/><line x1="17" y1="16" x2="23" y2="16"/>',
  "grip": '<circle cx="9" cy="6" r="1"/><circle cx="9" cy="12" r="1"/><circle cx="9" cy="18" r="1"/><circle cx="15" cy="6" r="1"/><circle cx="15" cy="12" r="1"/><circle cx="15" cy="18" r="1"/>',
  "more-vertical": '<circle cx="12" cy="5" r="1.4"/><circle cx="12" cy="12" r="1.4"/><circle cx="12" cy="19" r="1.4"/>',
  "archive": '<rect x="3" y="4" width="18" height="4" rx="1"/><path d="M5 8v11a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8"/><line x1="10" y1="12" x2="14" y2="12"/>',
  "arrow-left": '<line x1="20" y1="12" x2="5" y2="12"/><polyline points="11 6 5 12 11 18"/>',
  "list": '<line x1="8" y1="6" x2="20" y2="6"/><line x1="8" y1="12" x2="20" y2="12"/><line x1="8" y1="18" x2="20" y2="18"/><circle cx="4" cy="6" r="1"/><circle cx="4" cy="12" r="1"/><circle cx="4" cy="18" r="1"/>',
  "cart": '<circle cx="9" cy="20" r="1.4"/><circle cx="18" cy="20" r="1.4"/><path d="M2 3h3l2.3 11.4a1 1 0 0 0 1 .8h9.2a1 1 0 0 0 1-.8L20 7H6"/>',
  "coffee": '<path d="M4 8h13v5a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5z"/><path d="M17 9h2a2 2 0 0 1 0 4h-2"/><path d="M7 3v2M11 3v2"/>',
  "fuel": '<rect x="4" y="4" width="9" height="16" rx="1"/><path d="M4 11h9"/><path d="M13 8l3 2v6a2 2 0 0 0 4 0V9l-3-3"/>',
  "map-pin": '<path d="M12 21s7-6.5 7-11a7 7 0 1 0-14 0c0 4.5 7 11 7 11z"/><circle cx="12" cy="10" r="2.5"/>',
  "dumbbell": '<path d="M6.5 6.5v11M3.5 8.5v7M17.5 6.5v11M20.5 8.5v7M6.5 12h11"/>',
  "gift": '<rect x="3" y="8" width="18" height="4" rx="1"/><path d="M5 12v8a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-8"/><path d="M12 8v13"/><path d="M12 8S9.5 8 8.5 6.5A1.8 1.8 0 0 1 12 5.5 1.8 1.8 0 0 1 15.5 6.5C14.5 8 12 8 12 8z"/>',
  "paw": '<circle cx="7" cy="9" r="1.5"/><circle cx="12" cy="7" r="1.5"/><circle cx="17" cy="9" r="1.5"/><path d="M12 12c-2.8 0-5 1.9-5 3.8A2.2 2.2 0 0 0 9.2 18h5.6a2.2 2.2 0 0 0 2.2-2.2C17 13.9 14.8 12 12 12z"/>',
  "phone": '<rect x="7" y="2" width="10" height="20" rx="2.5"/><line x1="11" y1="18" x2="13" y2="18"/>',
  "shirt": '<path d="M8 3 4 6l2 3 2-1v10h8V8l2 1 2-3-4-3-3 2a2 2 0 0 1-4 0z"/>',
  "smile": '<circle cx="12" cy="12" r="9"/><path d="M8.5 14.5s1.3 1.8 3.5 1.8 3.5-1.8 3.5-1.8"/><line x1="9" y1="9.5" x2="9.01" y2="9.5"/><line x1="15" y1="9.5" x2="15.01" y2="9.5"/>',
  "calendar": '<rect x="3" y="4.5" width="18" height="16.5" rx="2.5"/><line x1="3" y1="9.5" x2="21" y2="9.5"/><line x1="8" y1="2.5" x2="8" y2="6.5"/><line x1="16" y1="2.5" x2="16" y2="6.5"/>',
  "eye": '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  "eye-off": '<path d="M17.9 17.9A10.9 10.9 0 0 1 12 19c-6.5 0-10-7-10-7a18.5 18.5 0 0 1 5.1-5.9"/><path d="M9.9 4.2A10.5 10.5 0 0 1 12 5c6.5 0 10 7 10 7a18.6 18.6 0 0 1-2.2 3.2"/><path d="M14.1 14.1a3 3 0 1 1-4.2-4.2"/><line x1="2" y1="2" x2="22" y2="22"/>',
};

/* nome da categoria → ícone (default por reconhecimento) */
const CAT_ICON = {
  // categorias reais do Orçamento Fácil
  "LAZER": "smile", "Compras": "cart", "Casa": "home", "Custo de Vida": "receipt", "Investimento": "invest",
  "Trabalho": "briefcase", "Rendimentos financeiros": "trending-up", "Outro (Receitas)": "coins",
  "Outros": "tag",
  // nomes do mock / genéricos (compatibilidade)
  "Moradia": "home", "Alimentação": "utensils", "Transporte": "car", "Impostos & Contabilidade": "receipt",
  "Saúde": "heart", "Lazer": "smile", "Educação": "book", "Pessoal": "user",
  "Rendimentos": "coins", "Reembolsos": "undo", "Vendas": "tag",
};
const catIcon = (nome) => CAT_ICON[nome] || "tag";
// ícones disponíveis para escolher (categorias e contas) — todos existem no ICON
const ICON_CHOICES = ["home", "cart", "utensils", "coffee", "car", "fuel", "map-pin", "heart", "dumbbell", "play-circle", "smile", "book", "gift", "user", "paw", "phone", "shirt", "briefcase", "receipt", "credit-card", "landmark", "banknote", "invest", "coins", "trending-up", "tag", "building", "wallet"];
const catIconOf = (node) => (node && node.icon) || catIcon(node ? node.nome : "");
const acctIconOf = (a) => (a && a.icon) || (a && a.grupo === "pat" ? "car" : ACCT_ICON[a && a.tipo]) || "wallet";
function iconPicker(attr, selected) {
  return `<div class="icon-grid">${ICON_CHOICES.map((k) => `<button class="icon-pick${selected === k ? " on" : ""}" ${attr}="${k}" type="button">${ic(k, 18)}</button>`).join("")}</div>`;
}
function ic(name, size = 16) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ICON[name] || ""}</svg>`;
}

/* ---------- 4. componentes ---------- */
function badgeHTML(tipo, small) {
  const t = TIPOS[tipo];
  return `<span class="badge" style="color:${t.cor};background:${t.cor}1A;font-size:${small ? 11 : 12}px">${ic(t.icon, small ? 11 : 13)} ${t.label}</span>`;
}
function moneyHTML(tipo, valor, big) {
  const positivo = tipo === "receita" || tipo === "reembolso";
  const neutro = tipo === "transferencia";
  const cor = neutro ? "var(--sub)" : positivo ? "var(--pos)" : "var(--neg)";
  const sinal = neutro ? "" : positivo ? "+" : "−";
  return `<span class="num" style="color:${cor};font-weight:600;font-size:${big ? 15 : 14}px">${sinal} ${fmt(Math.abs(valor))}</span>`;
}
function kpi(label, valor, delta, good, iconName, cor) {
  return `<div class="card kpi"><div class="kpi-top"><span class="kpi-label">${label}</span><span class="kpi-ic" style="background:${cor}1A;color:${cor}">${ic(iconName, 16)}</span></div><div class="kpi-val num">${fmt(valor)}</div>${delta ? `<div class="kpi-delta" style="color:${good ? C.receita : C.despesa}">${delta}</div>` : ""}</div>`;
}

/* ---------- 5. gráficos SVG ---------- */
// escala "redonda": passo, piso e topo em números bonitos (1/2/2,5/5 ×10ⁿ). Suporta faixa negativa
// (o saldo pode ficar abaixo de zero) — barras crescem de Y(0) e a linha de saldo pode mergulhar.
function niceAxis(lo, hi, ticks) {
  ticks = ticks || 4;
  const span = (hi - lo) || 1;
  const raw = span / ticks, p = Math.pow(10, Math.floor(Math.log10(raw))), f = raw / p;
  const nf = f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10;
  const step = nf * p;
  let max = Math.ceil(hi / step) * step, min = Math.floor(lo / step) * step;
  if (max <= hi + 1e-6) max += step; // folga no topo p/ o tooltip/linha não encostarem na borda
  return { step, min, max };
}
const fmtSigned = (n) => (numOr0(n) < 0 ? "−" : "+") + fmtShort(n); // +R$ 24.500 / −R$ 1.200
const C_SALDO = "#8B7BD8"; // linha de saldo (roxo-azulado)
// combo: barras Receitas/Despesas + linha de Saldo (receita−despesa) + tooltip por mês (hover no desktop,
// toque no celular via classe .on em state.rdSel). `sel` = índice do mês fixado no toque (ou null).
// W/H definem o viewBox. O card largo passa 900×260 porque com 520 de largura o "meet" centralizaria
// o desenho e deixaria tarja vazia dos dois lados — o gráfico não cresceria junto com o card.
// largura do viewBox do card largo = largura real do card (content − padding do content − padding do card).
// Fixo em 900, num card de 1460px o "meet" centralizava o desenho e sobrava tarja vazia dos dois lados.
// Piso 900 (mobile/estreito continua como antes). O `resize` re-renderiza o dashboard (ver init).
function wideChartW() {
  const cw = (typeof elView !== "undefined" && elView && elView.clientWidth) ? elView.clientWidth : 0;
  if (!cw) return 900;
  const pad = cw <= 760 ? 32 : 60; // padding do .content (16px de cada lado no celular)
  return Math.max(300, Math.round(cw - pad - 36));
}
function barChartSVG(data, sel, W = 520, H = 240, foco = -1) {
  const padL = 40, padR = 12, padT = 18, padB = 28, k = W / 520;
  const n = data.length || 1;
  const plotW = W - padL - padR, plotH = H - padT - padB;
  const saldos = data.map((d) => d.receita - d.despesa);
  const rawHi = Math.max(1, ...data.flatMap((d) => [d.receita, d.despesa]), ...saldos);
  const rawLo = Math.min(0, ...saldos);
  const ax = niceAxis(rawLo, rawHi, 4);
  const Y = (v) => padT + plotH - (v - ax.min) / (ax.max - ax.min) * plotH;
  const y0 = Y(0);
  // mesma geometria de barra da versão anterior (barras cheias, vão justo entre o par)
  const slot = plotW / n, gap = Math.min(6, slot * 0.12);
  const bwCap = (n <= 8 ? 24 : n <= 14 ? 15 : 9) * k;
  const bw = Math.max(2, Math.min(bwCap, slot / 2 - gap));
  const rx = Math.min(3, bw / 2), lblStep = Math.max(1, Math.ceil(n / 9));
  let g = "";
  // grade em passos redondos
  for (let v = ax.min; v <= ax.max + 1e-6; v += ax.step) {
    const y = Y(v), zero = Math.abs(v) < 1e-6;
    g += `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="var(--hair)"${zero ? ' stroke-opacity="0.9"' : ""}/>`;
    g += `<text x="${padL - 6}" y="${y + 4}" text-anchor="end" font-size="10" fill="var(--subtle)">${(v < 0 ? "−" : "") + fmtCompact(v)}</text>`;
  }
  // barras (crescem de Y(0))
  data.forEach((d, i) => {
    const cx = padL + (i + 0.5) * slot;
    [["receita", C.receita, -1], ["despesa", C.despesa, 1]].forEach(([k, col, side]) => {
      const y = Y(d[k]), h = y0 - y, x = side < 0 ? cx - bw - gap / 2 : cx + gap / 2;
      g += `<rect x="${x}" y="${y}" width="${bw}" height="${Math.max(0, h)}" rx="${rx}" fill="${col}"/>`;
    });
    if (i % lblStep === 0 || i === n - 1) g += `<text x="${cx}" y="${H - 8}" text-anchor="middle" font-size="11" fill="var(--subtle)">${d.mes}</text>`;
  });
  // Três médias móveis de 3 meses — receita, despesa e saldo. É a referência visual que faltava
  // ("compared to what?"): sem elas, 12 barras são 12 números soltos; com elas dá pra ver o que é
  // normal e o que fugiu. Calculadas aqui porque o tooltip de cada mês mostra exatamente as mesmas.
  const val = (d, k) => (k === "saldo" ? d.receita - d.despesa : d[k]);
  const mm = (k) => data.map((_, i) => { const w = data.slice(Math.max(0, i - 2), i + 1); return w.reduce((s, d) => s + val(d, k), 0) / w.length; });
  const MM = { receita: mm("receita"), despesa: mm("despesa"), saldo: mm("saldo") };
  if (n >= 4) {
    [["receita", C.receita], ["despesa", C.despesa], ["saldo", C_SALDO]].forEach(([k, col]) => {
      const mp = MM[k].map((v, i) => [padL + (i + 0.5) * slot, Y(v)]);
      g += `<path d="M${mp.map((p) => `${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join(" L ")}" fill="none" stroke="${col}" stroke-opacity=".45" stroke-width="1.5" stroke-dasharray="5 4" stroke-linejoin="round"/>`;
    });
    // meses atípicos: despesa a mais de 1,5 desvio da média do período — um anel discreto acima da barra
    const desps = data.map((d) => d.despesa), mu = desps.reduce((a, b) => a + b, 0) / n;
    const sd = Math.sqrt(desps.reduce((a, b) => a + (b - mu) ** 2, 0) / n);
    if (sd > 0) data.forEach((d, i) => {
      if (Math.abs(d.despesa - mu) < 1.5 * sd) return;
      const cx = padL + (i + 0.5) * slot + gap / 2 + bw / 2;
      g += `<circle cx="${cx.toFixed(1)}" cy="${(Y(d.despesa) - 7).toFixed(1)}" r="3" fill="none" stroke="${C.despesa}" stroke-width="1.4"><title>mês atípico</title></circle>`;
    });
  }
  // linha de saldo por cima
  const pts = data.map((d, i) => [padL + (i + 0.5) * slot, Y(d.receita - d.despesa)]);
  if (pts.length > 1) g += `<path d="M${pts.map((p) => `${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join(" L ")}" fill="none" stroke="${C_SALDO}" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round"/>`;
  pts.forEach((p) => { g += `<circle cx="${p[0].toFixed(1)}" cy="${p[1].toFixed(1)}" r="2.6" fill="${C_SALDO}"/>`; });
  // overlay de interação: por mês, guia vertical + tooltip + área de toque (hover via CSS, toque via .on)
  data.forEach((d, i) => {
    const cx = padL + (i + 0.5) * slot, saldo = d.receita - d.despesa;
    const mmOn = n >= 3;
    const tipW = mmOn ? 214 : 150, tipH = mmOn ? 106 : 82, flip = cx + 14 + tipW > W - padR;
    const tx = flip ? cx - 14 - tipW : cx + 14, ty = padT + 2;
    const cV = tipW - (mmOn ? 74 : 12), cM = tipW - 12; // coluna do valor e coluna da média móvel
    // saldo usa fmtSigned: fmtShort passa Math.abs e um saldo negativo apareceria como positivo
    const linha = (y, rot, v, m, col, F = fmtShort, forte) =>
      `<text x="12" y="${y}" font-size="11" fill="var(--sub)">${rot}</text>`
      + `<text x="${cV}" y="${y}" text-anchor="end" font-size="${forte ? 11.5 : 11}" font-weight="700" fill="${col}">${F(v)}</text>`
      + (mmOn ? `<text x="${cM}" y="${y}" text-anchor="end" font-size="11" fill="${col}" fill-opacity=".62">${F(m)}</text>` : "");
    const tip = `<g class="rd-tip" transform="translate(${tx.toFixed(1)} ${ty})">`
      + `<rect width="${tipW}" height="${tipH}" rx="9" fill="var(--card)" stroke="var(--border)"/>`
      + `<text x="12" y="19" font-size="11.5" font-weight="700" fill="var(--ink)">${d.mes}</text>`
      + (mmOn ? `<text x="${cV}" y="19" text-anchor="end" font-size="9.5" fill="var(--subtle)">no mês</text>`
              + `<text x="${cM}" y="19" text-anchor="end" font-size="9.5" fill="var(--subtle)">méd 3m</text>` : "")
      + linha(mmOn ? 40 : 38, "Receitas", d.receita, MM.receita[i], C.receita)
      + linha(mmOn ? 58 : 54, "Despesas", d.despesa, MM.despesa[i], C.despesa)
      + `<line x1="12" y1="${mmOn ? 68 : 62}" x2="${tipW - 12}" y2="${mmOn ? 68 : 62}" stroke="var(--border)"/>`
      + linha(mmOn ? 86 : 76, "Saldo", saldo, MM.saldo[i], C_SALDO, fmtSigned, true)
      + `</g>`;
    g += `<g class="rd-col${i === sel ? " on" : ""}${i === foco ? " foco" : ""}">`
      + `<line class="rd-guide" x1="${cx.toFixed(1)}" y1="${padT}" x2="${cx.toFixed(1)}" y2="${padT + plotH}" stroke="${C_SALDO}" stroke-width="1" stroke-dasharray="3 3"/>`
      + `<rect x="${(cx - slot / 2).toFixed(1)}" y="${padT}" width="${slot.toFixed(1)}" height="${plotH}" fill="transparent" style="cursor:pointer" data-rdsel="${i}"></rect>`
      + tip + `</g>`;
  });
  return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet" width="100%" height="100%" font-family="Inter,sans-serif">${g}</svg>`;
}
// resumo do período p/ os cards: guardado, média/mês e taxa de poupança (só meses FECHADOS, exclui o corrente)
function rdStats(s) {
  const cur = TODAY_ISO.slice(0, 7);
  const fech = s.filter((m) => m.ym < cur), base = fech.length ? fech : s;
  const guardado = base.reduce((a, m) => a + (m.receita - m.despesa), 0);
  const recTot = base.reduce((a, m) => a + m.receita, 0);
  return { guardado, media: guardado / base.length, poupanca: recTot > 0 ? guardado / recTot * 100 : 0, recTot, nFech: base.length, todos: !fech.length };
}

function donutSVG(data, colors) {
  const cx = 100, cy = 100, r = 68, sw = 26, circ = 2 * Math.PI * r;
  const pal = colors || donutPalette;
  const total = data.reduce((s, d) => s + d.valor, 0) || 1;
  let off = 0, segs = "";
  data.forEach((d, i) => {
    const len = (d.valor / total) * circ, dash = Math.max(len - 2, 0.5);
    segs += `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${pal[i % pal.length]}" stroke-width="${sw}" stroke-dasharray="${dash} ${circ - dash}" stroke-dashoffset="${-off}"><title>${d.nome}: ${fmt(d.valor)}</title></circle>`;
    off += len;
  });
  return `<svg viewBox="0 0 200 200" width="100%" height="100%"><g transform="rotate(-90 100 100)">${segs}</g></svg>`;
}

function areaChartSVG(s) {
  const W = 520, H = 200, padL = 44, padR = 12, padT = 12, padB = 28;
  const plotW = W - padL - padR, plotH = H - padT - padB;
  const vals = s.map((d) => d.valor), dMin = Math.min(...vals), dMax = Math.max(...vals);
  const pad = (dMax - dMin) * 0.3 || dMax * 0.1, yMin = dMin - pad, yMax = dMax + pad, n = s.length;
  const X = (i) => padL + i * (plotW / (n - 1));
  const Y = (v) => padT + plotH - ((v - yMin) / (yMax - yMin)) * plotH;
  let grid = "";
  for (let i = 0; i <= 3; i++) {
    const val = yMin + ((yMax - yMin) * i) / 3, y = Y(val);
    grid += `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="var(--hair)"/><text x="${padL - 8}" y="${y + 4}" text-anchor="end" font-size="10" fill="var(--subtle)">${fmtShort(val)}</text>`;
  }
  const pts = s.map((d, i) => [X(i), Y(d.valor)]);
  const line = "M" + pts.map((p) => `${p[0]} ${p[1]}`).join(" L ");
  const area = line + ` L ${X(n - 1)} ${padT + plotH} L ${X(0)} ${padT + plotH} Z`;
  const dots = s.map((d, i) => `<circle cx="${X(i)}" cy="${Y(d.valor)}" r="3.2" fill="${C.brand}"><title>${d.mes}: ${fmt(d.valor)}</title></circle>`).join("");
  const xl = s.map((d, i) => `<text x="${X(i)}" y="${H - 8}" text-anchor="middle" font-size="11" fill="var(--subtle)">${d.mes}</text>`).join("");
  return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet" width="100%" height="100%" font-family="Inter,sans-serif"><defs><linearGradient id="gp" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="${C.brand}" stop-opacity="0.28"/><stop offset="100%" stop-color="${C.brand}" stop-opacity="0"/></linearGradient></defs>${grid}<path d="${area}" fill="url(#gp)"/><path d="${line}" fill="none" stroke="${C.brand}" stroke-width="2.5"/>${dots}${xl}</svg>`;
}

/* ---------- 6. views ---------- */
/* blocos reordenáveis do dashboard */
// série mês a mês de receitas e despesas, das transações reais (reembolso abate a despesa)
function receitaDespesaSeries() {
  const months = txMonths();
  if (!months.length) return []; // sem lançamentos → gráfico vazio (nada de dados de exemplo)
  const rec = {}, desp = {}, fora = catsFora();
  state.tx.forEach((t) => {
    const k = (t.iso || "").slice(0, 7); if (!k || foraDoMes(fora, t)) return;
    if (t.tipo === "receita") rec[k] = (rec[k] || 0) + Math.abs(t.valor);
    else if (t.tipo === "despesa") desp[k] = (desp[k] || 0) + Math.abs(t.valor);
    else if (t.tipo === "reembolso") desp[k] = (desp[k] || 0) - Math.abs(t.valor);
  });
  return months.map((ym) => ({ ym, mes: mesAbbrev(ym), receita: Math.max(rec[ym] || 0, 0), despesa: Math.max(desp[ym] || 0, 0) }));
}
function blkReceitaDespesa() {
  const full = receitaDespesaSeries(), N = full.length;
  if (!N) return `<div class="card dash-wide"><div class="card-head"><h3>Receitas × Despesas</h3></div><div class="empty-mini">Sem lançamentos ainda — adicione uma transação para ver o gráfico.</div></div>`;
  const opts = [6, 12, 24].filter((x) => x < N);
  const valid = [...opts.map(String), "all"];
  const range = valid.includes(state.rdRange) ? state.rdRange : (N > 12 ? "12" : "all");
  const nShow = range === "all" ? N : Math.min(+range, N);
  const s = full.slice(-nShow), n = s.length;
  // a coluna do mês em foco no topo ganha só a guia vertical (classe .foco). Ela NÃO pode entrar em
  // `sel`: `sel` é o mês fixado no toque, e usá-lo aqui deixava o tooltip de um mês colado na tela.
  const iFoco = s.findIndex((d) => d.ym === dashMonthYM());
  const sel = (typeof state.rdSel === "number" && state.rdSel >= 0 && state.rdSel < n) ? state.rdSel : null;
  const st = rdStats(s), gCls = st.guardado >= 0 ? "pos" : "neg";
  // mesmas médias móveis que o gráfico desenha — usadas na explicação da legenda
  const _mm3 = (k) => { const w = s.slice(-3); return w.length ? w.reduce((a, d) => a + (k === "saldo" ? d.receita - d.despesa : d[k]), 0) / w.length : 0; };
  const _desps = s.map((d) => d.despesa), _mu = n ? _desps.reduce((a, b) => a + b, 0) / n : 0;
  const MM_UI = { receita: _mm3("receita"), despesa: _mm3("despesa"), saldo: _mm3("saldo"), sd: n ? Math.sqrt(_desps.reduce((a, b) => a + (b - _mu) ** 2, 0) / n) : 0 };
  const chips = [...opts.map((x) => ({ k: String(x), lb: x + "M" })), { k: "all", lb: "Tudo" }].map((r) => `<button class="pc-range${range === r.k ? " on" : ""}" data-rdrange="${r.k}">${r.lb}</button>`).join("");
  const baseTxt = st.todos ? `${n} ${n === 1 ? "mês" : "meses"} (nenhum fechado ainda)` : `${st.nFech} ${st.nFech === 1 ? "mês fechado" : "meses fechados"}`;
  const cards = `<div class="rd-stats">
    <div class="rd-stat"><span>Guardado no período ${xp("Guardado no período", "soma de (receitas − despesas) de cada mês",
      `base: ${baseTxt}<br>resultado acumulado = <b class="num">${fmtSigned(st.guardado)}</b>`,
      st.todos ? "Ainda não há mês fechado, então o mês corrente entra — e ele está pela metade." : "O mês corrente fica de fora: ele está pela metade e distorceria a soma.")}</span><b class="${gCls}">${fmtSigned(st.guardado)}</b><small>${baseTxt}</small></div>
    <div class="rd-stat"><span>Média por mês ${xp("Média por mês", "guardado ÷ número de meses da base",
      `<b class="num">${fmtSigned(st.guardado)}</b> ÷ ${st.nFech} = <b class="num">${fmtShort(st.media)}</b>`,
      "É quanto sobra num mês típico do período escolhido nos chips acima.")}</span><b>${fmtShort(st.media)}</b><small>do que sobra</small></div>
    <div class="rd-stat"><span>Taxa de poupança ${xp("Taxa de poupança", "guardado ÷ receitas do período",
      `<b class="num">${fmtSigned(st.guardado)}</b> ÷ <b class="num">${fmt(st.recTot)}</b> = <b>${Math.round(st.poupanca)}%</b>`,
      "A métrica que mede decisão sua — diferente do patrimônio, que sobe também quando o mercado sobe.")}</span><b class="accent">${Math.round(st.poupanca)}%</b><small>da receita</small></div>
  </div>`;
  return `<div class="card dash-wide">
    <div class="card-head">
      <div><h3>Receitas × Despesas</h3><span class="card-sub">${n} ${n === 1 ? "mês" : "meses"}</span></div>
      <button class="card-sub drill-hint" data-drill="open">detalhar ${ic("arrow-right", 12)}</button>
    </div>
    ${opts.length ? `<div class="pc-ranges"><div class="pc-chips">${chips}</div></div>` : ""}
    ${cards}
    <div class="chart chart-wide">${barChartSVG(s, sel, wideChartW(), 260, iFoco)}</div>
    <div class="legend"><span><i style="background:${C.receita}"></i> Receitas</span><span><i style="background:${C.despesa}"></i> Despesas</span><span><i class="line" style="background:${C_SALDO}"></i> Saldo</span>${n >= 4 ? `<span><i class="line dash"></i> Média móvel 3m (tracejado, na cor de cada série)</span><span><i class="ring"></i> Mês atípico</span>` : ""}</div>
    ${n >= 4 ? `<div class="legend-note">Cada série tem sua média móvel de 3 meses tracejada na mesma cor — receitas, despesas e saldo. Passe o mouse (ou toque) num mês para ver os dois números lado a lado. O anel marca os meses cuja despesa passou de 1,5 desvio-padrão da média do período. ${xp("Médias móveis e mês atípico",
      "média dos 3 últimos meses até cada ponto, em cada série",
      `no último mês do período:<br>receitas ${_n(MM_UI.receita)} · despesas ${_n(MM_UI.despesa)} · saldo <b class="num">${fmtSigned(MM_UI.saldo)}</b><br>desvio-padrão das despesas: <b class="num">${fmt(MM_UI.sd)}</b> → o anel marca quem sai de ±1,5 disso`,
      "A média móvel suaviza o mês excepcional: serve pra você não ler um pico isolado como se fosse tendência.")}</div>` : ""}
  </div>`;
}
/* meses e despesas por categoria a partir das transações reais */
function txMonths() {
  const set = new Set();
  state.tx.forEach((t) => { const k = (t.iso || "").slice(0, 7); if (k) set.add(k); });
  return [...set].sort();
}
/* ---------- categorias fora do resultado do mês ----------
   Uma categoria marcada `contaNoMes:false` continua mexendo no saldo da conta (o dinheiro saiu de
   verdade), mas fica FORA de tudo que responde "como foi o meu mês": gasto do mês, ritmo, médias,
   reserva, Fora do padrão, potes, roscas e o gráfico Receitas × Despesas. É o lugar do movimento de
   patrimônio — compra de imóvel, reforma, aporte, amortização, ajuste a mercado —, que é conversão
   de caixa em bem, não consumo. NÃO vale para o patrimônio reconstruído (`netWorthSeries`): lá todo
   fluxo conta, senão o patrimônio não fecha. O usuário liga/desliga na aba Categorias.  */
function catsFora() {
  const s = new Set();
  ["receita", "despesa"].forEach((tp) => (catTree[tp] || []).forEach((c) => { if (c.contaNoMes === false) s.add(tp + "|" + c.nome); }));
  return s; // vazio (o padrão) = nenhum filtro, custo zero nos agregadores
}
const foraDoMes = (set, t) => set.size > 0 && set.has((t.tipo === "receita" ? "receita" : "despesa") + "|" + (t.cat || ""));
const catContaNoMes = (tipo, nome) => {
  const c = (catTree[tipo === "receita" ? "receita" : "despesa"] || []).find((x) => x.nome === nome);
  return !c || c.contaNoMes !== false;
};
// o que ficou de fora num mês — usado pra MOSTRAR o que não entrou (nada escondido)
function foraDoMesTotais(ym) {
  const set = catsFora(); const cats = {};
  let rec = 0, desp = 0;
  if (set.size) state.tx.forEach((t) => {
    if ((t.iso || "").slice(0, 7) !== ym || !foraDoMes(set, t)) return;
    const v = Math.abs(numOr0(t.valor));
    if (t.tipo === "receita") { rec += v; cats[t.cat] = (cats[t.cat] || 0) + v; }
    else if (t.tipo === "despesa") { desp += v; cats[t.cat] = (cats[t.cat] || 0) + v; }
    else if (t.tipo === "reembolso") { desp -= v; cats[t.cat] = (cats[t.cat] || 0) - v; }
  });
  const nomes = Object.keys(cats).filter((k) => Math.abs(cats[k]) > 0.005);
  return { rec, desp, total: rec + desp, nomes, n: nomes.length };
}
function byCat(tipo, ym) {
  const map = {}, fora = catsFora();
  state.tx.forEach((t) => {
    if ((t.iso || "").slice(0, 7) !== ym) return;
    if (foraDoMes(fora, t)) return;
    if (tipo === "despesa") {
      if (t.tipo === "despesa") map[t.cat] = (map[t.cat] || 0) + Math.abs(t.valor);
      else if (t.tipo === "reembolso") map[t.cat] = (map[t.cat] || 0) - Math.abs(t.valor); // reembolso reduz a despesa
    } else if (t.tipo === tipo) {
      map[t.cat] = (map[t.cat] || 0) + Math.abs(t.valor);
    }
  });
  return Object.entries(map).filter(([, v]) => v > 0.005).map(([nome, valor]) => ({ nome, valor })).sort((a, b) => b.valor - a.valor);
}
// total real (todo o histórico) por categoria — receita soma; despesa soma e abate reembolso
function catTotals(tipo) {
  const m = {};
  state.tx.forEach((t) => {
    const nome = t.cat; if (!nome) return;
    if (tipo === "despesa") {
      if (t.tipo === "despesa") m[nome] = (m[nome] || 0) + Math.abs(t.valor);
      else if (t.tipo === "reembolso") m[nome] = (m[nome] || 0) - Math.abs(t.valor);
    } else if (t.tipo === tipo) m[nome] = (m[nome] || 0) + Math.abs(t.valor);
  });
  Object.keys(m).forEach((k) => { if (m[k] < 0) m[k] = 0; });
  return m;
}
// total por subcategoria ("cat|sub" → valor líquido, todo o histórico) — mesma convenção do catTotals
// (reembolso abate). Alimenta o número discreto dentro de cada pílula na aba Categorias.
function subTotals(tipo) {
  const m = {};
  state.tx.forEach((t) => {
    if (!t.cat || !t.sub) return;
    const k = t.cat + "|" + t.sub;
    if (tipo === "despesa") {
      if (t.tipo === "despesa") m[k] = (m[k] || 0) + Math.abs(t.valor);
      else if (t.tipo === "reembolso") m[k] = (m[k] || 0) - Math.abs(t.valor);
    } else if (t.tipo === tipo) m[k] = (m[k] || 0) + Math.abs(t.valor);
  });
  Object.keys(m).forEach((k) => { if (m[k] < 0) m[k] = 0; });
  return m;
}
// mês inicial do donut/ganhos = mês atual (consistente com o Extrato). O usuário navega com as setas.
const ymLabel = (ym) => monthLabel(ym + "-01");
const catColor = (i) => donutPalette[i % donutPalette.length];
const MES3 = ["Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago", "Set", "Out", "Nov", "Dez"];
const mesAbbrev = (ym) => (ym ? `${MES3[+ym.slice(5, 7) - 1]}/${ym.slice(2, 4)}` : "");
// série de patrimônio líquido mês a mês, reconstruída dos fluxos (receita−despesa) a partir do saldo atual
function netWorthSeries() {
  const months = txMonths();
  if (!months.length) return []; // sem histórico real → vazio (o bloco mostra "Sem histórico")
  const flow = {};
  state.tx.forEach((t) => { if (t.tipo === "transferencia") return; const k = (t.iso || "").slice(0, 7); if (!k) return; flow[k] = (flow[k] || 0) + (t.tipo === "despesa" ? -Math.abs(t.valor) : Math.abs(t.valor)); });
  const val = new Array(months.length);
  val[months.length - 1] = netWorth();
  for (let i = months.length - 2; i >= 0; i--) val[i] = val[i + 1] - (flow[months[i + 1]] || 0);
  return months.map((ym, i) => ({ ym, mes: mesAbbrev(ym), valor: Math.round(val[i] * 100) / 100 }));
}
// bandas do gráfico empilhado de patrimônio (de baixo p/ cima) + cor por label p/ o tooltip
const PAT_STACK = [
  { k: "imovel", label: "Imóvel/físico", cor: "#C0873C" },
  { k: "rf", label: "Renda fixa", cor: "#5E9E7E" },
  { k: "acao", label: "Ações", cor: "#3E7CB1" },
  { k: "fii", label: "FIIs", cor: "#B0863A" },
  { k: "etf", label: "ETF/Exterior", cor: "#9070B4" },
  { k: "caixa", label: "Caixa", cor: "#7C89A0" },
  { k: "outro", label: "Outro", cor: "#9A9B8C" },
];
const PAT_COR = Object.fromEntries(PAT_STACK.map((b) => [b.label, b.cor]));
// composição no fim do mês `ym`. HÍBRIDO: usa o snapshot (real) se ele guardou `comp`; senão RECONSTRÓI
// (ativos pelo histórico de cotação; imóvel/carro achatados no valor atual; caixa = resíduo p/ fechar em L).
function patCompAt(ym, L) {
  const parts = { imovel: 0, rf: 0, acao: 0, etf: 0, fii: 0, caixa: 0, outro: 0 };
  const snap = patSnaps().find((x) => x.ym === ym && x.comp);
  if (snap) { Object.keys(parts).forEach((k) => parts[k] = numOr0(snap.comp[k])); return { parts, real: true }; }
  parts.imovel = accounts.filter((a) => !a.arquivada && (a.tipo === "patrimonio" || a.tipo === "imovel")).reduce((s, a) => s + Math.max(0, acctTotal(a)), 0);
  const tkCl = {}; assetMoves.forEach((m) => { const t = String(m.ticker || "").toUpperCase(); if (t) tkCl[t] = m.classe || tkCl[t]; });
  const held = heldAt(null, ym);
  Object.keys(held).forEach((tk) => {
    const o = held[tk], price = histPriceAt(tk, ym), pm = o.qtd > 0 ? o.custo / o.qtd : 0;
    const mv = o.qtd * (price != null ? price : pm), cl = parts[tkCl[tk]] != null ? tkCl[tk] : "outro";
    parts[cl] += mv;
  });
  const known = Object.values(parts).reduce((s, x) => s + x, 0);
  parts.caixa += Math.max(0, numOr0(L) - known); // resíduo: fecha o topo no patrimônio líquido reconstruído
  return { parts, real: false };
}
function pcIdxAt(pc, clientX) {
  const r = pc.getBoundingClientRect(), n = pc.querySelectorAll(".pc-dot").length;
  if (!r.width || !n) return 0;
  const f = (clientX - r.left) / r.width;
  return isFinite(f) ? Math.round(Math.min(1, Math.max(0, f)) * (n - 1)) : 0;
}
function pcDrawBand(pc, a, b) {
  const dots = pc.querySelectorAll(".pc-dot"), n = dots.length; if (!n) return;
  a = Math.max(0, Math.min(n - 1, a)); b = Math.max(0, Math.min(n - 1, b));
  const lo = Math.min(a, b), hi = Math.max(a, b);
  const xa = parseFloat(dots[lo].dataset.x), xb = parseFloat(dots[hi].dataset.x);
  const band = pc.querySelector(".pc-band");
  if (band) { band.hidden = false; band.style.left = xa + "%"; band.style.width = (xb - xa) + "%"; }
  const va = parseFloat(dots[lo].dataset.val), vb = parseFloat(dots[hi].dataset.val);
  const dR = vb - va, pct = va ? (dR / va) * 100 : 0;
  const tip = pc.querySelector(".pc-tip");
  if (tip) {
    tip.hidden = false; tip.style.left = ((xa + xb) / 2) + "%"; tip.style.top = "6%";
    tip.innerHTML = `<b>${dots[lo].dataset.mes} → ${dots[hi].dataset.mes}</b><span class="num pc-d ${dR >= 0 ? "up" : "down"}">${dR >= 0 ? "+" : "−"} ${fmtNum(dR)}</span><span class="num pc-d ${dR >= 0 ? "up" : "down"}">${pct >= 0 ? "+" : ""}${pct.toFixed(1)}%</span>`;
  }
  dots.forEach((d, i) => d.classList.toggle("sel", i === lo || i === hi));
}

function catDonut(tipo, data, activeCat) {
  const cx = 100, cy = 100, r = 66, sw = 26, circ = 2 * Math.PI * r;
  const total = data.reduce((s, d) => s + d.valor, 0) || 1;
  let off = 0, segs = "";
  data.forEach((d, i) => {
    const len = (d.valor / total) * circ, dash = Math.max(len - 1.5, 0.4), on = activeCat === d.nome;
    segs += `<circle class="cat-slice${on ? " on" : ""}" data-donut-slice="${tipo}|${d.nome}" cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${catColor(i)}" stroke-width="${on ? sw + 7 : sw}" stroke-dasharray="${dash} ${circ - dash}" stroke-dashoffset="${-off}"><title>${d.nome}: ${fmt(d.valor)}</title></circle>`;
    off += len;
  });
  return `<svg viewBox="0 0 200 200" width="100%" height="100%"><g transform="rotate(-90 100 100)">${segs}</g></svg>`;
}
function bySub(tipo, cat, ym) {
  const map = {}, fora = catsFora();
  state.tx.forEach((t) => {
    if (t.cat !== cat || (t.iso || "").slice(0, 7) !== ym || foraDoMes(fora, t)) return;
    const k = t.sub || "Sem subcategoria";
    if (tipo === "despesa") {
      if (t.tipo === "despesa") map[k] = (map[k] || 0) + Math.abs(t.valor);
      else if (t.tipo === "reembolso") map[k] = (map[k] || 0) - Math.abs(t.valor);
    } else if (t.tipo === tipo) {
      map[k] = (map[k] || 0) + Math.abs(t.valor);
    }
  });
  return Object.entries(map).filter(([, v]) => v > 0.005).map(([nome, valor]) => ({ nome, valor })).sort((a, b) => b.valor - a.valor);
}
function catDonutBlock(tipo) {
  const st = state.donut[tipo];
  const ym = dashMonthYM(), months = monthsAxis(), idx = months.indexOf(ym), drill = st.drill;
  const data = drill ? bySub(tipo, drill, ym) : (ym ? byCat(tipo, ym) : []);
  const total = data.reduce((s, d) => s + d.valor, 0);
  const active = st.active && data.some((d) => d.nome === st.active) ? st.active : null;
  const ao = active ? data.find((d) => d.nome === active) : null;
  const totColor = tipo === "despesa" ? "var(--neg)" : "var(--pos)";
  const titleTxt = tipo === "despesa" ? "Despesas por categoria" : "Ganhos por categoria";
  const semTxt = tipo === "despesa" ? "despesas" : "ganhos";
  // Rosca (preferência do usuário: a proporção se lê melhor num círculo). O ganho que as barras
  // tinham trazido — a comparação — fica na legenda: cada linha carrega o Δ contra a média dos 3
  // meses anteriores, que é o que responde "comparado a quê?".
  const antes = catMediaAnterior(tipo, ym, drill, 3);
  const center = ao
    ? `<div class="donut-center"><span class="dc-nm">${active}</span><strong class="num">${fmtShort(ao.valor)}</strong><span class="dc-pct">${(ao.valor / total * 100).toFixed(1)}%</span></div>`
    : `<div class="donut-center"><span>total</span><strong class="num">${fmtShort(total)}</strong></div>`;
  const legend = data.map((d, i) => {
    const md = antes[d.nome];
    const delta = md > 0 ? (d.valor - md) / md : null;
    const dCls = delta == null ? "novo" : delta > 0.1 ? "up" : delta < -0.1 ? "down" : "flat";
    // seta no Δ: sem ela, dois números em % lado a lado (parte do mês × variação) se confundem
    const dTxt = delta == null ? "novo" : `${delta > 0.1 ? "▲" : delta < -0.1 ? "▼" : "="} ${Math.abs(Math.round(delta * 100))}%`;
    const share = total > 0 ? (d.valor / total * 100) : 0;
    const tip = md > 0
      ? `${d.nome}: ${fmt(d.valor)} · ${share.toFixed(1)}% do mês · média dos 3 meses anteriores ${fmt(md)} · variação ${delta >= 0 ? "+" : "−"}${Math.abs(Math.round(delta * 100))}% (${fmtSigned(d.valor - md)})`
      : `${d.nome}: ${fmt(d.valor)} · ${share.toFixed(1)}% do mês · não aparecia nos 3 meses anteriores`;
    return `<li class="cat-leg${active === d.nome ? " on" : ""}" data-donut-slice="${tipo}|${attr(d.nome)}" title="${attr(tip)}"><i style="background:${catColor(i)}"></i>
      <span class="lg-mid"><span class="lg-nm">${d.nome}</span><span class="lg-sub"><b class="lg-pct">${share.toFixed(0)}%</b> do mês <b class="lg-delta ${dCls}" title="${attr(md > 0 ? `média dos 3 meses anteriores: ${fmt(md)}` : "não aparecia nos 3 meses anteriores")}">${dTxt}</b></span></span>
      <b class="num lg-val">${fmtShort(d.valor)}</b></li>`;
  }).join("");
  const head = drill
    ? `<div class="cd-head-l"><button class="cd-back" data-donut-back="${tipo}" aria-label="Voltar">${ic("arrow-left", 16)}</button><div><h3>${drill}</h3><span class="card-sub">subcategorias</span></div></div>`
    : `<h3>${titleTxt} ${xp("Os dois números de cada linha",
        "um diz o peso no mês, o outro diz o que mudou",
        `<b>34% do mês</b> → quanto a categoria pesa <b>dentro deste mês</b> (é o tamanho da fatia)<br><b>▲ 55%</b> → quanto ela subiu ou caiu <b>contra a média dos 3 meses anteriores</b><br>mês exibido: <b>${ym ? ymLabel(ym) : "—"}</b>`,
        "Os dois juntos porque sozinhos enganam: a fatia cresce quando você corta outra categoria, sem ninguém ter gasto mais — e a variação não diz se a categoria é grande ou irrelevante.")}</h3>`;
  let actions;
  if (active) {
    actions = drill
      ? `<button class="cd-see" data-donut-tx="${tipo}|${drill}|${active}">${ic("list", 13)} Ver lançamentos</button>`
      : `<div class="cd-actions"><button class="cd-see" data-donut-tx="${tipo}|${active}">${ic("list", 13)} Ver lançamentos</button><button class="cd-see alt" data-donut-drill="${tipo}|${active}">Ver subcategorias ${ic("arrow-right", 13)}</button></div>`;
  } else actions = `<span class="cd-hint">Toque numa fatia pra ${drill ? "ver os lançamentos" : "detalhar"}</span>`;
  return `<div class="card cat-donut-card">
    <div class="card-head">${head}
      <div class="cd-nav"><button class="cd-arrow" data-donut-month="${tipo}|prev" ${idx <= 0 ? "disabled" : ""} aria-label="Mês anterior">${ic("arrow-left", 15)}</button><span class="cd-month">${ym ? ymLabel(ym) : "—"}</span><button class="cd-arrow" data-donut-month="${tipo}|next" ${idx >= months.length - 1 ? "disabled" : ""} aria-label="Próximo mês">${ic("arrow-right", 15)}</button></div>
    </div>
    ${data.length ? `<div class="donut-wrap"><div class="donut-box">${catDonut(tipo, data, active)}${center}</div><ul class="cat-legend cd-legend">${legend}</ul></div>
    <div class="cd-foot"><span class="cd-total">Total <b class="num" style="color:${totColor}">${fmt(total)}</b></span>${actions}</div>`
      : `<div class="empty-mini">Sem ${semTxt} ${drill ? `em ${drill}` : "neste mês"}.</div>`}
  </div>`;
}
// média de uma categoria (ou subcategoria, quando em drill) nos N meses ANTERIORES ao exibido —
// é o baseline que faltava: sem ele, R$ 1.400 pode ser +80% ou −30% e o desenho é idêntico.
function catMediaAnterior(tipo, ym, drill, n) {
  const ms = txMonths().filter((k) => k < ym).slice(-n);
  const out = {};
  if (!ms.length) return out;
  ms.forEach((k) => { (drill ? bySub(tipo, drill, k) : byCat(tipo, k)).forEach((d) => { out[d.nome] = (out[d.nome] || 0) + d.valor; }); });
  Object.keys(out).forEach((k) => { out[k] = out[k] / ms.length; });
  return out;
}
function blkPatrimonio() {
  const full = netWorthSeries(), N = full.length;
  if (!N) return `<div class="card"><div class="card-head"><h3>Evolução do patrimônio</h3></div><div class="empty-mini">Sem histórico.</div></div>`;
  const opts = [6, 12, 24].filter((x) => x < N);
  const valid = [...opts.map(String), "all"];
  const range = valid.includes(state.pcRange) ? state.pcRange : (N > 12 ? "12" : "all");
  const nShow = range === "all" ? N : Math.min(+range, N);
  const s = full.slice(-nShow), n = s.length;
  const mode = state.pcMode === "comp" ? "comp" : "total"; // padrão: Total
  // no modo Composição, cada mês vira as bandas (híbrido snapshot/reconstrução); o topo = patrimônio do mês
  const comp = mode === "comp" ? s.map((d) => { const c = patCompAt(d.ym, d.valor); return { mes: d.mes, parts: c.parts, real: c.real, valor: PAT_STACK.reduce((a, b) => a + numOr0(c.parts[b.k]), 0) }; }) : null;
  const series = comp || s;
  const xP = (i) => (n === 1 ? 50 : (i / (n - 1)) * 100);
  // escala Y ancorada no 0 (mostra o 0 e dá folga no topo), em números redondos (niceAxis)
  const vals = series.map((d) => d.valor);
  const rawLo = Math.min(0, ...vals), rawHi = Math.max(1, ...vals);
  const yax = niceAxis(rawLo, rawHi, 4);
  const yMin = yax.min, yMax = yax.max;
  const yP = (v) => 100 - ((v - yMin) / (yMax - yMin)) * 100;
  const yticks = []; for (let v = yMin; v <= yMax + 1e-6; v += yax.step) yticks.push(v);
  const grid = yticks.map((v) => `<line x1="0" y1="${yP(v).toFixed(2)}" x2="100" y2="${yP(v).toFixed(2)}" stroke="var(--hair)" stroke-width="1" vector-effect="non-scaling-stroke"/>`).join("");
  // rótulos: os das pontas ancoram pra dentro (topo desce, base sobe) p/ não cortarem na borda
  const yls = yticks.map((v, i) => `<span class="pc-yl${i === 0 ? " pc-yl-bot" : i === yticks.length - 1 ? " pc-yl-top" : ""}" style="top:${yP(v).toFixed(2)}%">${fmtCompact(v)}</span>`).join("");
  // corpo do gráfico: bandas empilhadas (comp) ou área única (total)
  let body = "";
  if (mode === "comp") {
    const active = PAT_STACK.filter((b) => comp.some((c) => numOr0(c.parts[b.k]) > 0.005));
    let prev = comp.map(() => 0);
    body = active.map((b) => {
      const top = comp.map((c, i) => prev[i] + numOr0(c.parts[b.k]));
      const fwd = comp.map((c, i) => `${xP(i).toFixed(2)} ${yP(top[i]).toFixed(2)}`).join(" L ");
      const bwd = comp.map((c, i) => i).reverse().map((i) => `${xP(i).toFixed(2)} ${yP(prev[i]).toFixed(2)}`).join(" L ");
      prev = top;
      return `<path d="M${fwd} L ${bwd} Z" fill="${b.cor}" fill-opacity="0.92"/>`;
    }).join("");
    body += `<path d="M${series.map((d, i) => `${xP(i).toFixed(2)} ${yP(d.valor).toFixed(2)}`).join(" L ")}" fill="none" stroke="var(--ink)" stroke-opacity="0.35" stroke-width="1.2" vector-effect="non-scaling-stroke"/>`;
  } else {
    const line = "M" + s.map((d, i) => `${xP(i).toFixed(2)} ${yP(d.valor).toFixed(2)}`).join(" L ");
    body = `<path d="${line} L 100 100 L 0 100 Z" fill="url(#pcg)"/><path d="${line}" fill="none" stroke="var(--brand)" stroke-width="2.5" vector-effect="non-scaling-stroke" stroke-linejoin="round"/>`;
  }
  const dots = series.map((d, i) => {
    const parts = comp ? PAT_STACK.map((b) => [b.label, numOr0(comp[i].parts[b.k])]).filter((r) => r[1] > 0.005) : null;
    const pAttr = parts ? ` data-parts='${attr(JSON.stringify(parts))}' data-real="${comp[i].real ? 1 : 0}"` : "";
    return `<button class="pc-dot" data-pt="${i}" data-mes="${d.mes}" data-val="${d.valor}" data-delta="${i > 0 ? (d.valor - series[i - 1].valor).toFixed(2) : 0}" data-x="${xP(i).toFixed(2)}"${pAttr} style="left:${xP(i)}%;top:${yP(d.valor)}%" aria-label="${d.mes}: ${fmt(d.valor)}"></button>`;
  }).join("");
  const step = Math.max(1, Math.ceil(n / 7));
  const xls = series.map((d, i) => (i % step === 0 || i === n - 1) ? `<span class="pc-xl" style="left:${xP(i)}%">${d.mes}</span>` : "").join("");
  const first = series[0].valor, last = series[n - 1].valor, delta = last - first, pct = first ? (delta / first) * 100 : 0;
  const sel = state.pcSel && state.pcSel.a < n && state.pcSel.b < n && state.pcSel.a !== state.pcSel.b ? state.pcSel : null;
  let band = `<div class="pc-band" hidden></div>`, selbar = "";
  if (sel) {
    const a = Math.min(sel.a, sel.b), b = Math.max(sel.a, sel.b), xa = xP(a), xb = xP(b);
    band = `<div class="pc-band" style="left:${xa}%;width:${xb - xa}%"></div>`;
    const dR = series[b].valor - series[a].valor, p2 = series[a].valor ? (dR / series[a].valor) * 100 : 0;
    selbar = `<div class="pc-selbar"><span class="ps-range">${series[a].mes} → ${series[b].mes}</span><span class="ps-delta num ${dR >= 0 ? "up" : "down"}">${dR >= 0 ? "▲ +" : "▼ −"}${fmtNum(dR)} · ${p2 >= 0 ? "+" : ""}${p2.toFixed(1)}%</span><button class="ps-clear" data-pcsel-clear aria-label="Limpar seleção">${ic("x", 14)}</button></div>`;
  }
  const chips = [...opts.map((x) => ({ k: String(x), lb: x + "M" })), { k: "all", lb: "Tudo" }].map((r) => `<button class="pc-range${range === r.k ? " on" : ""}" data-pcrange="${r.k}">${r.lb}</button>`).join("");
  const modeChips = [["comp", "Composição"], ["total", "Total"]].map(([k, lb]) => `<button class="pc-range${mode === k ? " on" : ""}" data-pcmode="${k}">${lb}</button>`).join("");
  const legend = mode === "comp" ? `<div class="pc-legend">${PAT_STACK.filter((b) => comp.some((c) => numOr0(c.parts[b.k]) > 0.005)).map((b) => `<span><i style="background:${b.cor}"></i>${b.label}</span>`).join("")}</div>` : "";
  const estNote = mode === "comp" && comp.some((c) => !c.real) ? ` · <span title="Meses sem 'Registrar mês' são reconstruídos (imóvel/carro achatados, caixa aproximado)">trechos estimados</span>` : "";
  return `<div class="card">
    <div class="card-head">
      <div><h3>Evolução do patrimônio</h3><span class="card-sub">${mode === "comp" ? "composição" : "líquido"} · ${n} ${n === 1 ? "mês" : "meses"}${estNote}</span></div>
      <div class="pc-summary"><span class="pc-cur num">${fmtShort(last)}</span><span class="pc-delta num ${delta >= 0 ? "up" : "down"}">${delta >= 0 ? "▲" : "▼"} ${fmtShort(delta)} · ${pct >= 0 ? "+" : ""}${pct.toFixed(1)}%</span></div>
    </div>
    <div class="pc-ranges"><div class="pc-chips">${chips}</div><div class="pc-chips">${modeChips}</div></div>
    <div class="pchart">
      <svg class="pc-svg" viewBox="0 0 100 100" preserveAspectRatio="none"><defs><linearGradient id="pcg" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="var(--brand)" stop-opacity="0.20"/><stop offset="100%" stop-color="var(--brand)" stop-opacity="0"/></linearGradient></defs>${grid}${body}</svg>
      ${yls}
      ${band}
      <div class="pc-guide" hidden></div>
      ${dots}
      <div class="pc-tip" hidden></div>
    </div>
    ${legend}
    <div class="pc-xls">${xls}</div>
    ${selbar}
  </div>`;
}
function blkUltimas() {
  return `<div class="card"><div class="card-head"><h3>Últimas transações</h3><button class="link" data-tab="transacoes">ver todas ${ic("arrow-right", 13)}</button></div><div class="mini-list">${state.tx.slice(0, 5).map((t) => `<div class="mini-row click" data-tx-open="${t.id}"><div class="mini-l">${badgeHTML(t.tipo, true)}<div><div class="mini-desc">${t.desc}</div><div class="mini-meta">${t.tipo === "transferencia" ? `${t.origem} → ${t.destino}` : `${t.cat}${t.sub ? " · " + t.sub : ""}`}</div></div></div>${moneyHTML(t.tipo, t.valor)}</div>`).join("")}</div></div>`;
}
/* ---------- Fora do padrão: a ponte Informação → Conhecimento ----------
   Compara o gasto de cada categoria no mês corrente com o RITMO dela nos meses fechados, ajustado
   pelo quanto do mês já passou. É o único bloco que aponta ação sem o usuário ir procurar. */
function foraDoPadrao() {
  const ym = dashMonthYM(), p = monthProgress(ym);
  const base = mesesFechados(6, ym);
  if (p.frac <= 0 || base.length < 2) return []; // sem histórico não existe "padrão"
  const set = new Set(base), atual = {}, hist = {}, histAte = {}, fora = catsFora();
  state.tx.forEach((t) => {
    if (t.tipo !== "despesa" && t.tipo !== "reembolso") return;
    if (foraDoMes(fora, t)) return; // patrimônio não tem "ritmo" — comprar um imóvel não é gasto fora do padrão
    const iso = t.iso || "", k = iso.slice(0, 7); if (!k) return;
    const c = t.cat || "—", v = (t.tipo === "reembolso" ? -1 : 1) * Math.abs(t.valor);
    if (k === ym) { if (+iso.slice(8, 10) <= p.dia) atual[c] = (atual[c] || 0) + v; }
    else if (set.has(k)) { hist[c] = (hist[c] || 0) + v; if (+iso.slice(8, 10) <= p.dia) histAte[c] = (histAte[c] || 0) + v; }
  });
  const out = [];
  Object.keys(atual).forEach((c) => {
    const total = hist[c] || 0, mediaMes = total / base.length;
    // Quanto do mês típico DESTA categoria já teria sido gasto até hoje. Usar a fração do calendário
    // (dia/dias) suporia gasto uniforme — falso pra aluguel, salário e assinatura, que caem em dia
    // certo: no dia 8 o bloco acusaria "Fixos +275%" todo mês. Aqui a referência é o próprio histórico.
    const frac = total > 0 ? Math.min(1, Math.max(0, (histAte[c] || 0) / total)) : p.frac;
    const esperado = mediaMes * frac, exc = atual[c] - esperado;
    // só entra o que vale uma decisão: ≥ R$50 de excedente E ≥25% de um mês típico da categoria
    if (atual[c] > 0 && exc >= 50 && exc >= 0.25 * Math.max(mediaMes, 1)) {
      out.push({ cat: c, atual: atual[c], esperado, exc, mediaMes, frac, pct: esperado > 0 ? exc / esperado : null, novo: mediaMes <= 0 });
    }
  });
  return out.sort((a, b) => b.exc - a.exc).slice(0, 5);
}
function blkForaDoPadrao() {
  const ym = dashMonthYM(), rows = foraDoPadrao(), p = monthProgress(ym), nBase = mesesFechados(6, ym).length;
  const body = rows.length
    ? rows.map((r) => `<div class="fp-row"><span class="fp-ic">${ic(catIcon(r.cat), 15)}</span>
        <div class="fp-mid"><div class="fp-nm click" data-cat-detail="despesa|${attr(r.cat)}">${r.cat}</div>
          <div class="fp-sub">${r.novo ? "não aparecia nos meses anteriores" : `você costuma estar em ${fmtShort(r.esperado)} no dia ${p.dia}`} ${xp("Como este alerta é calculado",
            "gasto de agora − o quanto você costuma ter gasto até este dia",
            `${_esc(r.cat)}: média de ${_n(r.mediaMes)}/mês<br>até o dia ${p.dia} você costuma ter gasto ${Math.round(r.frac * 100)}% disso = ${_n(r.esperado)}<br>este mês você já está em ${_n(r.atual)}<br><b>excedente ${_n(r.exc)}</b>`,
            "A régua é o histórico da própria categoria, não a fração do calendário — assim aluguel e assinatura, que caem em dia certo, não viram alarme falso.")}</div></div>
        <div class="fp-right"><b class="num">${fmtNum(r.atual)}</b><span class="fp-delta">${r.pct == null ? "novo" : `▲ ${Math.round(r.pct * 100)}%`}</span></div></div>`).join("")
    : `<div class="empty-mini">${nBase < 2 ? "Ainda não há meses fechados suficientes para saber o que é o seu padrão." : p.corrente ? "Tudo dentro do ritmo por enquanto." : "Nenhuma categoria fugiu do padrão neste mês."}</div>`;
  return `<div class="card">
    <div class="card-head"><div><h3>Fora do padrão neste mês ${xp("O que entra nesta lista",
      "categorias em que o gasto de hoje passou do ritmo delas",
      `base: os últimos ${nBase} meses fechados<br>entra quem está <b>≥ R$ 50</b> acima do esperado <b>e</b> esse excedente vale <b>≥ 25%</b> de um mês típico da categoria`,
      "Os dois cortes juntos evitam encher a lista de ruído: R$ 60 a mais numa categoria de R$ 2.000 não muda decisão nenhuma.")}</h3><span class="card-sub">${nBase ? `comparado ao ritmo ${nBase === 1 ? "do último mês fechado" : `dos últimos ${nBase} meses fechados`}, no dia ${p.dia} de ${p.dias}` : `no dia ${p.dia} de ${p.dias} — ainda sem mês fechado pra comparar`}</span></div></div>
    <div class="fp-list">${body}</div>
  </div>`;
}

/* ---------- Comprometido × escolha: os potes do Kakeibo ----------
   Só aparece se a conta usa a estrutura de potes — senão o bloco se esconde (render vazio). */
const POTES = [
  { nome: "Fixos", cor: C.patrimonio, nota: "decidido antes do mês começar" },
  { nome: "Sobrevivência", cor: "#8A7A5C", nota: "varia, mas é inevitável" },
  { nome: "Lazer", cor: C.despesa, nota: "escolha sua — onde dá pra cortar" },
  { nome: "Extras", cor: "#A65B4E", nota: "grande e irregular" },
];
function potesMedia() {
  const ms = mesesFechados(12, dashMonthYM()); if (!ms.length) return null;
  const disp = POTES.filter((p) => catTree.despesa.some((c) => c.nome === p.nome));
  if (disp.length < 3) return null; // conta não usa a estrutura — o bloco não faz sentido
  const set = new Set(ms), acc = {}, fora = catsFora();
  state.tx.forEach((t) => {
    if (t.tipo !== "despesa" && t.tipo !== "reembolso") return;
    if (foraDoMes(fora, t)) return;
    const k = (t.iso || "").slice(0, 7); if (!set.has(k)) return;
    acc[t.cat || "—"] = (acc[t.cat || "—"] || 0) + (t.tipo === "reembolso" ? -1 : 1) * Math.abs(t.valor);
  });
  const itens = disp.map((p) => ({ ...p, valor: Math.max(0, (acc[p.nome] || 0) / ms.length) }));
  const total = itens.reduce((s, i) => s + i.valor, 0);
  return total > 0 ? { itens, total, meses: ms.length } : null;
}
function blkPotes() {
  const d = potesMedia(); if (!d) return "";
  const comprometido = d.itens.filter((i) => i.nome === "Fixos").reduce((s, i) => s + i.valor, 0);
  const escolha = d.itens.filter((i) => i.nome === "Lazer").reduce((s, i) => s + i.valor, 0);
  const barras = d.itens.map((i) => `<i style="width:${(i.valor / d.total * 100).toFixed(2)}%;background:${i.cor}" title="${i.nome}: ${fmt(i.valor)}/mês"></i>`).join("");
  const legenda = d.itens.map((i) => `<li class="click" data-cat-detail="despesa|${attr(i.nome)}" title="${attr(i.nome + " — " + i.nota + " · " + fmt(i.valor) + "/mês")}"><i style="background:${i.cor}"></i><span>${i.nome}</span><b class="num">${fmtShort(i.valor)}</b><em>${(i.valor / d.total * 100).toFixed(0)}%</em></li>`).join("");
  return `<div class="card">
    <div class="card-head"><div><h3>Comprometido × escolha ${xp("Como a barra é montada",
      "gasto de cada pote nos meses fechados ÷ número de meses",
      d.itens.map((i) => `${_esc(i.nome)}: ${_n(i.valor)}/mês · ${(i.valor / d.total * 100).toFixed(0)}%`).join("<br>") + `<br><b>total ${_n(d.total)}/mês</b>`,
      `Base: ${d.meses} ${d.meses === 1 ? "mês fechado" : "meses fechados"}, reembolso já abatido. O mês corrente fica fora (está pela metade) e a categoria Patrimônio também — não é gasto, é dinheiro mudando de lugar.`)}</h3><span class="card-sub">média por mês dos últimos ${d.meses} ${d.meses === 1 ? "mês fechado" : "meses fechados"}</span></div></div>
    <div class="potes-bar">${barras}</div>
    <ul class="potes-leg">${legenda}</ul>
    <div class="potes-foot">${comprometido > 0 ? `<b class="num">${fmt(comprometido)}</b> já estavam decididos antes do mês começar.` : ""}${escolha > 0 ? ` O que dá pra mexer é <b class="num">${fmt(escolha)}</b>.` : ""}</div>
  </div>`;
}

// Ordem = ordem em que uma decisão se forma: o que fugiu do padrão → qual a estrutura → o histórico.
// Saiu só "Últimas transações" (degrau Dado puro, e a aba Transações já faz melhor). As roscas de
// categoria ficaram por escolha do usuário — a proporção se lê melhor num círculo —, mas cada linha
// da legenda leva o Δ contra os 3 meses anteriores, que é o que a rosca sozinha não conta.
const DASH_BLOCKS = {
  foraDoPadrao: { title: "Fora do padrão neste mês", sub: "o que fugiu do ritmo", icon: "circle-alert", cor: C.despesa, render: blkForaDoPadrao },
  potes: { title: "Comprometido × escolha", sub: "estrutura do gasto", icon: "checklist", cor: C.patrimonio, render: blkPotes },
  categorias: { title: "Despesas por categoria", sub: "rosca com variação", icon: "trending-down", cor: C.despesa, render: () => catDonutBlock("despesa") },
  ganhos: { title: "Ganhos por categoria", sub: "rosca com variação", icon: "trending-up", cor: C.receita, render: () => catDonutBlock("receita") },
  receitaDespesa: { title: "Receitas × Despesas", sub: "gráfico de barras", icon: "trending-up", cor: C.brand, render: blkReceitaDespesa },
  patrimonio: { title: "Evolução do patrimônio", sub: "área", icon: "building", cor: C.patrimonio, render: blkPatrimonio },
};
// blocos que o usuário desligou em "Personalizar página" — ficam em prefs.dashHidden (sincronizado), fora
// da ordem (a ordem é preservada; religar devolve o bloco na posição em que estava).
const dashHidden = () => (state.prefs && Array.isArray(state.prefs.dashHidden)) ? state.prefs.dashHidden : [];
const dashIsHidden = (k) => dashHidden().includes(k);
function toggleDashBlock(k) {
  if (!DASH_BLOCKS[k]) return;
  if (!state.prefs) state.prefs = {};
  const h = dashHidden().filter((x) => x !== k);
  if (!dashIsHidden(k)) h.push(k);
  state.prefs.dashHidden = h;
  renderView();
}
// dashOrder vem das prefs sincronizadas e pode ter chave de bloco que não existe mais (ex.: "ganhos"),
// o que quebraria o render. Filtra o desconhecido e injeta os blocos novos na posição declarada.
function normalizeDashOrder() {
  const known = Object.keys(DASH_BLOCKS);
  const o = (state.dashOrder || []).filter((k, i, a) => known.includes(k) && a.indexOf(k) === i);
  known.forEach((k, i) => { if (!o.includes(k)) o.splice(Math.min(i, o.length), 0, k); });
  state.dashOrder = o;
}

function dashEditor() {
  const last = state.dashOrder.length - 1;
  const rows = state.dashOrder.map((key, idx) => {
    const b = DASH_BLOCKS[key];
    if (!b) return "";
    const off = dashIsHidden(key);
    return `<div class="dash-edit-row${state.dragKey === key ? " dragging" : ""}${off ? " off" : ""}" draggable="true" data-dash-row="${key}">
      <span class="der-grip" title="Arraste para reordenar">${ic("grip", 17)}</span>
      <span class="der-ic" style="background:${b.cor}1A;color:${b.cor}">${ic(b.icon, 17)}</span>
      <span class="der-txt"><b>${b.title}</b><span>${off ? "escondido — não aparece na Visão geral" : b.sub}</span></span>
      <button class="der-vis${off ? " off" : ""}" data-dash-vis="${key}" title="${off ? "Mostrar este bloco" : "Esconder este bloco"}" aria-pressed="${off ? "false" : "true"}">${ic(off ? "eye-off" : "eye", 14)} ${off ? "Escondido" : "Visível"}</button>
      <span class="der-pos">${idx + 1}º</span>
      <span class="der-moves">
        <button class="dash-move" data-dash-move="${key}:up" title="Subir" ${idx === 0 ? "disabled" : ""}>${ic("chevron-up", 15)}</button>
        <button class="dash-move" data-dash-move="${key}:down" title="Descer" ${idx === last ? "disabled" : ""}>${ic("chevron-down", 15)}</button>
      </span>
    </div>`;
  }).join("");
  return `<div class="dash-editor">${rows}</div>`;
}

// totais de receita/despesa de um mês (ym "YYYY-MM"), somados das transações reais.
// transferência não conta; reembolso abate a despesa (mesma convenção do byCat).
function monthTotals(ym) {
  let rec = 0, desp = 0;
  const fora = catsFora();
  if (ym) state.tx.forEach((t) => {
    if ((t.iso || "").slice(0, 7) !== ym || foraDoMes(fora, t)) return;
    if (t.tipo === "receita") rec += Math.abs(t.valor);
    else if (t.tipo === "despesa") desp += Math.abs(t.valor);
    else if (t.tipo === "reembolso") desp -= Math.abs(t.valor);
  });
  return { rec, desp: Math.max(desp, 0) };
}
// mês de referência do Extrato: o do resumo (OF) se houver, senão o último mês com receita/despesa
// mês de referência do dashboard = MÊS ATUAL (calendário). Se estiver vazio, os cards mostram zero —
// é o comportamento esperado (não mostrar "junho" em julho).
function refMonthYM() { return (OF && OF.refMonthYM) || TODAY_ISO.slice(0, 7); }
// eixo de meses p/ navegação: os meses com lançamento + o mês atual (mesmo sem lançamento)
function monthsAxis() { const s = new Set(txMonths()); s.add(TODAY_ISO.slice(0, 7)); return [...s].sort(); }
/* ---------- base das leituras "comparado a quê?" ----------
   Todo número do topo do dashboard é uma TAXA comparada a uma referência. Sem isso, "gastei R$ 3.180"
   não diz se está bom ou ruim — e um número que não vira decisão é métrica de vaidade. */
// quanto do mês já passou (no mês corrente; meses passados contam inteiros)
function monthProgress(ym) {
  const [y, m] = ym.split("-").map(Number);
  const dias = new Date(y, m, 0).getDate();
  const corrente = TODAY_ISO.slice(0, 7) === ym;
  const dia = corrente ? Math.min(+TODAY_ISO.slice(8, 10), dias) : dias;
  return { dias, dia, frac: dias ? dia / dias : 1, corrente };
}
// mês em foco na Visão geral — o seletor do topo manda em TODOS os blocos do mês (herói, fora do
// padrão, categorias e a estrutura dos potes), pra não existirem dois seletores discordando na tela.
function dashMonthYM() { const ms = monthsAxis(); const v = state.dashMonth; return v && ms.includes(v) ? v : TODAY_ISO.slice(0, 7); }
function dashMonthNav(dir) {
  const ms = monthsAxis(), i = ms.indexOf(dashMonthYM());
  const j = dir === "hoje" ? ms.indexOf(TODAY_ISO.slice(0, 7)) : dir === "prev" ? i - 1 : i + 1;
  if (j < 0 || j >= ms.length) return;
  state.dashMonth = ms[j]; state.rdSel = null; resetDonuts(); renderView();
}
// meses FECHADOS antes de `antes` (padrão: antes do mês atual). Excluir o mês em curso é o que torna
// qualquer média honesta — ele está pela metade e puxaria tudo pra baixo.
function mesesFechados(n, antes) { const lim = antes || TODAY_ISO.slice(0, 7); const ms = txMonths().filter((ym) => ym < lim); return n ? ms.slice(-n) : ms; }
const gastoMes = (ym) => monthTotals(ym).desp; // já é líquido de reembolso
function gastoMedio(n = 12, antes) { const ms = mesesFechados(n, antes); return ms.length ? ms.reduce((s, ym) => s + gastoMes(ym), 0) / ms.length : 0; }
// caixa disponível = só contas financeiras (cartão entra negativo, é dívida de curto prazo).
// Imóvel e alocação de patrimônio NÃO contam: não dá pra viver do apartamento no mês que vem.
// contas financeiras que CONTAM: ativas e sem a chave "fora do total" (a.foraTotal — dinheiro que está numa
// conta sua mas não é seu pra gastar: de terceiro, caução, conta compartilhada…). A chave tira a conta do
// Total da aba Contas e do caixa disponível/reserva; o patrimônio líquido NÃO muda (a conta segue existindo).
const contasFinContam = () => accounts.filter((a) => !a.arquivada && a.grupo === "fin" && !a.foraTotal);
const caixaDisponivel = () => contasFinContam().reduce((s, a) => s + acctTotal(a), 0);
// meses de reserva ("runway"): a pergunta mais consequente de finanças pessoais
// caixa negativo (fatura a pagar maior que o saldo) não vira "−X meses" — isso não se lê. Devolve 0
// e a explicação diz o que está acontecendo.
function reservaMeses() { const g = gastoMedio(12); if (g <= 0) return null; return Math.max(0, caixaDisponivel() / g); }

/* "?" explicativo: abre a fórmula JÁ PREENCHIDA com os números reais da conta. Hover no desktop,
   toque no celular (tabindex + :focus-within) — sem JS. O texto fica no DOM, então dá pra ler,
   conferir a conta e entender de onde saiu cada número em vez de acreditar nele. */
function xp(titulo, formula, conta, nota) {
  return `<span class="xp" tabindex="0" role="button" aria-label="Como ${attr(titulo)} é calculado">?<span class="xp-pop">`
    + `<b>${titulo}</b>${formula ? `<em>${formula}</em>` : ""}`
    + `${conta ? `<span class="xp-calc">${conta}</span>` : ""}`
    + `${nota ? `<span class="xp-note">${nota}</span>` : ""}</span></span>`;
}
const _n = (v) => `<b class="num">${fmt(v)}</b>`;
// Faixa do topo: o mês CORRENTE contra o próprio normal. Substituiu o "Patrimônio líquido" em corpo
// grande — que sobe com aporte, com o mercado e com o imóvel, e não mede escolha nenhuma deste mês.
function statementBand() {
  const ym = dashMonthYM(), hoje = TODAY_ISO.slice(0, 7);
  const p = monthProgress(ym), t = monthTotals(ym), ex = foraDoMesTotais(ym);
  const gasto = t.desp, rec = t.rec;
  // a média de comparação é sempre a dos meses fechados ANTES do mês em foco — navegar pra março
  // compara março com o que vinha antes dele, não com o ano inteiro depois
  const media = gastoMedio(12, ym), nFech = mesesFechados(12, ym).length;
  const ritmo = p.corrente ? (p.frac > 0 ? gasto / p.frac : 0) : gasto; // mês fechado já é o total
  const esperado = media * p.frac;
  const desvio = media > 0 ? (ritmo - media) / media : null;
  const cls = desvio == null ? "" : desvio > 0.08 ? "over" : desvio < -0.08 ? "under" : "ok";
  const mediaTxt = `média de ${nFech} ${nFech === 1 ? "mês" : "meses"} antes dele <b class="num">${fmtShort(media)}</b>`;
  const txt = desvio == null ? "sem meses fechados antes deste para comparar"
    : p.corrente ? `no ritmo de <b class="num">${fmtShort(ritmo)}</b> · ${mediaTxt}`
    : `mês fechado · ${mediaTxt}`;
  const rotulo = desvio == null ? "" : desvio > 0.08 ? `${Math.round(desvio * 100)}% acima do normal` : desvio < -0.08 ? `${Math.round(-desvio * 100)}% abaixo do normal` : (p.corrente ? "no ritmo" : "na média");
  const escala = Math.max(media, ritmo, gasto, 1);
  const pctMes = Math.round(p.frac * 100);
  // a marca do "esperado" só faz sentido no mês em curso; no mês fechado a referência é a média cheia
  const bar = media > 0 ? `<div class="pace-bar">
      <i class="pace-fill ${cls}" style="width:${Math.min(100, gasto / escala * 100).toFixed(1)}%"></i>
      <span class="pace-mark" style="left:${Math.min(100, (p.corrente ? esperado : media) / escala * 100).toFixed(1)}%"></span>
    </div><div class="pace-legend"><span>▌ ${p.corrente ? `o traço é onde você costuma estar no dia ${p.dia}` : "o traço é o seu mês médio"}: <b class="num">${fmtShort(p.corrente ? esperado : media)}</b></span>
      ${xp(p.corrente ? "Esperado até hoje" : "Mês médio", p.corrente ? "gasto médio do mês × parte do mês que já passou" : "gasto médio dos meses fechados anteriores",
        p.corrente ? `${_n(media)} × ${p.dia}/${p.dias} (${pctMes}%) = ${_n(esperado)}` : `${_n(media)} por mês, base de ${nFech} ${nFech === 1 ? "mês" : "meses"}`,
        p.corrente ? "Supõe gasto espalhado pelo mês. Serve como referência do topo; o bloco “Fora do padrão” usa uma régua mais fina, por categoria." : "Este mês já fechou, então o número dele é final — não há projeção.")}</div>` : "";
  const res = rec - gasto;
  const poup = rec > 0 ? Math.round(res / rec * 100) : null;
  const reserva = reservaMeses(), caixa = caixaDisponivel(), mediaHoje = gastoMedio(12);
  const nFin = contasFinContam().length, nFinFora = accounts.filter((a) => !a.arquivada && a.grupo === "fin" && a.foraTotal).length;
  // seletor de mês: manda em todos os blocos de mês da página
  const ms = monthsAxis(), i = ms.indexOf(ym);
  const nav = `<span class="stmt-nav">
    <button class="stmt-arrow" data-dash-month="prev" ${i <= 0 ? "disabled" : ""} aria-label="Mês anterior">${ic("arrow-left", 15)}</button>
    <b class="stmt-mes">${monthLabel(ym)}</b>
    <button class="stmt-arrow" data-dash-month="next" ${i >= ms.length - 1 ? "disabled" : ""} aria-label="Próximo mês">${ic("arrow-right", 15)}</button>
    ${ym !== hoje ? `<button class="stmt-hoje" data-dash-month="hoje">hoje</button>` : ""}
  </span>`;
  const rotDia = p.corrente ? `dia ${p.dia} de ${p.dias} · ${pctMes}% do mês` : `${p.dias} dias · mês fechado`;
  return `<div class="statement">
    <div class="stmt-top">${nav}<span class="stmt-period">${rotDia}</span></div>
    <div class="stmt-main">
      <div class="stmt-net">
        <span class="stmt-lbl">${p.corrente ? "Gasto até agora" : "Gasto no mês"} ${xp(p.corrente ? "Gasto até agora" : "Gasto no mês", "despesas do mês − reembolsos",
          `${p.corrente ? `de 01 a ${String(p.dia).padStart(2, "0")}` : `01 a ${p.dias}`}/${ym.slice(5)} = ${_n(gasto)}`
          + (ex.desp > 0.005 ? `<br>fora do mês: ${_n(ex.desp)} em ${ex.nomes.join(", ")}` : ""),
          "Transferência e aplicação não entram: dinheiro que muda de lugar não é gasto."
          + (ex.desp > 0.005 ? " Categorias marcadas “fora do mês” na aba Categorias também ficam de fora — elas seguem no saldo e no patrimônio." : ""))}</span>
        <span class="stmt-big num">${fmt(gasto)}</span>
        <span class="stmt-pace ${cls}">${rotulo ? `<b class="pace-tag">${rotulo}</b> ` : ""}${txt} ${desvio == null ? "" : xp(p.corrente ? "Ritmo do mês" : "Comparação do mês",
          p.corrente ? "gasto até hoje ÷ parte do mês que já passou" : "gasto do mês ÷ média dos meses anteriores",
          `${p.corrente ? `${_n(gasto)} ÷ ${pctMes}% = ${_n(ritmo)} projetados<br>` : `${_n(gasto)} fechados<br>`}média de ${nFech} ${nFech === 1 ? "mês fechado" : "meses fechados"} antes de ${monthLabel(ym).toLowerCase()} = ${_n(media)}<br>diferença = <b>${desvio >= 0 ? "+" : "−"}${Math.abs(Math.round(desvio * 100))}%</b>`,
          "A média olha só pra trás do mês em foco — assim navegar no tempo compara cada mês com o que vinha antes dele.")}</span>
        ${bar}
        ${ex.total > 0.005 ? `<div class="stmt-fora click" data-tab="categorias" title="Abrir a aba Categorias para rever a chave">${ic("circle-alert", 12)} fora deste número: <b class="num">${fmtShort(Math.abs(ex.desp) + Math.abs(ex.rec))}</b> em ${ex.nomes.join(", ")} — ${ex.n === 1 ? "categoria marcada" : "categorias marcadas"} “fora do mês”</div>` : ""}
      </div>
      <div class="stmt-ledger">
        <div class="stmt-row"><span class="sl-k">Reserva <small class="sl-hoje">hoje</small> ${xp("Reserva", "caixa disponível ÷ gasto médio mensal",
          `${_n(caixa)} ÷ ${_n(mediaHoje)} = <b>${reserva == null ? "—" : reserva.toFixed(1).replace(".", ",") + " meses"}</b>`,
          `${caixa < 0 ? "<b>Seu caixa está negativo</b> (o que você deve no cartão passou do saldo em conta), então a reserva aparece como zero. " : ""}Sempre de hoje, não do mês em foco — o app guarda o saldo atual das contas, não o saldo histórico. Caixa = as ${nFin} ${nFin === 1 ? "conta financeira" : "contas financeiras"} (cartão entra negativo); imóvel e alocação de patrimônio ficam fora${nFinFora ? `, e ${nFinFora === 1 ? "1 conta marcada" : nFinFora + " contas marcadas"} "fora do total" na aba Contas também` : ""}.`)}</span><span class="sl-op">≈</span><span class="sl-v num" style="color:${reserva == null ? "var(--subtle)" : reserva >= 6 ? "var(--pos)" : reserva >= 3 ? "var(--ink)" : "var(--neg)"}">${reserva == null ? "—" : reserva.toFixed(1).replace(".", ",") + " meses"}</span></div>
        <div class="stmt-row"><span class="sl-k">Receitas do mês ${xp("Receitas do mês", `tudo que entrou como receita em ${monthLabel(ym).toLowerCase()}`, `${_n(rec)}`, "Reembolso não conta aqui — ele abate a despesa, não é renda nova.")}</span><span class="sl-op">+</span><span class="sl-v num" style="color:var(--pos)">${fmtNum(rec)}</span></div>
        <div class="stmt-row total"><span class="sl-k">${p.corrente ? "Sobrou até agora" : "Sobrou no mês"} ${xp("Sobrou / taxa de poupança", "receitas − gasto, e quanto isso é da receita",
          `${_n(rec)} − ${_n(gasto)} = ${_n(res)}${poup != null ? `<br>${_n(res)} ÷ ${_n(rec)} = <b>${poup}%</b> da receita` : ""}`,
          p.corrente ? "Parcial do mês: se a maior parte da sua receita cai no início, este número começa alto e desce." : "Mês fechado — este é o número final.")}</span><span class="sl-op">=</span><span class="sl-v num" style="color:${res >= 0 ? "var(--pos)" : "var(--neg)"}">${res < 0 ? "−" : ""}${fmtNum(Math.abs(res))}${poup != null ? ` <small class="sl-pct">${poup}%</small>` : ""}</span></div>
      </div>
    </div>
  </div>`;
}

/* ================= Visão patrimonial (cockpit) ================= */
const PAT_CLASSES = [
  { key: "acao", label: "Ações", cor: "#3E7CB1" },
  { key: "etf", label: "ETFs", cor: "#5E9E7E" },
  { key: "fii", label: "FIIs", cor: "#B0863A" },
  { key: "rf", label: "Renda Fixa", cor: "#8A7A5C" },
  { key: "caixa", label: "Caixa", cor: "#7C89A0" },
  { key: "imovel", label: "Imóveis/Bens", cor: "#A65B4E" },
  { key: "outro", label: "Outros", cor: "#9A9B8C" },
];
const patMetas = () => (state.prefs && state.prefs.patMetas) || {};
const patSnaps = () => ((state.prefs && state.prefs.patSnaps) || []).slice().sort((a, b) => String(a.ym).localeCompare(String(b.ym)));
const patPrem = () => (state.prefs && state.prefs.patPremissas) || {};
// alocação por classe + bruto/passivos/líquido, tudo dos dados reais das contas/ativos
function patAlloc() {
  const val = { acao: 0, etf: 0, fii: 0, rf: 0, caixa: 0, imovel: 0, outro: 0 };
  let passivos = 0;
  accounts.filter((a) => !a.arquivada).forEach((a) => {
    const t = acctTotal(a);
    if (a.tipo === "patrimonio" || a.tipo === "imovel") { t >= 0 ? (val.imovel += t) : (passivos += -t); return; }
    if (a.tipo === "invest") {
      if (temAtivos(a)) {
        const cx = carteiraCaixa(a); cx >= 0 ? (val.caixa += cx) : (passivos += -cx);
        computePositions(a.id).forEach((p) => { const k = val[p.classe] != null ? p.classe : "outro"; val[k] += p.valor; });
      } else { t >= 0 ? (val.rf += t) : (passivos += -t); } // investimento sem ativos detalhados → renda fixa
      return;
    }
    t >= 0 ? (val.caixa += t) : (passivos += -t); // banco/dinheiro → caixa; cartão negativo → passivo
  });
  const bruto = Object.values(val).reduce((s, x) => s + x, 0);
  return { val, bruto, passivos, liquido: bruto - passivos };
}
// posições consolidadas (todas as carteiras), com ganho e a conta de origem
function patPositions() {
  const out = [];
  accounts.filter((a) => !a.arquivada && a.tipo === "invest").forEach((a) => computePositions(a.id).forEach((p) => out.push(Object.assign({ conta: a.nome }, p))));
  return out.sort((x, y) => y.valor - x.valor);
}
// custo/valor/ganho agregados dos ativos (rentabilidade não realizada)
function patRentab() {
  const pos = patPositions();
  const custo = pos.reduce((s, p) => s + p.custo, 0), valor = pos.reduce((s, p) => s + p.valor, 0);
  return { custo, valor, ganho: valor - custo, pct: custo > 0 ? ((valor - custo) / custo) * 100 : 0 };
}
// proventos por mês. Fonte primária: os lançamentos de provento no ledger de ativos (tipo "provento").
// Fallback (sem nenhum provento lançado): heurística antiga por receita marcada dividendo/rendimento.
function patProventos() {
  const per = {};
  const ledger = assetMoves.filter((m) => m.tipo === "provento");
  if (ledger.length) {
    ledger.forEach((m) => { const k = (m.iso || "").slice(0, 7); if (k) per[k] = (per[k] || 0) + numOr0(m.qtd) * numOr0(m.preco); });
  } else {
    const re = /prov|divid|rendiment|jcp|juros s/i;
    state.tx.forEach((t) => { if (t.tipo !== "receita") return; if (!re.test(`${t.cat || ""} ${t.sub || ""}`)) return; const k = (t.iso || "").slice(0, 7); if (k) per[k] = (per[k] || 0) + Math.abs(t.valor); });
  }
  const [Y, M] = TODAY_ISO.slice(0, 7).split("-").map(Number), months = [];
  for (let i = 11; i >= 0; i--) { let mm = M - 1 - i, yy = Y; while (mm < 0) { mm += 12; yy--; } months.push(`${yy}-${String(mm + 1).padStart(2, "0")}`); }
  const serie = months.map((k) => ({ ym: k, mes: mesAbbrev(k), valor: Math.round((per[k] || 0) * 100) / 100 }));
  const total12 = serie.reduce((s, x) => s + x.valor, 0), media = total12 / 12;
  return { serie, total12, media, proj: media * 12 };
}
// snapshots p/ a evolução: os registrados + o ponto de hoje (calculado) se ainda não registrado
function patEvolucao() {
  const snaps = patSnaps(), ym = TODAY_ISO.slice(0, 7);
  const arr = snaps.map((x) => ({ ym: x.ym, valor: numOr0(x.liquido) }));
  if (!arr.some((x) => x.ym === ym)) arr.push({ ym, valor: patAlloc().liquido });
  return arr.map((x) => ({ ym: x.ym, mes: mesAbbrev(x.ym), valor: Math.round(x.valor * 100) / 100 }));
}
// últimos N meses (YYYY-MM), do mais antigo ao atual
function ultimosMeses(n) {
  const [Y, M] = TODAY_ISO.slice(0, 7).split("-").map(Number), out = [];
  for (let i = n - 1; i >= 0; i--) { let mm = M - 1 - i, yy = Y; while (mm < 0) { mm += 12; yy--; } out.push(`${yy}-${String(mm + 1).padStart(2, "0")}`); }
  return out;
}
// série da CARTEIRA a mercado (reconstruída do histórico): valor de mercado × custo × rentabilidade,
// mês a mês. Começa no 1º mês com posição. Usada na evolução e na rentabilidade no tempo.
function carteiraSerie(n) {
  const primeiro = assetMoves.map((m) => String(m.iso || "").slice(0, 7)).filter(Boolean).sort()[0];
  if (!primeiro) return [];
  const meses = ultimosMeses(n || 12).filter((ym) => ym >= primeiro);
  return meses.map((ym) => {
    const market = Math.round(investedMarketAt(null, ym) * 100) / 100;
    const cost = Math.round(investedCostAt(null, ym) * 100) / 100;
    return { ym, mes: mesAbbrev(ym), valor: market, custo: cost, ganho: market - cost, pct: cost > 0 ? ((market - cost) / cost) * 100 : 0 };
  });
}
function registrarMes() {
  const ym = TODAY_ISO.slice(0, 7), a = patAlloc();
  const snaps = ((state.prefs.patSnaps || []).filter((x) => x.ym !== ym));
  snaps.push({ ym, liquido: a.liquido, bruto: a.bruto, passivos: a.passivos, comp: a.val });
  state.prefs.patSnaps = snaps.sort((x, y) => String(x.ym).localeCompare(String(y.ym)));
  scheduleSave(); renderView();
}
function pctDeltaMes() {
  const snaps = patSnaps(), ym = TODAY_ISO.slice(0, 7), atual = patAlloc().liquido;
  const prev = snaps.filter((x) => x.ym < ym).pop();
  if (!prev || !numOr0(prev.liquido)) return null;
  return ((atual - numOr0(prev.liquido)) / numOr0(prev.liquido)) * 100;
}
const patDelta = (g) => { const cor = g >= 0 ? "var(--pos)" : "var(--neg)"; return `<span style="color:${cor};font-weight:600">${g >= 0 ? "+" : ""}${g.toFixed(1)}%</span>`; };
const CLASSE_COR = { acao: "#3E7CB1", etf: "#5E9E7E", fii: "#B0863A", rf: "#8A7A5C", caixa: "#7C89A0", outro: "#9A9B8C" };
const COMP_DIMS = [{ key: "objetivo", label: "Objetivo" }, { key: "classe", label: "Classe" }, { key: "setor", label: "Setor" }, { key: "segmento", label: "Segmento" }];
// composição da carteira (valor de mercado) por dimensão: classe | objetivo | setor | segmento.
// Inclui o caixa parado da corretora nas dimensões classe/objetivo (é patrimônio de fato).
function carteiraComposicao(dim) {
  const map = {}; const add = (key, label, cor, valor) => { if (valor <= 0) return; const o = map[key] || (map[key] = { key, label, cor, valor: 0 }); o.valor += valor; };
  let palIdx = 0; const dyn = {}; const palColor = (k) => dyn[k] || (dyn[k] = PIE_PALETTE[palIdx++ % PIE_PALETTE.length]);
  accounts.filter((a) => !a.arquivada && a.tipo === "invest").forEach((a) => {
    computePositions(a.id).forEach((p) => {
      const val = p.valor; if (val <= 0) return;
      const tag = assetTag(p.ticker, p.classe);
      if (dim === "classe") add(p.classe || "outro", CLASSE_LABEL[p.classe] || "Outro", CLASSE_COR[p.classe] || "#9A9B8C", val);
      else if (dim === "objetivo") add(tag.objetivo, OBJ_LABEL[tag.objetivo] || tag.objetivo, OBJ_COR[tag.objetivo] || "#9A9B8C", val);
      else if (dim === "setor") { const s = tag.setor || "Sem setor"; add(s, s, tag.setor ? palColor(s) : "#9A9B8C", val); }
      else { const s = tag.segmento || "Sem segmento"; add(s, s, tag.segmento ? palColor(s) : "#9A9B8C", val); }
    });
    if (dim === "classe" || dim === "objetivo") { const cx = carteiraCaixa(a); if (cx > 0.005) add("caixa", dim === "objetivo" ? OBJ_LABEL.caixa : "Caixa", "#7C89A0", cx); }
  });
  const segs = Object.values(map).sort((x, y) => y.valor - x.valor);
  return { segs, total: segs.reduce((s, x) => s + x.valor, 0) };
}
// donut SVG puro (sem lib): cada fatia é um arco via stroke-dasharray num círculo.
function pieSVG(segs, total, size) {
  size = size || 140; if (!total) return "";
  const r = size / 2, stroke = size * 0.24, rad = r - stroke / 2, circ = 2 * Math.PI * rad;
  let acc = 0;
  const rings = segs.map((s) => {
    const dash = (s.valor / total) * circ;
    const el = `<circle cx="${r}" cy="${r}" r="${rad}" fill="none" stroke="${s.cor}" stroke-width="${stroke}" stroke-dasharray="${dash.toFixed(2)} ${(circ - dash).toFixed(2)}" stroke-dashoffset="${(-acc).toFixed(2)}" transform="rotate(-90 ${r} ${r})"/>`;
    acc += dash; return el;
  }).join("");
  return `<svg viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" class="pie-svg" role="img">${rings}</svg>`;
}
function viewPatrimonial() {
  const { val, bruto, passivos, liquido } = patAlloc();
  const rent = patRentab(), prov = patProventos(), prem = patPrem();
  const dMes = pctDeltaMes();
  const metas = patMetas();
  // hero
  const hero = `<div class="card pat-hero">
    <div class="pat-hero-l"><span class="pat-eyebrow">Patrimônio líquido</span><div class="pat-big num">${fmt(liquido)}</div>
      <div class="pat-hero-sub">${dMes != null ? `${patDelta(dMes)} no mês` : `<span class="pat-muted">registre um mês pra ver a variação</span>`}${prem.ipca ? ` · <span class="pat-muted">real ${patDelta(dMes != null ? dMes - numOr0(prem.ipca) / 12 : 0)} vs IPCA</span>` : ""}</div>
    </div>
    <button class="mini-btn primary" data-pat-reg>${ic("plus", 14)} Registrar mês</button>
  </div>`;
  // kpis
  const kpis = `<div class="pat-kpis">
    <div class="card pat-kpi"><span>Patrimônio bruto</span><b class="num">${fmt(bruto)}</b></div>
    <div class="card pat-kpi"><span>Passivos</span><b class="num" style="color:var(--neg)">${fmt(passivos)}</b></div>
    <div class="card pat-kpi"><span>Ganho acumulado</span><b class="num" style="color:${rent.ganho >= 0 ? "var(--pos)" : "var(--neg)"}">${rent.ganho >= 0 ? "+" : "−"} ${fmtNum(Math.abs(rent.ganho))}</b></div>
    <div class="card pat-kpi"><span>Rentabilidade (ativos)</span><b>${patDelta(rent.pct)}</b></div>
  </div>`;
  // alocação
  const allocRows = PAT_CLASSES.filter((c) => val[c.key] > 0 || numOr0(metas[c.key]) > 0).map((c) => {
    const v = val[c.key], atual = bruto > 0 ? (v / bruto) * 100 : 0, meta = numOr0(metas[c.key]);
    const d = atual - meta;
    return `<div class="pat-alloc-row">
      <div class="pat-alloc-top"><span class="pat-dot" style="background:${c.cor}"></span><span class="pat-alloc-name">${c.label}</span><span class="pat-alloc-val num">${fmt(v)}</span></div>
      <div class="pat-bar"><div class="pat-bar-fill" style="width:${Math.min(100, atual).toFixed(1)}%;background:${c.cor}"></div>${meta > 0 ? `<div class="pat-bar-meta" style="left:${Math.min(100, meta).toFixed(1)}%"></div>` : ""}</div>
      <div class="pat-alloc-pct"><b>${atual.toFixed(1)}%</b>${meta > 0 ? ` <span class="pat-muted">(${d >= 0 ? "+" : ""}${d.toFixed(1)}% vs meta ${meta.toFixed(0)}%)</span>` : ""}</div>
    </div>`;
  }).join("");
  const alloc = `<div class="card pat-sec"><div class="pat-sec-head"><div><h3>Alocação</h3><span class="card-sub">atual vs. meta · bruto ${fmt(bruto)}</span></div><button class="mini-btn" data-pat-metas>${ic("pencil", 13)} Editar metas</button></div>${allocRows || `<div class="empty-mini">Sem ativos ainda.</div>`}<p class="pat-foot">Traço = meta. Renda Fixa inclui contas de investimento sem ativos detalhados; Caixa = contas correntes + caixa das carteiras; Imóveis/Bens = contas de patrimônio.</p></div>`;
  // evolução do patrimônio líquido (snapshots) + evolução da CARTEIRA a mercado (histórico Yahoo)
  const ev = patEvolucao();
  const cart12 = carteiraSerie(12);
  const evolucao = `<div class="card pat-sec"><div class="pat-sec-head"><div><h3>Evolução patrimonial</h3><span class="card-sub">patrimônio líquido · ${ev.length} ${ev.length === 1 ? "ponto" : "pontos"}</span></div></div>${ev.length >= 2 ? `<div class="pat-chart">${areaChartSVG(ev)}</div>` : `<div class="empty-mini">Clique em “Registrar mês” ao longo do tempo pra montar a curva (hoje: ${fmt(liquido)}).</div>`}</div>`;
  const carteira = `<div class="card pat-sec"><div class="pat-sec-head"><div><h3>Carteira a mercado</h3><span class="card-sub">valor de mercado dos ativos · ${cart12.length ? `${cart12.length} ${cart12.length === 1 ? "mês" : "meses"} (histórico)` : "sem histórico"}</span></div></div>${cart12.length >= 2 ? `<div class="pat-chart">${areaChartSVG(cart12)}</div><p class="pat-foot">Reconstruído da cotação histórica de cada mês × o que você tinha em carteira. Sem histórico de um ticker, usa o custo.</p>` : `<div class="empty-mini">${hasHoldings() ? "Carregando histórico de cotações…" : "Lance ativos numa carteira pra ver a evolução a mercado."}</div>`}</div>`;
  // proventos
  const provMax = Math.max(1, ...prov.serie.map((x) => x.valor));
  const provBars = prov.serie.map((x) => `<div class="pat-pbar" title="${x.mes}: ${fmt(x.valor)}"><div class="pat-pbar-fill" style="height:${(x.valor / provMax * 100).toFixed(1)}%"></div><span>${x.mes.slice(0, 3)}</span></div>`).join("");
  const dy = bruto > 0 ? (prov.proj / bruto) * 100 : 0;
  const provFonte = assetMoves.some((m) => m.tipo === "provento") ? "dos proventos lançados nos ativos" : "de receitas marcadas como dividendo/provento";
  const proventos = `<div class="card pat-sec"><div class="pat-sec-head"><div><h3>Proventos recebidos</h3><span class="card-sub">renda passiva · 12 meses (${provFonte})</span></div></div>
    <div class="pat-prov-kpis"><div><span>Média mensal</span><b class="num">${fmt(prov.media)}</b></div><div><span>Projeção 12m</span><b class="num">${fmt(prov.proj)}</b></div><div><span>DY da carteira</span><b>${patDelta(dy)}</b></div></div>
    ${prov.total12 > 0 ? `<div class="pat-pbars">${provBars}</div>` : `<div class="empty-mini">Nenhum provento detectado. Lance dividendos/rendimentos em cada ativo (botão “Lançar provento”) ou como receita numa categoria com “provento”/“dividendo” no nome.</div>`}</div>`;
  // rentabilidade real vs IPCA/CDI (premissas opcionais)
  const nominal = rent.pct;
  const realRows = prem.ipca || prem.cdi ? `<div class="pat-rent-grid">
      <div><span>Nominal (ativos)</span><b>${patDelta(nominal)}</b></div>
      ${prem.ipca ? `<div><span>IPCA (12m)</span><b class="pat-muted">${numOr0(prem.ipca).toFixed(1)}%</b></div><div><span>Retorno real</span><b>${patDelta(nominal - numOr0(prem.ipca))}</b></div>` : ""}
      ${prem.cdi ? `<div><span>CDI (12m)</span><b class="pat-muted">${numOr0(prem.cdi).toFixed(1)}%</b></div><div><span>Excesso sobre o CDI</span><b>${patDelta(nominal - numOr0(prem.cdi))}</b></div>` : ""}
    </div>` : `<div class="empty-mini">Informe o IPCA e o CDI acumulados (12m) pra ver o retorno real e o excesso sobre o CDI.</div>`;
  // rentabilidade no tempo (nominal %/mês da carteira, do histórico)
  const rMax = Math.max(1, ...cart12.map((x) => Math.abs(x.pct)));
  const rentSerie = cart12.length >= 2 ? `<div class="pat-rbars">${cart12.map((x) => { const h = (Math.abs(x.pct) / rMax * 100).toFixed(1); const up = x.pct >= 0; return `<div class="pat-rbar" title="${x.mes}: ${x.pct >= 0 ? "+" : ""}${x.pct.toFixed(1)}%"><div class="pat-rbar-track"><div class="pat-rbar-fill ${up ? "up" : "down"}" style="height:${h}%;${up ? "bottom" : "top"}:50%"></div></div><span>${x.mes.slice(0, 3)}</span></div>`; }).join("")}</div><p class="pat-foot">Rentabilidade nominal acumulada (mercado − custo) da carteira em cada mês.</p>` : "";
  const rentab = `<div class="card pat-sec"><div class="pat-sec-head"><div><h3>Rentabilidade</h3><span class="card-sub">ativos · ganho ${rent.ganho >= 0 ? "+" : "−"}${fmtNum(Math.abs(rent.ganho))} (mercado − custo)</span></div><button class="mini-btn" data-pat-prem>${ic("pencil", 13)} Premissas</button></div>${realRows}${rentSerie}</div>`;
  // posições consolidadas
  const pos = patPositions();
  const posRows = pos.map((p) => `<tr data-acct-open="${attr(p.conta)}" class="click"><td><div class="inv-ativo"><span class="inv-tkr">${_esc(p.ticker)}</span><span class="inv-nome">${_esc(p.conta)}</span></div>${p.classe ? `<span class="inv-classe">${CLASSE_LABEL[p.classe] || p.classe}</span>` : ""}</td><td class="num">${(Math.round(p.qtd * 1e6) / 1e6).toLocaleString("pt-BR", { maximumFractionDigits: 6 })}</td><td class="num">${fmtNum(p.pm)}</td><td class="num">${p.semCotacao ? "—" : fmtNum(p.cotacao)}</td><td class="num">${fmtNum(p.valor)}</td><td class="num" style="text-align:right">${invGanhoHTML(p.ganho, p.ganhoPct)}</td></tr>`).join("");
  const posicoes = pos.length ? `<div class="card pat-sec"><div class="pat-sec-head"><div><h3>Posições consolidadas</h3><span class="card-sub">${pos.length} ${pos.length === 1 ? "ativo" : "ativos"} · valor ${fmt(rent.valor)} · custo ${fmt(rent.custo)}</span></div></div>
    <div class="inv-tbl-wrap"><table class="inv-tbl"><thead><tr><th>Ativo</th><th class="num">Qtd</th><th class="num">PM</th><th class="num">Atual</th><th class="num">Valor</th><th class="num" style="text-align:right">Result.</th></tr></thead><tbody>${posRows}</tbody></table></div>
    <p class="pat-foot">Clique numa linha pra abrir a conta do ativo.</p></div>` : "";
  // composição da carteira (pizza) por dimensão escolhida
  const compDim = state.compDim || "objetivo";
  const comp = carteiraComposicao(compDim);
  const compTabs = COMP_DIMS.map((d) => `<button class="chip ${d.key === compDim ? "on" : ""}" data-comp-dim="${d.key}">${d.label}</button>`).join("");
  const compLegend = comp.segs.map((s) => `<div class="pie-leg-row"><span class="pat-dot" style="background:${s.cor}"></span><span class="pie-leg-name">${_esc(s.label)}</span><span class="pie-leg-val num">${fmt(s.valor)}</span><span class="pie-leg-pct num">${comp.total > 0 ? ((s.valor / comp.total) * 100).toFixed(1) : "0"}%</span></div>`).join("");
  const composicao = `<div class="card pat-sec"><div class="pat-sec-head"><div><h3>Composição da carteira</h3><span class="card-sub">valor de mercado · total ${fmt(comp.total)}</span></div></div>
    <div class="filters comp-tabs">${compTabs}</div>
    ${comp.total > 0 ? `<div class="pie-wrap"><div class="pie-chart">${pieSVG(comp.segs, comp.total)}<div class="pie-center"><b class="num">${comp.segs.length}</b><span>${comp.segs.length === 1 ? "grupo" : "grupos"}</span></div></div><div class="pie-legend">${compLegend}</div></div>${(compDim === "setor" || compDim === "segmento") ? `<p class="pat-foot">Marque o ${compDim} de cada ativo (abra o ativo na conta → “Classificar”). Sem marcação, cai em “Sem ${compDim}”.</p>` : ""}` : `<div class="empty-mini">Lance ativos numa carteira pra ver a composição.</div>`}</div>`;
  return `${hero}${kpis}${alloc}${composicao}<div class="pat-2col">${evolucao}${carteira}</div><div class="pat-2col">${proventos}${rentab}</div>${posicoes}`;
}

function viewDashboard() {
  normalizeDashOrder();
  const edit = state.dashEdit;
  return `
  <div class="dash-tools">
    <button class="ghost dash-personalize ${edit ? "on" : ""}" data-dash-edit>${ic(edit ? "check" : "sliders", 15)} ${edit ? "Concluir" : "Personalizar página"}</button>
    ${edit ? `<span class="dash-hint">Arraste os blocos ou use as setas para mudar a ordem. Use o olho para esconder um bloco.</span>` : ""}
  </div>
  ${statementBand()}
  ${edit ? dashEditor() : dashGrid()}`;
}
function dashGrid() {
  const vis = state.dashOrder.filter((k) => DASH_BLOCKS[k] && !dashIsHidden(k));
  const html = vis.map((k) => DASH_BLOCKS[k].render()).filter(Boolean).join("");
  const nOff = state.dashOrder.filter((k) => DASH_BLOCKS[k] && dashIsHidden(k)).length;
  const nota = nOff ? `<div class="dash-hidden-note">${ic("eye-off", 13)} ${nOff} ${nOff === 1 ? "bloco escondido" : "blocos escondidos"} · <button class="link" data-dash-edit>personalizar</button></div>` : "";
  return `<div class="dash-grid">${html}</div>${nota}`;
}

const chipLabel = (t) => (t === "cartao" ? "cartão" : t === "invest" ? "investimento" : t === "imovel" ? "imóvel" : t);

function acctMenuHTML(a) {
  if (state.acctMenu !== a.id) return "";
  return `<div class="acct-menu">
    <button data-acct-open="${a.nome}">${ic("list", 14)} Ver lançamentos</button>
    <button data-acct-edit="${a.id}">${ic("pencil", 14)} Editar</button>
    <button data-acct-move="${a.id}:up">${ic("chevron-up", 14)} Mover pra cima</button>
    <button data-acct-move="${a.id}:down">${ic("chevron-down", 14)} Mover pra baixo</button>
    ${a.grupo === "fin" ? `<button data-acct-fora="${a.id}">${ic(a.foraTotal ? "check" : "eye-off", 14)} ${a.foraTotal ? "Voltar a contar no total" : "Não contar no total"}</button>` : ""}
    <button class="danger" data-acct-archive="${a.id}">${ic("archive", 14)} Arquivar</button>
  </div>`;
}
function acctEditForm(a) {
  return `<div class="acct-edit"><label class="fld-label">Nome da conta</label><input class="acct-edit-input" value="${attr(a.nome)}" data-acct-input="${a.id}"><div class="acct-edit-actions"><button class="mini-btn primary" data-acct-save="${a.id}">Salvar</button><button class="mini-btn" data-acct-cancel>Cancelar</button></div></div>`;
}
// chave "no total / fora do total" no card da conta financeira — com rótulo, não só ícone (mesmo padrão da
// chave "no mês" das categorias): quem olha o card entende sem abrir menu
function acctForaFlag(a) {
  if (a.grupo !== "fin") return "";
  const off = !!a.foraTotal;
  return `<button class="cn-flag af-flag${off ? " off" : ""}" data-acct-fora="${a.id}" title="${off ? "Fora do total das contas financeiras e da reserva. Clique para voltar a contar." : "Entra no total das contas financeiras e na reserva. Clique para tirar — use quando o dinheiro está numa conta sua mas não é seu pra gastar."}">${ic(off ? "eye-off" : "check", 11)} ${off ? "fora do total" : "no total"}</button>`;
}
function acctCard(a) {
  const kebab = `<button class="acct-kebab" data-acct-menu="${a.id}" title="Opções">${ic("more-vertical", 18)}</button>`;
  const editing = state.acctEdit === a.id;
  if (a.tipo === "imovel") {
    const p = imvPropOfAccount(a.id);
    const body = `<div class="acct-name">${a.nome}</div><div class="acct-sub">${a.sub}</div><div class="alloc-lines"><div><span>Valor investido</span><b class="num">${fmt(a.alocado)}</b></div><div><span>Custos/benfeitorias</span><b class="num" style="color:${C.despesa}">${fmt(a.custo)}</b></div></div><div class="alloc-val"><span>Valor atual</span><strong class="num" style="color:${C.patrimonio}">${fmt(acctTotal(a))}</strong></div>`;
    const drop = p ? unitDrop(p, !!(state.acctUnitsOpen && state.acctUnitsOpen[a.id]), `data-acct-units="${a.id}"`) : "";
    return `<div class="card acct alloc-card"><div class="acct-top"><span class="acct-ic pat">${ic(acctIconOf(a), 18)}</span><div class="acct-top-r"><span class="acct-chip patrimonio">imóvel</span>${kebab}</div></div>${editing ? acctEditForm(a) : `<div class="acct-body" data-acct-open="${a.nome}">${body}</div>${drop}`}${acctMenuHTML(a)}</div>`;
  }
  if (a.grupo === "pat") {
    const body = `<div class="acct-name">${a.nome}</div><div class="acct-sub">${a.sub}</div><div class="alloc-lines"><div><span>Valor alocado</span><b class="num">${fmt(a.alocado)}</b></div><div><span>Custos lançados</span><b class="num" style="color:${C.despesa}">${fmt(a.custo)}</b></div></div><div class="alloc-val"><span>Valor atual</span><strong class="num" style="color:${C.patrimonio}">${fmt(a.saldo)}</strong></div>`;
    return `<div class="card acct alloc-card"><div class="acct-top"><span class="acct-ic pat">${ic(acctIconOf(a), 18)}</span><div class="acct-top-r"><span class="acct-chip patrimonio">patrimônio</span>${kebab}</div></div>${editing ? acctEditForm(a) : `<div class="acct-body" data-acct-open="${a.nome}">${body}</div>`}${acctMenuHTML(a)}</div>`;
  }
  if (temAtivos(a)) {
    // carteira: total = caixa + investido (a mercado)
    const caixa = carteiraCaixa(a), invest = invInvestido(a), total = acctTotal(a);
    const body = `<div class="acct-name">${a.nome}</div><div class="acct-sub">${a.sub}</div><div class="alloc-lines"><div><span>Caixa</span><b class="num">${fmt(caixa)}</b></div><div><span>Investido (mercado)</span><b class="num">${fmt(invest)}</b></div></div><div class="alloc-val"><span>Total</span><strong class="num" style="color:${total < 0 ? C.despesa : "var(--ink)"}">${fmt(total)}</strong></div>`;
    return `<div class="card acct${a.foraTotal ? " af-off" : ""}"><div class="acct-top"><span class="acct-ic">${ic(acctIconOf(a), 18)}</span><div class="acct-top-r">${acctForaFlag(a)}<span class="acct-chip ${a.tipo}">${chipLabel(a.tipo)}</span>${kebab}</div></div>${editing ? acctEditForm(a) : `<div class="acct-body" data-acct-open="${a.nome}">${body}</div>`}${acctMenuHTML(a)}</div>`;
  }
  const saldo = acctTotal(a);
  const body = `<div class="acct-name">${a.nome}</div><div class="acct-sub">${a.sub}</div><div class="acct-saldo num" style="color:${saldo < 0 ? C.despesa : "var(--ink)"}">${fmt(saldo)}</div>`;
  return `<div class="card acct${a.foraTotal ? " af-off" : ""}"><div class="acct-top"><span class="acct-ic">${ic(acctIconOf(a), 18)}</span><div class="acct-top-r">${acctForaFlag(a)}<span class="acct-chip ${a.tipo}">${chipLabel(a.tipo)}</span>${kebab}</div></div>${editing ? acctEditForm(a) : `<div class="acct-body" data-acct-open="${a.nome}">${body}</div>`}${acctMenuHTML(a)}</div>`;
}
const MES_NOMES = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
function monthLabel(ym) { const m = +ym.slice(5, 7), y = ym.slice(0, 4); const nm = MES_NOMES[m - 1] || "—"; return `${nm.charAt(0).toUpperCase()}${nm.slice(1)} ${y}`; }
function txCatIcon(t) {
  if (t.tipo === "transferencia") return "transfer";
  const node = catTree[t.tipo === "receita" ? "receita" : "despesa"].find((c) => c.nome === t.cat);
  return node ? catIconOf(node) : catIcon(t.cat);
}
function acctTxRow(t, nome) {
  const v = txValorConta(t, nome);
  // etiqueta de imóvel: no extrato do banco dá pra ver a qual imóvel/unidade o aluguel pertence
  const imv = (t.imovelId && window.imvEnabled && imvEnabled()) ? imvNameOf(t.imovelId) : "";
  const imvTag = imv ? ` <span class="imv-inconta">🏠 ${imv}${imvUnitNameOf(t.imovelId, t.unidadeId) ? ` · ${imvUnitNameOf(t.imovelId, t.unidadeId)}` : ""}</span>` : "";
  const contraparte = (t.tipo === "transferencia" ? (t.origem === nome ? `→ ${t.destino}` : `← ${t.origem}`) : `${t.cat}${t.sub ? ` · ${t.sub}` : ""}`) + imvTag;
  const tcor = t.tipo === "transferencia" ? C.transfer : (t.tipo === "despesa" ? C.despesa : C.receita);
  return `<div class="mini-row click txr" data-tx-open="${t.id}"><span class="tx-ic" style="background:${tcor}1A;color:${tcor}">${ic(txCatIcon(t), 16)}</span><div class="tx-mid"><div class="mini-desc">${t.desc}</div><div class="mini-meta">${t.data} · ${contraparte}</div></div><span class="num" style="color:${v < 0 ? "var(--ink)" : "var(--pos)"};font-weight:600">${v < 0 ? "−" : "+"} ${fmtNum(Math.abs(v))}</span></div>`;
}
// linha de compra/venda de ativo no extrato: NÃO é despesa/receita — é reaplicação interna
// (compra = caixa → investido; venda = investido → caixa). Cor de transferência + tag, nunca vermelho.
function acctAssetRow(m) {
  const prov = m.tipo === "provento", venda = m.tipo === "venda", rf = semCotacaoClasse(m.classe);
  // provento: dinheiro que entra na corretora (renda), cor positiva; compra/venda = reaplicação interna
  const eff = (venda || prov ? 1 : -1) * numOr0(m.qtd) * numOr0(m.preco);
  const cor = prov ? C.receita : C.transfer;
  const q = (Math.round(numOr0(m.qtd) * 1e6) / 1e6).toLocaleString("pt-BR", { maximumFractionDigits: 6 });
  const verbo = prov ? "Provento" : rf ? (venda ? "Resgate" : "Aporte") : (venda ? "Venda" : "Compra");
  const titulo = `${verbo} · ${_esc(m.ticker || "?")}`;
  const tag = prov ? "provento" : venda ? "resgate" : "aplicação";
  const meta = prov ? `${m.iso ? dataBR(m.iso) : "—"} · recebido`
    : rf ? `${m.iso ? dataBR(m.iso) : "—"} · ${venda ? "resgate" : "aplicação"} · ${venda ? "investido → caixa" : "caixa → investido"}`
    : `${m.iso ? dataBR(m.iso) : "—"} · ${q} × ${fmtNum(m.preco)} · ${venda ? "investido → caixa" : "caixa → investido"}`;
  const icone = prov ? "trending-up" : "transfer";
  return `<div class="mini-row click txr" data-asset-open="${attr(m.id)}"><span class="tx-ic" style="background:${cor}1A;color:${cor}">${ic(icone, 16)}</span><div class="tx-mid"><div class="mini-desc">${titulo} <span class="asset-tag">${tag}</span></div><div class="mini-meta">${meta}</div></div><span class="num" style="color:${cor};font-weight:600">${eff < 0 ? "−" : "+"} ${fmtNum(Math.abs(eff))}</span></div>`;
}
// Saldo inicial (abertura) da conta = valor ANTES do 1º lançamento, derivado como
// (saldo/caixa atual − soma de todos os movimentos). É estável: adicionar/remover lançamento
// mexe no saldo e na soma juntos, então a abertura não muda. Editá-la re-baseia o saldo (sobe a
// reconstrução inteira), fechando meses negativos por histórico importado incompleto.
function acctMovSum(a) {
  if (!a) return 0;
  let s = 0;
  acctTx(a.nome).forEach((t) => { s += txValorConta(t, a.nome); });
  if (temAtivos(a)) assetMoves.filter((m) => m.contaId === a.id).forEach((m) => { s += (m.tipo === "venda" || m.tipo === "provento" ? 1 : -1) * numOr0(m.qtd) * numOr0(m.preco); });
  return s;
}
const acctAnchor = (a) => (temAtivos(a) ? carteiraCaixa(a) : acctTotal(a));
const aberturaAtual = (a) => Math.round((acctAnchor(a) - acctMovSum(a)) * 100) / 100;
// posições mantidas ao FIM do mês `ym` (YYYY-MM): replay das compras/vendas até ali. contaId=null ⇒
// consolida todas as carteiras. Retorna { TICKER: {qtd, custo} } (só quem tem qtd > 0).
function heldAt(contaId, ym) {
  const moves = assetMoves
    .filter((m) => (contaId == null || m.contaId === contaId) && String(m.iso || "").slice(0, 7) <= ym)
    .slice().sort((a, b) => String(a.iso || "").localeCompare(String(b.iso || "")));
  const pos = {};
  moves.forEach((m) => {
    const k = String(m.ticker || "?").toUpperCase();
    const o = pos[k] || (pos[k] = { qtd: 0, custo: 0 });
    if (m.tipo === "provento") return; // provento não altera quantidade/custo
    const q = numOr0(m.qtd), pr = numOr0(m.preco);
    if (semCotacaoClasse(m.classe)) { // RF/Caixa: aporte soma / resgate abate pelo valor; qtd é só marcador
      if (m.tipo === "venda") o.custo -= pr; else o.custo += pr;
      o.qtd = Math.abs(o.custo) > 1e-6 ? 1 : 0;
    } else if (m.tipo === "venda") { const pm = o.qtd > 0 ? o.custo / o.qtd : 0; const qv = Math.min(q, o.qtd); o.custo -= pm * qv; o.qtd -= qv; }
    else { o.qtd += q; o.custo += pr * q; }
  });
  const out = {};
  Object.keys(pos).forEach((k) => { if (pos[k].qtd > 1e-9) out[k] = pos[k]; });
  return out;
}
// custo investido ao fim do mês (soma dos custos das posições mantidas).
function investedCostAt(contaId, ym) {
  const held = heldAt(contaId, ym);
  return Object.values(held).reduce((s, o) => s + o.custo, 0);
}
// VALOR DE MERCADO investido ao fim do mês: qtd × cotação histórica daquele mês (histPriceAt).
// Sem histórico p/ um ticker, cai no custo daquela posição (nunca inventa). contaId=null = tudo.
function investedMarketAt(contaId, ym) {
  const held = heldAt(contaId, ym);
  return Object.keys(held).reduce((s, tk) => {
    const o = held[tk], price = histPriceAt(tk, ym);
    const pm = o.qtd > 0 ? o.custo / o.qtd : 0;
    return s + o.qtd * (price != null ? price : pm);
  }, 0);
}
function viewAcctDetail(nome) {
  const a = accounts.find((x) => x.nome === nome);
  const cart = temAtivos(a); // carteira de investimento: separa caixa × investido
  // ledger unificado: transações + (se carteira) compras/vendas de ativo como linhas de caixa
  const items = [];
  acctTx(nome).forEach((t) => items.push({ iso: t.iso || "", data: t.data || "", eff: txValorConta(t, nome), html: acctTxRow(t, nome), asset: false }));
  if (cart) assetMoves.filter((m) => m.contaId === a.id).forEach((m) => items.push({ iso: m.iso || "", data: m.iso ? dataBR(m.iso) : "", eff: (m.tipo === "venda" || m.tipo === "provento" ? 1 : -1) * numOr0(m.qtd) * numOr0(m.preco), html: acctAssetRow(m), asset: true }));
  items.sort((x, y) => String(y.iso || y.data).localeCompare(String(x.iso || x.data)));
  // Entradas/Saídas = só caixa real (aportes/saques/receitas/despesas). Compra/venda de ativo é
  // reaplicação interna (caixa↔investido), não conta como entrada nem saída.
  let entradas = 0, saidas = 0;
  items.forEach((it) => { if (it.asset) return; if (it.eff >= 0) entradas += it.eff; else saidas += -it.eff; });
  const groups = {};
  items.forEach((it) => { const k = (it.iso || "0000-00").slice(0, 7); (groups[k] = groups[k] || []).push(it); });
  const keys = Object.keys(groups).sort((x, y) => y.localeCompare(x));
  // saldo/caixa ao FIM de cada mês: âncora = saldo atual (conta normal) ou caixa atual (carteira),
  // descontando os movimentos posteriores (os meses vêm do mais novo p/ o mais antigo).
  const anchor = acctAnchor(a);
  const balLabel = cart ? "caixa" : "saldo";
  const totalMov = items.reduce((s, it) => s + it.eff, 0);
  const abertura = Math.round((anchor - totalMov) * 100) / 100;
  let after = 0;
  const body = (items.length ? keys.map((k) => {
    const list = groups[k], net = list.reduce((s, it) => s + it.eff, 0);
    const lbl = k === "0000-00" ? "Sem data" : monthLabel(k + "-01");
    const fim = Math.round((anchor - after) * 100) / 100;
    after += net;
    let balHTML = "";
    if (k !== "0000-00") {
      if (cart) {
        const invM = investedMarketAt(a.id, k);   // ativos a valor de mercado (cotação histórica)
        const invC = investedCostAt(a.id, k);      // ativos a custo (o que foi aplicado)
        const totMes = Math.round((fim + invM) * 100) / 100; // total da conta no fim do mês = caixa + ativos a mercado
        balHTML = `<span class="md-bal">caixa <b class="num">${fmt(fim)}</b></span><span class="md-bal">aplicado <b class="num">${fmt(invC)}</b></span><span class="md-bal">mercado <b class="num">${fmt(invM)}</b></span><span class="md-bal md-bal-tot">total <b class="num">${fmt(totMes)}</b></span>`;
      } else {
        balHTML = `<span class="md-bal">${balLabel} <b class="num">${fmt(fim)}</b></span>`;
      }
    }
    return `<div class="month-div"><span class="md-label">${lbl}</span><span class="md-count">${list.length} ${list.length === 1 ? "lançamento" : "lançamentos"}</span><span class="md-net num" style="color:${net >= 0 ? "var(--pos)" : "var(--neg)"}">${net >= 0 ? "+" : "−"} ${fmtNum(net)}</span>${balHTML}</div>${list.map((it) => it.html).join("")}`;
  }).join("") : `<div class="empty-mini">Nenhum lançamento nesta conta ainda.</div>`)
    // linha de abertura (saldo/caixa inicial), no rodapé — editável p/ fechar histórico incompleto
    + `<div class="month-div abertura-row"><span class="md-label">${cart ? "Caixa inicial" : "Saldo inicial"}</span><span class="md-count">antes do 1º lançamento${abertura < 0 ? ` · <span class="ab-warn">histórico incompleto?</span>` : ""}</span><span class="md-bal"><b class="num">${fmt(abertura)}</b></span><button class="mini-btn xs" data-abertura="${attr(nome)}">${ic("pencil", 11)} ajustar</button></div>`;
  const iconName = acctIconOf(a);
  // cabeçalho da carteira no MESMO padrão das linhas mensais: caixa · aplicado (custo) · mercado · total
  const cartCusto = cart ? computePositions(a.id).reduce((s, p) => s + p.custo, 0) : 0;
  const headVal = cart
    ? `<div class="adh-cart"><div><span>Caixa</span><b class="num">${fmt(carteiraCaixa(a))}</b></div><div><span>Aplicado</span><b class="num">${fmt(cartCusto)}</b></div><div><span>Mercado</span><b class="num">${fmt(invInvestido(a))}</b></div><div class="adh-cart-tot"><span>Total</span><strong class="num">${fmt(acctTotal(a))}</strong></div></div>`
    : `<div class="adh-saldo num" style="color:${a && acctTotal(a) < 0 ? "var(--neg)" : "var(--ink)"}">${a ? fmt(acctTotal(a)) : ""}</div>`;
  const ativos = (a && a.tipo === "invest") ? invAtivosSection(a) : ""; // ativos vivem na página da própria conta
  // barra de ações da conta: o que dá pra FAZER daqui, sem ter que sair e procurar a aba certa.
  // "Conciliar" só faz sentido em conta de dinheiro (banco/carteira/cartão) — imóvel e alocação
  // de patrimônio não têm extrato pra bater.
  const prop = (window.imvEnabled && imvEnabled()) ? imvPropOfAccount(a && a.id) : null;
  const acts = [];
  if (a && a.grupo === "fin") acts.push(`<button class="mini-btn" data-acct-recon="${attr(nome)}">${ic("checklist", 13)} Conciliar / importar extrato</button>`);
  if (prop) acts.push(`<button class="mini-btn" data-goto-imovel="${attr(prop.id)}">${ic("home", 13)} Abrir imóvel</button>`);
  acts.push(`<button class="mini-btn" data-acct-newtx="${attr(nome)}">${ic("plus", 13)} Lançar nesta conta</button>`);
  const actBar = `<div class="acct-actions">${acts.join("")}</div>`;
  return `
  <button class="back-btn" data-acct-back>${ic("arrow-left", 16)} Contas</button>
  <div class="card acct-detail-head"><div class="adh-l"><span class="acct-ic big">${ic(iconName, 22)}</span><div><div class="adh-name">${nome}</div><div class="acct-sub">${a ? a.sub : ""}</div></div></div>${headVal}</div>
  ${actBar}
  ${prop ? imvAcctLinkedSection(prop, a) : ""}
  ${ativos}
  <div class="adh-stats">
    <div class="card adh-stat"><span>Entradas</span><b class="num" style="color:var(--pos)">${fmt(entradas)}</b></div>
    <div class="card adh-stat"><span>Saídas</span><b class="num" style="color:var(--neg)">${fmt(saidas)}</b></div>
    <div class="card adh-stat"><span>Lançamentos</span><b class="num">${items.length}</b></div>
  </div>
  <div class="card table-card" style="padding:6px 18px"><div class="card-head" style="padding:12px 2px 4px"><div><h3>Lançamentos</h3>${cart ? `<span class="card-sub">Compra/venda de ativo é reaplicação (caixa ↔ investido), não despesa/receita.</span>` : ""}</div></div><div class="mini-list">${body}</div></div>`;
}
function viewContas() {
  if (state.acctDetail) return viewAcctDetail(state.acctDetail);
  const active = accounts.filter((a) => !a.arquivada);
  const fin = active.filter((a) => a.grupo === "fin");
  const pat = active.filter((a) => a.grupo === "pat");
  const patTotal = pat.reduce((s, a) => s + acctTotal(a), 0);
  const finFora = fin.filter((a) => a.foraTotal);
  const finTotal = fin.filter((a) => !a.foraTotal).reduce((s, a) => s + acctTotal(a), 0);
  const foraTotal = finFora.reduce((s, a) => s + acctTotal(a), 0);
  const archived = accounts.filter((a) => a.arquivada);
  const archBlock = archived.length ? `
  <div class="section-lead alloc"><div><span class="lead-eyebrow" style="color:var(--subtle)">Arquivadas</span><p>Ocultas do dia a dia e fora do patrimônio. Reative quando quiser.</p></div></div>
  <div class="archived-list">${archived.map((a) => `<div class="arch-row"><span class="acct-ic small">${ic(acctIconOf(a), 16)}</span><div class="arch-info"><div class="arch-name">${a.nome}</div><div class="acct-sub">${a.sub}</div></div><span class="num arch-saldo">${fmt(acctTotal(a))}</span><button class="mini-btn" data-acct-archive="${a.id}">${ic("archive", 13)} Desarquivar</button></div>`).join("")}</div>` : "";
  return `
  <div class="section-lead"><div><span class="lead-eyebrow" style="color:${C.brand}">Contas financeiras</span><p>Clique numa conta pra ver os lançamentos dela. Use o ⋯ pra editar, reordenar ou arquivar. A chave <b>no total</b> tira/põe a conta no total ao lado e na reserva.</p></div><div class="lead-aside">${fin.length ? `<div class="lead-total"><span>Total</span><strong class="num">${fmt(finTotal)}</strong>${finFora.length ? `<small class="lead-fora" title="${attr(finFora.map((a) => a.nome).join(", "))}">fora: ${fmt(foraTotal)} em ${finFora.length} ${finFora.length === 1 ? "conta" : "contas"}</small>` : ""}</div>` : ""}<button class="mini-btn" data-tipos-help>${ic("book", 13)} Sobre os tipos de conta</button></div></div>
  <div class="acct-grid">${fin.map(acctCard).join("")}</div>
  <div class="section-lead alloc"><div><span class="lead-eyebrow" style="color:${C.patrimonio}">Alocações de patrimônio</span><p>Comprar um bem não é despesa: você transfere o dinheiro pra cá e ele vira patrimônio.</p></div>${pat.length ? `<div class="lead-total"><span>Total</span><strong class="num">${fmt(patTotal)}</strong></div>` : ""}</div>
  <div class="acct-grid">${pat.map(acctCard).join("")}<button class="card acct add-acct" data-add-acct>${ic("plus", 22)}<span>Nova conta ou alocação</span></button></div>
  ${archBlock}`;
}

/* ---------- Investimentos: carteiras de ativos (marcação a mercado) ---------- */
function invQuoteLabel() {
  if (!quotesTs) return "cotações ainda não atualizadas";
  const d = new Date(quotesTs), hoje = d.toISOString().slice(0, 10) === TODAY_ISO;
  const hh = String(d.getHours()).padStart(2, "0"), mm = String(d.getMinutes()).padStart(2, "0");
  return `cotações de ${hoje ? "hoje" : dataBR(d.toISOString().slice(0, 10))} às ${hh}:${mm}`;
}
function invGanhoHTML(g, pct, big) {
  const cor = g >= 0 ? "var(--pos)" : "var(--neg)", sig = g >= 0 ? "+" : "−";
  const p = pct != null && isFinite(pct) ? ` <span class="inv-pct">${g >= 0 ? "+" : ""}${pct.toFixed(1)}%</span>` : "";
  return `<span class="num${big ? " inv-big" : ""}" style="color:${cor};font-weight:600">${sig} ${fmtNum(Math.abs(g))}${p}</span>`;
}
function invPosRow(p, contaId) {
  // RF/Caixa não têm qtd/PM/cotação de bolsa: mostram "—" (a cotação vira "manual" se marcado)
  const cot = p.isRF
    ? (p.valorManualIso ? `<span class="inv-nocot" title="Valor marcado à mão em ${dataFullBR(p.valorManualIso)}">manual</span>` : "—")
    : p.semCotacao ? `<span class="inv-nocot" title="Sem cotação na fonte — usando o custo">—</span>` : fmtNum(p.cotacao);
  const qtd = p.isRF ? "—" : (Math.round(p.qtd * 1e6) / 1e6).toLocaleString("pt-BR", { maximumFractionDigits: 6 });
  const key = `${contaId}|${p.ticker}`;
  const open = !!(state.invExpand && state.invExpand[key]);
  const prov = numOr0(p.proventos);
  const main = `<tr class="inv-pos-tr click${open ? " on" : ""}" data-pos-toggle="${attr(key)}">
    <td><div class="inv-ativo-row"><span class="inv-caret">${ic(open ? "chevron-down" : "arrow-right", 13)}</span><div class="inv-ativo"><span class="inv-tkr">${_esc(p.ticker)}</span>${p.nome ? `<span class="inv-nome">${_esc(p.nome)}</span>` : ""}</div>${p.classe ? `<span class="inv-classe">${CLASSE_LABEL[p.classe] || p.classe}</span>` : ""}</div></td>
    <td class="num">${qtd}</td>
    <td class="num">${p.isRF ? "—" : fmtNum(p.pm)}</td>
    <td class="num">${fmtNum(p.investido)}</td>
    <td class="num">${cot}</td>
    <td class="num">${fmtNum(p.valor)}</td>
    <td class="num">${prov > 1e-6 ? `<span style="color:var(--pos)">${fmtNum(prov)}</span>` : "—"}</td>
    <td class="num">${invGanhoHTML(p.ganho, p.ganhoPct)}</td>
    <td class="num" style="text-align:right">${invGanhoHTML(p.ganhoProv, p.ganhoProvPct)}</td>
  </tr>`;
  return open ? main + invPosDetailRow(contaId, p) : main;
}
// Linha embutida (colspan) que abre sob o ativo: lista TODAS as movimentações que formam a posição
// (as que dão o PM/qtd), com botões de comprar mais / vender / excluir o ativo. Pedido do usuário:
// não é popup — filtra e mostra na própria conta. Cada movimentação é clicável (edita/exclui).
function invPosDetailRow(contaId, p) {
  const moves = assetMoves.filter((m) => m.contaId === contaId && String(m.ticker || "").toUpperCase() === p.ticker)
    .slice().sort((a, b) => String(a.iso || "").localeCompare(String(b.iso || "")));
  const rows = moves.map((m) => {
    const prov = m.tipo === "provento", venda = m.tipo === "venda", rf = semCotacaoClasse(m.classe);
    const cor = prov || venda ? "var(--pos)" : "var(--neg)"; // entra (+) = verde; compra sai (−) = vermelho
    const q = (Math.round(numOr0(m.qtd) * 1e6) / 1e6).toLocaleString("pt-BR", { maximumFractionDigits: 6 });
    const total = numOr0(m.qtd) * numOr0(m.preco);
    const label = prov ? "Provento" : rf ? (venda ? "Resgate" : "Aporte") : (venda ? "Venda" : "Compra");
    const qp = prov ? (numOr0(m.qtd) > 1 ? `${q} cotas` : "recebido") : rf ? (venda ? "resgatado" : "aplicado") : `${q} × ${fmtNum(m.preco)}`;
    return `<div class="inv-mv click" data-asset-open="${attr(m.id)}">
      <span class="inv-mv-badge" style="background:${cor}1A;color:${cor}">${label}</span>
      <span class="inv-mv-date">${m.iso ? dataFullBR(m.iso) : "—"}</span>
      <span class="inv-mv-qp">${qp}</span>
      <span class="inv-mv-tot num" style="color:${cor}">${prov || venda ? "+ " : "− "}${fmtNum(total)}</span>
      <span class="inv-mv-edit">${ic("pencil", 13)}</span>
    </div>`;
  }).join("");
  const qtdStr = (Math.round(p.qtd * 1e6) / 1e6).toLocaleString("pt-BR", { maximumFractionDigits: 6 });
  const arg = attr(`${contaId}|${p.ticker}|${p.classe || "acao"}`);
  const prov = numOr0(p.proventos);
  const tg = assetTag(p.ticker, p.classe);
  const tagStr = `${OBJ_LABEL[tg.objetivo] || tg.objetivo}${tg.setor ? ` · ${tg.setor}` : ""}${tg.segmento ? ` · ${tg.segmento}` : ""}`;
  const base = p.isRF
    ? `aplicado ${fmt(p.investido)} · valor atual ${fmt(p.valor)}${p.valorManualIso ? ` (marcado em ${dataFullBR(p.valorManualIso)})` : " (sem marcação)"}`
    : `PM ${fmtNum(p.pm)} · ${qtdStr} un · investido ${fmt(p.investido)}`;
  const sum = base
    + (prov > 1e-6 ? ` · proventos ${fmtNum(prov)}${p.isRF ? "" : ` · PM c/ prov ${fmtNum(p.pmProv)}`}` : "")
    + (Math.abs(p.realizado) > 1e-6 ? ` · realizado ${p.realizado >= 0 ? "+" : "−"} ${fmtNum(Math.abs(p.realizado))}` : "")
    + ` · ${tagStr}`;
  return `<tr class="inv-detail-row"><td colspan="9"><div class="inv-detail">
    <div class="inv-detail-head"><span>Movimentações consideradas</span><span class="inv-detail-sum">${sum}</span></div>
    <div class="inv-mv-list">${rows}</div>
    <div class="inv-detail-actions">
      <button class="mini-btn primary" data-pos-buy="${arg}">${ic("plus", 13)} ${p.isRF ? "Aportar mais" : "Comprar mais"}</button>
      <button class="mini-btn" data-pos-sell="${arg}">${ic("trending-down", 13)} ${p.isRF ? "Resgatar" : "Vender"}</button>
      ${p.isRF ? `<button class="mini-btn" data-pos-rfval="${attr(contaId + "|" + p.ticker)}">${ic("pencil", 13)} Atualizar valor</button>` : `<button class="mini-btn" data-pos-prov="${arg}">${ic("trending-up", 13)} Lançar provento</button>`}
      <button class="mini-btn" data-pos-tag="${arg}">${ic("tag", 13)} Classificar</button>
      <button class="mini-btn danger" data-pos-del="${attr(contaId + "|" + p.ticker)}">${ic("archive", 13)} Excluir ativo</button>
    </div>
  </div></td></tr>`;
}
// Seção de ativos EMBUTIDA na página da própria conta (carteira). Posições + lançar + cotações.
function invAtivosSection(a) {
  const pos = computePositions(a.id);
  const custo = pos.reduce((s, p) => s + p.custo, 0);
  const valor = pos.reduce((s, p) => s + p.valor, 0);
  const ganho = valor - custo, pct = custo > 0 ? (ganho / custo) * 100 : 0;
  const table = pos.length ? `
    <div class="inv-tbl-wrap"><table class="inv-tbl">
      <thead><tr><th>Ativo</th><th class="num">Qtd</th><th class="num" title="Preço médio (custo, sem proventos)">PM</th><th class="num" title="Valor investido = custo da posição atual">Investido</th><th class="num">Cotação</th><th class="num">Valor</th><th class="num" title="Proventos recebidos nesta posição">Proventos</th><th class="num" title="Valor de mercado − investido (não-realizado)">Result. s/ prov</th><th class="num" style="text-align:right" title="Resultado incluindo os proventos recebidos">Result. c/ prov</th></tr></thead>
      <tbody>${pos.map((p) => invPosRow(p, a.id)).join("")}</tbody>
    </table></div>` : `<div class="empty-mini">Nenhum ativo lançado ainda. Clique em “Lançar ativo” pra registrar o que está dentro desta conta.</div>`;
  return `<div class="card inv-cart">
    <div class="inv-sec-head"><div><h3>Ativos</h3><span class="card-sub">${pos.length ? `${pos.length} ${pos.length === 1 ? "ativo" : "ativos"} · custo ${fmt(custo)} · ${invQuoteLabel()}` : invQuoteLabel()}</span></div>${pos.length ? `<div class="inv-sec-val"><div class="num inv-big">${fmt(valor)}</div>${invGanhoHTML(ganho, pct)}</div>` : ""}</div>
    ${table}
    <div class="inv-cart-actions">
      <button class="mini-btn primary" data-inv-add="${a.id}">${ic("plus", 14)} Lançar ativo</button>
      ${pos.length ? `<button class="mini-btn" data-inv-moves="${a.id}">${ic("list", 14)} Lançamentos</button>` : ""}
      <button class="mini-btn" data-inv-refresh>${ic("undo", 13)} Atualizar cotações</button>
      <button class="mini-btn" data-goto-b3import title="A importação da B3 agora fica na aba Conciliação (cobre todas as corretoras)">${ic("upload", 13)} Importar da B3…</button>
    </div>
  </div>`;
}

function viewTransacoes() {
  const chips = ["todas", "receita", "despesa", "transferencia", "reembolso"];
  const CAP = 300;
  const filtered = state.tx.filter((t) => state.filter === "todas" || t.tipo === state.filter);
  const shown = filtered.slice(0, CAP);
  const rows = shown.map((t) => {
    const cat = t.tipo === "transferencia"
      ? `<span class="transfer-path">${t.origem} ${ic("arrow-right", 12)} ${t.destino}</span>`
      : `<span>${t.cat}${t.sub ? ` <span class="dot">·</span> <span class="muted2">${t.sub}</span>` : ""}</span>`;
    const conta = t.tipo === "transferencia" ? (t.nota || "—") : t.conta;
    const status = t.status === "conciliado" ? `<span class="status conciliado">${ic("check", 11)} conciliado</span>` : `<span class="status pendente">pendente</span>`;
    return `<tr class="tx-tr" data-tx-open="${t.id}"><td class="num muted">${t.data}</td><td><div class="td-desc">${t.desc}</div>${badgeHTML(t.tipo, true)}</td><td class="muted">${cat}</td><td class="muted">${conta}</td><td class="r">${moneyHTML(t.tipo, t.valor)}</td><td class="c">${status}</td></tr>`;
  }).join("");
  const capNote = filtered.length > CAP ? `<p class="foot-note">Mostrando os <b>${CAP}</b> lançamentos mais recentes de <b>${filtered.length}</b>.</p>` : "";
  const filters = chips.map((f) => {
    const on = state.filter === f;
    const style = on && f !== "todas" ? `style="background:${TIPOS[f].cor}1A;color:${TIPOS[f].cor};border-color:${TIPOS[f].cor}55"` : "";
    return `<button class="chip ${on ? "on" : ""}" data-filter="${f}" ${style}>${f === "todas" ? "Todas" : TIPOS[f].label}</button>`;
  }).join("");
  return `
  <div class="filters">${filters}</div>
  <div class="card table-card"><table class="tbl"><thead><tr><th>Data</th><th>Descrição</th><th>Categoria</th><th>Conta</th><th class="r">Valor</th><th class="c">Status</th></tr></thead><tbody>${rows}</tbody></table></div>
  ${capNote}
  <p class="foot-note"><span style="color:${C.transfer}">${ic("transfer", 13)}</span> Transferências aparecem na lista, mas <b>não somam em receitas nem despesas</b> — só movem saldo entre contas.</p>`;
}

// Transferência que veio do EXTRATO: o sinal da linha já diz de que lado está a conta conciliada
// (saiu ⇒ ela é a ORIGEM; entrou ⇒ é o DESTINO) — só a contrapartida é escolha do usuário. Antes os dois
// lados eram selects livres e nada conferia o sentido: um "Dinheiro reservado" (saída) gravado como
// Caixinha → Mercado Pago somou +42 em vez de −42 e deixou o saldo R$ 84 acima do banco, calado (bug real,
// 31/10/2026). Aqui o sentido é desinvertido sempre. Item manual (`manual`) deriva o sinal do sentido
// escolhido (formToRecon), então segue como o usuário mandou.
function reconTf(r) {
  const s = r.sug, acc = state.reconAccount, o = s.origem || s.conta || "", d = s.destino || "";
  if (r.manual || !acc) return { origem: o, destino: d };
  const sai = r.valor < 0;
  if (sai ? o === acc : d === acc) return { origem: o, destino: d };
  if (sai ? d === acc : o === acc) return { origem: d, destino: o }; // invertida → desinverte
  return sai ? { origem: acc, destino: d } : { origem: o, destino: acc }; // nenhum lado era a conta
}
// lado escolhível (contrapartida) de uma transferência do extrato
function reconTfContra(r) { const tf = reconTf(r); return r.valor < 0 ? tf.destino : tf.origem; }
function reconTfSetContra(r, conta) {
  const acc = state.reconAccount;
  if (r.valor < 0) { r.sug.origem = acc; r.sug.destino = conta; } else { r.sug.origem = conta; r.sug.destino = acc; }
}
function reconEffect(r) {
  if (r.sug.tipo === "transferencia") { const tf = reconTf(r); if (tf.destino === state.reconAccount) return Math.abs(r.valor); if (tf.origem === state.reconAccount) return -Math.abs(r.valor); return 0; }
  return r.valor; // já assinado (despesa negativa, receita positiva)
}
// avaliador aritmético seguro (só + − × ÷ e parênteses), SEM eval/Function. Recebe uma expressão
// já normalizada (ponto = decimal). Descida recursiva; devolve `null` em qualquer coisa inválida
// (token sobrando, operador solto, divisão que não converge). Usado pelo campo de saldo do banco,
// pra dar poder de calculadora ao batimento ("100+50", "1.234,56-30", …).
function evalArith(expr) {
  const toks = expr.match(/\d+(?:\.\d+)?|\.\d+|[-+*/()]/g);
  if (!toks) return null;
  let i = 0;
  const peek = () => toks[i], eat = () => toks[i++];
  function factor() {
    const t = peek();
    if (t === "+" || t === "-") { eat(); const r = factor(); return r === null ? null : (t === "-" ? -r : r); }
    if (t === "(") { eat(); const v = expr2(); if (v === null || peek() !== ")") return null; eat(); return v; }
    if (t != null && /^[\d.]/.test(t)) { eat(); const n = parseFloat(t); return isFinite(n) ? n : null; }
    return null;
  }
  function term() {
    let v = factor();
    if (v === null) return null;
    while (peek() === "*" || peek() === "/") { const op = eat(); const r = factor(); if (r === null) return null; v = op === "*" ? v * r : v / r; }
    return v;
  }
  function expr2() {
    let v = term();
    if (v === null) return null;
    while (peek() === "+" || peek() === "-") { const op = eat(); const r = term(); if (r === null) return null; v = op === "+" ? v + r : v - r; }
    return v;
  }
  const v = expr2();
  if (v === null || i < toks.length) return null; // sobrou token ⇒ expressão malformada
  return isFinite(v) ? v : null;
}
// saldo digitado pelo usuário (copiado do app do banco): aceita "1.234,56", "1234,56", "1234.56",
// "R$ 1.234,56", negativo com "-" ou entre parênteses, E contas ("100+50", "1.234,56-30").
// `null` = campo vazio/inválido (não confere nada).
function parseSaldo(s) {
  let t = String(s == null ? "" : s).replace(/[R$\s]/gi, "").replace(/[−–—]/g, "-").replace(/[x×]/gi, "*").replace(/[÷]/g, "/");
  if (!/\d/.test(t)) return null;
  // é uma conta? (tem operador além de um possível sinal inicial, ou parênteses de agrupamento)
  const isExpr = /[+*/]/.test(t.replace(/^[+-]/, "")) || /\d\s*-/.test(t) || /\)\s*-/.test(t) || /\([^)]*[-+*/]/.test(t);
  if (isExpr) {
    // normaliza cada literal pro formato JS: vírgula decimal vira ponto (e some o ponto de milhar);
    // sem vírgula, mantém o ponto como decimal. Operadores/parênteses passam intactos.
    const norm = t.replace(/[\d.,]+/g, (m) => (m.indexOf(",") >= 0 ? m.replace(/\./g, "").replace(",", ".") : m));
    return evalArith(norm);
  }
  const neg = t.indexOf("-") >= 0 || (t.indexOf("(") >= 0 && t.indexOf(")") >= 0);
  t = t.replace(/[()\-]/g, "");
  t = /,\d{1,2}$/.test(t) ? t.replace(/\./g, "").replace(",", ".") : t.replace(/,/g, "");
  const n = parseFloat(t);
  if (!isFinite(n)) return null;
  return neg ? -n : n;
}
// totais da conta em conciliação. Fora da view porque o batimento (`recon-check`) recalcula a cada
// tecla sem re-renderizar a tela (senão o input perderia o foco/cursor a cada dígito).
function reconTotals() {
  const acct = accounts.find((a) => a.nome === state.reconAccount);
  const saldoAtual = acct ? numOr0(acct.saldo) : 0;
  const contam = state.recon.filter((r) => r.status !== "ignorado");
  let despTot = 0, credTot = 0;
  contam.forEach((r) => { const e = reconEffect(r); if (e < 0) despTot += e; else credTot += e; });
  return { acct, saldoAtual, contam, despTot, credTot, saldoFuturo: saldoAtual + despTot + credTot };
}
// diferença = saldo do banco − saldo projetado. Zero ⇒ bate na vírgula.
function reconDiff() {
  const banco = parseSaldo(state.reconBank);
  const { saldoFuturo } = reconTotals();
  if (banco === null) return { banco: null, saldoFuturo, diff: 0, ok: false };
  const diff = Math.round((banco - saldoFuturo) * 100) / 100;
  return { banco, saldoFuturo, diff, ok: diff === 0 };
}
function reconDiffHTML() {
  const d = reconDiff();
  if (d.banco === null) return `<span class="rc-idle">${ic("circle-alert", 14)} Informe o saldo do banco pra ver quanto falta.</span>`;
  const conta = `<span class="rc-calc">banco ${fmt(d.banco)} − projetado ${fmt(d.saldoFuturo)}</span>`;
  if (d.ok) return `<div class="rc-ok">${ic("check", 16)} <b>Bate na vírgula</b></div>${conta}`;
  const tip = d.diff > 0
    ? `falta lançar <b>${fmtNum(d.diff)}</b> de entrada nesta conta — o banco tem mais do que o MeuCaixa prevê`
    : `falta lançar <b>${fmtNum(d.diff)}</b> de despesa nesta conta — o banco tem menos do que o MeuCaixa prevê`;
  // atalho: cria um lançamento de ajuste (plug) exatamente do valor da diferença, pra aceitar ou
  // não. Positivo ⇒ receita; negativo ⇒ despesa. Some assim que a diferença zera (self-limiting).
  const plug = `<button class="rc-plug" data-recon-plug>${ic("plus", 14)} Lançar a diferença de ${fmtNum(d.diff)} como ${d.diff > 0 ? "receita" : "despesa"}</button>`;
  return `<div class="rc-diff"><span>Diferença</span><b class="num" style="color:${d.diff > 0 ? "var(--pos)" : "var(--neg)"}">${d.diff > 0 ? "+ " : "− "}${fmtNum(d.diff)}</b></div>${conta}<span class="rc-tip">${tip}</span>${plug}`;
}
// atualiza só o resultado do batimento, preservando o input (foco + cursor) durante a digitação
function refreshReconDiff() {
  const box = document.querySelector("[data-recon-diff]");
  if (box) box.innerHTML = reconDiffHTML();
}
// TELA de conciliação de ativos importados da B3 — espelha a conciliação de extrato (cards editáveis,
// aceitar/ignorar/reativar) + validação de posição projetada por ticker.
function assetReconCard(r) {
  const done = r.status === "conciliado", skip = r.status === "ignorado", isEdit = state.editing === r.id;
  const prov = r.tipo === "provento";
  const val = prov ? numOr0(r.valor) : numOr0(r.qtd) * numOr0(r.preco);
  const eff = prov || r.tipo === "venda" ? val : -val; // compra sai (−); venda/provento entram (+)
  const rawDate = r.iso ? r.iso.split("-").reverse().join("/") : "";
  const rfCard = !prov && semCotacaoClasse(r.classe); // RF: mostra "Aporte/Resgate" em vez de "Compra/Venda"
  const tipoLabel = prov ? "Provento" : rfCard ? (r.tipo === "venda" ? "Resgate" : "Aporte") : (r.tipo === "venda" ? "Venda" : "Compra");
  const qtxt = (Math.round(numOr0(r.qtd) * 1e6) / 1e6).toLocaleString("pt-BR", { maximumFractionDigits: 6 });
  const brokerTag = r.broker ? `<span class="ar-card-broker">${_esc(r.broker)}</span>` : "";
  const conta = r.contaId ? acctById(r.contaId) : null;
  const provQtd = prov && numOr0(r.qtd) > 0 ? ` · ${qtxt} cotas` : ""; // qtd de ativos que gerou o provento
  const descMeta = prov ? provQtd : ` · ${qtxt} × ${fmtNum(r.preco)}`;
  const left = `<div class="recon-raw"><div class="raw-label">no arquivo${rawDate ? ` · ${rawDate}` : ""}${brokerTag}</div><div class="raw-desc">${tipoLabel} · ${_esc(r.ticker)}${descMeta}</div><div class="raw-val num" style="color:${eff < 0 ? "var(--neg)" : "var(--pos)"}">${eff < 0 ? "− " : "+ "}${fmtNum(Math.abs(eff))}</div></div>`;
  const contaTag = conta
    ? `<div class="recon-match ok">${ic("arrow-right", 12)} ${_esc(conta.nome)}</div>`
    : `<div class="recon-match warn">${ic("circle-alert", 12)} mapeie “${_esc(r.broker)}” acima</div>`;
  const sug = !isEdit
    ? `<div class="sug-body"><span class="inv-classe">${CLASSE_LABEL[r.classe] || r.classe}</span>${contaTag}${r.dup ? `<div class="recon-match">${ic("circle-alert", 12)} já existe nesta carteira</div>` : ""}</div>`
    : `<div class="edit-body">
        <div class="edit-row"><select data-arf="tipo">${[["compra", "Compra"], ["venda", "Venda"], ["provento", "Provento"]].map(([k, l]) => `<option value="${k}"${k === r.tipo ? " selected" : ""}>${l}</option>`).join("")}</select><input type="date" data-arf="data" value="${r.iso || ""}"></div>
        <div class="edit-row"><input data-arf="ticker" value="${attr(r.ticker)}" placeholder="Ticker" style="text-transform:uppercase"><select data-arf="classe">${Object.keys(CLASSE_LABEL).map((k) => `<option value="${k}"${k === r.classe ? " selected" : ""}>${CLASSE_LABEL[k]}</option>`).join("")}</select></div>
        ${prov
          ? `<input data-arf="valor" inputmode="decimal" value="${attr(r.valor != null ? String(r.valor).replace(".", ",") : "")}" placeholder="Valor recebido">`
          : `<div class="edit-row"><input data-arf="qtd" inputmode="decimal" value="${attr(String(numOr0(r.qtd)).replace(".", ","))}" placeholder="Quantidade"><input data-arf="preco" inputmode="decimal" value="${attr(String(numOr0(r.preco)).replace(".", ","))}" placeholder="Preço"></div>`}
      </div>`;
  const actions = isEdit
    ? `<button class="act accept" data-ar-accept="${r.id}">${ic("check", 14)} Salvar</button><button class="act edit" data-ar-edit="${r.id}">${ic("x", 13)} Cancelar</button>`
    : done
      ? `<span class="conc-tag">${ic("check", 14)} Aceito</span><button class="act edit" data-ar-edit="${r.id}">${ic("pencil", 13)} Editar</button><button class="act skip-btn" data-ar-ignore="${r.id}" title="Ignorar">${ic("x", 13)}</button>`
      : skip
        ? `<span class="skip-tag">${r.dup ? "Já existe" : "Ignorado"}</span><button class="act edit" data-ar-reactivate="${r.id}">reativar</button>`
        : `${r.contaId ? `<button class="act accept" data-ar-accept="${r.id}">${ic("check", 14)} Aceitar</button>` : `<button class="act accept" disabled title="Mapeie a corretora acima">${ic("check", 14)} Aceitar</button>`}<button class="act edit" data-ar-edit="${r.id}">${ic("pencil", 13)} Editar</button><button class="act skip-btn" data-ar-ignore="${r.id}">${ic("x", 13)}</button>`;
  return `<div class="card recon${done ? " done" : ""}${skip ? " skip" : ""}" data-ar-id="${r.id}"><div class="recon-main">${left}<div class="recon-arrow">${ic("arrow-right", 15)}</div><div class="recon-sug">${sug}</div></div><div class="recon-actions">${actions}</div></div>`;
}
function viewAssetRecon() {
  const ar = state.assetRecon;
  const carteiras = accounts.filter((a) => !a.arquivada && a.tipo === "invest");
  const rows = ar.rows;
  const conc = rows.filter((r) => r.status === "conciliado").length;
  const totalR = rows.filter((r) => r.status !== "ignorado").length;
  const ign = rows.filter((r) => r.status === "ignorado").length;
  const nov = rows.filter((r) => !r.dup).length, dup = rows.length - nov;
  const pend = rows.filter((r) => r.status === "pendente" && r.contaId).length; // pendentes que já dá pra aceitar
  const semConta = rows.filter((r) => !r.contaId && r.status !== "ignorado").length; // linhas travadas (corretora não mapeada)
  const nTrade = rows.filter((r) => r.tipo !== "provento").length, nProv = rows.length - nTrade;
  const kindLbl = ar.kind === "neg"
    ? "Negociação · compra/venda"
    : "Movimentação · " + [nTrade ? `${nTrade} compra/venda` : "", nProv ? `${nProv} proventos` : ""].filter(Boolean).join(" · ");
  // de-para: cada corretora do arquivo → uma conta (pré-preenchida por semelhança de nome). "__new__" cria carteira.
  const deparaRows = ar.brokers.map((b) => {
    const cur = ar.brokerMap[b.key] || "";
    const opts = `<option value=""${!cur ? " selected" : ""}>(não importar)</option>`
      + carteiras.map((a) => `<option value="${attr(a.id)}"${a.id === cur ? " selected" : ""}>${_esc(a.nome)}</option>`).join("")
      + `<option value="__new__">+ criar carteira "${_esc(b.key)}"</option>`;
    return `<div class="ar-dp-row"><div class="ar-dp-broker"><b>${_esc(b.key)}</b><span>${b.count} ${b.count === 1 ? "lançamento" : "lançamentos"}</span></div><span class="ar-dp-arrow">${ic("arrow-right", 15)}</span><select data-ar-map="${attr(b.key)}" class="ar-dp-sel">${opts}</select></div>`;
  }).join("");
  const head = `<div class="card recon-head ar-head">
    <div class="rh-l"><span class="acct-ic">${ic("upload", 18)}</span><div><div class="rh-label">Importando da B3 · ${kindLbl}</div><div class="rh-acct">${_esc(ar.fileName || "")}</div></div></div>
    <div class="ar-depara"><div class="ar-dp-h">Corretora no arquivo ${ic("arrow-right", 13)} conta no MeuCaixa</div>${deparaRows}<div class="ar-dp-note">O arquivo da B3 traz várias corretoras (coluna “Instituição”). Cada lançamento vai pra conta mapeada aqui — ajuste se preciso ou crie a carteira na hora.</div></div>
  </div>`;
  // validação: "como cada carteira fica" — um bloco por conta mapeada (4 totais + posição por ativo)
  const projByConta = assetReconProjByConta();
  const q = (n) => (Math.round(n * 1e6) / 1e6).toLocaleString("pt-BR", { maximumFractionDigits: 6 });
  const projBlocks = projByConta.map((pc) => {
    const projRows = pc.posArr.map((p) => {
      const chg = Math.abs(p.proj - p.atual) > 1e-9;
      return `<div class="ar-proj-row"><span class="ar-proj-tkr">${_esc(p.ticker)}</span><span class="ar-proj-q">${chg ? `${q(p.atual)} <span class="ar-arrow">→</span> <b>${q(p.proj)}</b>` : q(p.proj)} ${p.isRF ? "" : "cotas"}</span></div>`;
    }).join("");
    return `<div class="ar-proj-conta"><div class="ar-proj-conta-h"><span class="acct-ic small">${ic(acctIconOf(pc.conta), 15)}</span><b>${_esc(pc.conta.nome)}</b></div>
      <div class="ar-tot">
        <div><span>Caixa</span><b class="num">${fmt(pc.totals.caixa)}</b></div>
        <div><span>Aplicado</span><b class="num">${fmt(pc.totals.aplicado)}</b></div>
        <div><span>Mercado</span><b class="num">${fmt(pc.totals.mercado)}</b></div>
        <div class="ar-tot-total"><span>Total</span><b class="num">${fmt(pc.totals.total)}</b></div>
      </div>
      ${pc.posArr.length ? `<div class="ar-proj-lbl">Posição por ativo</div><div class="ar-proj">${projRows}</div>` : ""}
      ${pc.nProv ? `<div class="ar-prov-tot">${ic("trending-up", 14)} ${pc.nProv} ${pc.nProv === 1 ? "provento" : "proventos"} · ${fmt(pc.provTot)}</div>` : ""}
    </div>`;
  }).join("");
  const check = `<div class="card recon-check ar-check">
    <div class="ar-check-h"><b>Como as carteiras ficam</b><span>considerando tudo que será importado — ignore com ✕ o que não quiser · confira com sua corretora</span></div>
    ${projByConta.length ? projBlocks : `<div class="empty-mini">Mapeie as corretoras no de-para acima pra ver como cada carteira fica.</div>`}
  </div>`;
  const resumo = `<div class="recon-sum"><b>${rows.length}</b> lidos · <b>${nov}</b> ${nov === 1 ? "novo" : "novos"} · <b>${dup}</b> já ${dup === 1 ? "existe" : "existem"}${semConta ? ` · <b>${semConta}</b> sem conta` : ""} · ${kindLbl}</div>`;
  const acceptAll = pend ? `<button class="ghost" data-ar-accept-all>${ic("check", 14)} Aceitar ${pend} ${pend === 1 ? "pendente" : "pendentes"}${semConta ? " (com conta)" : ""}</button>` : "";
  const saveLabel = conc ? `Importar ${conc} lançamento${conc > 1 ? "s" : ""}` : "Nada para importar";
  // aviso claro quando faltam corretoras no de-para: explica por que só N estão "prontos pra aceitar"
  const semBrokers = ar.brokers.filter((b) => !ar.brokerMap[b.key]);
  const warn = semConta ? `<div class="card ar-warn-banner">${ic("circle-alert", 17)}<div><b>${semConta} ${semConta === 1 ? "lançamento" : "lançamentos"}</b> ${semConta === 1 ? "está" : "estão"} sem conta de destino porque ${semBrokers.length === 1 ? "a corretora" : "as corretoras"} <b>${semBrokers.map((b) => _esc(b.key)).join(", ")}</b> ainda ${semBrokers.length === 1 ? "não foi mapeada" : "não foram mapeadas"}. Escolha uma conta (ou <b>“+ criar carteira”</b>) no de-para acima pra poder aceitá-${semConta === 1 ? "lo" : "los"}. Por isso o botão só oferece <b>${pend}</b> agora.</div></div>` : "";
  const bar = head + warn + check + `<div class="recon-bar card"><div class="recon-prog"><div class="recon-prog-head"><strong>${conc} de ${totalR} aceitos</strong><span>${ign} ignorados</span></div><div class="bar"><span style="width:${totalR ? (conc / totalR) * 100 : 0}%"></span></div>${resumo}</div><div class="recon-bar-acts"><button class="ghost" data-ar-cancel>${ic("x", 14)} Cancelar</button>${acceptAll}<button class="recon-save" data-ar-commit ${conc ? "" : "disabled"}>${ic("check", 15)} ${saveLabel}</button></div></div>`;
  // lista AGRUPADA por corretora: cada grupo colapsa, pagina (evita render de centenas de cards) e tem
  // "aceitar todos desta corretora". state.arCollapsed/arPage guardam colapso e quantos cards mostrar.
  const PAGE = 30;
  const groups = ar.brokers.map((b) => {
    const grows = rows.filter((r) => r.broker === b.key);
    const conta = ar.brokerMap[b.key] ? acctById(ar.brokerMap[b.key]) : null;
    const gConc = grows.filter((r) => r.status === "conciliado").length;
    const gPend = grows.filter((r) => r.status === "pendente" && r.contaId).length;
    const gIgn = grows.filter((r) => r.status === "ignorado").length;
    const collapsed = !!(state.arCollapsed && state.arCollapsed[b.key]);
    const show = (state.arPage && state.arPage[b.key]) || PAGE;
    const visible = collapsed ? [] : grows.slice(0, show);
    const more = grows.length - (collapsed ? grows.length : visible.length);
    const contaLbl = conta ? `<span class="ar-g-conta">${ic("arrow-right", 12)} ${_esc(conta.nome)}</span>` : `<span class="ar-g-warn">${ic("circle-alert", 12)} sem conta — mapeie acima</span>`;
    const acceptBtn = gPend ? `<button class="mini-btn" data-ar-accept-broker="${attr(b.key)}">${ic("check", 13)} Aceitar ${gPend}</button>` : "";
    return `<div class="ar-group">
      <div class="ar-group-h" data-ar-toggle="${attr(b.key)}">
        <span class="ar-g-caret">${ic(collapsed ? "arrow-right" : "chevron-down", 15)}</span>
        <div class="ar-g-title"><b>${_esc(b.key)}</b>${contaLbl}</div>
        <span class="ar-g-sum">${gConc} aceitos · ${gPend} pend.${gIgn ? ` · ${gIgn} ign.` : ""} · ${grows.length} no total</span>
        ${acceptBtn}
      </div>
      ${collapsed ? "" : `<div class="recon-list">${visible.map(assetReconCard).join("")}</div>${more > 0 ? `<button class="ar-more" data-ar-more="${attr(b.key)}">${ic("chevron-down", 14)} Mostrar mais ${Math.min(PAGE, more)} — faltam ${more}</button>` : ""}`}
    </div>`;
  }).join("");
  return bar + `<div class="ar-groups">${groups}</div>`;
}
// HTML de UM card da conciliação. Extraído do `map` pra poder redesenhar só o card mexido em vez da
// lista inteira: com os 146 itens abertos, um render completo troca ~358KB de HTML e destrói o próprio
// botão/select que está despachando o evento — o Safari derruba a aba (08/10/2026).
// Redesenhar DENTRO do handler do evento destrói o elemento que está despachando (o <select> com o menu
// nativo ainda se desfazendo, ou o próprio botão clicado). Com a lista inteira aberta isso derruba a aba no
// Safari, sem erro de JS. Estes dois helpers tiram o redesenho de dentro do despacho — e, quando dá, trocam
// só o card mexido em vez dos 146.
let _rvSoon = null;
function renderViewSoon() {
  if (_rvSoon) return;
  _rvSoon = setTimeout(() => { _rvSoon = null; try { if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); } catch (e) {} renderView(); }, 0);
}
// troca o HTML de UM card (ou de alguns) sem tocar no resto da lista
function reconPatchCards(ids) {
  setTimeout(() => {
    try { if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); } catch (e) {}
    let faltou = false;
    [...new Set(ids.filter(Boolean))].forEach((id) => {
      const r = state.recon.find((x) => String(x.id) === String(id));
      const el = document.querySelector(`[data-recon-id="${id}"]`);
      if (!r || !el) { faltou = true; return; }
      el.outerHTML = reconCardHTML(r);
    });
    if (faltou) renderView(); // item fora da página desenhada → cai no render completo
    mclog("conciliação: card redesenhado", { ids: ids.filter(Boolean).join(",") });
  }, 0);
}
function reconCardHTML(r) {
    const confCor = r.conf >= 90 ? C.receita : r.conf >= 75 ? C.patrimonio : C.despesa;
    const done = r.status === "conciliado", skip = r.status === "ignorado", isEdit = state.editing === r.id;
    const catList = r.sug.tipo === "receita" ? catTree.receita : catTree.despesa;
    const curCat = catList.find((c) => c.nome === r.sug.cat);
    const subs = curCat ? curCat.subs : [];
    const sug = !isEdit
      ? `<div class="sug-body">${badgeHTML(r.sug.tipo, true)}${r.sug.tipo === "transferencia" ? `<span class="sug-cat">${_esc(reconTf(r).origem)} ${ic("arrow-right", 12)} ${_esc(reconTf(r).destino || "escolha a conta")}</span>` : `<span class="sug-cat">${r.sug.cat}${r.sug.sub ? ` <span class="dot">·</span> <span class="muted2">${r.sug.sub}</span>` : ""} <span class="dot">·</span> ${r.sug.conta}</span>`}${imvReconTag(r.sug)}</div>`
      : `<div class="edit-body">
          <input data-recon-field="desc" value="${attr(r.raw)}" placeholder="Descrição">
          <div class="edit-row"><select data-recon-field="tipo">${Object.keys(TIPOS).map((k) => `<option ${k === r.sug.tipo ? "selected" : ""}>${TIPOS[k].label}</option>`).join("")}</select><input type="date" data-recon-field="data" value="${r.iso || ""}"></div>
          ${r.sug.tipo === "transferencia"
            ? (r.manual
              ? `<div class="edit-row edit-tf"><select data-recon-field="origem">${acctOptions(r.sug.origem || r.sug.conta || state.reconAccount)}</select><span class="tf-mini">${ic("arrow-right", 14)}</span><select data-recon-field="destino">${acctOptions(r.sug.destino || "")}</select></div>`
              // do extrato: o lado da conta conciliada é fixo (vem do sinal da linha); só a contrapartida é escolhida
              : (() => { const sai = r.valor < 0, fixo = `<span class="tf-fixed" title="${sai ? "Saiu" : "Entrou"} nesta conta, pelo extrato">${_esc(state.reconAccount)}</span>`, sel = `<select data-recon-field="contra">${acctOptions(reconTfContra(r))}</select>`; return `<div class="tf-lead">${sai ? "saiu desta conta para" : "entrou nesta conta vindo de"}</div><div class="edit-row edit-tf">${sai ? fixo : sel}<span class="tf-mini">${ic("arrow-right", 14)}</span>${sai ? sel : fixo}</div>`; })())
            : `<div class="edit-row"><select data-recon-field="cat">${catList.map((c) => `<option value="${attr(c.nome)}" ${c.nome === r.sug.cat ? "selected" : ""}>${_esc(c.nome)}</option>`).join("")}<option value="__new__">＋ Nova categoria…</option></select><select data-recon-field="sub">${["", ...subs].map((s) => `<option value="${attr(s)}" ${s === (r.sug.sub || "") ? "selected" : ""}>${s ? _esc(s) : "— sem subcategoria —"}</option>`).join("")}${curCat ? `<option value="__new__">＋ Nova subcategoria…</option>` : ""}</select></div>${inlIs("recon:" + r.id) ? inlNewHTML("recon:" + r.id, state.inl.level, r.sug.cat) : ""}<select data-recon-field="conta">${acctOptions(r.sug.conta || r.sug.destino)}</select>${imvReconFieldHTML(r.sug)}<button class="sp-open-btn" data-recon-split="${r.id}" title="Ex.: um PIX que junta dois aluguéis">✂ Dividir em vários lançamentos</button>`}
        </div>`;
    // de onde veio a sugestão: mostra o lançamento seu que serviu de régua (transparência > mágica)
    const learned = r.aprend && !isEdit
      ? (r.aprend.regra
        ? `<div class="recon-learn">${ic("sparkles", 12)} pelo tipo de estabelecimento — você ainda não lançou nada parecido</div>`
        : `<div class="recon-learn">${ic("sparkles", 12)} como você classificou <b>“${_esc(String(r.aprend.exemplo).slice(0, 42))}${String(r.aprend.exemplo).length > 42 ? "…" : ""}”</b>${r.aprend.n > 1 ? ` <span class="dot">·</span> ${r.aprend.n} lançamentos parecidos` : ""}</div>`)
      : "";
    const match = r.match && !isEdit ? `<div class="recon-match${r.matchId != null ? " click" : ""}"${r.matchId != null ? ` data-tx-open="${r.matchId}"` : ""}>${ic("circle-alert", 12)} corresponde a um lançamento existente: <b>${r.match}</b>${r.matchId != null ? ` ${ic("arrow-right", 12)}` : ""}</div>` : "";
    const hint = r.sug.tipo === "transferencia" && !isEdit ? `<div class="recon-hint">não entra como despesa — só move saldo</div>` : "";
    const inst = r.note ? `<div class="recon-inst">${ic("circle-alert", 12)} ${r.note}</div>` : "";
    // corrigiu um item? o mesmo estabelecimento costuma vir várias vezes no extrato — oferece aplicar
    // a correção a todos os parecidos de uma vez (nada é gravado até "Salvar conciliação")
    const simN = isEdit ? reconSimilares(r).length : 0;
    const actions = isEdit
      ? `<button class="act accept" data-recon-accept="${r.id}">${ic("check", 14)} Salvar</button>${simN ? `<button class="act accept alt" data-recon-accept-similar="${r.id}" title="Usa esta mesma categoria nos outros lançamentos do extrato com descrição parecida">${ic("sparkles", 13)} e nos ${simN} parecidos</button>` : ""}<button class="act edit" data-recon-edit="${r.id}">${ic("x", 13)} Cancelar</button>`
      : done
        ? `<span class="conc-tag">${ic("check", 14)} Conciliado</span><button class="act edit" data-recon-edit="${r.id}">${ic("pencil", 13)} Editar</button><button class="act skip-btn" data-recon-reactivate="${r.id}" title="Desfazer">${ic("undo", 13)}</button>`
        : skip
          ? `<span class="skip-tag">${r.note ? "Parcela pulada" : "Ignorado"}</span><button class="act edit" data-recon-reactivate="${r.id}">reativar</button>`
          : `<button class="act accept" data-recon-accept="${r.id}">${ic("check", 14)} Aceitar</button><button class="act edit" data-recon-edit="${r.id}">${ic("pencil", 13)} Editar</button><button class="act skip-btn" data-recon-ignore="${r.id}">${ic("x", 13)}</button>`;
    const rawDate = r.iso ? r.iso.split("-").reverse().join("/") : "";
    return `<div class="card recon${done ? " done" : ""}${skip ? " skip" : ""}" data-recon-id="${r.id}"><div class="recon-main"><div class="recon-raw"><div class="raw-label">no extrato${rawDate ? ` · ${rawDate}` : ""}</div><div class="raw-desc">${r.raw}</div><div class="raw-val num" style="color:${r.valor < 0 ? "var(--neg)" : "var(--pos)"}">${fmt(r.valor)}</div></div><div class="recon-arrow">${ic("sparkles", 15)}</div><div class="recon-sug"><div class="raw-label">sugestão · <span style="color:${confCor};font-weight:700">${r.conf}% confiança</span></div>${sug}${learned}${inst}${match}${hint}</div></div><div class="recon-actions">${actions}</div></div>`;
}

function viewConciliacao() {
  if (!state.imported) {
    if (!state.reconAccount) state.reconAccount = (accounts.find((a) => !a.arquivada) || {}).nome;
    const opts = accounts.filter((a) => !a.arquivada).map((a) => `<option ${a.nome === state.reconAccount ? "selected" : ""}>${a.nome}</option>`).join("");
    const files = state.reconFiles;
    const totalN = files.reduce((s, f) => s + (Array.isArray(f.parsed) ? f.parsed.length : 0), 0);
    const fileSub = (f) => f.parsed === null ? "lendo…" : f.parsed === "unsupported" ? "sem leitura automática deste formato" : `${f.parsed.length} lançamento${f.parsed.length === 1 ? "" : "s"}`;
    const list = files.length
      ? `<div class="imp-file-list">${files.map((f, i) => `<div class="imp-file-row"><span class="imp-file-ic">${ic("receipt", 18)}</span><div class="imp-drop-txt"><b>${f.name}</b><span>${fileSub(f)}</span></div><button class="imp-file-x" data-imp-clear="${i}" title="Remover">${ic("x", 15)}</button></div>`).join("")}</div>`
      : "";
    // se o usuário informou o saldo do banco, o banner fecha o batimento: saldo da conta agora
    // (já com os lançamentos criados) vs. banco — zero significa tudo lançado
    const bat = state.reconDone && state.reconDone.bat;
    const batTxt = !bat ? "" : bat.falta === 0
      ? ` <b class="rdb-ok">Bate na vírgula com o banco (${fmt(bat.banco)}).</b>`
      : ` Ainda há <b class="rdb-off">${fmtNum(bat.falta)}</b> de diferença com o banco — falta lançar ${bat.falta > 0 ? "entrada" : "despesa"} (banco ${fmt(bat.banco)} · MeuCaixa ${fmt(bat.saldo)}).`;
    const doneBanner = state.reconDone ? `<div class="recon-done-banner card">${ic("check", 16)} <div>Conciliação salva — <b>${state.reconDone.criados}</b> ${state.reconDone.criados === 1 ? "lançamento criado" : "lançamentos criados"}${state.reconDone.dup ? ` · ${state.reconDone.dup} ${state.reconDone.dup === 1 ? "tinha" : "tinham"} correspondência e ${state.reconDone.dup === 1 ? "foi lançado" : "foram lançados"} mesmo assim` : ""}.${batTxt}</div><button class="rdb-x" data-recon-done-x title="Fechar">${ic("x", 14)}</button></div>` : "";
    // veio da página de uma conta: mostra o caminho de volta (senão a conciliação parece um beco)
    const backLink = state.reconFrom ? `<button class="back-btn" data-recon-back>${ic("arrow-left", 16)} Voltar para ${state.reconFrom}</button>` : "";
    const drop = `<div class="import-drop" data-imp-drop><span class="imp-file-ic">${ic("upload", 22)}</span><div class="imp-drop-txt"><b>${files.length ? "Adicionar outro arquivo" : "Arraste o(s) arquivo(s) aqui"}</b><span>${files.length ? "arraste ou clique para incluir mais" : "ou clique para escolher (pode ser mais de um)"}</span></div></div>`;
    return `${backLink}${doneBanner}<div class="import-zone card">
      <h3>Importar extrato</h3>
      <p>Escolha a conta e envie um ou mais arquivos do banco (OFX · CSV · PDF · Excel · QIF). O MeuCaixa lê as transações e já sugere categoria, conta e correspondências com o que você lançou.</p>
      <div class="import-form">
        <label class="fld"><span class="fld-label">Conta</span><select data-imp-acct>${opts}</select></label>
        <div class="fld"><span class="fld-label">Arquivos${files.length ? ` (${files.length})` : ""}</span>${list}${drop}</div>
      </div>
      <button class="cta big" data-action="import" ${totalN > 0 ? "" : "disabled"}>${ic("sparkles", 16)} ${totalN > 0 ? `Importar ${totalN} lançamentos${files.length > 1 ? ` de ${files.length} arquivos` : ""}` : "Adicione um arquivo para importar"}</button>
      <button class="recon-skip-file" data-action="recon-empty">${ic("arrow-right", 14)} Prosseguir sem arquivo — só conferir o saldo ou lançar à mão</button>
      <span class="import-formats">Mercado Pago · Nubank · Caixa · Itaú · Bradesco · Inter · e outros</span>
    </div>
    <div class="import-zone card b3-zone">
      <h3>${ic("trending-up", 17)} Importar investimentos da B3</h3>
      <p>Relatório de <b>Movimentação</b> (Excel <b>.xlsx</b> — o mais completo) ou PDF de Negociação/Movimentação da área do investidor. Traz compras, vendas e proventos de <b>todas as corretoras</b> de uma vez — na conciliação você mapeia cada corretora pra uma conta.</p>
      <button class="cta big" data-b3-import>${ic("upload", 16)} Escolher arquivo da B3</button>
    </div>`;
  }
  const conc = state.recon.filter((r) => r.status === "conciliado").length;
  const totalR = state.recon.filter((r) => r.status !== "ignorado").length;
  const ign = state.recon.filter((r) => r.status === "ignorado").length;
  // saldo projetado = saldo atual + TODOS os itens não-ignorados. Os com correspondência a um lançamento
  // existente já vêm ignorados (X) por padrão — logo não somam por padrão —, mas se o usuário reativar
  // ou aceitar um deles, ele passa a contar. Só o X (ignorar) tira do projetado.
  const { acct, saldoAtual, contam, despTot, credTot, saldoFuturo } = reconTotals();
  const head = `<div class="card recon-head">
    <div class="rh-l"><span class="acct-ic">${ic(acct ? acctIconOf(acct) : "wallet", 18)}</span><div><div class="rh-label">Conciliando</div><select class="rh-acct rh-acct-sel" data-recon-acct title="Trocar a conta desta conciliação">${acctOptions(state.reconAccount)}</select></div></div>
    <div class="rh-bals">
      <div class="rh-bal"><span>Saldo atual</span><b class="num">${fmt(saldoAtual)}</b></div>
      <div class="rh-bal"><span>Despesas a lançar</span><b class="num" style="color:var(--neg)">${fmt(despTot)}</b></div>
      <div class="rh-bal"><span>Créditos / pagamentos</span><b class="num" style="color:var(--pos)">+ ${fmtNum(credTot)}</b></div>
      <div class="rh-bal accent"><span>Saldo projetado (${contam.length})</span><b class="num" style="color:${saldoFuturo >= saldoAtual ? "var(--pos)" : "var(--neg)"}">${fmt(saldoFuturo)}</b></div>
    </div>
  </div>`;
  // batimento: o usuário digita o saldo que o app do banco mostra e o MeuCaixa faz
  // banco − projetado. Zero = está tudo lançado. O resultado se atualiza a cada tecla via
  // refreshReconDiff (re-renderizar a view inteira mataria o foco no input).
  const check = `<div class="card recon-check">
    <div class="rc-in">
      <label class="fld"><span class="fld-label">Saldo no banco</span><input inputmode="text" data-recon-bank value="${attr(state.reconBank || "")}" placeholder="ex.: 1.234,56 ou 100+50"></label>
      <span class="rc-hint">o saldo que você vê no app do banco — pode digitar contas (ex.: 100+50)</span>
    </div>
    <div class="rc-eq">${ic("arrow-right", 16)}</div>
    <div class="rc-out" data-recon-diff>${reconDiffHTML()}</div>
  </div>`;
  const saveLabel = conc ? `Salvar ${conc} lançamento${conc > 1 ? "s" : ""}` : "Nada para salvar";
  // resumo honesto do que veio no arquivo: quantos são novos e quantos já existiam. Sem isso, um
  // extrato inteiramente já lançado (reimportação) aparecia só como "0 de 0 conciliados" + botão
  // desabilitado — parecia que a importação tinha falhado.
  const nLidos = state.recon.filter((r) => !r.manual).length;
  const jaExistem = state.recon.filter((r) => r.match).length;
  const puladas = state.recon.filter((r) => !r.match && r.pulado).length;
  const novosTot = state.recon.filter((r) => !r.match && !r.pulado).length;
  const autoIgns = state.recon.filter((r) => r.autoIgn).length;
  const pend = state.recon.filter((r) => r.status === "pendente").length;
  const nManuais = state.recon.filter((r) => r.manual).length;
  // "sem arquivo": entrou pra conferir saldo / lançar à mão (nenhum extrato lido). Não faz sentido
  // "0 lançamentos lidos" nem "0 de 0 conciliados" — mostra um texto próprio.
  const semArquivo = nLidos === 0;
  const resumo = semArquivo
    ? `<div class="recon-sum">Confira o saldo no banco acima e adicione o que estiver faltando${nManuais ? ` · <b>${nManuais}</b> ${nManuais === 1 ? "lançamento manual" : "lançamentos manuais"}` : ""}.</div>`
    : `<div class="recon-sum"><b>${nLidos}</b> ${nLidos === 1 ? "lançamento lido" : "lançamentos lidos"} · <b>${novosTot}</b> ${novosTot === 1 ? "novo" : "novos"} · <b>${jaExistem}</b> já ${jaExistem === 1 ? "existia" : "existiam"} no MeuCaixa${autoIgns ? ` · <b>${autoIgns}</b> ${autoIgns === 1 ? "aplicação automática desativada" : "aplicações automáticas desativadas"}` : ""}${puladas ? ` · <b>${puladas}</b> ${puladas === 1 ? "parcela pulada" : "parcelas puladas"}` : ""}</div>`;
  // aviso de extrato já importado: diz quantos já existem e de quando são, e dá a saída explícita
  // (importar mesmo assim). O ✕ é só a proteção padrão — a decisão continua sendo do usuário.
  const dupsAbertos = state.recon.filter((r) => r.match && r.status === "ignorado" && !r.pulado).length;
  let jaImportado = "";
  if (jaExistem) {
    const isos = state.recon.filter((r) => r.match).map((r) => { const t = state.tx.find((x) => x.id === r.matchId); return (t && t.iso) || r.iso || ""; }).filter(Boolean).sort();
    const periodo = isos.length ? (isos[0] === isos[isos.length - 1] ? `de ${dataFullBR(isos[0])}` : `de ${dataFullBR(isos[0])} a ${dataFullBR(isos[isos.length - 1])}`) : "";
    const tudo = novosTot === 0;
    jaImportado = `<div class="card recon-dup">${ic("circle-alert", 18)}<div>
      <b>${tudo ? "Este extrato já foi importado." : "Parte deste extrato já foi importada."}</b>
      <span><b>${jaExistem}</b> ${jaExistem === 1 ? "lançamento já existe" : `dos ${nLidos} lançamentos já existem`} no MeuCaixa ${periodo}${puladas ? ` · ${puladas} ${puladas === 1 ? "é parcela seguinte (o total entrou na 1ª)" : "são parcelas seguintes (o total entrou na 1ª)"}` : ""}. Vieram com ✕ pra não duplicar${tudo ? "" : `, e os ${novosTot} novos estão pendentes abaixo`}.</span>
      ${dupsAbertos ? `<button class="mini-btn" data-recon-accept-dup>${ic("check", 14)} Importar mesmo assim os ${dupsAbertos} já existentes</button>` : ""}
    </div></div>`;
  }
  const acceptAll = pend ? `<button class="ghost" data-recon-accept-all>${ic("check", 14)} Aceitar ${pend} ${pend === 1 ? "pendente" : "pendentes"}</button>` : "";
  const progHead = state.recon.length === 0
    ? `<strong>Conferência de saldo</strong><span>sem arquivo</span>`
    : `<strong>${conc} de ${totalR} conciliados</strong><span>${ign} ignorados</span>`;
  const voltarLabel = semArquivo ? "Importar arquivo" : "Reimportar";
  const bar = head + check + jaImportado + `<div class="recon-bar card"><div class="recon-prog"><div class="recon-prog-head">${progHead}</div><div class="bar"><span style="width:${totalR ? (conc / totalR) * 100 : 0}%"></span></div>${resumo}</div><div class="recon-bar-acts"><button class="ghost" data-action="reimport">${voltarLabel}</button>${acceptAll}<button class="recon-save" data-recon-commit ${conc ? "" : "disabled"}>${ic("check", 15)} ${saveLabel}</button></div></div>`;
  // PAGINAÇÃO (mesmo remédio da conciliação da B3). Dois extratos juntos dão ~150 itens e o `buildRecon`
  // aceita até 300: renderizar todos gerava ~350KB de HTML POR RENDER, e cada clique (abrir edição, trocar
  // categoria, aceitar) redesenha a lista inteira. Medido com os arquivos reais do usuário: 300ms e dezenas
  // de MB por interação, heap 70→235MB em 3 cliques — o Safari do celular derrubava a aba
  // ("Esta página web foi recarregada devido a um problema", 08/10/2026).
  const RECON_PAGE = 40;
  let mostra = state.reconPage || RECON_PAGE;
  const iEdit = state.editing ? state.recon.findIndex((r) => r.id === state.editing) : -1;
  if (iEdit >= mostra) mostra = iEdit + 1; // o item em edição nunca pode ficar fora da página
  const visiveis = state.recon.slice(0, mostra);
  const restantes = state.recon.length - visiveis.length;
  const list = visiveis.map(reconCardHTML).join("");
  const addLine = `<button class="recon-add-line" data-recon-add>${ic("plus", 14)} Adicionar lançamento manualmente</button>`;
  // rodapé fixo (só aparece ≤760px, via CSS): no celular a lista é longa e o "Salvar"/"Aceitar pendentes"
  // ficavam lá em cima — o usuário aceitava item por item e tinha que rolar tudo de volta pra salvar.
  // Mesmos data-attributes dos botões da barra (nenhum handler novo).
  const sticky = state.recon.length ? `<div class="recon-sticky"><span class="rs-prog num">${conc}/${totalR}</span>${pend ? `<button class="ghost" data-recon-accept-all>${ic("check", 14)} Aceitar ${pend}</button>` : ""}<button class="recon-save" data-recon-commit ${conc ? "" : "disabled"}>${ic("check", 15)} ${conc ? `Salvar ${conc}` : "Salvar"}</button></div>` : "";
  const maisBtn = restantes
    ? `<button class="recon-add-line" data-recon-more>${ic("chevron-down", 14)} Mostrar mais ${Math.min(restantes, RECON_PAGE)} de ${restantes} restantes</button>`
    : "";
  return bar + addLine + `<div class="recon-list">${list}</div>${maisBtn}${sticky}`;
}

function catDetailRow(t, hideSub) {
  const sign = t.tipo === "despesa" ? "−" : "+";
  const tcor = t.tipo === "despesa" ? C.despesa : t.tipo === "reembolso" ? C.reembolso : C.receita;
  const meta = `${t.data} · ${t.conta || "—"}${!hideSub && t.sub ? " · " + t.sub : ""}${t.tipo === "reembolso" ? " · reembolso" : ""}`;
  return `<div class="mini-row click txr" data-tx-open="${t.id}"><span class="tx-ic" style="background:${tcor}1A;color:${tcor}">${ic(txCatIcon(t), 16)}</span><div class="tx-mid"><div class="mini-desc">${t.desc}</div><div class="mini-meta">${meta}</div></div><span class="num" style="color:${t.tipo === "despesa" ? "var(--ink)" : "var(--pos)"};font-weight:600">${sign} ${fmtNum(Math.abs(t.valor))}</span></div>`;
}
function openCatDetail(tipo, cat, sub) { state.tab = "categorias"; state.catDetail = { tipo, cat, sub: sub || null }; state.pop = null; renderPop(); renderView(); }
function viewCatDetail() {
  const { tipo, cat, sub } = state.catDetail;
  const node = catTree[tipo].find((c) => c.nome === cat);
  const isRec = tipo === "receita", cor = isRec ? "var(--pos)" : "var(--neg)", accHex = isRec ? C.receita : C.despesa;
  const contrib = (t) => (t.tipo === "reembolso" ? -Math.abs(t.valor) : Math.abs(t.valor));
  const txs = state.tx.filter((t) => {
    if (t.cat !== cat) return false;
    if (sub && (t.sub || "Sem subcategoria") !== sub) return false;
    return tipo === "despesa" ? (t.tipo === "despesa" || t.tipo === "reembolso") : t.tipo === "receita";
  }).sort((a, b) => (b.iso || "").localeCompare(a.iso || ""));
  const total = txs.reduce((s, t) => s + contrib(t), 0);
  const groups = {}; txs.forEach((t) => { const k = (t.iso || "0000-00").slice(0, 7); (groups[k] = groups[k] || []).push(t); });
  const keys = Object.keys(groups).sort((x, y) => y.localeCompare(x));
  const nMonths = keys.filter((k) => k !== "0000-00").length || 1;
  const body = txs.length ? keys.map((k) => {
    const list = groups[k], net = list.reduce((s, t) => s + contrib(t), 0);
    const lbl = k === "0000-00" ? "Sem data" : monthLabel(k + "-01");
    return `<div class="month-div"><span class="md-label">${lbl}</span><span class="md-count">${list.length} ${list.length === 1 ? "lançamento" : "lançamentos"}</span><span class="md-net num" style="color:${cor}">${isRec ? "+" : "−"} ${fmtNum(net)}</span></div>${list.map((t) => catDetailRow(t, !!sub)).join("")}`;
  }).join("") : `<div class="empty-mini">Nenhum lançamento nesta ${sub ? "subcategoria" : "categoria"}.</div>`;
  return `
  <button class="back-btn" data-cat-detail-back>${ic("arrow-left", 16)} Categorias</button>
  <div class="card acct-detail-head"><div class="adh-l"><span class="acct-ic big" style="background:${accHex}1A;color:${accHex}">${ic(catIconOf(node), 22)}</span><div><div class="adh-name">${cat}${sub ? ` · ${sub}` : ""}</div><div class="acct-sub">${isRec ? "ganhos" : "despesas"}${sub ? " · subcategoria" : ""}</div></div></div><div class="adh-saldo num" style="color:${cor}">${fmt(total)}</div></div>
  <div class="adh-stats">
    <div class="card adh-stat"><span>Total</span><b class="num" style="color:${cor}">${fmt(total)}</b></div>
    <div class="card adh-stat"><span>Lançamentos</span><b class="num">${txs.length}</b></div>
    <div class="card adh-stat"><span>Média/mês</span><b class="num">${fmt(total / nMonths)}</b></div>
  </div>
  <div class="detail-actions"><button class="mini-btn" data-cat-detail-edit>${ic("pencil", 14)} ${sub ? "Renomear" : "Renomear / ícone"}</button><button class="mini-btn danger" data-cat-detail-del>${ic("archive", 14)} Excluir</button></div>
  <div class="card table-card" style="padding:6px 18px"><div class="card-head" style="padding:12px 2px 4px"><h3>Lançamentos</h3></div><div class="mini-list">${body}</div></div>`;
}
function viewCategorias() {
  if (state.catDetail) return viewCatDetail();
  const cols = [["receita", "Receitas"], ["despesa", "Despesas"]].map(([tipo, titulo]) => {
    const cor = tipo === "receita" ? C.receita : C.despesa;
    const totals = catTotals(tipo); // total real (todo o histórico) por categoria, das transações
    const tot = (c) => totals[c.nome] || 0;
    const subT = subTotals(tipo);   // idem por subcategoria — vai discreto dentro da pílula
    const maxT = Math.max(...catTree[tipo].map(tot), 1);
    const verbo = tipo === "receita" ? "ganho" : "gasto";
    const nodes = catTree[tipo].map((c) => {
      const noMes = c.contaNoMes !== false;
      // controle com RÓTULO, não só ícone: quem abre a aba tem que entender o que a chave faz sem
      // adivinhar. O title conta a regra inteira.
      const flag = `<button class="cn-flag${noMes ? "" : " off"}" data-cat-nomes="${tipo}|${attr(c.nome)}"
        title="${noMes ? `Entra no ${verbo} do mês, nas médias, no ritmo e nos gráficos. Clique para tirar — use em movimento de patrimônio (compra de imóvel, reforma, aporte, ajuste a mercado).` : `Fora do ${verbo} do mês: continua no saldo da conta e no patrimônio, mas não entra no ritmo, nas médias nem nos gráficos do mês. Clique para voltar a contar.`}"
        >${ic(noMes ? "check" : "archive", 11)} ${noMes ? "no mês" : "fora do mês"}</button>`;
      return `<div class="cat-node${noMes ? "" : " cn-off"}"><div class="cat-node-head cn-click" data-cat-detail="${tipo}|${c.nome}"><span class="cn-ic">${ic(catIconOf(c), 15)}</span><span class="cn-name">${c.nome}</span>${flag}<span class="cn-actions"><button class="cn-btn" data-cat-edit="${tipo}|${c.nome}" title="Editar">${ic("pencil", 13)}</button><button class="cn-btn" data-cat-del="${tipo}|${c.nome}" title="Excluir">${ic("archive", 13)}</button></span><span class="cn-total num" style="color:${tot(c) ? cor : "var(--line-strong)"}">${tot(c) ? fmtShort(tot(c)) : "—"}</span></div><div class="cn-bar"><span style="width:${(tot(c) / maxT) * 100}%;background:${cor}"></span></div><div class="cat-subs">${c.subs.map((s) => `<span class="sub-chip"><button class="sub-pill" data-cat-detail="${tipo}|${c.nome}|${s}" title="Ver lançamentos${subT[c.nome + "|" + s] ? ` · ${fmt(subT[c.nome + "|" + s])} no total` : ""}">${s}${subT[c.nome + "|" + s] ? `<em class="sub-val num">${fmtCompact(subT[c.nome + "|" + s])}</em>` : ""}</button><button class="sub-ed" data-sub-edit="${tipo}|${c.nome}|${s}" title="Editar / mover / excluir">${ic("pencil", 10)}</button></span>`).join("")}<button class="sub-add" data-add-sub="${tipo}|${c.nome}">${ic("plus", 11)} subcategoria</button></div>${noMes ? "" : `<div class="cn-off-note">${ic("circle-alert", 12)} Não entra no ${verbo} do mês, nas médias nem nos gráficos do mês — só no saldo da conta e no patrimônio.</div>`}</div>`;
    }).join("");
    const nOff = catTree[tipo].filter((c) => c.contaNoMes === false).length;
    return `<div class="card cat-col"><div class="cat-col-head" style="border-color:${cor}33"><span class="cat-dot" style="background:${cor}"></span><h3>${titulo}</h3><span class="cat-count">${catTree[tipo].length} categorias${nOff ? ` · ${nOff} fora do mês` : ""}</span></div><div class="cat-tree">${nodes}</div><button class="cat-add" style="color:${cor}" data-add-cat="${tipo}">${ic("plus", 14)} Nova categoria de ${tipo === "receita" ? "receita" : "despesa"}</button></div>`;
  }).join("");
  // explicação fixa no topo: a regra fica na tela, não num tooltip que só quem procura acha
  const ajuda = `<div class="card cat-help">${ic("sparkles", 16)}<div>
    <b>“no mês” × “fora do mês”</b>
    <span>Cada categoria tem uma chave que diz se ela entra no <b>resultado do mês</b> — o gasto/ganho do mês, o ritmo, as médias, a reserva, o “Fora do padrão”, as roscas e o gráfico Receitas × Despesas.
    Deixe <b>fora do mês</b> o que move patrimônio em vez de ser consumo ou renda: <i>compra de imóvel, reforma, aporte, amortização, ajuste a mercado</i>. Esses lançamentos continuam saindo/entrando no <b>saldo da conta</b> e contando no <b>patrimônio</b> — só param de poluir a leitura do mês.
    Na dúvida: se você somaria o valor ao custo do bem na hora de vender, é patrimônio; se é o custo de viver aquele mês, é gasto.</span>
  </div></div>`;
  return ajuda + `<div class="cat-cols">${cols}</div>`;
}

/* ---------- Histórico de alterações (audit_log) — visão git-like por dia ---------- */
const _esc = (s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const _WD = ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"];
const _dayKey = (ts) => { const d = new Date(ts); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
function _dayLabel(k) {
  const [y, m, dd] = k.split("-").map(Number); const d = new Date(y, m - 1, dd);
  const today = _dayKey(new Date()), yest = _dayKey(new Date(Date.now() - 864e5));
  const base = `${_WD[d.getDay()]}, ${String(dd).padStart(2, "0")}/${String(m).padStart(2, "0")}/${y}`;
  return k === today ? `Hoje · ${base}` : k === yest ? `Ontem · ${base}` : base;
}
const _hhmm = (ts) => { const d = new Date(ts); return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };
// campos exibíveis no diff (nome técnico → rótulo PT), na ordem que aparecem
const HIST_FIELDS = { descricao: "descrição", valor: "valor", tipo: "tipo", cat: "categoria", sub: "subcategoria", conta: "conta", origem: "origem", destino: "destino", iso: "data", status: "status", nome: "nome", sub_: "sub", saldo: "saldo", parent_id: "categoria-pai", arquivada: "arquivada", ordem: "ordem", conta_no_mes: "entra no resultado do mês", fora_total: "fora do total" };
function _fmtField(f, v) {
  if (v === null || v === undefined || v === "") return "vazio";
  if (f === "valor" || f === "saldo") return fmt(Number(v));
  if (f === "iso") return String(v).split("-").reverse().join("/");
  if (f === "arquivada" || f === "conta_no_mes" || f === "fora_total") return v === true || v === "true" ? "sim" : "não";
  return String(v);
}
function _histDiff(od, nd) {
  const out = [];
  Object.keys(HIST_FIELDS).forEach((f) => {
    const o = od ? od[f] : undefined, n = nd ? nd[f] : undefined;
    if (JSON.stringify(o === undefined ? null : o) !== JSON.stringify(n === undefined ? null : n))
      out.push({ f: HIST_FIELDS[f], o: _fmtField(f, o), n: _fmtField(f, n) });
  });
  return out;
}
const _ACT = { insert: { lb: "criou", cls: "add", ic: "plus" }, update: { lb: "editou", cls: "edit", ic: "pencil" }, delete: { lb: "excluiu", cls: "del", ic: "trash" } };
const _ENT = { transactions: "lançamento", accounts: "conta", categories: "categoria" };
function histEntry(r) {
  if (r.action === "system") {
    return `<div class="hist-entry sys"><span class="he-time num">${_hhmm(r.changed_at)}</span><span class="he-ic">${ic("shield", 13)}</span><div class="he-main"><div class="he-line"><b>Reparo do sistema</b></div><div class="he-sys">${_esc(r.label || "")}</div></div></div>`;
  }
  const a = _ACT[r.action] || { lb: r.action, cls: "", ic: "list" };
  const ent = _ENT[r.tbl] || r.tbl;
  const nd = r.new_data || {}, od = r.old_data || {};
  const valor = r.tbl === "transactions" ? (nd.valor != null ? nd.valor : od.valor) : null;
  const valStr = valor != null && valor !== "" ? `<span class="he-val num">${fmt(Number(valor))}</span>` : "";
  let diff = "";
  if (r.action === "update") {
    const ch = _histDiff(od, nd);
    diff = ch.length ? `<div class="he-diff">${ch.map((c) => `<div class="he-ch"><span class="he-f">${c.f}</span><span class="he-o">${_esc(c.o)}</span>${ic("arrow-right", 11)}<span class="he-n">${_esc(c.n)}</span></div>`).join("")}</div>` : "";
  }
  return `<div class="hist-entry ${a.cls}"><span class="he-time num">${_hhmm(r.changed_at)}</span><span class="he-ic">${ic(a.ic, 13)}</span><div class="he-main"><div class="he-line"><b>${a.lb}</b> <span class="he-ent">${ent}</span> <span class="he-label">${_esc(r.label || "—")}</span> ${valStr}</div>${diff}</div></div>`;
}
function renderHistBody() {
  const a = state.audit;
  if (a === null || a === undefined) return `<div class="hist-loading"><div class="auth-spin"></div><span>Carregando histórico…</span></div>`;
  if (a === "error") return `<div class="card"><div class="empty-mini">Não consegui carregar o histórico. <button class="link" data-hist-refresh>Tentar de novo</button></div></div>`;
  if (!a.length) return `<div class="card hist-empty"><span class="he-empty-ic">${ic("history", 30)}</span><h3>Nenhuma alteração ainda</h3><p>A partir de agora, toda adição, edição ou exclusão de lançamentos, contas e categorias aparece aqui — agrupada por dia.</p></div>`;
  const groups = {};
  a.forEach((r) => { const k = _dayKey(r.changed_at); (groups[k] = groups[k] || []).push(r); });
  const days = Object.keys(groups).sort().reverse();
  if (!state.histOpen) state.histOpen = new Set(days.slice(0, 1)); // só o dia mais recente aberto por padrão
  if (!state.histAll) state.histAll = new Set(); // dias em que o usuário pediu "mostrar todas"
  const body = days.map((k) => {
    const rows = groups[k], n = rows.length, open = state.histOpen.has(k);
    const all = state.histAll.has(k) || n <= HIST_DAY_MAX;
    const shown = all ? rows : rows.slice(0, HIST_DAY_MAX);
    const resto = all ? "" : `<button class="link hist-day-more" data-hist-day-all="${k}">Mostrar todas as ${n} alterações deste dia (+${n - HIST_DAY_MAX})</button>`;
    return `<div class="hist-day${open ? " open" : ""}">
      <button class="hist-day-head" data-hist-day="${k}">
        <span class="hd-chev">${ic("chevron-down", 16)}</span>
        <span class="hd-label">${_dayLabel(k)}</span>
        <span class="hd-count">${n} ${n === 1 ? "alteração" : "alterações"}</span>
      </button>
      ${open ? `<div class="hist-list">${shown.map(histEntry).join("")}</div>${resto}` : ""}
    </div>`;
  }).join("");
  const nDias = days.length;
  const more = state.auditMore ? `<div class="hist-more"><button class="ghost hist-refresh" data-hist-more>${ic("chevron-down", 14)} Carregar dias anteriores</button></div>`
    : `<div class="hist-more"><span class="card-sub">Início do histórico — tudo carregado.</span></div>`;
  return `<div class="hist-top"><span class="card-sub">${a.length} ${a.length === 1 ? "alteração" : "alterações"} em ${nDias} ${nDias === 1 ? "dia" : "dias"}${state.auditMore ? " (mais antigas ainda não carregadas)" : ""}</span><button class="ghost hist-refresh" data-hist-refresh>${ic("rotate", 14)} Atualizar</button></div>${body}${more}`;
}
const HIST_PAGE = 500;      // alterações por requisição
const HIST_DAY_MAX = 150;   // linhas mostradas por dia antes do "mostrar todas" (um dia de migração tem milhares)
async function loadHistorico(force) {
  if (state._auditLoading) return;
  if (state.audit && state.audit !== "error" && !force) return; // já carregado; refresh só com force
  state._auditLoading = true;
  const hasCache = state.audit && state.audit !== "error";
  if (!hasCache) { state.audit = null; const r0 = document.getElementById("hist-root"); if (r0) r0.innerHTML = renderHistBody(); } // spinner só sem cache
  try { state.audit = await Store.fetchAudit(HIST_PAGE); state.auditMore = state.audit.length >= HIST_PAGE; }
  catch (e) { if (!hasCache) state.audit = "error"; }
  state._auditLoading = false;
  const r = document.getElementById("hist-root"); if (r) r.innerHTML = renderHistBody();
}
// "Carregar mais": puxa a página anterior ao último registro já carregado e anexa (o agrupamento por dia é
// refeito no render, então um dia cortado na fronteira da página se completa sozinho).
async function loadHistoricoMore() {
  if (state._auditLoading || !Array.isArray(state.audit) || !state.audit.length) return;
  state._auditLoading = true;
  const btn = document.querySelector("[data-hist-more]"); if (btn) { btn.disabled = true; btn.textContent = "Carregando…"; }
  try {
    const last = state.audit[state.audit.length - 1];
    const more = await Store.fetchAudit(HIST_PAGE, last.id);
    state.audit = state.audit.concat(more);
    state.auditMore = more.length >= HIST_PAGE;
  } catch (e) { state.auditMore = true; }
  state._auditLoading = false;
  const r = document.getElementById("hist-root"); if (r) r.innerHTML = renderHistBody();
}
function viewHistorico() {
  loadHistorico();
  return `<div id="hist-root">${renderHistBody()}</div>`;
}

/* ---------- Admin (SaaS): todos os usuários ---------- */
// mesmo padrão async de loadHistorico: a view devolve um root e a carga repovoa via renderAdminBody
function admDate(iso) { const p = String(iso || "").split(/[-T ]/); return p.length >= 3 ? `${p[2]}/${p[1]}/${p[0]}` : "—"; }
function admDaysAgo(iso) {
  if (!iso) return "—";
  const t = Date.parse(iso); if (!isFinite(t)) return "—";
  const d = Math.floor((Date.now() - t) / 86400000);
  if (d <= 0) return "hoje"; if (d === 1) return "ontem"; if (d < 30) return `há ${d} dias`;
  if (d < 60) return "há 1 mês"; return `há ${Math.floor(d / 30)} meses`;
}
function renderAdminBody() {
  const a = state.adminData;
  if (a === null || a === undefined) return `<div class="hist-loading"><div class="auth-spin"></div><span>Carregando usuários…</span></div>`;
  if (a === "error") return `<div class="card"><div class="empty-mini">Não consegui carregar os dados de admin. <button class="link" data-admin-refresh>Tentar de novo</button></div></div>`;
  const tot = a.totais || {}, users = (a.usuarios || []).slice();
  const kpis = `<div class="adm-kpis">
    <div class="card kpi"><div class="kpi-top"><span class="kpi-label">Usuários</span><span class="kpi-ic" style="background:${C.receita}1A;color:${C.receita}">${ic("user", 16)}</span></div><div class="kpi-val num">${numOr0(tot.usuarios)}</div></div>
    <div class="card kpi"><div class="kpi-top"><span class="kpi-label">Ativos (30 dias)</span><span class="kpi-ic" style="background:${C.receita}1A;color:${C.receita}">${ic("sparkles", 16)}</span></div><div class="kpi-val num">${numOr0(tot.ativos_30d)}</div></div>
    <div class="card kpi"><div class="kpi-top"><span class="kpi-label">Lançamentos</span><span class="kpi-ic" style="background:${C.despesa}1A;color:${C.despesa}">${ic("list", 16)}</span></div><div class="kpi-val num">${numOr0(tot.lancamentos).toLocaleString("pt-BR")}</div></div>
  </div>`;
  const rows = users.map((u) => `<tr>
      <td class="adm-email">${_esc(u.email || "—")}</td>
      <td>${admDate(u.created_at)}</td>
      <td>${u.last_sign_in_at ? admDaysAgo(u.last_sign_in_at) : "nunca"}</td>
      <td class="num">${numOr0(u.n_contas)}</td>
      <td class="num">${numOr0(u.n_lancamentos).toLocaleString("pt-BR")}</td>
      <td class="num">${numOr0(u.n_ativos)}</td>
      <td>${admDaysAgo(u.ultima_atividade)}</td>
    </tr>`).join("");
  const table = `<div class="card adm-card"><div class="adm-table-wrap"><table class="adm-table">
      <thead><tr><th>E-mail</th><th>Criado</th><th>Último acesso</th><th class="num">Contas</th><th class="num">Lançtos</th><th class="num">Ativos</th><th>Atividade</th></tr></thead>
      <tbody>${rows || `<tr><td colspan="7" class="empty-mini">Nenhum usuário.</td></tr>`}</tbody>
    </table></div></div>`;
  return `<div class="adm"><div class="hist-top"><span class="card-sub">${users.length} ${users.length === 1 ? "usuário" : "usuários"} cadastrados</span><button class="ghost hist-refresh" data-admin-refresh>${ic("rotate", 14)} Atualizar</button></div>${kpis}${table}</div>`;
}
async function loadAdmin(force) {
  if (state._adminLoading) return;
  if (state.adminData && state.adminData !== "error" && !force) return;
  state._adminLoading = true;
  const hasCache = state.adminData && state.adminData !== "error";
  if (!hasCache) { state.adminData = null; const r0 = document.getElementById("admin-root"); if (r0) r0.innerHTML = renderAdminBody(); }
  try { state.adminData = await Store.adminOverview(); }
  catch (e) { if (!hasCache) state.adminData = "error"; }
  state._adminLoading = false;
  const r = document.getElementById("admin-root"); if (r) r.innerHTML = renderAdminBody();
}
function viewAdmin() {
  if (!state.isAdmin) return `<div class="card"><div class="empty-mini">Área restrita.</div></div>`;
  loadAdmin();
  return `<div id="admin-root">${renderAdminBody()}</div>`;
}

/* ---------- Configurações do usuário ---------- */
function viewConfig() {
  const u = (window.Store && Store.user) || {};
  const meta = u.user_metadata || {};
  const nome = meta.full_name || meta.name || "";
  const email = u.email || "";
  const inicial = ((nome || email || "?").trim()[0] || "?").toUpperCase();
  const nAcc = accounts.filter((a) => !a.arquivada).length;
  const nCat = catTree.receita.length + catTree.despesa.length;
  const nTx = state.tx.length;
  const nImov = (state.prefs && state.prefs.imoveis && Array.isArray(state.prefs.imoveis.props)) ? state.prefs.imoveis.props.length : 0;
  return `<div class="cfg">
    <div class="card cfg-card">
      <div class="cfg-head"><span class="cfg-ic">${ic("user", 17)}</span><h3>Perfil</h3></div>
      <div class="cfg-profile"><span class="cfg-avatar">${inicial}</span>
        <div class="cfg-fields">
          <label class="fld"><span class="fld-label">Nome</span><input data-cfg-name value="${attr(nome)}" placeholder="Seu nome" autocomplete="name"></label>
          <label class="fld"><span class="fld-label">E-mail</span><input value="${attr(email)}" disabled></label>
        </div>
      </div>
      <div class="cfg-actions"><button class="cta" data-config-save-name>Salvar nome</button><span class="cfg-msg" data-cfg-name-msg></span></div>
    </div>
    <div class="card cfg-card">
      <div class="cfg-head"><span class="cfg-ic">${ic("shield", 17)}</span><h3>Segurança</h3></div>
      <p class="cfg-p">Defina ou altere a senha usada para entrar por e-mail + senha.</p>
      <button class="ghost" data-setpass>${ic("key", 15)} Alterar senha</button>
    </div>
    <div class="card cfg-card">
      <div class="cfg-head"><span class="cfg-ic">${ic("download", 17)}</span><h3>Seus dados</h3></div>
      <p class="cfg-p"><b>${nAcc}</b> ${nAcc === 1 ? "conta" : "contas"} · <b>${nCat}</b> categorias · <b>${nTx}</b> ${nTx === 1 ? "lançamento" : "lançamentos"}${nImov ? ` · <b>${nImov}</b> ${nImov === 1 ? "imóvel" : "imóveis"}` : ""}. O backup em JSON inclui contas, categorias, lançamentos (com as etiquetas de imóvel), investimentos (ativos e proventos), imóveis (inquilinos, histórico, contratos) e suas preferências (metas, snapshots, classificações).</p>
      <p class="cfg-p cfg-sub">Os <b>arquivos</b> de documentos anexados (RG, contratos…) ficam guardados no armazenamento seguro, não no .json — o backup guarda a referência a eles.</p>
      <div class="cfg-actions">
        <button class="ghost" data-config-export>${ic("download", 15)} Exportar backup (.json)</button>
        <button class="ghost" data-config-import>${ic("upload", 15)} Importar backup</button>
      </div>
      <input type="file" accept="application/json,.json" hidden data-config-import-file>
      ${state.prefs && state.prefs.demo ? `<div class="cfg-demo-note"><div class="cfg-demo-txt">${ic("sparkles", 14)}<span><b>Você está vendo dados de exemplo.</b> Quando quiser começar do zero com os seus números, é só limpar.</span></div><button class="pop-danger sm" data-config-cleardemo>${ic("trash", 14)} Zerar dados de exemplo</button></div>` : ""}
    </div>
    <div class="card cfg-card">
      <div class="cfg-head"><span class="cfg-ic">${ic("settings", 17)}</span><h3>Menu lateral</h3></div>
      <p class="cfg-p">Escolha a ordem das abas e esconda as que você não usa. Esconder só tira a aba do menu — nenhum dado é apagado e dá para voltar atrás aqui.</p>
      ${navEditorHTML()}
    </div>
    <div class="card cfg-card">
      <div class="cfg-head"><span class="cfg-ic" style="font-size:16px">🏠</span><h3>Imóveis de renda</h3></div>
      <p class="cfg-p">Módulo para gerenciar imóveis alugados: contas por imóvel, inquilinos com histórico e documentos, modelos de contrato, vencimentos com avisos e rentabilidade. Ao ativar, aparece a aba <b>Imóveis</b>.</p>
      <label class="imv-switch"><input type="checkbox" data-imv-enable ${imvEnabled() ? "checked" : ""}><span class="imv-switch-tr"></span><span>${imvEnabled() ? "Módulo ativado" : "Ativar módulo de imóveis"}</span></label>
    </div>
    <div class="card cfg-card">
      <div class="cfg-head"><span class="cfg-ic" style="font-size:16px">🧾</span><h3>Relatório de temporada</h3></div>
      <p class="cfg-p">Para conta dedicada a um imóvel de aluguel por temporada (Airbnb): receita, diária média, custos recorrentes e não recorrentes e resultado do mês, pronto para compartilhar. Ao ativar, aparece a aba <b>Relatório</b>.</p>
      <label class="imv-switch"><input type="checkbox" data-tmp-enable ${tmpEnabled() ? "checked" : ""}><span class="imv-switch-tr"></span><span>${tmpEnabled() ? "Relatório ativado" : "Ativar relatório de temporada"}</span></label>
    </div>
    <div class="card cfg-card">
      <div class="cfg-head"><span class="cfg-ic">${ic("sparkles", 17)}</span><h3>Apresentação</h3></div>
      <p class="cfg-p">Refaça o tour guiado pelas principais telas do Meu Caixa quando quiser.</p>
      <button class="ghost" data-tour-start>${ic("play-circle", 15)} Rever apresentação</button>
    </div>
    <div class="card cfg-card">
      <div class="cfg-head"><span class="cfg-ic">${ic("settings", 17)}</span><h3>Aparência</h3></div>
      <p class="cfg-p">O tema acompanha automaticamente o modo claro/escuro do seu sistema.</p>
    </div>
    <div class="card cfg-card danger-zone">
      <div class="cfg-head"><span class="cfg-ic">${ic("log-out", 17)}</span><h3>Sessão</h3></div>
      <p class="cfg-p">Sair desconecta esta conta neste aparelho (seus dados continuam salvos na nuvem).</p>
      <button class="danger" data-signout>${ic("log-out", 15)} Sair da conta</button>
    </div>
    <p class="cfg-ver">Meu Caixa${APP_VERSION ? ` · versão ${APP_VERSION}` : ""}</p>
  </div>`;
}
async function saveConfigName() {
  const inp = document.querySelector("[data-cfg-name]"); const nome = inp ? inp.value.trim() : "";
  const msg = document.querySelector("[data-cfg-name-msg]");
  if (msg) { msg.textContent = "Salvando…"; msg.className = "cfg-msg"; }
  try { const { error } = await Store.updateName(nome); if (error) throw error;
    if (msg) { msg.textContent = "Nome salvo ✓"; msg.className = "cfg-msg ok"; }
    updateSidebarUser();
  } catch (e) { if (msg) { msg.textContent = "Não consegui salvar. Tente de novo."; msg.className = "cfg-msg err"; } }
}
function exportBackup() {
  const data = { app: "MeuCaixa", exportedAt: new Date().toISOString(), user: (window.Store && Store.user && Store.user.email) || null, model: currentModel() };
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = `meucaixa-backup-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}
// lê um .json exportado (ou o próprio modelo) e abre confirmação antes de SUBSTITUIR os dados atuais
function importBackup(file) {
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    let data;
    try { data = JSON.parse(reader.result); } catch (e) { data = null; }
    // aceita tanto o wrapper { model: … } quanto um modelo cru
    const model = data && (data.model || (data.accounts && data.catTree ? data : null));
    const ok = model && Array.isArray(model.accounts) && model.catTree && Array.isArray(model.catTree.receita) && Array.isArray(model.catTree.despesa) && Array.isArray(model.tx);
    if (!ok) { state.pop = { kind: "importErr" }; renderPop(); return; }
    state.pop = {
      kind: "confirmImport", model,
      nAcc: model.accounts.length,
      nCat: (model.catTree.receita.length + model.catTree.despesa.length),
      nTx: model.tx.length,
      nAsset: Array.isArray(model.assetMoves) ? model.assetMoves.length : 0,
      nImov: (model.prefs && model.prefs.imoveis && Array.isArray(model.prefs.imoveis.props)) ? model.prefs.imoveis.props.length : 0,
    };
    renderPop();
  };
  reader.onerror = () => { state.pop = { kind: "importErr" }; renderPop(); };
  reader.readAsText(file);
}
// confirmado: aplica o modelo importado e persiste (o sync empurra pro servidor a partir do snapshot)
function commitImport() {
  const p = state.pop; if (!p || p.kind !== "confirmImport") return;
  applyModel(p.model);
  ensureSeeded();
  refreshSideNet(); refreshDataLabels();
  state.pop = null;
  saveState();
  state.tab = "dashboard";
  renderView(); renderModal(); renderPop();
}

const VIEWS = { dashboard: viewDashboard, patrimonial: viewPatrimonial, imoveis: viewImoveis, temporada: viewTemporada, contas: viewContas, transacoes: viewTransacoes, conciliacao: viewConciliacao, categorias: viewCategorias, historico: viewHistorico, config: viewConfig, admin: viewAdmin };

/* ---------- drill-down do gráfico Receitas × Despesas ---------- */
function renderDrill() {
  const el = document.getElementById("drill-root");
  if (!state.drill) { el.innerHTML = ""; return; }
  const d = state.drill;
  let title = "", back = "", body = "";
  if (d.stage === "months") {
    title = "Escolha um mês";
    body = `<div class="drill-months">${allMonthsSummary().map((m) => `<button class="drill-month" data-drill-month="${m.ym}"><span class="dm-mes">${m.label}</span><span class="dm-vals"><b style="color:${C.receita}">+ ${fmtShort(m.receita)}</b><b style="color:${C.despesa}">− ${fmtShort(m.despesa)}</b></span><span class="dm-net num">${fmt(m.receita - m.despesa)}</span>${ic("arrow-right", 15)}</button>`).join("")}</div>`;
  } else if (d.stage === "split") {
    const lbl = monthLabel(d.month + "-01");
    const receita = byCat("receita", d.month).reduce((s, x) => s + x.valor, 0);
    const despesa = byCat("despesa", d.month).reduce((s, x) => s + x.valor, 0);
    title = `${lbl} — receitas × despesas`;
    back = `<button class="drill-back" data-drill-back="months">${ic("arrow-left", 15)} meses</button>`;
    const data = [{ nome: "Receitas", valor: receita }, { nome: "Despesas", valor: despesa }];
    body = `<div class="drill-pie"><div class="pie-box">${donutSVG(data, [C.receita, C.despesa])}<div class="donut-center"><span>saldo</span><strong class="num">${fmtShort(receita - despesa)}</strong></div></div><ul class="cat-legend"><li><i style="background:${C.receita}"></i><span>Receitas</span><b class="num">${fmtShort(receita)}</b></li><li><i style="background:${C.despesa}"></i><span>Despesas</span><b class="num">${fmtShort(despesa)}</b></li></ul></div><div class="drill-ask"><p>Quer afunilar em quê?</p><div class="drill-ask-btns"><button class="ask-btn" style="--c:${C.receita}" data-drill-type="receita">${ic("trending-up", 15)} Ver receitas</button><button class="ask-btn" style="--c:${C.despesa}" data-drill-type="despesa">${ic("trending-down", 15)} Ver despesas</button></div></div>`;
  } else {
    const lbl = monthLabel(d.month + "-01");
    const cats = drillCats(d.month, d.type);
    const total = cats.reduce((s, c) => s + c.valor, 0);
    title = `${lbl} — ${d.type === "receita" ? "receitas" : "despesas"} por categoria`;
    back = `<button class="drill-back" data-drill-back="split">${ic("arrow-left", 15)} ${lbl}</button>`;
    body = `<div class="drill-pie"><div class="pie-box">${donutSVG(cats)}<div class="donut-center"><span>total</span><strong class="num">${fmtShort(total)}</strong></div></div><ul class="cat-legend">${cats.map((c, i) => `<li><i style="background:${donutPalette[i % donutPalette.length]}"></i><span>${c.nome}</span><b class="num">${fmtShort(c.valor)}</b></li>`).join("")}</ul></div>`;
  }
  el.innerHTML = `<div class="overlay" id="drill-overlay"><div class="modal drill-modal"><div class="modal-head"><div class="drill-head-l">${back}<h3>${title}</h3></div><button class="x" data-drill-close>${ic("x", 18)}</button></div><div class="drill-body">${body}</div></div></div>`;
}

/* ---------- 7. modal ---------- */
function modalHTML() {
  const baseTipo = state.modalTipo;                                   // despesa | receita | transferencia
  const isReemb = baseTipo === "receita" && !!state.form.reembolso;
  const tipo = isReemb ? "reembolso" : baseTipo;                      // tipo efetivo (com reembolso)
  const t = TIPOS[tipo];
  const catList = tipo === "receita" ? catTree.receita : catTree.despesa;
  const showCat = tipo !== "transferencia";
  const f = state.form;

  // segmentado de tipo (3, pílula) — reembolso vira slider dentro de Receita
  const seg = ["despesa", "receita", "transferencia"].map((k) => {
    const v = TIPOS[k];
    const on = baseTipo === k;
    return `<button class="seg ${on ? "on" : ""}" data-modal-tipo="${k}" ${on ? `style="color:${v.cor}"` : ""}>${v.label}</button>`;
  }).join("");

  // slider "é um reembolso" — só aparece em Receita
  const reembToggle = baseTipo === "receita"
    ? `<div class="reemb-row"><button class="switch ${isReemb ? "on" : ""}" data-modal-reemb aria-pressed="${isReemb}" style="--acc:${TIPOS.reembolso.cor}"><span class="knob"></span></button><div class="reemb-txt"><b>É um reembolso</b><span>Crédito que volta pra uma despesa — não é receita nova</span></div></div>`
    : "";

  // grade de categorias (ícone) + subcategorias
  let catBlock = "";
  if (showCat) {
    const novaCat = inlIs("modal", "cat");
    const tiles = catList.map((c) =>
      `<button class="cat-tile ${f.cat === c.nome ? "on" : ""}" data-modal-cat="${attr(c.nome)}">${ic(catIconOf(c), 20)}<span>${_esc(c.nome)}</span></button>`
    ).join("") + `<button class="cat-tile cat-tile-new${novaCat ? " on" : ""}" data-inl-open="modal|cat" type="button" title="Criar uma categoria sem sair daqui">${ic("plus", 20)}<span>Nova</span></button>`;
    const selObj = catList.find((c) => c.nome === f.cat);
    const subs = selObj ? `<div class="sub-wrap"><div class="fld-label">Subcategoria</div><div class="sub-row">${selObj.subs.map((s) => `<button class="sub-pick ${f.sub === s ? "on" : ""}" data-modal-sub="${attr(s)}">${_esc(s)}</button>`).join("")}${inlIs("modal", "sub") ? "" : `<button class="sub-pick sub-pick-new" data-inl-open="modal|sub" type="button">${ic("plus", 13)} nova</button>`}</div>${inlIs("modal", "sub") ? inlNewHTML("modal", "sub", selObj.nome) : ""}</div>` : "";
    const lbl = `Categoria${tipo === "reembolso" ? ' <span class="lbl-hint">· de qual despesa voltou</span>' : ""}`;
    catBlock = `<div class="cat-pick-wrap"><div class="fld-label">${lbl}</div><div class="cat-grid">${tiles}</div>${novaCat ? inlNewHTML("modal", "cat") : ""}${subs}</div>`;
  } else {
    catBlock = `<div class="cat-pick-wrap"><div class="transfer-fields"><label class="fld"><span class="fld-label">De</span><select data-field="origem">${acctOptions(f.origem)}</select></label><span class="tf-arrow">${ic("arrow-right", 18)}</span><label class="fld"><span class="fld-label">Para</span><select data-field="destino">${acctOptions(f.destino)}</select></label></div></div>`;
  }

  const contaField = showCat
    ? `<label class="fld"><span class="fld-label">${tipo === "despesa" ? "Conta de origem" : "Conta destino"}</span><select data-field="conta">${acctOptions(f.conta)}</select></label>`
    : "";

  const note = { receita: "Entra como receita e soma no resultado do mês.", despesa: "Sai como despesa e reduz o resultado do mês.", transferencia: "Move saldo entre contas. Não conta como receita nem despesa.", reembolso: "Reduz a despesa da categoria escolhida — dinheiro que voltou." }[tipo];
  const canSave = parseValor(f.valor) > 0 && (baseTipo === "transferencia" || !!f.cat);

  const editing = !!state.editTx;
  const recon = !!state.modalRecon;
  return `<div class="overlay" id="overlay"><div class="modal modal-tx" style="--acc:${t.cor}">
    <div class="modal-head"><h3>${editing ? "Editar lançamento" : recon ? "Adicionar à conciliação" : "Nova transação"}</h3><button class="x" data-action="close-modal">${ic("x", 18)}</button></div>
    <div class="tx-body">
      <div class="type-seg3">${seg}</div>
      ${reembToggle}
      <div class="amount-block"><label class="amount-inline"><span class="amt-cur">R$</span><input class="amt-input" data-field="valor" value="${f.valor || ""}" placeholder="0,00" inputmode="decimal" autocomplete="off"></label></div>
      ${catBlock}
      <div class="form2">
        <label class="fld"><span class="fld-label">Descrição</span><input data-field="desc" value="${attr(f.desc)}" placeholder="Ex.: Mercado, cliente X, aporte…"></label>
        <div class="fld-row">${contaField}<label class="fld"><span class="fld-label">Data</span><div class="date-wrap">${ic("calendar", 16)}<input type="date" data-field="data" value="${f.data || TODAY_ISO}"></div><div class="date-quick"><button class="date-chip ${(f.data || TODAY_ISO) === TODAY_ISO ? "on" : ""}" data-date-set="0" type="button">Hoje</button><button class="date-chip ${f.data === isoPlusDays(TODAY_ISO, -1) ? "on" : ""}" data-date-set="-1" type="button">Ontem</button></div></label></div>
        ${showCat ? imvTxFieldHTML(f) : ""}
      </div>
      <div class="tx-note" style="background:${t.cor}12;color:${t.cor}"><span class="tx-note-ic">${ic("circle-alert", 14)}</span><span>${note}</span></div>
    </div>
    <div class="modal-foot-tx">
      <button class="save-tx" data-action="save-tx" style="background:${t.cor}" ${canSave ? "" : "disabled"}>${ic("check", 16)} ${editing ? "Salvar alterações" : recon ? "Adicionar à conciliação" : `Salvar ${t.label.toLowerCase()}`}</button>
    </div>
  </div></div>`;
}

/* ---------- 8. estado, render e eventos ---------- */
const state = {
  tab: "dashboard",
  isAdmin: false, adminData: undefined, // aba Admin (SaaS): só visível/carregada para o e-mail dono
  tour: null, // walkthrough de onboarding (passo atual)
  prefs: {}, // preferências sincronizadas (metas de alocação, snapshots de patrimônio, premissas IPCA/CDI)
  tx: initialTx.slice(),
  recon: [],
  imported: false, reconAccount: null, reconFiles: [], reconDone: null, modalRecon: false,
  reconFrom: null, // conta de onde o usuário abriu a conciliação (atalho "voltar pra conta")
  reconBank: "", // saldo real digitado do app do banco (batimento contra o projetado)
  reconPage: 0,  // quantos cards da conciliação estão desenhados (paginação — ver viewConciliacao)
  filter: "todas",
  modal: false,
  modalTipo: "despesa",
  editing: null,
  form: { desc: "", valor: "", cat: "", sub: "", conta: "Conta Corrente", data: TODAY_ISO, origem: "Conta Corrente", destino: "Investimentos" },
  // contas
  acctDetail: null, acctMenu: null, acctEdit: null,
  // investimentos: posições expandidas (chave "contaId|TICKER") mostrando as movimentações
  invExpand: {},
  compDim: "objetivo", // dimensão da pizza de composição na Visão patrimonial
  assetRecon: null, // conciliação de ativos importados da B3 (tela cheia, cards editáveis)
  // detalhe de categoria/subcategoria (todos os lançamentos)
  catDetail: null,
  // dashboard
  dashEdit: false, dashOrder: ["foraDoPadrao", "potes", "categorias", "ganhos", "receitaDespesa", "patrimonio"], dragKey: null,
  // drill-down + pop-ups
  drill: null, pop: null, editTx: null,
  // donuts de categoria (despesas e ganhos), cada um com mês/seleção/drill próprios
  donut: { despesa: { month: null, active: null, drill: null }, receita: { month: null, active: null, drill: null } },
  // gráfico de patrimônio (período + seleção por arrasto)
  pcRange: null, pcSel: null, pcMode: null,
  dashMonth: null, // mês em foco na Visão geral (null = mês atual)
};
let pcDrag = null;
const freshForm = () => {
  const ativas = accounts.filter((a) => !a.arquivada);
  const c0 = ativas[0] ? ativas[0].nome : "Conta Corrente", c1 = ativas[1] ? ativas[1].nome : c0;
  return { desc: "", valor: "", cat: "", sub: "", conta: c0, data: TODAY_ISO, origem: c0, destino: c1, reembolso: false, imovelId: "", unidadeId: "" };
};
// opções de conta: só as ativas + a atual (mesmo arquivada) pra não perder a seleção ao editar
function acctOptions(selected) {
  return accounts.filter((a) => !a.arquivada || a.nome === selected).map((a) => `<option ${a.nome === selected ? "selected" : ""}>${a.nome}</option>`).join("");
}

let elView, elTitle, elSub, elBadge, elModal;

/* ---------- persistência local (edições sobrevivem ao reload) ---------- */
/* modelo em memória ⇄ snapshot persistido (IndexedDB) + sync (Supabase), tudo via window.Store */
const cloneCat = (c) => Object.assign({}, c, { subs: (c.subs || []).slice() });
function currentModel() {
  return {
    accounts: accounts.map((a) => Object.assign({}, a)),
    catTree: { receita: catTree.receita.map(cloneCat), despesa: catTree.despesa.map(cloneCat) },
    tx: state.tx.slice(), dashOrder: state.dashOrder.slice(), prefs: Object.assign({}, state.prefs),
    assetMoves: assetMoves.map((m) => Object.assign({}, m)),
  };
}
function applyModel(m) {
  if (!m) return;
  if (Array.isArray(m.accounts)) { accounts.length = 0; m.accounts.forEach((a) => accounts.push(a)); }
  if (m.catTree) { ["receita", "despesa"].forEach((k) => { if (Array.isArray(m.catTree[k])) { catTree[k].length = 0; m.catTree[k].forEach((c) => catTree[k].push(c)); } }); }
  if (Array.isArray(m.tx)) { state.tx = m.tx; sortTx(); }
  if (Array.isArray(m.assetMoves)) { assetMoves.length = 0; m.assetMoves.forEach((x) => assetMoves.push(x)); }
  if (m.prefs && typeof m.prefs === "object") state.prefs = m.prefs;
  if (Array.isArray(m.dashOrder) && m.dashOrder.length) state.dashOrder = m.dashOrder;
  normalizeDashOrder();
}
// as linhas voltam do banco na ordem de `updated_at` (empates = ordem física da tabela), então sem
// ordenar aqui a aba Transações e o bloco "Últimas transações" mostravam lançamentos arbitrários —
// e o rodapé ainda dizia "os 300 mais recentes". Data desc; sem data vai pro fim.
function sortTx() { state.tx.sort((a, b) => (b.iso || "").localeCompare(a.iso || "")); }
let _saveT = null;
// GRAVAR SÓ DEPOIS QUE O BOOT ADOTOU UM MODELO REAL. `renderView()` chama `scheduleSave()`, então qualquer
// render que aconteça antes do `applyModel()` gravaria — e empurraria — o modelo em memória, que naquele
// instante não representa a conta de ninguém. Foi assim que dados de exemplo apareceram numa conta real
// (23/09/2026). Fora do boot completo, o app é só-leitura.
let _bootDone = false;
let _nSaves = 0;
function saveState() {
  if (!_bootDone) return;
  if (++_nSaves % 10 === 0) mclog("gravações locais acumuladas", { n: _nSaves });
  if (window.Store && Store.isAuthed()) Store.saveSnapshot(currentModel());
}
function scheduleSave() { clearTimeout(_saveT); _saveT = setTimeout(saveState, 400); }

// REDE DE PROTEÇÃO DA TELA. Sem isto, uma exceção em qualquer view deixava o usuário preso: o
// `elView.innerHTML` nunca era substituído, a tela "não saía do lugar" e trocar de aba não adiantava
// porque o render quebrava de novo — foi o que aconteceu com uma conciliação em 08/10/2026. Agora o erro
// é mostrado com saídas claras (recomeçar a conciliação / voltar ao início) e o detalhe técnico fica
// visível pra copiar. Também guarda em `state._erro` pra aparecer mesmo se o erro veio de outro caminho.
let _emCrash = false;
function renderView() {
  if (_emCrash) return; // nunca re-entra (um erro dentro da própria tela de erro congelaria o app)
  try {
    const t0 = performance.now();
    renderViewInner();
    const ms = Math.round(performance.now() - t0);
    mcRenderTick(ms, { aba: state.tab, kb: elView ? Math.round(elView.innerHTML.length / 1024) : 0,
      cards: state.imported && state.recon ? state.recon.length : 0,
      nos: document.getElementsByTagName("*").length });
  } catch (e) {
    state._erro = { msg: String((e && e.message) || e), stack: String((e && e.stack) || ""), tela: state.tab, quando: new Date().toISOString() };
    try { console.error("[MeuCaixa] falha ao desenhar a tela", state.tab, e); } catch (_) {}
    _emCrash = true;
    try { if (elView) elView.innerHTML = viewCrash(state._erro); } catch (_) {}
    _emCrash = false;
  }
}
// tela de recuperação: diz o que quebrou e oferece as duas saídas que resolvem na prática
function viewCrash(err) {
  const emRecon = !!(state.imported || (state.recon && state.recon.length));
  return `<div class="card hist-empty" style="text-align:left">
    <h3>${ic("circle-alert", 18)} Algo quebrou ao desenhar esta tela</h3>
    <p style="max-width:62ch;margin:8px 0 0">Seus dados estão a salvo — nada foi apagado e nada foi gravado errado. O que falhou foi só o desenho da tela${emRecon ? ", provavelmente a conciliação em andamento" : ""}.</p>
    <div class="acct-actions" style="margin-top:16px;display:flex;gap:10px;flex-wrap:wrap">
      ${emRecon ? `<button class="mini-btn primary" data-crash-reset-recon>${ic("rotate", 14)} Recomeçar a conciliação</button>` : ""}
      <button class="mini-btn" data-crash-home>${ic("layout", 14)} Voltar ao início</button>
    </div>
    <details style="margin-top:16px"><summary class="card-sub" style="cursor:pointer">Detalhe técnico (copie e mande pro suporte)</summary>
      <pre class="he-sys" style="white-space:pre-wrap;margin-top:8px;font-size:11.5px">${_esc(err.tela + " · " + err.msg + "\n" + err.stack)}</pre>
    </details>
  </div>`;
}
/* ---------- menu lateral: ordem e itens escondidos, por conta (prefs.navOrder / prefs.navHidden) ----------
   O usuário reorganiza e esconde abas em Configurações → "Menu lateral". Esconder só tira o botão do menu: a
   tela continua existindo (atalhos como "ver todas" seguem funcionando) e nenhum dado é tocado. "Configurações"
   não pode ser escondida — é onde se desfaz. Abas de módulo (Imóveis, Relatório, Admin) só aparecem se o
   módulo estiver ligado, escondidas ou não. */
const NAV_PADRAO = ["dashboard", "patrimonial", "imoveis", "temporada", "contas", "transacoes", "conciliacao", "categorias", "historico", "config", "admin"];
function navOrder() {
  const o = ((state.prefs && state.prefs.navOrder) || []).filter((k, i, a) => NAV_PADRAO.includes(k) && a.indexOf(k) === i);
  NAV_PADRAO.forEach((k, i) => { // aba nova (ou nunca ordenada) entra logo depois da vizinha de cima no padrão
    if (o.includes(k)) return;
    let pos = 0; for (let j = i - 1; j >= 0; j--) { const p = o.indexOf(NAV_PADRAO[j]); if (p >= 0) { pos = p + 1; break; } }
    o.splice(pos, 0, k);
  });
  return o;
}
// "Transações" vem escondida em TODA conta (pedido do usuário, 04/12/2026: "bem inútil por enquanto") — a tela
// continua existindo e volta ao menu pelo olho em Configurações. Quem já mexeu no menu tem a lista gravada em
// prefs e ela manda; o padrão só vale enquanto `prefs.navHidden` não existe.
const NAV_OCULTO_PADRAO = ["transacoes"];
function navHidden() { const p = state.prefs && state.prefs.navHidden; return (Array.isArray(p) ? p : NAV_OCULTO_PADRAO).filter((k) => k !== "config" && NAV_PADRAO.includes(k)); }
function navDisponivel(k) { return k === "imoveis" ? imvEnabled() : k === "temporada" ? tmpEnabled() : k === "admin" ? !!state.isAdmin : true; }
function navApply() {
  const nav = document.querySelector(".nav"); if (!nav) return;
  const ordem = navOrder(), hid = new Set(navHidden());
  const atual = [...nav.querySelectorAll(".nav-i[data-tab]")].map((b) => b.dataset.tab);
  if (atual.join("|") !== ordem.filter((k) => atual.includes(k)).join("|")) ordem.forEach((k) => { const b = nav.querySelector(`.nav-i[data-tab="${k}"]`); if (b) nav.appendChild(b); }); // só mexe no DOM se a ordem mudou
  ordem.forEach((k) => { const b = nav.querySelector(`.nav-i[data-tab="${k}"]`); if (b) b.style.display = !hid.has(k) && navDisponivel(k) ? "" : "none"; });
  document.querySelectorAll(".mnav [data-tab]").forEach((b) => { b.style.display = hid.has(b.dataset.tab) ? "none" : ""; });
}
function navEditorHTML() {
  const ordem = navOrder().filter(navDisponivel), hid = new Set(navHidden()), last = ordem.length - 1;
  return `<div class="dash-editor nav-editor">${ordem.map((k, i) => { const off = hid.has(k);
    return `<div class="dash-edit-row${off ? " off" : ""}"><span class="der-txt"><b>${PAGE[k][0]}</b><span>${off ? "escondida — não aparece no menu" : PAGE[k][1]}</span></span>
      ${k === "config" ? `<span class="der-pos">sempre visível</span>` : `<button class="der-vis${off ? " off" : ""}" data-nav-vis="${k}" aria-pressed="${off ? "false" : "true"}">${ic(off ? "eye-off" : "eye", 14)} ${off ? "Escondida" : "Visível"}</button>`}
      <span class="der-moves"><button class="dash-move" data-nav-move="${k}:up" title="Subir" ${i === 0 ? "disabled" : ""}>${ic("chevron-up", 15)}</button><button class="dash-move" data-nav-move="${k}:down" title="Descer" ${i === last ? "disabled" : ""}>${ic("chevron-down", 15)}</button></span></div>`; }).join("")}</div>`;
}
function navMove(k, dir) {
  const ordem = navOrder(), vis = ordem.filter(navDisponivel), i = vis.indexOf(k), alvo = vis[i + (dir === "up" ? -1 : 1)]; if (i < 0 || !alvo) return;
  ordem.splice(ordem.indexOf(k), 1); ordem.splice(ordem.indexOf(alvo) + (dir === "up" ? 0 : 1), 0, k);
  state.prefs.navOrder = ordem; scheduleSave(); renderViewSoon();
}
function navToggle(k) {
  if (k === "config") return; const h = navHidden(), i = h.indexOf(k); if (i >= 0) h.splice(i, 1); else h.push(k);
  state.prefs.navHidden = h; scheduleSave(); renderViewSoon();
}
document.addEventListener("click", (e) => {
  const mv = e.target.closest("[data-nav-move]"); if (mv) { const [k, d] = mv.dataset.navMove.split(":"); navMove(k, d); return; }
  const vs = e.target.closest("[data-nav-vis]"); if (vs) navToggle(vs.dataset.navVis);
});
// zera SÓ o estado transitório da conciliação (nada do modelo é tocado)
function crashResetRecon() {
  state.recon = []; state.imported = false; state.editing = null; state.reconFiles = [];
  state.reconBank = ""; state.reconDone = null; state.assetRecon = null; state.modal = false; state.pop = null;
  state._erro = null; renderView(); renderModal(); renderPop();
}
function renderViewInner() {
  // módulo de imóveis é opcional (flag em Configurações): esconde a aba e cai no dashboard se desligado
  const niEl = document.getElementById("nav-imoveis"); if (niEl) niEl.style.display = imvEnabled() ? "" : "none";
  if (imvEnabled()) { let ch = imvEnsureCategories(); ch = imvLinkOrphanAccounts() || ch; if (ch) scheduleSave(); }
  if (state.tab === "imoveis" && !imvEnabled()) state.tab = "dashboard";
  // relatório de temporada (Airbnb): mesma regra — aba só existe pra conta com a chave ligada
  const ntEl = document.getElementById("nav-temporada"); if (ntEl) ntEl.style.display = tmpEnabled() ? "" : "none";
  if (state.tab === "temporada" && !tmpEnabled()) state.tab = "dashboard";
  navApply(); // ordem e abas escondidas do menu lateral (prefs do usuário)
  document.querySelectorAll("[data-tab]").forEach((b) => b.classList.toggle("on", b.dataset.tab === state.tab));
  const meta = PAGE[state.tab];
  if (elTitle) elTitle.textContent = meta[0];
  if (elSub) elSub.textContent = meta[1];
  // badge de pendentes só vale durante uma sessão de import ativa — senão uma conciliação abandonada
  // (reimportar/sair sem concluir) deixaria o badge aceso pra sempre, mesmo fora da conciliação
  const pend = state.imported ? state.recon.filter((r) => r.status === "pendente").length : 0;
  if (elBadge) { elBadge.textContent = pend; elBadge.style.display = pend ? "grid" : "none"; }
  // barra mobile: "Mais" acende p/ abas fora da barra; espelha o badge de conciliação
  const moreBtn = document.querySelector(".mnav-more");
  if (moreBtn) moreBtn.classList.toggle("on", !["dashboard", "contas", "categorias"].includes(state.tab));
  const mBadge = document.getElementById("mnav-badge");
  if (mBadge) { mBadge.textContent = pend; mBadge.style.display = pend ? "grid" : "none"; }
  // a conciliação de ativos toma a área de conteúdo inteira (como o detalhe de conta), fora do tab
  elView.innerHTML = state.assetRecon ? viewAssetRecon() : VIEWS[state.tab]();
  scheduleSave();
}
function renderModal() {
  elModal.innerHTML = state.modal ? modalHTML() : "";
}

/* handlers */
function openModal() { state.inl = null; state.modal = true; state.modalRecon = false; state.editTx = null; state.modalTipo = "despesa"; state.form = freshForm(); state.acctMenu = null; renderModal(); }
function openEditTx(id) {
  const t = state.tx.find((x) => String(x.id) === String(id)); if (!t) return;
  state.editTx = t.id;
  state.modalTipo = t.tipo === "reembolso" ? "receita" : t.tipo;
  state.form = {
    desc: t.desc || "", valor: fmtNum(Math.abs(t.valor)),
    cat: t.cat || "", sub: t.sub || "", conta: t.conta || "Conta Corrente",
    data: t.iso || TODAY_ISO, origem: t.origem || "Conta Corrente", destino: t.destino || "Investimentos",
    reembolso: t.tipo === "reembolso", imovelId: t.imovelId || "", unidadeId: t.unidadeId || "",
  };
  state.pop = null; state.inl = null; state.modal = true; state.modalRecon = false;
  renderPop(); renderModal();
}
function closeModal() { state.inl = null; state.modal = false; state.modalRecon = false; state.editTx = null; renderModal(); }
function setTipo(k) { state.inl = null; state.modalTipo = k; state.form.cat = ""; state.form.sub = ""; state.form.reembolso = false; state.form.imovelId = ""; state.form.unidadeId = ""; renderModal(); }
function toggleReemb() { state.inl = null; state.form.reembolso = !state.form.reembolso; state.form.cat = ""; state.form.sub = ""; state.form.imovelId = ""; state.form.unidadeId = ""; renderModal(); }
function pickCat(nome) {
  const list = catTree[modalCatTipo()]; // reembolso escolhe na árvore de despesa
  const obj = list.find((c) => c.nome === nome);
  if (state.inl && state.inl.where === "modal") state.inl = null;
  state.form.cat = nome; state.form.sub = (obj && obj.subs[0]) || "";
  if (nome !== IMV_CAT) { state.form.imovelId = ""; state.form.unidadeId = ""; } // imóvel só na categoria de imóvel de renda
  renderModal();
}
function pickSub(s) { state.form.sub = s; renderModal(); }
function updateSaveEnabled() {
  const btn = document.querySelector(".save-tx");
  if (!btn) return;
  const ok = parseValor(state.form.valor) > 0 && (state.modalTipo === "transferencia" || !!state.form.cat);
  btn.disabled = !ok;
}
function saveTx() {
  const v = parseValor(state.form.valor);
  const tipo = state.modalTipo === "receita" && state.form.reembolso ? "reembolso" : state.modalTipo;
  if (v <= 0) return;
  if (tipo !== "transferencia" && !state.form.cat) return;
  if (state.modalRecon) {
    state.recon = [formToRecon(), ...state.recon];
    state.modalRecon = false; state.modal = false; state.editTx = null;
    renderModal(); renderView();
    return;
  }
  const iso = state.form.data || TODAY_ISO;
  const orig = state.editTx ? state.tx.find((t) => t.id === state.editTx) : null;
  const base = { id: state.editTx || Date.now(), data: dataBR(iso), iso, desc: state.form.desc || TIPOS[tipo].label, tipo, status: orig ? orig.status : "pendente" };
  let tx;
  if (tipo === "transferencia") {
    tx = { ...base, origem: state.form.origem || "Conta Corrente", destino: state.form.destino || "Investimentos", valor: v };
  } else {
    const list = tipo === "receita" ? catTree.receita : catTree.despesa;
    const catObj = list.find((c) => c.nome === state.form.cat) || list[0];
    tx = { ...base, cat: catObj.nome, sub: state.form.sub || catObj.subs[0], conta: state.form.conta || "Conta Corrente", valor: tipo === "despesa" ? -Math.abs(v) : Math.abs(v) };
    if (imvEnabled() && state.form.imovelId && tx.cat === IMV_CAT) { tx.imovelId = state.form.imovelId; if (state.form.unidadeId) tx.unidadeId = state.form.unidadeId; }
  }
  if (orig) applyTxToBalance(orig, -1); // reverte o efeito antigo (edição)
  applyTxToBalance(tx, 1);              // aplica o efeito novo no saldo das contas
  state.tx = state.editTx ? state.tx.map((t) => (t.id === state.editTx ? tx : t)) : [tx, ...state.tx];
  sortTx();
  state.editTx = null;
  state.modal = false;
  refreshSideNet();
  renderModal();
  renderView();
}
/* contas */
function refreshSideNet() { const el = document.getElementById("side-net-val"); if (el) el.textContent = fmt(netWorth()); }
function openAcct(nome) {
  state.tab = "contas"; state.acctDetail = nome; state.acctMenu = null; renderView();
  const a = acctByName(nome); // carteira: busca cotações ao abrir (se ainda não tem)
  if (a && a.tipo === "invest" && hasHoldings() && !quotesTs) fetchQuotes().then((ok) => { if (ok) { refreshSideNet(); renderView(); } });
}
function backAcct() { state.acctDetail = null; renderView(); }
// "Conciliar" a partir da página da conta: leva pra aba Conciliação já com a conta escolhida e
// guarda de onde veio (`reconFrom`) pra oferecer o caminho de volta — sem isso o usuário cai numa
// tela que parece desconectada da conta que ele estava olhando.
function startReconFor(nome) {
  if (state.imported && state.reconAccount !== nome) {
    if (!confirm(`Você está no meio de uma conciliação de "${state.reconAccount}".\n\nTrocar para "${nome}" descarta os itens ainda não salvos.`)) return;
    state.recon = []; state.reconFiles = []; state.imported = false; state.editing = null; state.reconBank = "";
  }
  state.reconAccount = nome; state.reconFrom = nome; state.reconDone = null;
  state.tab = "conciliacao"; state.acctDetail = null; state.acctMenu = null; state.assetRecon = null; state.catDetail = null;
  renderView();
}
function toggleAcctMenu(id) { state.acctMenu = state.acctMenu === id ? null : id; renderView(); }
function startEditAcct(id) { const a = acctById(id); if (!a) return; state.acctMenu = null; state.pop = { kind: "acctEdit", id, curName: a.nome, editIcon: acctIconOf(a) }; renderPop(); }
function cancelEditAcct() { state.acctEdit = null; renderView(); }
function saveAcctEditForm(id) {
  const a = acctById(id);
  if (a) {
    const g = (s) => { const el = document.querySelector(`[data-ae="${s}"]`); return el ? el.value : null; };
    a.icon = state.pop.editIcon;
    // nome (propaga pras transações que referenciam por nome)
    const nv = (g("nome") || "").trim();
    if (nv && nv !== a.nome) { const old = a.nome; a.nome = nv; state.tx.forEach((t) => { if (t.conta === old) t.conta = nv; if (t.origem === old) t.origem = nv; if (t.destino === old) t.destino = nv; }); if (state.acctDetail === old) state.acctDetail = nv; }
    // subtítulo
    const sub = g("sub"); if (sub != null) a.sub = sub.trim();
    // saldo inicial (abertura) — re-baseia o saldo atual como no saveAbertura
    const saldoRaw = g("saldo");
    if (saldoRaw != null && saldoRaw.trim() !== "") { const novoAb = parseValor(saldoRaw); a.saldo = Math.round((numOr0(a.saldo) + (novoAb - aberturaAtual(a))) * 100) / 100; }
    // tipo (travado se houver ativos lançados)
    const tipoSel = g("tipo");
    if (tipoSel && !temAtivos(a) && tipoSel !== a.tipo) {
      a.tipo = tipoSel;
      a.grupo = tipoSel === "patrimonio" ? "pat" : "fin";
      if (a.grupo === "pat") { if (a.alocado == null) a.alocado = numOr0(a.saldo); if (a.custo == null) a.custo = 0; }
      else { delete a.alocado; delete a.custo; }
    }
  }
  refreshSideNet(); closePop(); scheduleSave(); renderView();
}
function saveAcctName(id) {
  const inp = document.querySelector(`[data-acct-input="${id}"]`), a = acctById(id);
  if (a && inp) {
    const nv = inp.value.trim();
    if (nv && nv !== a.nome) {
      const old = a.nome; a.nome = nv;
      state.tx.forEach((t) => { if (t.conta === old) t.conta = nv; if (t.origem === old) t.origem = nv; if (t.destino === old) t.destino = nv; });
      if (state.acctDetail === old) state.acctDetail = nv;
    }
  }
  state.acctEdit = null; renderView();
}
function moveAcct(id, dir) {
  const a = acctById(id); if (!a) return;
  const group = accounts.filter((x) => x.grupo === a.grupo && !x.arquivada);
  const pos = group.indexOf(a), swap = dir === "up" ? group[pos - 1] : group[pos + 1];
  if (!swap) return;
  const i = accounts.indexOf(a), j = accounts.indexOf(swap);
  accounts[i] = swap; accounts[j] = a;
  reindexAccounts();
  renderView();
}
// `ordem` é o que o banco guarda (rowsToModel ordena por ele). Mexer só na posição do array não
// persistia nada: no reload a ordem antiga voltava. Reindexa sempre que a lista muda.
function reindexAccounts() { accounts.forEach((a, i) => { a.ordem = i; }); }
function toggleAcctFora(id) { const a = acctById(id); if (a) { if (a.foraTotal) delete a.foraTotal; else a.foraTotal = true; } state.acctMenu = null; renderView(); }
function toggleArchive(id) { const a = acctById(id); if (a) a.arquivada = !a.arquivada; state.acctMenu = null; refreshSideNet(); renderView(); }
/* dashboard */
function moveDash(key, dir) {
  const o = state.dashOrder, i = o.indexOf(key), j = dir === "up" ? i - 1 : i + 1;
  if (j < 0 || j >= o.length) return;
  [o[i], o[j]] = [o[j], o[i]]; renderView();
}
function reorderDash(fromKey, toKey) {
  if (!fromKey || fromKey === toKey) return;
  const o = state.dashOrder;
  o.splice(o.indexOf(fromKey), 1);
  o.splice(o.indexOf(toKey), 0, fromKey);
  renderView();
}
/* drill-down */
function openDrill() { state.drill = { stage: "months" }; renderDrill(); }
function closeDrill() { state.drill = null; renderDrill(); }
function drillMonth(mes) { state.drill = { stage: "split", month: mes }; renderDrill(); }
function drillType(tipo) { state.drill = { ...state.drill, stage: "cats", type: tipo }; renderDrill(); }
function drillBack(to) {
  if (to === "months") state.drill = { stage: "months" };
  else if (to === "split") state.drill = { stage: "split", month: state.drill.month };
  renderDrill();
}

/* ---------- pop-ups (lançamento, nova conta, nova categoria) ---------- */
function renderPop() {
  const el = document.getElementById("pop-root");
  if (!el) return;
  if (!state.pop) { el.innerHTML = ""; return; }
  const p = state.pop;
  let title = "", body = "", foot = "";
  if (p.kind === "tx") {
    const t = state.tx.find((x) => String(x.id) === String(p.id));
    if (!t) { state.pop = null; el.innerHTML = ""; return; }
    title = "Lançamento";
    const linha = (k, v) => `<div class="pop-line"><span>${k}</span><span>${v}</span></div>`;
    body = `<div class="pop-tx-top">${badgeHTML(t.tipo)}<div class="pop-tx-val">${moneyHTML(t.tipo, t.valor, true)}</div></div>
      ${linha("Descrição", t.desc || "—")}
      ${t.tipo === "transferencia" ? linha("De → Para", `${t.origem} → ${t.destino}`) : linha("Categoria", `${t.cat}${t.sub ? " · " + t.sub : ""}`)}
      ${t.tipo !== "transferencia" ? linha("Conta", t.conta || "—") : ""}
      ${linha("Data", t.iso ? t.iso.split("-").reverse().join("/") : t.data)}
      ${linha("Status", t.status)}`;
    foot = p.confirmDel
      ? `<span class="pop-confirm-q">Excluir este lançamento?</span><button class="mini-btn" data-tx-del-cancel>Cancelar</button><button class="pop-danger" data-tx-del-yes="${t.id}">${ic("trash", 15)} Excluir</button>`
      : `<button class="pop-danger" data-tx-del-ask="${t.id}">${ic("trash", 15)} Excluir</button><button class="mini-btn primary" data-tx-edit="${t.id}">${ic("pencil", 15)} Editar</button>`;
  } else if (p.kind === "acctForm") {
    title = "Nova conta";
    body = `<label class="fld"><span class="fld-label">Nome</span><input data-af="nome" placeholder="Ex.: Conta corrente" autocomplete="off"></label>
      <div class="fld-row"><label class="fld"><span class="fld-label">Tipo</span><select data-af="tipo"><option value="banco">Conta / banco</option><option value="invest">Investimento</option><option value="cartao">Cartão de crédito</option><option value="patrimonio">Patrimônio (bem)</option><option value="imovel">Imóvel de renda</option></select></label><label class="fld"><span class="fld-label">Saldo inicial</span><input data-af="saldo" inputmode="decimal" placeholder="0,00" autocomplete="off"></label></div>
      ${tipoHintHTML("banco")}`;
    foot = `<button class="mini-btn primary" data-acct-form-save>Adicionar conta</button><button class="mini-btn" data-pop-close>Cancelar</button>`;
  } else if (p.kind === "tiposHelp") {
    title = "Tipos de conta";
    body = `<div class="tipos-help">${["banco", "cartao", "invest", "patrimonio"].map((k) => `<div class="tipo-help-row"><span class="acct-ic small">${ic(ACCT_ICON[k], 16)}</span><div><div class="tipo-help-name">${TIPO_INFO[k].label}</div><div class="tipo-help-desc">${TIPO_INFO[k].desc}</div></div></div>`).join("")}</div>`;
    foot = `<button class="mini-btn primary" data-pop-close>Entendi</button>`;
  } else if (p.kind === "catForm") {
    title = p.parent ? "Nova subcategoria" : `Nova categoria de ${p.tipo === "receita" ? "receita" : "despesa"}`;
    body = `${p.parent ? `<p class="pop-hint">Dentro de <b>${p.parent}</b></p>` : ""}<label class="fld"><span class="fld-label">Nome</span><input data-cf="nome" placeholder="${p.parent ? "Ex.: Mercado" : "Ex.: Educação"}" autocomplete="off"></label>`;
    foot = `<button class="mini-btn primary" data-cat-form-save>Adicionar</button><button class="mini-btn" data-pop-close>Cancelar</button>`;
  } else if (p.kind === "catTx") {
    const tipo = p.tipo || "despesa", isDesp = tipo === "despesa", cor = isDesp ? "var(--neg)" : "var(--pos)";
    // despesa inclui os reembolsos da categoria (abatem o total, como no byCat/viewCatDetail)
    const list = state.tx.filter((t) => (isDesp ? (t.tipo === "despesa" || t.tipo === "reembolso") : t.tipo === "receita") && t.cat === p.cat && (!p.sub || (t.sub || "Sem subcategoria") === p.sub) && (t.iso || "").slice(0, 7) === p.ym).sort((a, b) => (b.iso || "").localeCompare(a.iso || ""));
    const contrib = (t) => (t.tipo === "reembolso" ? -Math.abs(t.valor) : Math.abs(t.valor));
    const total = list.reduce((s, t) => s + contrib(t), 0);
    title = p.sub ? `${p.cat} · ${p.sub}` : p.cat;
    body = `<div class="pop-cat-head"><span>${ymLabel(p.ym)} · ${list.length} ${list.length === 1 ? "lançamento" : "lançamentos"}</span><b class="num" style="color:${cor}">${fmt(total)}</b></div>
      <div class="pop-cat-list">${list.map((t) => { const reemb = t.tipo === "reembolso"; const rc = reemb ? "var(--pos)" : cor; const rs = reemb ? "+" : (isDesp ? "−" : "+"); return `<div class="mini-row click" data-tx-open="${t.id}"><div class="mini-l"><div><div class="mini-desc">${t.desc}</div><div class="mini-meta">${t.data}${t.sub ? " · " + t.sub : ""}${t.conta ? " · " + t.conta : ""}${reemb ? " · reembolso" : ""}</div></div></div><span class="num" style="color:${rc};font-weight:600">${rs} ${fmtNum(Math.abs(t.valor))}</span></div>`; }).join("") || `<div class="empty-mini">Sem lançamentos.</div>`}</div>`;
    foot = `<button class="mini-btn" data-cat-detail="${tipo}|${p.cat}${p.sub ? "|" + p.sub : ""}">${ic("list", 14)} Ver todos os meses</button>`;
  } else if (p.kind === "catEdit") {
    title = "Editar categoria";
    body = `<label class="fld"><span class="fld-label">Nome</span><input data-ce="nome" value="${attr(p.curName != null ? p.curName : p.nome)}" autocomplete="off"></label>
      <div class="fld"><span class="fld-label">Ícone</span>${iconPicker("data-ce-icon", p.editIcon)}</div>`;
    foot = `<button class="pop-danger" data-cat-del="${p.tipo}|${p.nome}">${ic("archive", 15)} Excluir</button><button class="mini-btn primary" data-cat-rename-save>Salvar</button>`;
  } else if (p.kind === "catDelete") {
    const others = catTree[p.tipo].filter((c) => c.nome !== p.nome);
    title = "Excluir categoria";
    body = others.length
      ? `<p class="pop-hint">Todos os lançamentos de <b>${p.nome}</b> serão transferidos (transbordo).</p><label class="fld"><span class="fld-label">Transferir para a categoria</span><select data-cd="target">${others.map((c) => `<option>${c.nome}</option>`).join("")}</select></label><label class="fld"><span class="fld-label">Subcategoria</span><select data-cd="target-sub">${subOptionsHTML(p.tipo, others[0].nome, "", null)}</select></label>`
      : `<p class="pop-hint">Crie outra categoria de ${p.tipo} antes — os lançamentos precisam de um destino.</p>`;
    foot = others.length
      ? `<button class="mini-btn" data-pop-close>Cancelar</button><button class="pop-danger" data-cat-del-confirm="${p.tipo}|${p.nome}">Excluir e transferir</button>`
      : `<button class="mini-btn" data-pop-close>Entendi</button>`;
  } else if (p.kind === "subEdit") {
    title = "Editar subcategoria";
    const seOpts = catTree[p.tipo].map((c) => `<option${c.nome === p.parent ? " selected" : ""}>${c.nome}</option>`).join("");
    body = `<label class="fld"><span class="fld-label">Nome</span><input data-se="nome" value="${attr(p.sub)}" autocomplete="off"></label><label class="fld"><span class="fld-label">Categoria (mover para)</span><select data-se="parent">${seOpts}</select></label><p class="pop-hint">Trocar a categoria move a subcategoria — e todos os lançamentos dela — para a categoria escolhida.</p>`;
    foot = `<button class="pop-danger" data-sub-del-ask="${p.tipo}|${p.parent}|${p.sub}">${ic("archive", 15)} Excluir</button><button class="mini-btn primary" data-sub-rename-save>Salvar</button>`;
  } else if (p.kind === "subDelete") {
    title = "Excluir subcategoria";
    const catOpts = catTree[p.tipo].map((c) => `<option${c.nome === p.parent ? " selected" : ""}>${c.nome}</option>`).join("");
    body = `<p class="pop-hint">Os lançamentos de <b>${p.sub}</b> (em ${p.parent}) vão para:</p><label class="fld"><span class="fld-label">Categoria</span><select data-sd="cat">${catOpts}</select></label><label class="fld"><span class="fld-label">Subcategoria</span><select data-sd="target">${subOptionsHTML(p.tipo, p.parent, "", p.sub)}</select></label>`;
    foot = `<button class="mini-btn" data-pop-close>Cancelar</button><button class="pop-danger" data-sub-del-confirm="${p.tipo}|${p.parent}|${p.sub}">Excluir e transferir</button>`;
  } else if (p.kind === "acctEdit") {
    const a = acctById(p.id);
    title = "Editar conta";
    const curTipo = p.curTipo != null ? p.curTipo : (a ? a.tipo : "banco");
    const curSub = p.curSub != null ? p.curSub : (a ? a.sub : "");
    const curSaldo = p.curSaldo != null ? p.curSaldo : (a ? numOr0(aberturaAtual(a)).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : "");
    const travaTipo = a && temAtivos(a); // com ativos lançados, o tipo fica travado (classificação depende dele)
    // "dinheiro" foi unificado em "banco"; mantém a opção só se a conta ainda for do tipo antigo
    const tipoLista = [["banco", "Conta / banco"], ["invest", "Investimento"], ["cartao", "Cartão de crédito"], ["patrimonio", "Patrimônio (bem)"]];
    if (curTipo === "dinheiro") tipoLista.splice(1, 0, ["dinheiro", "Dinheiro (legado)"]);
    const tipoOpts = tipoLista.map(([v, l]) => `<option value="${v}"${v === curTipo ? " selected" : ""}>${l}</option>`).join("");
    const cart = a && temAtivos(a);
    const nAtivos = travaTipo ? computePositions(a.id).length : 0;
    // campo Tipo: select normal, OU (com ativos) um campo travado explícito com cadeado
    const tipoField = travaTipo
      ? `<label class="fld"><span class="fld-label">Tipo</span><div class="fld-locked">${ic("invest", 15)}<span>${(TIPO_INFO[curTipo] || TIPO_INFO.invest).label}</span><span class="lock-badge">${ic("lock", 11)} travado</span></div></label>`
      : `<label class="fld"><span class="fld-label">Tipo</span><select data-ae="tipo">${tipoOpts}</select></label>`;
    body = `<label class="fld"><span class="fld-label">Nome</span><input data-ae="nome" value="${attr(p.curName != null ? p.curName : (a ? a.nome : ""))}" autocomplete="off"></label>
      <div class="fld-row">${tipoField}<label class="fld"><span class="fld-label">${cart ? "Caixa inicial" : "Saldo inicial"}</span><input data-ae="saldo" inputmode="decimal" value="${attr(curSaldo)}" autocomplete="off"></label></div>
      ${travaTipo
        ? `<div class="lock-note">${ic("lock", 14)}<div><b>Tipo travado:</b> esta conta é uma carteira com ${nAtivos} ${nAtivos === 1 ? "ativo lançado" : "ativos lançados"}. O tipo <b>Investimento</b> é o que faz os ativos existirem aqui, então não dá pra trocar sem esvaziá-la. Pra mudar o tipo, remova os ativos primeiro (na seção <b>Ativos</b> da conta).</div></div>`
        : tipoHintHTML(curTipo)}
      <label class="fld"><span class="fld-label">Subtítulo</span><input data-ae="sub" value="${attr(curSub)}" placeholder="Ex.: Conta corrente, Reserva…" autocomplete="off"></label>
      <div class="fld"><span class="fld-label">Ícone</span>${iconPicker("data-ae-icon", p.editIcon)}</div>
      <p class="pop-hint">O ${cart ? "caixa" : "saldo"} inicial é o valor antes do 1º lançamento — mudar re-baseia o ${cart ? "caixa" : "saldo"} atual.</p>`;
    foot = `<button class="mini-btn" data-pop-close>Cancelar</button><button class="mini-btn primary" data-acct-edit-save="${p.id}">Salvar</button>`;
  } else if (p.kind === "assetMove") {
    const carteiras = accounts.filter((a) => !a.arquivada && a.tipo === "invest");
    const contaOpts = carteiras.map((a) => `<option value="${attr(a.id)}"${a.id === p.contaId ? " selected" : ""}>${_esc(a.nome)}</option>`).join("");
    const classeOpts = Object.keys(CLASSE_LABEL).map((k) => `<option value="${k}"${k === (p.classe || "acao") ? " selected" : ""}>${CLASSE_LABEL[k]}</option>`).join("");
    const prov = p.tipo === "provento";
    const rfMode = !prov && semCotacaoClasse(p.classe || "acao"); // RF/Caixa: valor único (aporte/resgate)
    title = p.id ? "Editar lançamento" : prov ? "Lançar provento" : rfMode ? "Lançar renda fixa" : "Lançar ativo";
    const valorFields = prov
      ? `<label class="fld"><span class="fld-label">Valor recebido (R$)</span><input data-am="valor" inputmode="decimal" placeholder="0,00" autocomplete="off" value="${attr(p.valor || "")}"></label>`
      : rfMode
      ? `<label class="fld"><span class="fld-label">${p.tipo === "venda" ? "Valor resgatado" : "Valor aplicado"} (R$)</span><input data-am="valor" inputmode="decimal" placeholder="0,00" autocomplete="off" value="${attr(p.valor || "")}"></label>`
      : `<div class="fld-row"><label class="fld"><span class="fld-label">Quantidade</span><input data-am="qtd" inputmode="decimal" placeholder="0" autocomplete="off" value="${attr(p.qtd || "")}"></label><label class="fld"><span class="fld-label">Preço unitário</span><input data-am="preco" inputmode="decimal" placeholder="0,00" autocomplete="off" value="${attr(p.preco || "")}"></label></div>`;
    const tabC = rfMode ? "Aporte" : "Compra", tabV = rfMode ? "Resgate" : "Venda";
    body = `<div class="am-tipo">
        <button type="button" class="am-tab ${(p.tipo || "compra") === "compra" ? "on" : ""}" data-am-tipo="compra">${tabC}</button>
        <button type="button" class="am-tab ${p.tipo === "venda" ? "on" : ""}" data-am-tipo="venda">${tabV}</button>
        ${rfMode ? "" : `<button type="button" class="am-tab ${prov ? "on" : ""}" data-am-tipo="provento">Provento</button>`}
      </div>
      <div class="fld-row"><label class="fld"><span class="fld-label">Carteira</span><select data-am="conta">${contaOpts}</select></label><label class="fld"><span class="fld-label">Data</span><input type="date" data-am="data" value="${attr(p.data || TODAY_ISO)}"></label></div>
      <div class="fld-row"><label class="fld"><span class="fld-label">${rfMode ? "Nome/Título" : "Ticker"}</span><input data-am="ticker" placeholder="${rfMode ? "Ex.: CDB BTG 2028" : "Ex.: HGLG11"}" autocomplete="off"${rfMode ? "" : ` style="text-transform:uppercase"`} value="${attr(p.ticker || "")}"></label><label class="fld"><span class="fld-label">Classe</span><select data-am="classe">${classeOpts}</select></label></div>
      ${rfMode ? "" : `<label class="fld"><span class="fld-label">Nome (opcional)</span><input data-am="nome" placeholder="Ex.: CSHG Logística" autocomplete="off" value="${attr(p.nome || "")}"></label>`}
      ${valorFields}
      <p class="pop-hint">${prov ? "Dividendo/JCP/rendimento recebido nesta posição. Entra no caixa da corretora e aparece nos proventos da Visão patrimonial." : rfMode ? "Renda fixa não tem cotação de bolsa: registre os aportes/resgates e atualize o valor atual à mão (botão “Atualizar valor” no ativo)." : "O preço médio é calculado pelo sistema a partir dos seus lançamentos."}</p>`;
    foot = p.id
      ? `<button class="pop-danger" data-inv-del="${attr(p.id)}">${ic("archive", 15)} Excluir</button><button class="mini-btn primary" data-inv-save>Salvar</button>`
      : `<button class="mini-btn" data-pop-close>Cancelar</button><button class="mini-btn primary" data-inv-save>Salvar lançamento</button>`;
  } else if (p.kind === "assetMoves") {
    const a = acctById(p.contaId);
    title = a ? a.nome : "Lançamentos";
    const moves = assetMoves.filter((m) => m.contaId === p.contaId).slice().sort((x, y) => String(y.iso || "").localeCompare(String(x.iso || "")));
    body = `<div class="pop-cat-list">${moves.map((m) => {
      const prov = m.tipo === "provento", venda = m.tipo === "venda", cor = prov || venda ? "var(--pos)" : "var(--neg)";
      const total = numOr0(m.qtd) * numOr0(m.preco);
      const label = prov ? "Provento" : venda ? "Venda" : "Compra";
      const qm = (Math.round(numOr0(m.qtd) * 1e6) / 1e6).toLocaleString("pt-BR", { maximumFractionDigits: 6 });
      const meta = prov ? (numOr0(m.qtd) > 1 ? `${qm} cotas` : "recebido") : `${qm} × ${fmtNum(m.preco)}`;
      return `<div class="mini-row"><div class="mini-l"><div><div class="mini-desc">${label} · ${_esc(m.ticker || "?")}</div><div class="mini-meta">${m.iso ? dataBR(m.iso) : "—"} · ${meta}</div></div></div><div class="inv-move-r"><span class="num" style="color:${cor};font-weight:600">${fmtNum(total)}</span><button class="pop-danger sm" data-inv-del="${attr(m.id)}" title="Excluir">${ic("archive", 14)}</button></div></div>`;
    }).join("") || `<div class="empty-mini">Sem lançamentos.</div>`}</div>`;
    foot = `<button class="mini-btn primary" data-inv-add="${attr(p.contaId)}">${ic("plus", 14)} Novo lançamento</button>`;
  } else if (p.kind === "confirmAssetDel") {
    const tk = p.ticker;
    const n = assetMoves.filter((m) => m.contaId === p.contaId && String(m.ticker || "").toUpperCase() === tk).length;
    const pos = computePositions(p.contaId).find((x) => x.ticker === tk);
    title = "Excluir ativo";
    body = `<p class="confirm-lead">${ic("archive", 18)} Excluir <b>${_esc(tk)}</b> desta carteira?</p>
      <p class="pop-hint">Isso remove <b>${n} ${n === 1 ? "movimentação" : "movimentações"}</b> (compras/vendas) que formam a posição.${pos ? ` A posição de <b>${(Math.round(pos.qtd * 1e6) / 1e6).toLocaleString("pt-BR", { maximumFractionDigits: 6 })} un</b> (valor ${fmt(pos.valor)}) deixa de existir e o <b>caixa</b> e o <b>patrimônio</b> da conta são recalculados.` : ""} Não dá pra desfazer — mas você pode lançar de novo.</p>`;
    foot = `<button class="mini-btn" data-pop-close>Cancelar</button><button class="pop-danger" data-asset-del-confirm="${attr(p.contaId + "|" + tk)}">${ic("archive", 15)} Excluir ativo</button>`;
  } else if (p.kind === "confirmMoveDel") {
    const m = assetMoves.find((x) => String(x.id) === String(p.id));
    const venda = m && m.tipo === "venda";
    title = "Excluir lançamento";
    body = `<p class="confirm-lead">${ic("archive", 18)} Excluir esta ${venda ? "venda" : "compra"}${m ? ` de <b>${_esc(m.ticker || "?")}</b>` : ""}?</p>
      <p class="pop-hint">${m ? `${(Math.round(numOr0(m.qtd) * 1e6) / 1e6).toLocaleString("pt-BR", { maximumFractionDigits: 6 })} × ${fmtNum(m.preco)} em ${m.iso ? dataFullBR(m.iso) : "—"}. ` : ""}O preço médio e a quantidade da posição serão recalculados sem este lançamento.</p>`;
    foot = `<button class="mini-btn" data-pop-close>Cancelar</button><button class="pop-danger" data-move-del-confirm="${attr(p.id)}">${ic("archive", 15)} Excluir</button>`;
  } else if (p.kind === "assetImport") {
    // só estados de leitura/erro — a lista (cards editáveis) é a TELA viewAssetRecon
    title = "Importar da B3";
    if (p.error) {
      body = `<p class="confirm-lead">${ic("circle-alert", 18)} ${_esc(p.error)}</p><p class="pop-hint">Na área do investidor da B3, o jeito mais completo é o relatório de <b>Movimentação em Excel (.xlsx)</b> — traz todo o histórico de compras, vendas e proventos. Também aceito PDF: <b>Extrato de Negociação - Detalhe</b> (compras/vendas) e <b>Extrato de Movimentação</b> (proventos; o PDF não distingue compra/venda nas liquidações).</p>`;
      foot = `<button class="mini-btn primary" data-pop-close>Entendi</button>`;
    } else {
      body = `<div class="ai-loading">${ic("rotate", 18)} Lendo <b>${_esc(p.fileName || "")}</b>… isso pode levar alguns segundos.</div>`;
      foot = `<button class="mini-btn" data-pop-close>Cancelar</button>`;
    }
  } else if (p.kind === "rfVal") {
    title = "Valor atual · " + _esc(p.ticker);
    const pos = computePositions(p.contaId).find((x) => x.ticker === p.ticker);
    body = `<p class="pop-hint">Quanto essa aplicação vale hoje (marcação à mão). Aplicado: <b>${pos ? fmt(pos.investido) : "—"}</b> — a diferença vira o rendimento.</p>
      <div class="fld-row"><label class="fld"><span class="fld-label">Valor atual (R$)</span><input data-rfv="valor" inputmode="decimal" placeholder="0,00" autocomplete="off" value="${attr(p.valor || "")}"></label><label class="fld"><span class="fld-label">Data</span><input type="date" data-rfv="data" value="${attr(p.iso || TODAY_ISO)}"></label></div>`;
    foot = `<button class="mini-btn" data-pop-close>Cancelar</button><button class="mini-btn primary" data-rfval-save>Salvar</button>`;
  } else if (p.kind === "assetTag") {
    title = "Classificar " + _esc(p.ticker);
    const objOpts = OBJETIVOS.map((o) => `<option value="${o.key}"${o.key === p.objetivo ? " selected" : ""}>${o.label}</option>`).join("");
    const setores = [...new Set(Object.values(assetTagsAll()).map((t) => t.setor).filter(Boolean))];
    const segs = [...new Set(Object.values(assetTagsAll()).map((t) => t.segmento).filter(Boolean))];
    body = `<p class="pop-hint">O <b>objetivo/liquidez</b> é independente da classe (ex.: um ETF pode contar como Caixa). Alimenta a visão de liquidez e as pizzas de composição.</p>
      <label class="fld"><span class="fld-label">Objetivo / liquidez</span><select data-tag="objetivo">${objOpts}</select></label>
      <div class="fld-row"><label class="fld"><span class="fld-label">Setor</span><input data-tag="setor" list="tag-setores" placeholder="Ex.: Financeiro" autocomplete="off" value="${attr(p.setor || "")}"></label><label class="fld"><span class="fld-label">Segmento</span><input data-tag="segmento" list="tag-segs" placeholder="Ex.: Logística" autocomplete="off" value="${attr(p.segmento || "")}"></label></div>
      <datalist id="tag-setores">${setores.map((s) => `<option value="${attr(s)}">`).join("")}</datalist>
      <datalist id="tag-segs">${segs.map((s) => `<option value="${attr(s)}">`).join("")}</datalist>
      <p class="pop-hint">A classificação vale pro ticker em todas as carteiras.</p>`;
    foot = `<button class="mini-btn" data-pop-close>Cancelar</button><button class="mini-btn primary" data-assettag-save>Salvar</button>`;
  } else if (p.kind === "abertura") {
    const a = acctByName(p.nome), cart = temAtivos(a);
    title = cart ? "Caixa inicial" : "Saldo inicial";
    body = `<p class="pop-hint">Valor da conta <b>antes do primeiro lançamento</b>. Ajuste se o histórico importado estiver incompleto — assim a reconstrução para de mostrar mês com saldo negativo. Mudar isso re-baseia o saldo atual (sobe/desce tudo junto).</p>
      <label class="fld"><span class="fld-label">${cart ? "Caixa inicial" : "Saldo inicial"}</span><input data-abertura-inp inputmode="decimal" value="${attr(p.cur != null ? p.cur : "")}" autocomplete="off"></label>`;
    foot = `<button class="mini-btn" data-pop-close>Cancelar</button><button class="mini-btn primary" data-abertura-save="${attr(p.nome)}">Salvar</button>`;
  } else if (p.kind === "metas") {
    const m = patMetas();
    title = "Metas de alocação";
    body = `<p class="pop-hint">Percentual-alvo de cada classe sobre o patrimônio bruto. Não precisa somar 100%.</p>
      ${PAT_CLASSES.map((c) => `<label class="fld fld-inline"><span class="fld-label"><span class="pat-dot" style="background:${c.cor}"></span>${c.label}</span><input data-meta="${c.key}" inputmode="decimal" placeholder="0" autocomplete="off" value="${attr(m[c.key] != null ? m[c.key] : "")}"><span class="fld-suffix">%</span></label>`).join("")}`;
    foot = `<button class="mini-btn" data-pop-close>Cancelar</button><button class="mini-btn primary" data-metas-save>Salvar metas</button>`;
  } else if (p.kind === "premissas") {
    const pr = patPrem();
    title = "Premissas (IPCA / CDI)";
    body = `<p class="pop-hint">Índices acumulados nos últimos 12 meses (%). Usados pra calcular retorno real e excesso sobre o CDI.</p>
      <div class="fld-row"><label class="fld"><span class="fld-label">IPCA 12m</span><input data-prem="ipca" inputmode="decimal" placeholder="0,0" autocomplete="off" value="${attr(pr.ipca != null ? pr.ipca : "")}"></label><label class="fld"><span class="fld-label">CDI 12m</span><input data-prem="cdi" inputmode="decimal" placeholder="0,0" autocomplete="off" value="${attr(pr.cdi != null ? pr.cdi : "")}"></label></div>`;
    foot = `<button class="mini-btn" data-pop-close>Cancelar</button><button class="mini-btn primary" data-prem-save>Salvar</button>`;
  } else if (p.kind === "confirmImport") {
    title = "Importar backup";
    body = `<p class="confirm-lead">${ic("upload", 18)} Restaurar este backup?</p>
      <p class="pop-hint">O arquivo tem <b>${p.nAcc} ${p.nAcc === 1 ? "conta" : "contas"}</b> · <b>${p.nCat} categorias</b> · <b>${p.nTx.toLocaleString("pt-BR")} ${p.nTx === 1 ? "lançamento" : "lançamentos"}</b>${p.nAsset ? ` · <b>${p.nAsset} ${p.nAsset === 1 ? "movimento de ativo" : "movimentos de ativos"}</b>` : ""}${p.nImov ? ` · <b>${p.nImov} ${p.nImov === 1 ? "imóvel" : "imóveis"}</b>` : ""}.</p>
      <div class="lock-note">${ic("circle-alert", 14)}<div><b>Substitui todos os seus dados atuais</b> por este backup (sincroniza em todos os aparelhos). Se quiser guardar o que tem hoje, exporte antes.</div></div>`;
    foot = `<button class="mini-btn" data-pop-close>Cancelar</button><button class="pop-danger" data-import-confirm>${ic("upload", 15)} Substituir pelos dados do arquivo</button>`;
  } else if (p.kind === "confirmClearDemo") {
    title = "Zerar dados de exemplo";
    body = `<p class="confirm-lead">${ic("trash", 18)} Começar do zero?</p>
      <p class="pop-hint">Remove todas as contas e lançamentos <b>de exemplo</b> e deixa um começo limpo: duas contas zeradas (Conta Corrente e Carteira) e as categorias padrão, prontas pra você lançar os <b>seus</b> números.</p>`;
    foot = `<button class="mini-btn" data-pop-close>Cancelar</button><button class="pop-danger" data-clear-demo-confirm>${ic("trash", 15)} Zerar e começar</button>`;
  } else if (p.kind === "reconSplit") {
    title = "Dividir em vários lançamentos";
    const catList = p.tipo === "receita" ? catTree.receita : catTree.despesa;
    const partsHTML = p.parts.map((part, idx) => {
      const cur = catList.find((c) => c.nome === part.cat);
      const subs = cur ? cur.subs : [];
      return `<div class="sp-part"><div class="sp-part-head"><span>Parte ${idx + 1}</span>${p.parts.length > 2 ? `<button class="sp-del" data-sp-del="${idx}" title="Remover">${ic("x", 13)}</button>` : ""}</div>
        <div class="sp-row"><div class="sp-val-wrap"><span>R$</span><input data-sp="${idx}|valor" value="${attr(part.valor)}" inputmode="decimal" placeholder="0,00"></div><select data-sp="${idx}|conta">${acctOptions(part.conta)}</select></div>
        <div class="sp-row"><select data-sp="${idx}|cat">${catList.map((c) => `<option value="${attr(c.nome)}" ${c.nome === part.cat ? "selected" : ""}>${_esc(c.nome)}</option>`).join("")}<option value="__new__">＋ Nova categoria…</option></select><select data-sp="${idx}|sub">${["", ...subs].map((s) => `<option value="${attr(s)}" ${s === (part.sub || "") ? "selected" : ""}>${s ? _esc(s) : "— sem subcategoria —"}</option>`).join("")}${cur ? `<option value="__new__">＋ Nova subcategoria…</option>` : ""}</select></div>
        ${inlIs("sp:" + idx) ? inlNewHTML("sp:" + idx, state.inl.level, part.cat) : ""}
        ${imvSplitFieldHTML(idx, part)}</div>`;
    }).join("");
    body = `<div class="sp-orig">Dividindo <b>${_esc(p.raw || "lançamento")}</b> · <b class="num">${fmtNum(p.total)}</b></div>
      <div class="sp-parts">${partsHTML}</div>
      <button class="sp-add" data-sp-add>${ic("plus", 14)} Adicionar parte</button>
      <div data-sp-sum>${reconSplitSumHTML()}</div>`;
    foot = `<button class="mini-btn" data-pop-close>Cancelar</button><button class="mini-btn primary" data-sp-commit ${reconSplitSumInfo().ok ? "" : "disabled"}>${ic("check", 15)} Dividir</button>`;
  } else if (p.kind === "importErr") {
    title = "Importar backup";
    body = `<p class="confirm-lead">${ic("circle-alert", 18)} Não consegui ler este arquivo.</p>
      <p class="pop-hint">Escolha um arquivo <b>.json</b> exportado pelo próprio Meu Caixa (botão “Exportar backup”). Ele precisa ter contas, categorias e lançamentos.</p>`;
    foot = `<button class="mini-btn primary" data-pop-close>Entendi</button>`;
  }
  const wide = (p.kind === "assetImport" || p.kind === "reconSplit") ? " wide" : "";
  el.innerHTML = `<div class="overlay" id="pop-overlay"><div class="modal pop-modal${wide}"><div class="modal-head"><h3>${title}</h3><button class="x" data-pop-close>${ic("x", 18)}</button></div><div class="pop-body">${body}</div>${foot ? `<div class="pop-foot">${foot}</div>` : ""}</div></div>`;
  if (p.kind !== "assetImport" && p.kind !== "reconSplit") { const first = el.querySelector("input"); if (first) first.focus(); }
}
function closePop() { if (state.inl && state.inl.where.startsWith("sp:")) state.inl = null; state.pop = null; renderPop(); }
function openTxPop(id) { state.pop = { kind: "tx", id: String(id) }; renderPop(); }
function delTx(id) { const t = state.tx.find((x) => String(x.id) === String(id)); if (t) applyTxToBalance(t, -1); state.tx = state.tx.filter((x) => String(x.id) !== String(id)); refreshSideNet(); closePop(); renderView(); }
function openAcctForm() { state.pop = { kind: "acctForm" }; renderPop(); }
function saveAcctForm() {
  const g = (s) => document.querySelector(`[data-af="${s}"]`);
  const nome = g("nome").value.trim(); if (!nome) { g("nome").focus(); return; }
  const tipo = g("tipo").value, saldo = parseValor(g("saldo").value);
  const grupo = (tipo === "patrimonio" || tipo === "imovel") ? "pat" : "fin";
  const sub = { invest: "Investimento", cartao: "Cartão", patrimonio: "Patrimônio", imovel: "Imóvel de renda", dinheiro: "Dinheiro", banco: "Conta" }[tipo];
  const o = { id: (tipo === "imovel" ? "imv" : "u") + Date.now(), nome, sub, tipo, saldo, grupo, arquivada: false };
  if (grupo === "pat") { o.alocado = saldo; o.custo = 0; }
  accounts.push(o); reindexAccounts();
  if (tipo === "imovel") { imvData().enabled = true; imvLinkOrphanAccounts(); } // conta de imóvel também vira um imóvel no módulo
  refreshSideNet(); closePop(); renderView();
}
// saldo/caixa inicial da conta (abertura) — editar re-baseia o saldo pra fechar mês negativo
function openAbertura(nome) {
  const a = acctByName(nome); if (!a) return;
  const cur = aberturaAtual(a).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  state.pop = { kind: "abertura", nome, cur };
  renderPop();
}
function saveAbertura(nome) {
  const a = acctByName(nome); if (!a) return;
  const inp = document.querySelector("[data-abertura-inp]");
  const novo = parseValor(inp ? inp.value : "");
  const delta = novo - aberturaAtual(a);
  a.saldo = Math.round((numOr0(a.saldo) + delta) * 100) / 100; // re-baseia: sobe/desce a reconstrução toda
  refreshSideNet(); closePop(); scheduleSave(); renderView();
}
/* ---------- visão patrimonial: metas de alocação e premissas ---------- */
function openMetas() { state.pop = { kind: "metas" }; renderPop(); }
function saveMetas() {
  const m = {};
  PAT_CLASSES.forEach((c) => { const el = document.querySelector(`[data-meta="${c.key}"]`); const v = parseValor(el ? el.value : ""); if (v) m[c.key] = v; });
  state.prefs.patMetas = m; closePop(); scheduleSave(); renderView();
}
function openPremissas() { state.pop = { kind: "premissas" }; renderPop(); }
function savePremissas() {
  const g = (s) => { const el = document.querySelector(`[data-prem="${s}"]`); return parseValor(el ? el.value : ""); };
  state.prefs.patPremissas = { ipca: g("ipca"), cdi: g("cdi") }; closePop(); scheduleSave(); renderView();
}
/* ---------- investimentos: ações ---------- */
function invDefaultConta() { const c = accounts.filter((a) => !a.arquivada && a.tipo === "invest"); return c[0] ? c[0].id : null; }
function openAssetMove(contaId) { state.pop = { kind: "assetMove", contaId: contaId || invDefaultConta(), tipo: "compra", data: TODAY_ISO }; renderPop(); }
function openAssetMoves(contaId) { state.pop = { kind: "assetMoves", contaId }; renderPop(); }
// comprar mais / vender A PARTIR de uma posição já existente: abre o modal já com o ticker/classe/nome
function openAssetMoveFor(contaId, ticker, classe, tipo) {
  const tk = String(ticker || "").toUpperCase();
  const ex = assetMoves.find((m) => m.contaId === contaId && String(m.ticker || "").toUpperCase() === tk);
  const t = tipo === "venda" || tipo === "provento" ? tipo : "compra";
  state.pop = { kind: "assetMove", contaId, tipo: t, data: TODAY_ISO, ticker: tk, classe: classe || (ex && ex.classe) || "acao", nome: (ex && ex.nome) || "" };
  renderPop();
}
// excluir o ATIVO inteiro (todas as movimentações do ticker naquela conta) — com confirmação (tarefa 2)
function openAssetDelConfirm(contaId, ticker) { state.pop = { kind: "confirmAssetDel", contaId, ticker: String(ticker || "").toUpperCase() }; renderPop(); }
function confirmAssetDel(contaId, ticker) {
  const tk = String(ticker || "").toUpperCase();
  for (let i = assetMoves.length - 1; i >= 0; i--) { const m = assetMoves[i]; if (m.contaId === contaId && String(m.ticker || "").toUpperCase() === tk) assetMoves.splice(i, 1); }
  if (state.invExpand) delete state.invExpand[`${contaId}|${tk}`];
  refreshSideNet(); closePop(); scheduleSave(); renderView();
}
// excluir UMA movimentação (compra/venda) — também com confirmação, pois recalcula PM/qtd da posição
function openMoveDelConfirm(id) { if (assetMoves.some((m) => String(m.id) === String(id))) { state.pop = { kind: "confirmMoveDel", id: String(id) }; renderPop(); } }
// classificar ativo (objetivo/liquidez + setor + segmento) — guardado por ticker em prefs
function openAssetTag(contaId, ticker, classe) {
  const tk = String(ticker || "").toUpperCase();
  const t = assetTag(tk, classe);
  state.pop = { kind: "assetTag", contaId, ticker: tk, classe, objetivo: t.objetivo, setor: t.setor, segmento: t.segmento };
  renderPop();
}
function saveAssetTag() {
  const p = state.pop; if (!p || p.kind !== "assetTag") return;
  const g = (s) => { const el = document.querySelector(`[data-tag="${s}"]`); return el ? el.value : ""; };
  setAssetTag(p.ticker, { objetivo: g("objetivo"), setor: g("setor"), segmento: g("segmento") });
  closePop(); scheduleSave(); renderView();
}
/* ---------- importar ativos da B3 (Negociação/Movimentação; roda na aba Conciliação, sem escolher conta) ---------- */
// escolhe o arquivo (PDF/Excel), lê e abre a TELA de conciliação de ativos com o de-para instituição→conta.
// Não recebe conta: o arquivo da B3 traz VÁRIAS corretoras (coluna "Instituição") — o mapa é montado depois.
function b3ImportPick() {
  const inp = document.createElement("input");
  inp.type = "file"; inp.accept = ".pdf,.xlsx,application/pdf";
  // o input PRECISA estar no DOM: um <input> solto tem o click()/change engolidos na 1ª vez em alguns
  // navegadores (Safari/iOS) — por isso "só funcionava na 2ª vez". Some depois de escolher.
  inp.style.display = "none"; document.body.appendChild(inp);
  inp.onchange = async () => {
    const f = inp.files && inp.files[0]; inp.remove(); if (!f) return;
    state.pop = { kind: "assetImport", loading: true, fileName: f.name };
    renderPop();
    try {
      const { kind, moves } = await parseB3File(f);
      if (!state.pop || state.pop.kind !== "assetImport") return; // usuário fechou
      if (!kind) { state.pop.loading = false; state.pop.error = "Não reconheci este arquivo. Use o PDF de Negociação/Movimentação ou o Excel (.xlsx) de Movimentação da B3."; renderPop(); return; }
      if (!moves.length) { state.pop.loading = false; state.pop.error = "Não encontrei compras/vendas nem proventos neste arquivo."; renderPop(); return; }
      openAssetRecon(kind, f.name, moves); // abre a tela de conciliação (de-para + cards editáveis)
    } catch (e) {
      if (state.pop && state.pop.kind === "assetImport") { state.pop.loading = false; state.pop.error = "Falha ao ler o arquivo: " + String(e).slice(0, 120); renderPop(); }
    }
  };
  inp.click();
}
// conta invest cujo nome bate com a corretora (pré-preenche o de-para). Ex.: conta "Carteira BTG" → "BTG Pactual".
const b3AcctForBroker = (broker) => (accounts.find((a) => !a.arquivada && a.tipo === "invest" && b3Broker(a.nome) === broker) || {}).id || "";
// abre a TELA de conciliação de ativos (página cheia): monta os brokers distintos + o mapa broker→conta.
function openAssetRecon(kind, fileName, moves) {
  const counts = {}, order = [];
  moves.forEach((m) => { const b = m.broker || "Instituição não identificada"; if (!(b in counts)) { counts[b] = 0; order.push(b); } counts[b]++; });
  const brokerMap = {}; order.forEach((b) => { brokerMap[b] = b3AcctForBroker(b); });
  const rows = moves.map((m, i) => Object.assign({ id: "ar" + i, status: "pendente", broker: m.broker || "Instituição não identificada" }, m));
  state.assetRecon = { kind, fileName, rows, brokers: order.map((b) => ({ key: b, count: counts[b] })), brokerMap };
  state.arCollapsed = {}; state.arPage = {}; // colapso e paginação por corretora na lista da conciliação
  assetReconDedupAll();
  state.editing = null; closePop(); renderView();
}
// aceita todos os pendentes (com conta mapeada) de UMA corretora
function assetReconAcceptBroker(broker) {
  const ar = state.assetRecon; if (!ar) return;
  ar.rows.forEach((r) => { if (r.broker === broker && r.status === "pendente" && r.contaId) r.status = "conciliado"; });
  state.editing = null; renderView();
}
function assetReconToggleGroup(broker) { state.arCollapsed = state.arCollapsed || {}; state.arCollapsed[broker] = !state.arCollapsed[broker]; renderViewSoon(); }
function assetReconMoreGroup(broker) { state.arPage = state.arPage || {}; state.arPage[broker] = (state.arPage[broker] || 30) + 30; renderViewSoon(); }
// (re)calcula, por linha: a conta destino (via broker→conta) e se já existe naquela conta (dedup). Chamado ao
// abrir e a cada mudança do mapa — não roda a cada render (senão apagaria aceitar/ignorar manuais).
function assetReconDedupAll(onlyBroker) {
  const ar = state.assetRecon; if (!ar) return;
  const up = (s) => String(s || "").toUpperCase();
  ar.rows.forEach((r) => {
    if (onlyBroker && r.broker !== onlyBroker) return;
    const conta = ar.brokerMap[r.broker] || ""; r.contaId = conta;
    r.dup = !!(conta && assetMoves.some((x) => x.contaId === conta && up(x.ticker) === up(r.ticker) && (x.iso || "") === (r.iso || "") && x.tipo === r.tipo
      && (r.tipo === "provento" ? Math.abs(numOr0(x.qtd) * numOr0(x.preco) - numOr0(r.valor)) < 0.01
        : Math.abs(numOr0(x.qtd) - numOr0(r.qtd)) < 1e-6 && Math.abs(numOr0(x.preco) - numOr0(r.preco)) < 0.01)));
    r.status = r.dup ? "ignorado" : "pendente";
  });
}
// muda o destino de uma corretora no de-para. "__new__" = criar uma carteira nova já com o nome da corretora.
function assetReconSetBroker(broker, contaId) {
  const ar = state.assetRecon; if (!ar) return;
  if (contaId === "__new__") { contaId = createInvestAccount(broker); scheduleSave(); }
  ar.brokerMap[broker] = contaId;
  assetReconDedupAll(broker); state.editing = null; renderViewSoon();
}
// cria uma conta tipo investimento na hora (usada pelo de-para "criar carteira")
function createInvestAccount(nome) {
  const o = { id: "u" + Date.now(), nome: String(nome || "Nova carteira").trim(), sub: "Investimento", tipo: "invest", saldo: 0, grupo: "fin", arquivada: false, icon: "invest" };
  accounts.push(o); reindexAccounts(); refreshSideNet(); return o.id;
}
// projeção por CONTA mapeada: 4 totais (caixa·aplicado·mercado·total) + posição por ticker (atual→projetada).
// Conta TODOS os lançamentos NÃO-IGNORADOS (pendentes + aceitos) — igual ao saldo projetado da conciliação de
// extrato: aparece por padrão ao importar; só o ✕ (ignorar/já existe) tira do cálculo. Injeta os pseudo-
// movimentos no ledger, calcula e desfaz (não vaza).
function assetReconProjByConta() {
  const ar = state.assetRecon; if (!ar) return [];
  const contam = ar.rows.filter((r) => r.status !== "ignorado" && r.contaId);
  const contaIds = [...new Set(contam.map((r) => r.contaId))];
  return contaIds.map((cid) => {
    const a = acctById(cid); if (!a) return null;
    const meus = contam.filter((r) => r.contaId === cid);
    const pos = {};
    computePositions(cid).forEach((p) => { pos[p.ticker] = { ticker: p.ticker, atual: p.qtd, proj: p.qtd, isRF: p.isRF }; });
    meus.filter((r) => r.tipo !== "provento").forEach((r) => {
      const o = pos[r.ticker] || (pos[r.ticker] = { ticker: r.ticker, atual: 0, proj: 0, isRF: semCotacaoClasse(r.classe) });
      o.proj += (r.tipo === "venda" ? -1 : 1) * numOr0(r.qtd);
    });
    const posArr = Object.values(pos).filter((o) => Math.abs(o.proj) > 1e-9 || Math.abs(o.atual) > 1e-9).sort((a, b) => String(a.ticker).localeCompare(b.ticker));
    const n0 = assetMoves.length;
    meus.forEach((r, i) => assetMoves.push(r.tipo === "provento"
      ? Object.assign({ id: "__proj" + i, contaId: cid, iso: r.iso, ticker: r.ticker, classe: r.classe, tipo: "provento" }, provStore(r.valor, r.qtd))
      : { id: "__proj" + i, contaId: cid, iso: r.iso, ticker: r.ticker, classe: r.classe, tipo: r.tipo, qtd: numOr0(r.qtd), preco: numOr0(r.preco) }));
    const totals = { caixa: carteiraCaixa(a), aplicado: computePositions(cid).reduce((s, p) => s + p.investido, 0), mercado: invInvestido(a), total: acctTotal(a) };
    assetMoves.length = n0;
    const provs = meus.filter((r) => r.tipo === "provento");
    return { conta: a, totals, posArr, nProv: provs.length, provTot: provs.reduce((s, r) => s + numOr0(r.valor), 0), nTrade: meus.length - provs.length };
  }).filter(Boolean);
}
function assetReconEdit(id) { state.editing = state.editing === id ? null : id; renderViewSoon(); }
function assetReconAccept(id) {
  const ar = state.assetRecon; if (!ar) return;
  const r = ar.rows.find((x) => x.id === id); if (!r) return;
  if (state.editing === id) { // salvando a edição
    const scope = document.querySelector(`[data-ar-id="${id}"]`);
    const val = (f) => { const el = scope && scope.querySelector(`[data-arf="${f}"]`); return el ? el.value : null; };
    const tipo = val("tipo"); if (tipo) r.tipo = tipo;
    const dt = val("data"); if (dt != null) r.iso = dt;
    const tk = val("ticker"); if (tk != null) r.ticker = tk.trim().toUpperCase();
    const cl = val("classe"); if (cl) r.classe = cl;
    if (r.tipo === "provento") { const v = val("valor"); if (v != null) r.valor = parseValor(v); }
    else { const q = val("qtd"); if (q != null) r.qtd = parseValor(q); const p = val("preco"); if (p != null) r.preco = parseValor(p); }
    state.editing = null;
  }
  r.status = r.contaId ? "conciliado" : "pendente"; renderView(); // sem conta mapeada não dá pra aceitar
}
function assetReconIgnore(id) { const r = state.assetRecon.rows.find((x) => x.id === id); if (r) r.status = "ignorado"; state.editing = null; renderViewSoon(); }
function assetReconReactivate(id) { const r = state.assetRecon.rows.find((x) => x.id === id); if (r) r.status = "pendente"; state.editing = null; renderViewSoon(); }
function assetReconAcceptAll() { state.assetRecon.rows.forEach((r) => { if (r.status === "pendente" && r.contaId) r.status = "conciliado"; }); state.editing = null; renderViewSoon(); }
// provento → {qtd, preco} guardados no ledger. Guardamos a QUANTIDADE de ativos que gerou o provento
// (ex.: 44 cotas) e o preço = valor/qtd, pra qtd×preco reproduzir o valor LÍQUIDO recebido (no JCP o
// "preço unitário" da B3 é bruto, antes do IR — por isso derivamos do valor líquido). Sem qtd → qtd=1.
const provStore = (valor, shares) => { const sh = numOr0(shares); return sh > 0 ? { qtd: sh, preco: numOr0(valor) / sh } : { qtd: 1, preco: numOr0(valor) }; };
function assetReconCommit() {
  const ar = state.assetRecon; if (!ar) return;
  const base = Date.now();
  ar.rows.filter((r) => r.status === "conciliado" && r.contaId).forEach((r, i) => {
    const meta = { id: "am" + (base + i), contaId: r.contaId, iso: r.iso, ticker: r.ticker, nome: r.nome || "", classe: r.classe };
    const mv = r.tipo === "provento"
      ? Object.assign(meta, { tipo: "provento" }, provStore(r.valor, r.qtd))
      : Object.assign(meta, { tipo: r.tipo, qtd: numOr0(r.qtd), preco: numOr0(r.preco) });
    assetMoves.push(mv);
  });
  state.assetRecon = null; state.editing = null; refreshSideNet(); scheduleSave(); renderView();
}
function assetReconCancel() { state.assetRecon = null; state.editing = null; renderView(); }
// renda fixa: atualizar o valor atual (marcação a mercado à mão), guardado em prefs por conta+ticker
function openRfVal(contaId, ticker) {
  const tk = String(ticker || "").toUpperCase();
  const cur = rfValor(contaId, tk), pos = computePositions(contaId).find((x) => x.ticker === tk);
  const val = cur ? String(cur.valor).replace(".", ",") : (pos ? String(Math.round(pos.investido * 100) / 100).replace(".", ",") : "");
  state.pop = { kind: "rfVal", contaId, ticker: tk, valor: val, iso: (cur && cur.iso) || TODAY_ISO };
  renderPop();
}
function saveRfVal() {
  const p = state.pop; if (!p || p.kind !== "rfVal") return;
  const gv = (s) => { const el = document.querySelector(`[data-rfv="${s}"]`); return el ? el.value : ""; };
  setRfValor(p.contaId, p.ticker, parseValor(gv("valor")), gv("data") || TODAY_ISO);
  refreshSideNet(); closePop(); scheduleSave(); renderView();
}
// clicar numa compra/venda no extrato → abre o mesmo modal em modo EDIÇÃO (com excluir)
function openAssetEdit(id) {
  const m = assetMoves.find((x) => String(x.id) === String(id));
  if (!m) return;
  const br = (n) => String(numOr0(n)).replace(".", ","); // número BR pro input (vírgula decimal)
  const base = { kind: "assetMove", id: m.id, contaId: m.contaId, tipo: m.tipo, data: m.iso || TODAY_ISO, ticker: m.ticker, nome: m.nome, classe: m.classe };
  // provento e RF/caixa usam um campo único (valor = qtd×preco); ações usam qtd + preço
  if (m.tipo === "provento" || semCotacaoClasse(m.classe)) base.valor = br(numOr0(m.qtd) * numOr0(m.preco));
  else { base.qtd = br(m.qtd); base.preco = br(m.preco); }
  state.pop = base;
  renderPop();
}
function invSetTipo(tipo) {
  if (!state.pop || state.pop.kind !== "assetMove") return;
  // preserva o que já foi digitado ao trocar compra⇄venda⇄provento
  const g = (s) => { const el = document.querySelector(`[data-am="${s}"]`); return el ? el.value : undefined; };
  const patch = { tipo, contaId: g("conta") || state.pop.contaId, data: g("data"), ticker: g("ticker"), nome: g("nome"), classe: g("classe") };
  const q = g("qtd"), pr = g("preco"), vl = g("valor");
  if (q !== undefined) patch.qtd = q;
  if (pr !== undefined) patch.preco = pr;
  if (vl !== undefined) patch.valor = vl;
  Object.assign(state.pop, patch);
  renderPop();
}
function saveAssetMove() {
  const g = (s) => { const el = document.querySelector(`[data-am="${s}"]`); return el ? el.value : ""; };
  const p = state.pop || {};
  const prov = p.tipo === "provento";
  const classe = g("classe") || "acao";
  const rfMode = !prov && semCotacaoClasse(classe);
  const single = prov || rfMode; // um único campo de valor (guardado como qtd=1 × preco=valor)
  const contaId = g("conta"), ticker = g("ticker").trim().toUpperCase();
  const qtd = single ? 1 : parseValor(g("qtd"));
  const preco = single ? parseValor(g("valor")) : parseValor(g("preco"));
  if (!contaId || !ticker || qtd <= 0 || preco <= 0) { const t = document.querySelector('[data-am="ticker"]'); if (t && !ticker) t.focus(); return; }
  const dados = {
    contaId, iso: g("data") || TODAY_ISO, ticker, nome: g("nome").trim(),
    classe, tipo: prov ? "provento" : p.tipo === "venda" ? "venda" : "compra", qtd, preco,
  };
  if (p.id) { const m = assetMoves.find((x) => String(x.id) === String(p.id)); if (m) Object.assign(m, dados); } // edição
  else assetMoves.push(Object.assign({ id: "am" + Date.now() }, dados)); // novo
  refreshSideNet(); closePop();
  scheduleSave(); renderView();
}
function delAssetMove(id) {
  const i = assetMoves.findIndex((m) => String(m.id) === String(id));
  if (i < 0) return;
  const contaId = assetMoves[i].contaId;
  assetMoves.splice(i, 1);
  refreshSideNet();
  // lista de lançamentos: re-renderiza (ou fecha se esvaziou); modal de edição: fecha
  if (state.pop && state.pop.kind === "assetMoves") { if (!assetMoves.some((m) => m.contaId === contaId)) closePop(); else renderPop(); }
  else closePop();
  scheduleSave(); renderView();
}
function invRefreshQuotes() {
  const btn = document.querySelector("[data-inv-refresh]");
  if (btn) { btn.disabled = true; btn.textContent = "Atualizando…"; }
  fetchQuotes().then((ok) => { refreshSideNet(); renderView(); });
}
function openCatForm(tipo, parent) { state.pop = { kind: "catForm", tipo, parent: parent || null }; renderPop(); }
function saveCatForm() {
  const p = state.pop, inp = document.querySelector('[data-cf="nome"]');
  if (!catCreate(p.tipo, p.parent, inp ? inp.value : "")) { if (inp) inp.focus(); return; }
  closePop(); renderView();
}
/* ── criar categoria/subcategoria NA HORA, sem sair da tela (modal de transação, edição do card da
   conciliação e editor "Dividir"). Um campo inline aparece no próprio lugar da escolha; criar já
   seleciona o que foi criado. `state.inl = { where: "modal" | "recon:<id>" | "sp:<idx>", level: "cat"|"sub" }`.
   A gravação é a mesma da aba Categorias (catTree → scheduleSave → sync), então aparece lá e no Histórico. */
const _catKey = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();
// limpa o nome: "|" quebraria os ids determinísticos (c|tipo|nome) e os data-attrs "tipo|cat|sub"
function catNomeLimpo(s) { return String(s || "").replace(/\|/g, " ").replace(/\s+/g, " ").trim().slice(0, 40); }
// cria (ou reaproveita, sem diferenciar maiúscula/acento) e devolve o nome efetivo; "" = nome vazio
function catCreate(tipo, parent, nomeCru) {
  const nome = catNomeLimpo(nomeCru); if (!nome) return "";
  const arr = catTree[tipo === "receita" ? "receita" : "despesa"];
  if (parent) {
    const node = arr.find((c) => c.nome === parent); if (!node) return "";
    const ja = node.subs.find((s) => _catKey(s) === _catKey(nome)); if (ja) return ja;
    node.subs.push(nome);
  } else {
    const ja = arr.find((c) => _catKey(c.nome) === _catKey(nome)); if (ja) return ja.nome;
    arr.push({ nome, subs: [], total: 0 });
  }
  mclog("categoria criada", { tipo, parent: parent || "", nome });
  // Grava JÁ (sem esperar os 400ms) e anota como "recém-criada": se um sync terminar antes desta gravação,
  // o app é obrigado a adotar o estado que veio do servidor — e a categoria nova, que só existia em memória,
  // sumia da árvore (bug real, 03/12/2026: sub criada num card da conciliação não aparecia nos outros).
  _catsNovas.push({ tipo: tipo === "receita" ? "receita" : "despesa", parent: parent || "", nome, t: Date.now() });
  saveState();
  return nome;
}
// categorias/subs criadas há pouco e ainda não vistas num estado vindo do armazenamento. `catsNovasRepor()`
// roda depois de todo `applyModel` disparado por sync/outra aba: o que já está na árvore sai da lista; o que
// sumiu é recolocado e regravado. Expira em 30s (um ciclo de sync leva segundos) — depois disso, ausência é exclusão de verdade.
const _catsNovas = [];
function catsNovasRepor() {
  const agora = Date.now(); let repos = 0;
  for (let i = _catsNovas.length - 1; i >= 0; i--) {
    const c = _catsNovas[i], arr = catTree[c.tipo] || [];
    if (agora - c.t > 30000) { _catsNovas.splice(i, 1); continue; }
    if (c.parent) {
      const node = arr.find((x) => x.nome === c.parent); if (!node) continue;
      if (node.subs.includes(c.nome)) _catsNovas.splice(i, 1); else { node.subs.push(c.nome); repos++; }
    } else if (arr.some((x) => x.nome === c.nome)) _catsNovas.splice(i, 1);
    else { arr.push({ nome: c.nome, subs: [], total: 0 }); repos++; }
  }
  if (repos) { mclog("categoria recém-criada recolocada após sync", { n: repos }); scheduleSave(); }
  return repos;
}
function inlIs(where, level) { return !!state.inl && state.inl.where === where && (!level || state.inl.level === level); }
function inlNewHTML(where, level, parent) {
  const ph = level === "sub" ? "Nome da nova subcategoria" : "Nome da nova categoria";
  const hint = level === "sub" && parent ? `<div class="inl-hint">nova subcategoria dentro de <b>${_esc(parent)}</b></div>` : "";
  return `<div class="inl-new" data-inl-where="${attr(where)}" data-inl-level="${level}">${hint}<div class="inl-row"><input data-inl-input placeholder="${ph}" maxlength="40" autocomplete="off" enterkeyhint="done"><button class="inl-ok" data-inl-ok type="button">${ic("check", 14)} Criar</button><button class="inl-x" data-inl-cancel type="button" aria-label="Cancelar">${ic("x", 14)}</button></div></div>`;
}
function inlFocus() { setTimeout(() => { const i = document.querySelector("[data-inl-input]"); if (i) i.focus(); }, 0); }
function inlRerender(where) {
  if (where === "modal") renderModal();
  else if (where.startsWith("recon:")) reconPatchCards([where.slice(6)]);
  else if (where.startsWith("sp:")) setTimeout(renderPop, 0);
}
function inlOpen(where, level) { state.inl = { where, level }; inlRerender(where); inlFocus(); }
function inlCancel() { const w = state.inl && state.inl.where; state.inl = null; if (w) inlRerender(w); }
// árvore usada no modal: reembolso escolhe categoria de DESPESA
function modalCatTipo() { return state.modalTipo === "receita" && !state.form.reembolso ? "receita" : "despesa"; }
function inlCommit() {
  const box = document.querySelector("[data-inl-where]"); if (!box || !state.inl) return;
  const inp = box.querySelector("[data-inl-input]"), where = box.dataset.inlWhere, level = box.dataset.inlLevel;
  let tipo, alvo; // alvo = objeto com {cat, sub} (+ imovelId/unidadeId) que recebe a escolha
  if (where === "modal") { tipo = modalCatTipo(); alvo = state.form; }
  else if (where.startsWith("recon:")) {
    const id = where.slice(6), r = state.recon.find((x) => String(x.id) === id); if (!r) return inlCancel();
    // preserva descrição/data digitadas no card (o card vai ser redesenhado)
    const scope = document.querySelector(`[data-recon-id="${id}"]`);
    if (scope) { const d = scope.querySelector('[data-recon-field="desc"]'); if (d) r.raw = d.value; const dt = scope.querySelector('[data-recon-field="data"]'); if (dt) r.iso = dt.value; }
    tipo = r.sug.tipo; alvo = r.sug;
  } else if (where.startsWith("sp:")) {
    const p = state.pop; if (!p || p.kind !== "reconSplit") return inlCancel();
    p.parts.forEach((part, i) => { const v = document.querySelector(`[data-sp="${i}|valor"]`); if (v) part.valor = v.value; }); // não perde valor digitado
    tipo = p.tipo; alvo = p.parts[+where.slice(3)]; if (!alvo) return inlCancel();
  } else return;
  const nome = catCreate(tipo, level === "sub" ? alvo.cat : null, inp ? inp.value : "");
  if (!nome) { if (inp) inp.focus(); return; }
  if (level === "sub") alvo.sub = nome;
  else { alvo.cat = nome; alvo.sub = ""; if (nome !== IMV_CAT) { alvo.imovelId = ""; alvo.unidadeId = ""; } }
  state.inl = null;
  inlRerender(where);
  if (where === "modal") updateSaveEnabled();
}
/* donut de categorias: navegação, seleção, lançamentos */
function openDonutTx(arg) { const [tipo, cat, sub] = arg.split("|"); state.pop = { kind: "catTx", tipo, cat, sub: sub || null, ym: dashMonthYM() }; renderPop(); }
// as setas do bloco de categorias mexem no MESMO mês do topo — um seletor só pra toda a Visão geral
function donutMonthNav(tipo, dir) { dashMonthNav(dir); }
function donutSelect(tipo, nome) { const st = state.donut[tipo]; st.active = st.active === nome ? null : nome; renderView(); }
function donutDrill(tipo, cat) { const st = state.donut[tipo]; st.drill = cat; st.active = null; renderView(); }
function donutBack(tipo) { const st = state.donut[tipo]; st.drill = null; st.active = null; renderView(); }
function resetDonuts() { state.donut.despesa.active = state.donut.despesa.drill = null; state.donut.receita.active = state.donut.receita.drill = null; }
/* editar / excluir categorias e subcategorias (com transbordo) */
// <option>s de subcategoria de uma categoria (destino de transbordo). excludeSub tira a própria sub sendo excluída.
function subOptionsHTML(tipo, catName, selected, excludeSub) {
  const node = catTree[tipo].find((c) => c.nome === catName);
  const subs = node ? node.subs.filter((s) => s !== excludeSub) : [];
  return `<option value=""${!selected ? " selected" : ""}>Sem subcategoria</option>` + subs.map((s) => `<option${s === selected ? " selected" : ""}>${_esc(s)}</option>`).join("");
}
// liga/desliga "entra no resultado do mês" de uma categoria (aba Categorias). Só muda leitura:
// nenhum lançamento é tocado e nenhum saldo se mexe — dá pra voltar atrás a qualquer momento.
function toggleCatNoMes(tipo, nome) {
  const node = (catTree[tipo] || []).find((c) => c.nome === nome); if (!node) return;
  if (node.contaNoMes === false) delete node.contaNoMes; else node.contaNoMes = false;
  resetDonuts(); scheduleSave(); renderView();
}
function openCatEdit(tipo, nome) { const node = catTree[tipo].find((c) => c.nome === nome); state.pop = { kind: "catEdit", tipo, nome, curName: nome, editIcon: catIconOf(node) }; renderPop(); }
function saveCatRename() {
  const p = state.pop, inp = document.querySelector('[data-ce="nome"]'), nv = inp ? inp.value.trim() : (p.curName || "");
  const node = catTree[p.tipo].find((c) => c.nome === p.nome);
  if (node) {
    node.icon = p.editIcon;
    if (nv && nv !== p.nome && !catTree[p.tipo].some((c) => c.nome === nv)) {
      const old = node.nome; node.nome = nv;
      state.tx.forEach((t) => { if (t.cat === old) t.cat = nv; });
      if (state.catDetail && state.catDetail.cat === old) state.catDetail.cat = nv;
    }
    resetDonuts();
  }
  closePop(); renderView();
}
function openCatDelete(tipo, nome) { state.pop = { kind: "catDelete", tipo, nome }; renderPop(); }
function confirmCatDelete(tipo, nome) {
  const sel = document.querySelector('[data-cd="target"]'), tgt = sel ? sel.value : null;
  const selS = document.querySelector('[data-cd="target-sub"]'), tgtSub = selS ? selS.value : "";
  if (!tgt) return;
  const arr = catTree[tipo], node = arr.find((c) => c.nome === nome), tnode = arr.find((c) => c.nome === tgt);
  state.tx.forEach((t) => { if (t.cat === nome) { t.cat = tgt; t.sub = tgtSub; } });
  if (tnode && node) tnode.total = (tnode.total || 0) + (node.total || 0);
  catTree[tipo] = arr.filter((c) => c.nome !== nome);
  if (state.catDetail && state.catDetail.cat === nome) state.catDetail = null;
  resetDonuts();
  closePop(); renderView();
}
function openSubEdit(tipo, parent, sub) { state.pop = { kind: "subEdit", tipo, parent, sub }; renderPop(); }
function saveSubRename() {
  const p = state.pop, inp = document.querySelector('[data-se="nome"]'), selP = document.querySelector('[data-se="parent"]');
  const nv = inp ? inp.value.trim() : "", np = selP ? selP.value : p.parent;
  if (!nv) { if (inp) inp.focus(); return; }
  const oldNode = catTree[p.tipo].find((c) => c.nome === p.parent);
  const newNode = catTree[p.tipo].find((c) => c.nome === np);
  if (!oldNode || !newNode) { closePop(); renderView(); return; }
  const moved = np !== p.parent, renamed = nv !== p.sub;
  if (moved) {
    // não deixa mover para uma categoria que já tem uma sub com esse nome
    if (newNode.subs.includes(nv)) { if (inp) inp.focus(); return; }
    oldNode.subs = oldNode.subs.filter((s) => s !== p.sub);
    newNode.subs.push(nv);
    state.tx.forEach((t) => { if (t.cat === p.parent && t.sub === p.sub) { t.cat = np; t.sub = nv; } });
    if (state.catDetail && state.catDetail.cat === p.parent && state.catDetail.sub === p.sub) { state.catDetail.cat = np; state.catDetail.sub = nv; }
  } else if (renamed) {
    const i = oldNode.subs.indexOf(p.sub);
    if (i >= 0 && !oldNode.subs.includes(nv)) {
      oldNode.subs[i] = nv;
      state.tx.forEach((t) => { if (t.cat === p.parent && t.sub === p.sub) t.sub = nv; });
      if (state.catDetail && state.catDetail.cat === p.parent && state.catDetail.sub === p.sub) state.catDetail.sub = nv;
    }
  }
  closePop(); renderView();
}
function openSubDelete(tipo, parent, sub) { state.pop = { kind: "subDelete", tipo, parent, sub }; renderPop(); }
function confirmSubDelete(tipo, parent, sub) {
  const selC = document.querySelector('[data-sd="cat"]'), tgtCat = selC ? selC.value : parent;
  const sel = document.querySelector('[data-sd="target"]'), tgt = sel ? sel.value : "";
  const node = catTree[tipo].find((c) => c.nome === parent);
  if (node) { node.subs = node.subs.filter((s) => s !== sub); state.tx.forEach((t) => { if (t.cat === parent && t.sub === sub) { t.cat = tgtCat; t.sub = tgt; } }); }
  if (state.catDetail && state.catDetail.cat === parent && state.catDetail.sub === sub) state.catDetail = null;
  resetDonuts();
  closePop(); renderView();
}
/* ---------- hover do gráfico de patrimônio ---------- */
function pcShow(pc, i) {
  if (!pc) return;
  const dot = pc.querySelector(`[data-pt="${i}"]`); if (!dot) return;
  pc.querySelectorAll(".pc-dot.on").forEach((d) => d.classList.remove("on")); dot.classList.add("on");
  const guide = pc.querySelector(".pc-guide"), tip = pc.querySelector(".pc-tip");
  const val = parseFloat(dot.dataset.val), delta = parseFloat(dot.dataset.delta);
  if (guide) { guide.hidden = false; guide.style.left = dot.style.left; }
  if (tip) {
    tip.hidden = false; tip.style.left = dot.style.left; tip.style.top = dot.style.top;
    let brk = "";
    if (dot.dataset.parts) {
      try { brk = JSON.parse(dot.dataset.parts).map(([lb, v]) => `<span class="pcbrk"><i style="background:${PAT_COR[lb] || "#9A9B8C"}"></i>${lb}<b class="num">${fmt(v)}</b></span>`).join(""); } catch (e) {}
    }
    const deltaHTML = delta ? `<span class="num pc-d ${delta >= 0 ? "up" : "down"}">${delta >= 0 ? "+" : "−"} ${fmtNum(delta)}${brk ? " no mês" : ""}</span>` : "";
    tip.innerHTML = `<b>${dot.dataset.mes}</b><span class="num pc-tot">${fmt(val)}</span>${brk}${deltaHTML}`;
  }
}
function pcHide(pc) { if (!pc) return; pc.querySelectorAll(".pc-dot.on").forEach((d) => d.classList.remove("on")); const g = pc.querySelector(".pc-guide"), t = pc.querySelector(".pc-tip"); if (g) g.hidden = true; if (t) t.hidden = true; }

// mudança em um campo da edição inline (mantém subcategoria dependente da categoria)
function reconFieldChange(id, field, value) {
  mclog("conciliação: trocar campo", { campo: field, valor: String(value).slice(0, 40), id });
  const r = state.recon.find((x) => String(x.id) === String(id)); if (!r) return;
  if ((field === "cat" || field === "sub") && value === "__new__") { // "＋ Nova…" no select → campo inline no card
    const scope = document.querySelector(`[data-recon-id="${id}"]`);
    if (scope) { const d = scope.querySelector('[data-recon-field="desc"]'); if (d) r.raw = d.value; const dt = scope.querySelector('[data-recon-field="data"]'); if (dt) r.iso = dt.value; }
    inlOpen("recon:" + id, field); return;
  }
  if (field === "sub") { r.sug.sub = value; return; }
  if (field === "conta") { r.sug.conta = value; return; }
  if (field === "origem") { r.sug.origem = value; return; }
  if (field === "contra") { reconTfSetContra(r, value); return; }
  if (field === "destino") { r.sug.destino = value; return; }
  if (field === "desc") { r.raw = value; return; }
  if (field === "data") { r.iso = value; return; }
  if (field === "unidadeId") { r.sug.unidadeId = value; return; }
  // tipo/cat/imóvel mudam os selects dependentes → preserva desc/data digitados e re-renderiza
  const scope = document.querySelector(`[data-recon-id="${id}"]`);
  if (scope) { const d = scope.querySelector('[data-recon-field="desc"]'); if (d) r.raw = d.value; const dt = scope.querySelector('[data-recon-field="data"]'); if (dt) r.iso = dt.value; }
  if (field === "tipo") {
    if (inlIs("recon:" + id)) state.inl = null; // a árvore mudou (receita⇄despesa)
    const tipoKey = Object.keys(TIPOS).find((k) => TIPOS[k].label === value) || value;
    r.sug.tipo = tipoKey;
    if (tipoKey !== "transferencia") { const list = catTree[tipoKey === "receita" ? "receita" : "despesa"]; r.sug.cat = list[0] ? list[0].nome : ""; r.sug.sub = ""; }
    else if (!r.manual && state.reconAccount) { // do extrato: a conta conciliada fica no lado que o sinal manda
      const ativas = accounts.filter((a) => !a.arquivada && a.nome !== state.reconAccount);
      const atual = [r.sug.origem, r.sug.destino].find((n) => n && n !== state.reconAccount);
      reconTfSetContra(r, atual || (ativas[0] && ativas[0].nome) || "");
    }
    else { const ativas = accounts.filter((a) => !a.arquivada); r.sug.origem = r.sug.origem || r.sug.conta || state.reconAccount || (ativas[0] && ativas[0].nome); r.sug.destino = r.sug.destino || (ativas.find((a) => a.nome !== r.sug.origem) || {}).nome || ""; }
  } else if (field === "cat") { r.sug.cat = value; r.sug.sub = ""; }
  else if (field === "imovelId") { r.sug.imovelId = value; r.sug.unidadeId = ""; } // troca imóvel → some/aparece a unidade
  // fora da categoria de imóvel de renda o imóvel não faz sentido → limpa (senão sobraria etiqueta órfã)
  if (r.sug.cat !== IMV_CAT) { r.sug.imovelId = ""; r.sug.unidadeId = ""; }
  // `tipo` muda o sinal do item → mexe no saldo projetado e no batimento: precisa redesenhar a tela toda.
  // `cat`/`imovelId` não mexem em nenhum total — basta trocar o card.
  if (field === "tipo") renderViewSoon(); else reconPatchCards([id]);
}
// lê os campos da edição inline aberta e devolve o patch pro item (vazio se não está editando)
function reconPatchFromEdit(id, r0) {
  if (state.editing !== id || !r0) return {};
  const scope = document.querySelector(`[data-recon-id="${id}"]`);
  if (!scope) return {};
  const val = (f) => { const el = scope.querySelector(`[data-recon-field="${f}"]`); return el ? el.value : null; };
  const tipoKey = Object.keys(TIPOS).find((k) => TIPOS[k].label === val("tipo")) || r0.sug.tipo;
  const patch = { sug: { ...r0.sug, tipo: tipoKey, cat: (val("cat") !== "__new__" && val("cat")) || r0.sug.cat, sub: val("sub") != null && val("sub") !== "__new__" ? val("sub") : r0.sug.sub, conta: val("conta") || r0.sug.conta, origem: val("origem") || r0.sug.origem, destino: val("destino") || r0.sug.destino, imovelId: val("imovelId") != null ? val("imovelId") : r0.sug.imovelId, unidadeId: val("unidadeId") != null ? val("unidadeId") : r0.sug.unidadeId } };
  const contra = val("contra"); if (contra != null && patch.sug.tipo === "transferencia") reconTfSetContra({ valor: r0.valor, sug: patch.sug }, contra);
  const desc = val("desc"); if (desc != null && desc.trim()) patch.raw = desc.trim();
  const data = val("data"); if (data) patch.iso = data;
  return patch;
}
function reconAccept(id) {
  mclog("conciliação: aceitar item", { id });
  const r0 = state.recon.find((r) => r.id === id);
  const patch = reconPatchFromEdit(id, r0);
  // aceitar é uma decisão reversível — nada é gravado até "Salvar conciliação" (reconCommit)
  state.recon = state.recon.map((r) => (r.id === id ? { ...r, ...patch, status: "conciliado" } : r));
  state.editing = null; renderViewSoon();
}
// semelhança simples entre duas listas de tokens (Jaccard) — aqui os dois lados vêm do MESMO extrato,
// então não precisa do IDF do histórico
function learnSim(a, b) {
  if (!a.length || !b.length) return 0;
  const comum = a.filter((w) => b.includes(w)).length;
  return comum / (a.length + b.length - comum);
}
// outros itens PENDENTES do extrato com descrição parecida e mesmo sinal (mesmo estabelecimento)
function reconSimilares(r) {
  const a = [...new Set(learnTokens(r.raw))].sort();
  if (!a.length || r.sug.tipo === "transferencia") return [];
  return state.recon.filter((o) => o.id !== r.id && o.status === "pendente" && !o.pulado
    && o.sug.tipo !== "transferencia" && (o.valor < 0) === (r.valor < 0)
    && learnSim(a, [...new Set(learnTokens(o.raw))].sort()) >= 0.6);
}
// "e nos N parecidos": salva a correção e carimba a MESMA classificação nos itens parecidos, aceitando
// todos. Copia só tipo/categoria/subcategoria/imóvel — valor, data e descrição são de cada item.
function reconAcceptSimilar(id) {
  const r0 = state.recon.find((r) => r.id === id); if (!r0) return;
  const patch = reconPatchFromEdit(id, r0);
  const base = { ...r0, ...patch };
  const alvos = new Set(reconSimilares(base).map((o) => o.id));
  state.recon = state.recon.map((r) => {
    if (r.id === id) return { ...base, status: "conciliado" };
    if (!alvos.has(r.id)) return r;
    const sug = { ...r.sug, tipo: base.sug.tipo, cat: base.sug.cat, sub: base.sug.sub, imovelId: base.sug.imovelId || "", unidadeId: base.sug.unidadeId || "" };
    return { ...r, sug, conf: Math.max(r.conf, 95), aprend: null, status: "conciliado" };
  });
  state.editing = null; renderView();
}
// aceita de uma vez tudo que está pendente (o caminho normal quando o extrato traz muitos itens novos)
function reconAcceptAll() { state.recon = state.recon.map((r) => (r.status === "pendente" ? { ...r, status: "conciliado" } : r)); state.editing = null; renderViewSoon(); }
// "importar mesmo assim": aceita também os que vieram com ✕ por já existirem. Continua pulando as
// parcelas n>1 (o total já entrou na 1ª — aceitá-las lançaria o valor em dobro de verdade).
function reconAcceptDup() { state.recon = state.recon.map((r) => (r.status === "ignorado" && r.match && !r.pulado ? { ...r, status: "conciliado" } : r)); state.editing = null; renderViewSoon(); }
function reconIgnore(id) { state.recon = state.recon.map((r) => (r.id === id ? { ...r, status: "ignorado" } : r)); state.editing = null; renderViewSoon(); }
function reconReactivate(id) { state.recon = state.recon.map((r) => (r.id === id ? { ...r, status: "pendente" } : r)); state.editing = null; renderViewSoon(); }
// grava de vez: cria TODOS os lançamentos aceitos e encerra a sessão.
// Item com correspondência já vem com ✕ (proteção contra duplicata), mas se o usuário reativou e
// aceitou, ele QUER importar — antes o commit filtrava `!r.match` e simplesmente não criava nada,
// então reimportar um extrato já lançado era impossível por qualquer caminho.
function reconCommit() {
  const aceitos = state.recon.filter((r) => r.status === "conciliado");
  if (!aceitos.length) return;
  const novos = aceitos.map(reconToTx);
  const dup = aceitos.filter((r) => r.match).length;
  const banco = parseSaldo(state.reconBank), contaConc = state.reconAccount;
  if (novos.length) { novos.forEach((t) => applyTxToBalance(t, 1)); state.tx = [...novos, ...state.tx]; sortTx(); }
  // batimento pós-save: agora os saldos já refletem os lançamentos criados, então compara o saldo
  // real da conta com o que o usuário digitou do banco (0 = bateu na vírgula)
  let bat = null;
  if (banco !== null) {
    const a = accounts.find((x) => x.nome === contaConc);
    bat = { banco, saldo: numOr0(a && a.saldo), falta: Math.round((banco - numOr0(a && a.saldo)) * 100) / 100 };
  }
  state.recon = []; state.reconFiles = []; state.imported = false; state.reconAccount = null; state.editing = null; state.reconBank = "";
  state.reconDone = { criados: novos.length, dup, bat };
  refreshSideNet();
  renderViewSoon();
}
function reconEdit(id) {
  const antes = state.editing;                       // o card que estava aberto também precisa voltar ao normal
  state.editing = state.editing === id ? null : id;
  mclog("conciliação: abrir/fechar edição", { id, abertoAntes: antes || null });
  reconPatchCards([antes, id]);
}

/* ---------- dividir um item da conciliação em vários lançamentos ----------
   ex.: um PIX de 1950 que junta o aluguel de dois imóveis. Cada parte vira um item de conciliação
   independente (mesmo tipo do original), com seu valor/categoria/imóvel. A soma tem que bater. */
const _brVal = (v) => (Math.round(numOr0(v) * 100) / 100).toFixed(2).replace(".", ",");
function openReconSplit(id) {
  const r = state.recon.find((x) => String(x.id) === String(id)); if (!r) return;
  if (r.sug.tipo === "transferencia") return; // transferência não se divide em categorias
  const total = Math.round(Math.abs(numOr0(r.valor)) * 100) / 100;
  const half = Math.round(total / 2 * 100) / 100;
  const mk = (v) => ({ valor: _brVal(v), cat: r.sug.cat, sub: r.sug.sub || "", conta: r.sug.conta || state.reconAccount, imovelId: r.sug.imovelId || "", unidadeId: r.sug.unidadeId || "" });
  state.pop = { kind: "reconSplit", id: String(id), tipo: r.sug.tipo, total, raw: r.raw, iso: r.iso, parts: [mk(half), mk(Math.round((total - half) * 100) / 100)] };
  state.editing = null; renderPop();
}
function reconSplitParts() { return (state.pop && state.pop.kind === "reconSplit") ? state.pop.parts : []; }
function reconSplitSumInfo() {
  const p = state.pop; const sum = Math.round(p.parts.reduce((s, x) => s + parseValor(x.valor), 0) * 100) / 100;
  const diff = Math.round((p.total - sum) * 100) / 100;
  return { sum, diff, ok: Math.abs(diff) < 0.005 && p.parts.filter((x) => parseValor(x.valor) > 0).length >= 2 };
}
function reconSplitSumHTML() {
  const { sum, diff, ok } = reconSplitSumInfo();
  const msg = ok ? `${ic("check", 14)} bate certinho` : (diff > 0 ? `faltam ${fmtNum(diff)}` : `sobram ${fmtNum(-diff)}`);
  return `<div class="sp-sum ${ok ? "ok" : "off"}"><span>Soma das partes: <b class="num">${fmtNum(sum)}</b> de ${fmtNum(state.pop.total)}</span><span class="sp-sum-msg">${msg}</span></div>`;
}
function reconSplitRefresh() { // atualiza só a barra de soma + o estado do botão (preserva foco nos inputs)
  const box = document.querySelector("[data-sp-sum]"); if (box) box.innerHTML = reconSplitSumHTML();
  const btn = document.querySelector("[data-sp-commit]"); if (btn) btn.disabled = !reconSplitSumInfo().ok;
}
function reconSplitField(idx, field, value) {
  const p = state.pop; if (!p || p.kind !== "reconSplit") return;
  const part = p.parts[idx]; if (!part) return;
  if ((field === "cat" || field === "sub") && value === "__new__") {
    p.parts.forEach((pt, i) => { const v = document.querySelector(`[data-sp="${i}|valor"]`); if (v) pt.valor = v.value; });
    inlOpen("sp:" + idx, field); return;
  }
  part[field] = value;
  if (field === "cat") { part.sub = ""; if (value !== IMV_CAT) { part.imovelId = ""; part.unidadeId = ""; } } // saiu de imóvel de renda → limpa imóvel
  if (field === "imovelId") part.unidadeId = "";
  if (field === "valor") { reconSplitRefresh(); return; } // não re-renderiza → não perde o foco/cursor
  if (field === "sub" || field === "conta" || field === "unidadeId") return; // sem selects dependentes
  renderPop(); // cat/imovelId mudam selects dependentes
}
function reconSplitAddPart() {
  const p = state.pop; if (!p || p.kind !== "reconSplit") return;
  const { diff } = reconSplitSumInfo();
  const base = p.parts[p.parts.length - 1] || {};
  p.parts.push({ valor: diff > 0 ? _brVal(diff) : "0,00", cat: base.cat || "", sub: "", conta: base.conta || state.reconAccount, imovelId: "", unidadeId: "" });
  renderPop();
}
function reconSplitDelPart(idx) {
  const p = state.pop; if (!p || p.kind !== "reconSplit" || p.parts.length <= 2) return;
  p.parts.splice(idx, 1); renderPop();
}
function reconSplitCommit() {
  const p = state.pop; if (!p || p.kind !== "reconSplit") return;
  if (!reconSplitSumInfo().ok) return; // botão já fica desabilitado, mas garante
  const isDesp = p.tipo === "despesa";
  const parts = p.parts.filter((x) => parseValor(x.valor) > 0);
  const items = parts.map((x, i) => {
    const v = parseValor(x.valor), signed = isDesp ? -v : v;
    const sug = { tipo: p.tipo, cat: x.cat, sub: x.sub, conta: x.conta || state.reconAccount };
    const tagImv = imvEnabled() && x.imovelId && x.cat === IMV_CAT;
    if (tagImv) { sug.imovelId = x.imovelId; if (x.unidadeId) sug.unidadeId = x.unidadeId; }
    const imvTxt = tagImv ? " · " + imvNameOf(x.imovelId) : ` · parte ${i + 1}/${parts.length}`;
    const match = findReconMatch({ iso: p.iso, valor: signed }, reconUsedIds());
    return { id: "sp" + (_manSeq++), raw: (p.raw || "Lançamento") + imvTxt, valor: signed, iso: p.iso, sug, conf: 100, match: match ? `${match.desc} · ${match.data}` : null, matchId: match ? match.id : null, status: "pendente", manual: true, split: true };
  });
  const at = state.recon.findIndex((r) => String(r.id) === String(p.id));
  if (at >= 0) state.recon.splice(at, 1, ...items); else state.recon.unshift(...items);
  state.pop = null; state.editing = null; renderPop(); renderView(); // renderPop() fecha o pop no DOM
}

/* ---------- motor de conciliação (lê OFX/CSV, sugere, casa duplicatas) ---------- */
let _txSeq = 0;
function parseOFX(text) {
  const out = [];
  const blocks = text.match(/<STMTTRN>[\s\S]*?<\/STMTTRN>/gi) || [];
  const tag = (b, t) => { const m = b.match(new RegExp("<" + t + ">\\s*([^<\r\n]*)", "i")); return m ? m[1].trim() : ""; };
  blocks.forEach((b) => {
    const amt = parseFloat(tag(b, "TRNAMT").replace(",", "."));
    const dt = tag(b, "DTPOSTED").slice(0, 8);
    const iso = dt.length === 8 ? `${dt.slice(0, 4)}-${dt.slice(4, 6)}-${dt.slice(6, 8)}` : "";
    // BB (e vários bancos): NAME é o tipo genérico ("Pix - Recebido") e MEMO traz o detalhe/pagador
    // ("01/09 02:03 00044663277691 MARIO AUGUS"). Junta os dois pra a descrição mostrar de quem veio;
    // no PIX limpa o prefixo "DD/MM HH:MM <docnº>" (o resto — cartão, IOF etc. — não casa e fica intacto).
    const name = tag(b, "NAME"), memo = tag(b, "MEMO");
    const memoClean = memo.replace(/^\d{2}\/\d{2}\s+\d{2}:\d{2}\s+(\d{6,}\s+)?/, "").trim() || memo;
    let desc = name && memoClean && memoClean !== name ? `${name} · ${memoClean}` : (name || memoClean || "Lançamento");
    // ignora as linhas de saldo do BB (Saldo Anterior/Saldo do dia vêm com TRNAMT 0.00 — não são movimentos)
    if (!isNaN(amt) && amt !== 0) out.push({ iso, desc, valor: amt });
  });
  return out;
}
function parseCSV(text) {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length) return [];
  const delim = (lines[0].match(/;/g) || []).length >= (lines[0].match(/,/g) || []).length ? ";" : ",";
  const dateRe = /\d{2}[\/\-]\d{2}[\/\-]\d{2,4}|\d{4}-\d{2}-\d{2}/;
  const parseNum = (s) => { s = (s || "").replace(/["R$\s]/g, "").trim(); if (!/\d/.test(s)) return NaN; if (/,\d{1,2}$/.test(s)) s = s.replace(/\./g, "").replace(",", "."); else s = s.replace(/,/g, ""); return parseFloat(s); };
  const toIso = (s) => { let m = String(s).match(/(\d{2})[\/\-](\d{2})[\/\-](\d{2,4})/); if (m) { let y = m[3].length === 2 ? "20" + m[3] : m[3]; return `${y}-${m[2]}-${m[1]}`; } m = String(s).match(/(\d{4})-(\d{2})-(\d{2})/); return m ? m[0] : ""; };
  const out = [];
  lines.forEach((l) => {
    const cols = l.split(delim);
    const di = cols.findIndex((c) => dateRe.test(c)); if (di < 0) return;
    let amt = NaN, ai = -1;
    for (let j = cols.length - 1; j >= 0; j--) { if (j === di) continue; const n = parseNum(cols[j]); if (!isNaN(n) && /[.,]|^-?\d+$/.test(cols[j].trim())) { amt = n; ai = j; break; } }
    if (isNaN(amt)) return;
    let desc = "";
    cols.forEach((c, j) => { if (j !== di && j !== ai && c && c.trim().length > desc.length && !/^-?[\d.,]+$/.test(c.trim())) desc = c.trim(); });
    out.push({ iso: toIso(cols[di]), desc: desc || "Lançamento", valor: amt });
  });
  return out;
}
/* ---------- PDF (extrato Mercado Pago) — leitura por coordenadas via pdf.js ---------- */
let _pdfLib = null;
function loadPdfLib() {
  if (!_pdfLib) _pdfLib = import("./vendor/pdf.min.js").then((m) => { const lib = m.default || m; lib.GlobalWorkerOptions.workerSrc = "vendor/pdf.worker.min.js"; return lib; });
  return _pdfLib;
}
// reconstrói UMA página do extrato: cada transação é ancorada na coluna "Valor"; data e descrição
// (que pode ter várias linhas) são casadas à âncora mais próxima em y. Bandas de x = layout do MP.
function mpParsePage(items) {
  const money = (s) => { const m = String(s).match(/R\$\s*(-?)\s*([\d.]+),(\d{2})/); if (!m) return null; const n = parseFloat(m[2].replace(/\./g, "") + "." + m[3]); return m[1] === "-" ? -n : n; };
  const toIso = (s) => { const m = String(s).match(/(\d{2})-(\d{2})-(\d{4})/); return m ? `${m[3]}-${m[2]}-${m[1]}` : ""; };
  const anchors = [], dates = [], descs = [];
  for (const it of items) {
    const s = (it.str || "").trim(); if (!s) continue;
    const x = it.x, y = it.y, v = money(s);
    if (v !== null && x >= 270 && x < 348) { anchors.push({ y, valor: v }); continue; } // coluna Valor (não pega o resumo nem o Saldo)
    else if (x < 85 && /^\d{2}-\d{2}-\d{4}$/.test(s)) dates.push({ y, iso: toIso(s) });   // coluna Data
    else if (x >= 85 && x < 190) descs.push({ y, s });                                     // coluna Descrição
  }
  const near = (arr, y, tol) => { let best = null, bd = tol; for (const a of arr) { const d = Math.abs(a.y - y); if (d <= bd) { bd = d; best = a; } } return best; };
  const nearestAnchor = (y) => { let bi = -1, bd = 1e9; anchors.forEach((a, i) => { const d = Math.abs(a.y - y); if (d < bd) { bd = d; bi = i; } }); return { i: bi, d: bd }; };
  const bucket = anchors.map(() => []);
  for (const d of descs) { const { i, d: dist } = nearestAnchor(d.y); if (i >= 0 && dist <= 20) bucket[i].push(d); } // > 20 = rodapé/resumo, descarta
  return anchors.map((a, i) => {
    const dt = near(dates, a.y, 12);
    const desc = bucket[i].sort((p, q) => q.y - p.y).map((d) => d.s).join(" ").replace(/\s+/g, " ").trim();
    return { iso: dt ? dt.iso : "", desc: desc || "Lançamento", valor: a.valor };
  });
}
// DD/MM da fatura (sem ano) → ISO. Ano inferido: mês > mês atual ⇒ ano passado (parcelas antigas), senão ano atual.
function bbCardIso(ddmm) {
  const m = String(ddmm).match(/^(\d{2})\/(\d{2})$/); if (!m) return "";
  const dd = m[1], mm = +m[2]; const [cy, cm] = TODAY_ISO.split("-").map(Number);
  const yr = mm > cm ? cy - 1 : cy;
  return `${yr}-${String(mm).padStart(2, "0")}-${dd}`;
}
// fatura de cartão BB (Ourocard): tabela "Data · Descrição · País · Valor". Cada linha (mesmo y) tem a
// data DD/MM à esquerda (x<80) e o valor R$ à direita (x≥490); descrição = tokens do meio (x 80–440).
// Cabeçalhos de categoria (Serviços/Supermercados…) e "Total da Fatura" não têm data → são ignorados.
function bbCardParsePage(items) {
  const money = (s) => { const m = String(s).match(/R\$\s*(-?)\s*([\d.]+),(\d{2})/); if (!m) return null; const n = parseFloat(m[2].replace(/\./g, "") + "." + m[3]); return m[1] === "-" ? -n : n; };
  const rows = {};
  for (const it of items) { const s = (it.str || "").trim(); if (!s) continue; const y = Math.round(it.y); (rows[y] = rows[y] || []).push({ x: it.x, s }); }
  const out = [];
  Object.keys(rows).map(Number).sort((a, b) => b - a).forEach((y) => {
    const r = rows[y].sort((a, b) => a.x - b.x);
    const dateItem = r.find((i) => i.x < 80 && /^\d{2}\/\d{2}$/.test(i.s));
    const valItem = r.find((i) => i.x >= 490 && money(i.s) !== null);
    if (!dateItem || !valItem) return;
    const v = money(valItem.s); if (v === null) return;
    const desc = r.filter((i) => i.x >= 80 && i.x < 440).map((i) => i.s).join(" ").replace(/\s+/g, " ").trim();
    out.push({ iso: bbCardIso(dateItem.s), desc: desc || "Lançamento", valor: v }); // compras positivas; conta cartão vira despesa no buildRecon
  });
  return out;
}
async function parsePDF(buffer) {
  const pdfjs = await loadPdfLib();
  const doc = await pdfjs.getDocument({ data: new Uint8Array(buffer) }).promise;
  const pages = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const tc = await (await doc.getPage(p)).getTextContent();
    pages.push(tc.items.map((it) => ({ str: it.str, x: it.transform[4], y: it.transform[5] })));
  }
  // detecta a fatura de cartão BB pelo próprio parser (≥3 linhas no formato Data/…/Valor); senão, Mercado Pago
  const bb = pages.reduce((acc, items) => acc.concat(bbCardParsePage(items)), []);
  if (bb.length >= 3) return bb;
  return pages.reduce((acc, items) => acc.concat(mpParsePage(items)), []);
}
/* ---------- PDF B3 (área do investidor): Negociação (compra/venda) e Movimentação (proventos) ---------- */
const B3_MESES = { janeiro: 1, fevereiro: 2, "março": 3, marco: 3, abril: 4, maio: 5, junho: 6, julho: 7, agosto: 8, setembro: 9, outubro: 10, novembro: 11, dezembro: 12 };
function b3Money(s) { const m = String(s).match(/R\$\s*(-?)\s*([\d.]+),(\d{2})/); if (!m) return null; const n = parseFloat(m[2].replace(/\./g, "") + "." + m[3]); return m[1] === "-" ? -n : n; }
function b3Date(s) { const m = String(s).trim().match(/^(\d{1,2}) de ([a-zçã]+) de (\d{4})$/i); if (!m) return ""; const mm = B3_MESES[m[2].toLowerCase()]; return mm ? `${m[3]}-${String(mm).padStart(2, "0")}-${String(+m[1]).padStart(2, "0")}` : ""; }
// ticker B3: 4–6 alfanum COM letra E dígito (evita casar "BANCO", "S/A", nomes)
const b3IsTicker = (s) => /^[A-Z0-9]{4,6}$/.test(s) && /\d/.test(s) && /[A-Z]/.test(s);
function b3Kind(firstPageItems) { const t = firstPageItems.map((i) => i.str).join(" "); if (/Extrato de Negocia/i.test(t)) return "neg"; if (/Extrato de Movimenta/i.test(t)) return "mov"; return null; }
// classe default pelo ticker/mercado (o usuário reclassifica depois). "Renda Fixa" da B3 (Tesouro/
// LFTB11 etc.) vem COM quantidade → entra como ETF (ativo com qtd), não como RF-lump manual; o
// agrupamento "renda fixa" fica no objetivo/liquidez (independente da classe).
const b3Classe = (ticker, rf) => rf ? "etf" : (/11$/.test(ticker) ? "fii" : "acao");
const b3Norm = (s) => String(s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").trim();
// canonicaliza o nome da "Instituição" da B3 num nome curto de corretora (agrupa variações: "BANCO BTG
// PACTUAL S/A." / "S.A." → "BTG Pactual"; "XP INVESTIMENTOS CCTVM" / "CORRETORA DE CAMBIO" → "XP"). Alimenta
// o de-para instituição→conta na conciliação. Aplicado também ao NOME das contas p/ pré-preencher o mapa.
const B3_BROKERS = [[/btg/, "BTG Pactual"], [/\bclear\b/, "Clear"], [/\brico\b/, "Rico"], [/\bxp\b|xp invest/, "XP"], [/\binter\b/, "Inter"], [/genial/, "Genial"], [/rp financeira/, "RP Financeira"], [/nubank|nu invest|nu pagamentos/, "Nubank"], [/itau/, "Itaú"], [/bradesco/, "Bradesco"], [/\bc6\b/, "C6"], [/santander/, "Santander"], [/modal/, "Modal"], [/avenue/, "Avenue"], [/\btoro\b/, "Toro"], [/agora/, "Ágora"], [/guide/, "Guide"], [/warren/, "Warren"], [/mirae/, "Mirae"], [/safra/, "Safra"], [/easynvest/, "Easynvest"], [/banco do brasil/, "Banco do Brasil"], [/caixa economica/, "Caixa"]];
function b3Broker(inst) {
  const s = String(inst || "").trim(); if (!s) return "Instituição não identificada";
  const n = b3Norm(s);
  for (const [re, name] of B3_BROKERS) if (re.test(n)) return name;
  const clean = s.replace(/\b(S[\/.]?A\.?|LTDA\.?|CCTVM|CCVM|DTVM|SCFI|CVM|CFI|CORRETORA|DISTRIBUIDORA|TITULOS|VALORES|MOBILIARIOS|INVESTIMENTOS?|DE|E|DO|GRUPO)\b/gi, "").replace(/[.,]/g, "").replace(/\s+/g, " ").trim();
  return clean ? clean.replace(/\b\w/g, (c) => c.toUpperCase()) : s;
}
// agrupa items por linha (mesmo y) e ordena por x
function b3Rows(items) {
  const rows = {};
  items.forEach((it) => { const s = (it.str || "").trim(); if (!s) return; const y = Math.round(it.y); (rows[y] = rows[y] || []).push({ x: it.x, s }); });
  return Object.keys(rows).map(Number).sort((a, b) => b - a).map((y) => ({ y, toks: rows[y].sort((p, q) => p.x - q.x) }));
}
// NEGOCIAÇÃO: cada linha "Compra/Venda … TICKER qtd R$preço R$valor". Parse da direita (2 últimos R$
// = preço e valor; qtd = nº antes; ticker = último código-de-negociação antes). Data vem do cabeçalho.
function b3ParseNegPage(items, ctx) {
  const out = []; ctx = ctx || { data: "" };
  for (const row of b3Rows(items)) {
    const toks = row.toks, first = toks[0].s;
    const d = b3Date(first); if (d) { ctx.data = d; continue; }
    if (!/^(Compra|Venda)$/i.test(first)) continue;
    const moneys = toks.filter((t) => b3Money(t.s) !== null);
    if (moneys.length < 2) continue;
    const preco = b3Money(moneys[moneys.length - 2].s), valor = b3Money(moneys[moneys.length - 1].s);
    const pre = toks.filter((t) => t.x < moneys[0].x);
    let qi = -1; for (let i = pre.length - 1; i >= 0; i--) { if (/^[\d.]+(,\d+)?$/.test(pre[i].s)) { qi = i; break; } }
    if (qi < 0) continue;
    const qtd = parseValor(pre[qi].s);
    let ticker = ""; for (let i = qi - 1; i >= 0; i--) { if (b3IsTicker(pre[i].s)) { ticker = pre[i].s; break; } }
    if (!ticker || !qtd) continue;
    const rf = pre.some((t) => /Renda\s*Fixa/i.test(t.s));
    out.push({ iso: ctx.data, tipo: /venda/i.test(first) ? "venda" : "compra", ticker, classe: b3Classe(ticker, rf), qtd, preco: preco || (valor / qtd) });
  }
  return out;
}
// MOVIMENTAÇÃO (PDF): linhas quebram em várias y. Âncora = valor na coluna direita (x grande, >0); tipo,
// ticker, qtd e preço são achados por proximidade em y. Captura proventos (Dividendo/JCP/Rendimento/juros/
// reembolso/leilão) E trades com rótulo EXPLÍCITO Compra/Venda. O PDF NÃO traz a coluna Entrada/Saída, então
// "Transferência - Liquidação" (a maioria das compras/vendas de ações) fica sem direção e é ignorada aqui —
// para o histórico COMPLETO de compras/vendas, use o relatório de Movimentação em Excel. Sem ticker = ignora.
function b3ParseMovPage(items, ctx) {
  ctx = ctx || { data: "" };
  const all = []; items.forEach((it) => { const s = (it.str || "").trim(); if (s) all.push({ x: it.x, y: it.y, s }); });
  const out = [];
  for (const t of all.slice().sort((a, b) => b.y - a.y)) {
    const d = b3Date(t.s); if (d) { ctx.data = d; continue; }
    const v = b3Money(t.s);
    if (v === null || v <= 0 || t.x < 500) continue; // só a coluna Valor da Operação
    const near = all.filter((o) => Math.abs(o.y - t.y) <= 10);
    const typeTok = b3Norm(near.filter((o) => o.x < 110).map((o) => o.s).join(" "));
    let ticker = ""; for (const o of near) { const m = o.s.match(/\b([A-Z0-9]{4,6})\s*-\s/); if (m && b3IsTicker(m[1])) { ticker = m[1]; break; } }
    if (!ticker) continue;
    if (/dividendo|rendimento|juros sobre capital|pagamento de juros|leilao de fracao|reembolso/.test(typeTok) && !/transferido/.test(typeTok)) {
      out.push({ iso: ctx.data, tipo: "provento", ticker, classe: b3Classe(ticker, false), valor: v });
    } else if (/^(compra|venda)\b/.test(typeTok) && !/compra ?\/ ?venda/.test(typeTok)) {
      const monies = near.filter((o) => o.x < t.x && b3Money(o.s) !== null).sort((a, b) => b.x - a.x); // R$ à esquerda do valor
      const preco = monies.length ? b3Money(monies[0].s) : null;
      const nums = near.filter((o) => o.x < (monies.length ? monies[0].x : t.x) && /^[\d.]+(,\d+)?$/.test(o.s)).sort((a, b) => b.x - a.x);
      const qtd = nums.length ? parseValor(nums[0].s) : null;
      if (qtd && preco) out.push({ iso: ctx.data, tipo: /^venda/.test(typeTok) ? "venda" : "compra", ticker, classe: b3Classe(ticker, false), qtd, preco });
    }
  }
  return out;
}
// lê um PDF B3 inteiro → lista de movimentos de ativo ({iso,tipo,ticker,classe,qtd,preco} ou provento).
async function parseB3PDF(buffer) {
  const pdfjs = await loadPdfLib();
  const doc = await pdfjs.getDocument({ data: new Uint8Array(buffer) }).promise;
  const page1 = await (await doc.getPage(1)).getTextContent();
  const items1 = page1.items.map((it) => ({ str: it.str, x: it.transform[4], y: it.transform[5] }));
  const kind = b3Kind(items1);
  if (!kind) return { kind: null, moves: [] };
  const ctx = { data: "" }; let moves = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const tc = await (await doc.getPage(p)).getTextContent();
    const items = tc.items.map((it) => ({ str: it.str, x: it.transform[4], y: it.transform[5] }));
    moves = moves.concat(kind === "neg" ? b3ParseNegPage(items, ctx) : b3ParseMovPage(items, ctx));
  }
  return { kind, moves };
}
/* ---------- Excel B3 (relatório de Movimentação, .xlsx): a fonte COMPLETA de compra/venda/provento ---------- */
// leitor .xlsx puro (sem lib): descompacta o zip com DecompressionStream('deflate-raw') e lê o XML por regex.
async function xlsxInflateRaw(bytes) {
  const ds = new DecompressionStream("deflate-raw"), w = ds.writable.getWriter();
  w.write(bytes); w.close();
  const chunks = [], reader = ds.readable.getReader();
  for (;;) { const { done, value } = await reader.read(); if (done) break; chunks.push(value); }
  let len = 0; chunks.forEach((c) => (len += c.length));
  const out = new Uint8Array(len); let o = 0; chunks.forEach((c) => { out.set(c, o); o += c.length; });
  return out;
}
// descompacta um .xlsx (zip) → { nome: Uint8Array } dos arquivos que interessam (via central directory)
async function xlsxUnzip(buffer, want) {
  const u8 = new Uint8Array(buffer), dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let eocd = -1;
  for (let i = u8.length - 22; i >= 0 && i > u8.length - 22 - 65536; i--) { if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; } }
  if (eocd < 0) throw new Error("não é um Excel (.xlsx) válido");
  const nEntries = dv.getUint16(eocd + 10, true); let p = dv.getUint32(eocd + 16, true);
  const td = new TextDecoder("utf-8"), out = {};
  for (let e = 0; e < nEntries && dv.getUint32(p, true) === 0x02014b50; e++) {
    const method = dv.getUint16(p + 10, true), compSize = dv.getUint32(p + 20, true);
    const nameLen = dv.getUint16(p + 28, true), extraLen = dv.getUint16(p + 30, true), commLen = dv.getUint16(p + 32, true);
    const localOff = dv.getUint32(p + 42, true), name = td.decode(u8.subarray(p + 46, p + 46 + nameLen));
    if (!want || want(name)) {
      const lNameLen = dv.getUint16(localOff + 26, true), lExtraLen = dv.getUint16(localOff + 28, true);
      const dataStart = localOff + 30 + lNameLen + lExtraLen, comp = u8.subarray(dataStart, dataStart + compSize);
      out[name] = method === 0 ? comp.slice() : await xlsxInflateRaw(comp);
    }
    p += 46 + nameLen + extraLen + commLen;
  }
  return out;
}
const xmlUnescape = (s) => s.replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d)).replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
const xlsxColIdx = (ref) => { const m = String(ref).match(/^([A-Z]+)/); if (!m) return 0; let n = 0; for (const ch of m[1]) n = n * 26 + (ch.charCodeAt(0) - 64); return n - 1; };
// lê a 1ª planilha de um .xlsx → array de linhas (cada linha = array de células string/number)
async function readXlsx(buffer) {
  const files = await xlsxUnzip(buffer, (n) => n === "xl/sharedStrings.xml" || /^xl\/worksheets\/sheet\d+\.xml$/.test(n));
  const td = new TextDecoder("utf-8"), shared = [];
  if (files["xl/sharedStrings.xml"]) {
    const xml = td.decode(files["xl/sharedStrings.xml"]); const reSi = /<si>([\s\S]*?)<\/si>/g; let m;
    while ((m = reSi.exec(xml))) { let txt = ""; const reT = /<t[^>]*>([\s\S]*?)<\/t>/g; let t; while ((t = reT.exec(m[1]))) txt += t[1]; shared.push(xmlUnescape(txt)); }
  }
  const sheetName = Object.keys(files).filter((n) => /worksheets/.test(n)).sort()[0];
  if (!sheetName) throw new Error("planilha vazia");
  const xml = td.decode(files[sheetName]), rows = [];
  const reRow = /<row[^>]*>([\s\S]*?)<\/row>/g; let r;
  while ((r = reRow.exec(xml))) {
    const cells = []; const reC = /<c\s+([^>]*?)(\/>|>([\s\S]*?)<\/c>)/g; let c;
    while ((c = reC.exec(r[1]))) {
      const attrs = c[1], body = c[3] || "";
      const refM = attrs.match(/r="([A-Z]+\d+)"/), idx = refM ? xlsxColIdx(refM[1]) : cells.length;
      const tM = attrs.match(/t="([^"]+)"/), type = tM ? tM[1] : "n";
      let val = null;
      if (type === "s") { const v = body.match(/<v>([\s\S]*?)<\/v>/); val = v ? shared[+v[1]] : ""; }
      else if (type === "inlineStr") { let txt = ""; const reT = /<t[^>]*>([\s\S]*?)<\/t>/g; let t; while ((t = reT.exec(body))) txt += t[1]; val = xmlUnescape(txt); }
      else { const v = body.match(/<v>([\s\S]*?)<\/v>/); val = v ? (type === "str" ? xmlUnescape(v[1]) : parseFloat(v[1])) : null; }
      cells[idx] = val;
    }
    rows.push(cells);
  }
  return rows;
}
// classifica um movimento do relatório de Movimentação → {tipo} (compra/venda/provento) ou null (ignora).
// Direção do trade vem de Entrada/Saída (Crédito=compra, Débito=venda) — só o Excel traz essa coluna.
function b3MovClass(mov, es) {
  const m = b3Norm(mov), credito = /^cred/.test(b3Norm(es));
  if (/dividendo|rendimento|juros sobre capital|pagamento de juros|amortiza|leilao de fracao|reembolso/.test(m) && !/transferido/.test(m))
    return { tipo: "provento", sign: credito && !/cancel/.test(m) ? 1 : -1 };
  if (m === "compra" || m === "aplicacao") return { tipo: "compra" };            // aporte (ações e RF)
  if (m === "venda" || m === "resgate" || m === "resgate antecipado" || m === "vencimento") return { tipo: "venda" }; // resgate/baixa
  if (/compra ?\/ ?venda|transferencia - liquidacao/.test(m)) return { tipo: credito ? "compra" : "venda" };
  return null; // empréstimo, transferência simples, subscrição, bonificação, retirada de custódia…
}
// prefixos de renda fixa da B3 (o produto vem como "TIPO - CÓDIGO - Emissor")
const B3_RF_PREFIX = /^(CDB|RDB|LCI|LCA|LC|LF|LIG|LCD|CRA|CRI|CRP|DEB|DPGE|CDCA|NC|LH|LFT)$/;
// classifica o Produto → {ticker, nome, isRF}. 1) ativo listado (ticker B3); 2) RF codificada (CDB/CRA/CRI/DEB…);
// 3) RF sem código (Tesouro Direto). Opções ("Opção de Compra - …") e o resto → ticker "" (ignorado).
function b3Produto(prod) {
  const s = String(prod || "").trim(), i = s.indexOf(" - ");
  const p0 = (i < 0 ? s : s.slice(0, i)).trim().toUpperCase();
  if (b3IsTicker(p0)) return { ticker: p0, nome: s.slice(i + 3).trim(), isRF: false }; // ação/FII/ETF
  const parts = s.split(" - ").map((x) => x.trim());
  if (B3_RF_PREFIX.test(p0) && parts.length >= 2) return { ticker: (parts[1] || p0).toUpperCase(), nome: parts.slice(2).join(" - ") || p0, isRF: true };
  if (i < 0 && /tesouro|letra financeira|cdb|lci|lca/i.test(s)) return { ticker: s.toUpperCase().replace(/\s+/g, " ").slice(0, 40), nome: s, isRF: true };
  return { ticker: "", nome: s, isRF: false };
}
const b3IsoBR = (d) => { const m = String(d || "").trim().match(/^(\d{2})\/(\d{2})\/(\d{4})$/); return m ? `${m[3]}-${m[2]}-${m[1]}` : ""; };
const b3Num = (v) => { if (typeof v === "number") return isFinite(v) ? v : null; if (v == null) return null; const s = String(v).replace(/R\$|\s|\./g, "").replace(",", "."); const n = parseFloat(s); return isNaN(n) ? null : n; };
// relatório de MOVIMENTAÇÃO da B3 em Excel → {kind, moves}. Fonte COMPLETA (compra/venda + proventos, todo o histórico).
function b3ParseMovXlsx(rows) {
  const hdr = (rows[0] || []).map(b3Norm), col = (kw) => hdr.findIndex((h) => h.includes(kw));
  const iES = col("entrada"), iData = col("data"), iMov = col("moviment"), iProd = col("produto"), iInst = col("institui"), iQtd = col("quantidade"), iPU = col("preco"), iVal = col("valor");
  if (iMov < 0 || iProd < 0 || iVal < 0) return { kind: null, moves: [] };
  const out = [];
  for (let r = 1; r < rows.length; r++) {
    const row = rows[r]; if (!row) continue;
    const cls = b3MovClass(row[iMov], row[iES]); if (!cls) continue;
    const { ticker, nome, isRF } = b3Produto(row[iProd]); if (!ticker) continue; // sem ticker/RF-code = ignora (opções etc.)
    const iso = b3IsoBR(row[iData]); if (!iso) continue;
    const instituicao = iInst >= 0 ? String(row[iInst] || "").replace(/\s+/g, " ").trim() : "";
    const broker = b3Broker(instituicao);
    const classe = isRF ? "rf" : b3Classe(ticker, false);
    const valor = b3Num(row[iVal]);
    if (cls.tipo === "provento") {
      if (!valor) continue;
      const qAtivo = b3Num(row[iQtd]); // quantidade de ativos que gerou o provento (ex.: 44 cotas → dividendo)
      out.push({ iso, tipo: "provento", ticker, nome, classe, instituicao, broker, valor: cls.sign * valor, qtd: qAtivo && qAtivo > 0 ? qAtivo : undefined });
    } else {
      const qtd = b3Num(row[iQtd]), preco = b3Num(row[iPU]);
      if (!qtd || qtd <= 0 || !preco || preco <= 0) continue; // trade real tem qtd e preço (custódia/empréstimo/vencimento sem valor não)
      out.push({ iso, tipo: cls.tipo, ticker, nome, classe, instituicao, broker, qtd, preco });
    }
  }
  return { kind: "mov", moves: out };
}
// lê um arquivo da B3 → {kind, moves}: PDF (Negociação/Movimentação) OU Excel (.xlsx, relatório de Movimentação).
async function parseB3File(file) {
  const buf = await file.arrayBuffer();
  if (/\.xlsx$/i.test(file.name || "")) return b3ParseMovXlsx(await readXlsx(buf));
  return parseB3PDF(buf);
}
/* ---------- aprender com o histórico: sugestão a partir dos SEUS lançamentos ----------
   As RECON_RULES abaixo são uma lista fixa de palavras-chave apontando pra categorias genéricas —
   quem migrou pro Kakeibo (Fixos/Sobrevivência/Lazer/Extras) quase nunca via uma regra casar. Aqui a
   régua passa a ser o histórico do próprio usuário: a descrição do extrato é comparada com a de cada
   lançamento já classificado e o vencedor "vota" na categoria. Como todo item conciliado vira
   lançamento, corrigir uma sugestão ensina a próxima importação — não há nada pra treinar à mão.  */
// ruído de extrato que não identifica o estabelecimento (aparece em tudo e só atrapalha a semelhança)
const LEARN_STOP = new Set(("pix compra compras cartao credito debito deb cred transf transferencia transferencias "
  + "recebido recebida recebimento enviado enviada envio pagamento pagto pgto para por com das dos ref via "
  + "boleto tarifa saque deposito ltda me eireli epp mei sao www com net online app mensalidade parcela parc "
  + "titular conta banco bco agencia doc ted elo visa master mastercard").split(" "));
const LEARN_MIN = 0.56; // semelhança mínima pra confiar no histórico (0–1); abaixo disso cai nas regras
// (0,5 deixava "iFood - NuPay" herdar de "Uber - NuPay" só pela forma de pagamento em comum)
const LEARN_IDF_MIN = 0.8; // o que as duas descrições têm em comum precisa ser palavra que informa algo
function learnNorm(s) {
  return (s || "").toString().toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ").trim();
}
// tokens que identificam o estabelecimento: sem ruído, sem número de documento/data, ≥3 letras
function learnTokens(s) {
  return learnNorm(s).split(" ").filter((w) => w.length >= 3 && !/^\d+$/.test(w) && !/\d{3}/.test(w) && !LEARN_STOP.has(w));
}
// índice do histórico (montado uma vez por importação — barato e sem cache pra invalidar)
function learnBuild() {
  const df = new Map(), docs = [];
  (state.tx || []).forEach((t) => {
    if (!t || !t.cat || t.tipo === "transferencia") return; // transferência não tem categoria a aprender
    const toks = [...new Set(learnTokens(t.desc))].sort();
    if (!toks.length) return;
    toks.forEach((w) => df.set(w, (df.get(w) || 0) + 1));
    docs.push({ toks, tipo: t.tipo, cat: t.cat, sub: t.sub || "", imovelId: t.imovelId || "", unidadeId: t.unidadeId || "",
      valor: Math.abs(numOr0(t.valor)), iso: t.iso || "", desc: t.desc || "" });
  });
  const idx = { docs, df, n: docs.length };
  docs.forEach((d) => { d.peso = d.toks.reduce((s, w) => s + learnIdf(idx, w), 0) || 1; });
  return idx;
}
// palavra rara pesa mais que palavra comum (senão "posto" e "loja" casariam tudo com tudo)
function learnIdf(idx, w) { return Math.log(1 + idx.n / (1 + (idx.df.get(w) || 0))); }
// quanto mais velho o lançamento, menos ele manda (categoria de 3 anos atrás pode ter mudado)
function learnRecencia(iso) {
  if (!iso) return 0.6;
  const meses = (new Date(TODAY_ISO) - new Date(iso)) / 2629800000;
  return meses <= 3 ? 1 : Math.max(0.45, 1 - (meses - 3) * 0.025);
}
/* Devolve {tipo,cat,sub,imovelId,unidadeId,sim,n,exemplo,conf} ou null.
   `valor` assinado vem do extrato e MANDA no tipo (receita/despesa) — o histórico só escolhe
   categoria/subcategoria. A exceção é o reembolso, que é crédito numa categoria de despesa: se os
   parecidos forem reembolso e o valor for positivo, a sugestão vem como reembolso. */
function learnSuggest(idx, desc, valor) {
  if (!idx || !idx.n) return null;
  const toks = [...new Set(learnTokens(desc))].sort();
  if (!toks.length) return null;
  const peso = toks.reduce((s, w) => s + learnIdf(idx, w), 0) || 1;
  // crédito também olha as DESPESAS: se o parecido é um lugar onde você só gasta, a entrada é estorno
  // — no MeuCaixa isso é reembolso (crédito numa categoria de despesa, que abate o total).
  const entra = valor < 0 ? ["despesa"] : ["receita", "reembolso", "despesa"];
  const grupos = new Map();
  let melhor = null, totalW = 0;
  idx.docs.forEach((d) => {
    if (!entra.includes(d.tipo)) return;
    let comum = 0;
    toks.forEach((w) => { if (d.toks.includes(w)) comum += learnIdf(idx, w); });
    if (comum < LEARN_IDF_MIN) return;
    // cobertura dos DOIS lados: quanto do lançamento antigo está na descrição nova e vice-versa. O
    // lado mais coberto manda (o banco trunca nome: "NORDESTAO SUPERMERCADOS" vira "NORDESTAO", e
    // "NETFLIX.COM ESTORNO" ganha uma palavra) — mas o outro lado ainda pesa, senão uma palavra
    // genérica em comum casaria tudo com tudo.
    const covD = comum / d.peso, covN = comum / peso;
    const sim = 0.65 * Math.max(covD, covN) + 0.35 * Math.min(covD, covN);
    if (sim < LEARN_MIN) return;
    const bonus = d.valor > 0 && Math.abs(d.valor - Math.abs(valor)) < 0.01 ? 1.3 : 1; // mesmo valor = assinatura/conta fixa
    // sim⁴: um casamento quase exato tem que valer mais que muitos casamentos mornos somados — com
    // sim² o salário "Pix recebido HENRIQUE SPENCER ALBUQUERQUE" perdia pro monte de reembolsos do
    // airbnb que também trazem o nome dele.
    const w = Math.pow(sim, 4) * learnRecencia(d.iso) * bonus;
    totalW += w;
    const k = `${d.tipo}|${d.cat}|${d.sub}`;
    const g = grupos.get(k) || { tipo: d.tipo, cat: d.cat, sub: d.sub, w: 0, n: 0, sim: 0, top: d, imv: new Map() };
    g.w += w; g.n++;
    if (sim > g.sim) { g.sim = sim; g.top = d; }
    if (d.imovelId) g.imv.set(d.imovelId + "|" + (d.unidadeId || ""), (g.imv.get(d.imovelId + "|" + (d.unidadeId || "")) || 0) + w);
    grupos.set(k, g);
    if (!melhor || g.w > melhor.w) melhor = g;
  });
  if (!melhor || !totalW) return null;
  let tipo = melhor.tipo;
  if (valor > 0 && tipo === "despesa") {
    if (melhor.sim < 0.6) return null; // virar a entrada em reembolso exige semelhança forte
    tipo = "reembolso";
  }
  const share = melhor.w / totalW; // o quanto a categoria vencedora domina (histórico coerente?)
  const forca = 0.88 + 0.12 * Math.min(melhor.n, 4) / 4; // 1 exemplo vale menos que 4
  const imvTop = [...melhor.imv.entries()].sort((a, b) => b[1] - a[1])[0];
  const [imovelId, unidadeId] = imvTop ? imvTop[0].split("|") : ["", ""];
  return { tipo, cat: melhor.cat, sub: melhor.sub, imovelId, unidadeId,
    sim: melhor.sim, n: melhor.n, exemplo: melhor.top.desc,
    conf: Math.max(58, Math.min(97, Math.round(52 + 45 * melhor.sim * (0.6 + 0.4 * share) * forca))) };
}
/* Regras por palavra-chave — a rede de segurança pro estabelecimento que você NUNCA lançou antes
   (churrascaria nova, posto novo). Antes cada regra apontava pra um nome fixo de categoria
   ("LAZER", "Custo de Vida") que praticamente ninguém tem — quem migrou pro Kakeibo nunca via uma
   regra pegar. Agora a regra aponta pra um CONCEITO e `ruleResolve` acha, na árvore do usuário, a
   categoria/subcategoria cujo nome corresponde ("comer fora" pode ser sub de Lazer aqui e categoria
   "Alimentação" ali). Sem correspondência a regra simplesmente não vale. */
const RECON_RULES = [
  { kw: ["ifood", "rappi", "restaurante", "refeicoes", "lanchonete", "lanche", "burger", "burguer", "hamburg", "pizza", "padaria", "churrascaria", "espetinho", "acai", "sorvete", "gelateria", "cafeteria", "confeitaria", "bolo", "sushi", "temaki", "bistro", "pastelaria", "pizzaria", "alimentos e bebidas", "comercial de alimentos"], alvo: ["comer fora", "restaurante", "alimentacao", "refeicoes", "comida"] },
  { kw: ["uber", "99app", "99pop", "posto", "shell", "ipiranga", "combustiv", "gasolina", "estacion", "pedagio", "sem parar", "lava jato", "auto center", "centro automotivo", "oficina", "pneus", "mecanica"], alvo: ["transporte", "carro", "combustivel", "locomocao"] },
  { kw: ["supermerc", "mercadinho", "nordestao", "carrefour", "feira", "hortifruti", "atacad", "assai", "quitanda", "acougue", "verduras"], alvo: ["mercado", "supermercado", "feira", "alimentacao"] },
  { kw: ["netflix", "spotify", "assinatura", "prime video", "hbo", "max ", "disney", "youtub", "google one", "icloud", "claude", "chatgpt", "openai", "anthropic", "claro flex", "vivo fibra", "academia", "smart fit"], alvo: ["assinaturas", "streaming", "assinatura"] },
  { kw: ["farmacia", "drogaria", "drogasil", "pague menos", "pacheco", "consulta", "laboratorio", "hospital", "unimed", "hapvida", "odonto", "clinica"], alvo: ["saude", "remedio", "farmacia", "plano de saude"] },
  { kw: ["energia", "enel", "cosern", "neoenergia", "cemig", "light ", "saneamento", "caern", "sabesp", "companhia energetica", "internet", "fibra", "gas "], alvo: ["contas de casa", "contas", "utilidades", "moradia"] },
  { kw: ["aluguel", "condominio", "habitacao", "imobiliaria"], alvo: ["aluguel e condominio", "aluguel", "moradia"] },
  { kw: ["petshop", "pet shop", "veterinar", "racao"], alvo: ["pet", "animais"] },
  { kw: ["salario", "pro-labore", "pro labore", "prolabore", "folha de pagamento"], alvo: ["salario"], tipo: "receita" },
  { kw: ["dividendo", "rendimento", "cdb", "tesouro", "renda fixa", "juros sobre capital", "cashback"], alvo: ["renda fixa", "rendimentos", "dividendos"], tipo: "receita" },
  { kw: ["amazon", "mercado livre", "mercadolivre", "magazine", "aliexpress", "shopee", "shein", "renner", "riachuelo", "otica", "calcados", "comercio de roupas"], alvo: ["comprinhas", "compras", "roupas", "vestuario"] },
];
// nome-conceito → categoria/subcategoria REAIS do usuário. Casa por tokens (todas as palavras do
// conceito presentes no nome), não por `includes` solto: "casa" dentro de "Contas de casa" casaria
// coisa errada. Subcategoria tem prioridade sobre categoria (é o nível onde o conceito costuma viver).
function ruleResolve(alvos, tipo) {
  const tree = catTree[tipo === "receita" ? "receita" : "despesa"] || [];
  const bate = (nome, alvo) => {
    const a = learnNorm(alvo).split(" ").filter(Boolean), n = learnNorm(nome).split(" ").filter(Boolean);
    return a.length && a.every((w) => n.includes(w));
  };
  for (const alvo of alvos) for (const c of tree) for (const s of c.subs) if (bate(s, alvo)) return { cat: c.nome, sub: s };
  for (const alvo of alvos) for (const c of tree) if (bate(c.nome, alvo)) return { cat: c.nome, sub: "" };
  return null;
}
// `used` = ids de lançamentos já casados por outro item deste mesmo extrato. Sem isso, duas compras
// idênticas no extrato casavam as duas com o MESMO lançamento existente e a segunda (que é nova de
// verdade) era silenciosamente engolida como duplicata.
function findReconMatch(p, used) {
  if (!p.iso) return null;
  const acc = state.reconAccount;
  // só casa com lançamentos da MESMA conta que está sendo conciliada — senão uma compra do cartão
  // "casaria" falsamente com um lançamento de outra conta do mesmo valor e não seria criada no commit.
  return state.tx.find((t) => t.status !== "importado"
    && !(used && used.has(t.id))
    && (t.conta === acc || t.origem === acc || t.destino === acc)
    && Math.abs(Math.abs(t.valor) - Math.abs(p.valor)) < 0.01
    && t.iso && Math.abs((new Date(t.iso) - new Date(p.iso)) / 864e5) <= 3) || null;
}
// ids já casados pelos itens atuais da conciliação (usado ao adicionar item manualmente)
function reconUsedIds() { const s = new Set(); state.recon.forEach((r) => { if (r.matchId != null) s.add(r.matchId); }); return s; }
function catExists(tipo, nome) { return catTree[tipo] && catTree[tipo].some((c) => c.nome === nome); }
// detecta parcela "N/M" na descrição (com palavra parcela, ou N/M ao fim) — evita confundir com data
function parseInstallment(desc) {
  const d = (desc || "").trim();
  const m = d.match(/parc\w*\D*(\d{1,2})\s*(?:\/|de)\s*(\d{1,2})/i)
    || d.match(/(\d{1,2})\s*\/\s*(\d{1,2})\s*$/)
    || d.match(/\b(\d{1,2})\s+de\s+(\d{1,2})\s*$/i);
  if (!m) return null;
  const n = +m[1], tot = +m[2];
  if (tot < 2 || tot > 24 || n < 1 || n > tot) return null;
  return { n, m: tot };
}
// Descrições que chegam DESATIVADAS na conciliação: varredura automática do próprio banco (o dinheiro sai
// e volta da aplicação, não é receita nem despesa). Some por padrão, mas dá pra reativar item a item.
// Para somar outro banco, acrescente o padrão aqui.
const AUTO_IGNORA = /rende\s*f[áa]cil|aplica[çc][ãa]o\s+autom[áa]tica|resgate\s+autom[áa]tico/i;
function buildRecon(parsed, account) {
  // Cartão: fatura (ex.: Nubank) costuma trazer compras como valor POSITIVO. Se num cartão a maioria
  // dos valores é positiva, inverte o sinal para que compras contem como despesa.
  const acc = accounts.find((a) => a.nome === account);
  let flip = 1;
  if (acc && acc.tipo === "cartao") {
    const pos = parsed.filter((p) => p.valor > 0).length, neg = parsed.filter((p) => p.valor < 0).length;
    if (pos > neg) flip = -1;
  }
  const isPay = (d) => /pagamento\s*(recebido|de\s*fatura|fatura)?|pgto|pagto/i.test(d || "");
  // conta de origem plausível pro pagamento da fatura (antes era a string "Pagamento", uma conta que
  // não existe — o saldo entrava no cartão sem sair de lugar nenhum). O usuário confirma/edita.
  const origemPad = (accounts.find((a) => !a.arquivada && a.grupo === "fin" && a.tipo !== "cartao" && a.nome !== account) || {}).nome || account;
  const used = new Set(); // cada lançamento existente só casa com UM item do extrato
  const learn = learnBuild(); // índice do histórico: a sugestão olha o que VOCÊ já classificou antes
  const repUsados = new Set(); // conta de temporada: cada repasse do Airbnb só casa com UM crédito do extrato
  return parsed.slice(0, 300).map((p, idx) => {
    // pagamento de fatura do cartão → transferência (não é receita/despesa do orçamento)
    if (acc && acc.tipo === "cartao" && isPay(p.desc) && p.valor * flip > 0) {
      // também procura correspondência: sem isso, reimportar o mesmo extrato duplicava o pagamento
      const pm = findReconMatch({ iso: p.iso, valor: Math.abs(p.valor) }, used);
      if (pm) used.add(pm.id);
      return { id: "imp" + idx, raw: p.desc, valor: Math.abs(p.valor), iso: p.iso, sug: { tipo: "transferencia", origem: origemPad, destino: account }, conf: 90, match: pm ? `${pm.desc} · ${pm.data}` : null, matchId: pm ? pm.id : null, status: pm ? "ignorado" : "pendente", note: "Pagamento de fatura — transferência, não entra no orçamento (confira a conta de origem)" };
    }
    // parcelas: "1/N" lança o valor CHEIO na 1ª parcela (×N) e as seguintes (n>1) vêm ignoradas —
    // vale tanto pro extrato de banco quanto pra fatura de cartão (a compra é registrada por inteiro na 1ª).
    const inst = parseInstallment(p.desc);
    let valor = p.valor * flip, status = "pendente", note = null, pulado = false;
    if (inst) {
      if (inst.n === 1) { valor = valor * inst.m; note = `Parcela 1/${inst.m} — importando o valor cheio (${inst.m}×)`; }
      else { status = "ignorado"; pulado = true; note = `Parcela ${inst.n}/${inst.m} — o total já foi lançado na 1ª`; }
    }
    // Varredura automática de aplicação/resgate do PRÓPRIO banco (BB Rende Fácil): o dinheiro sai da conta
    // e volta pra ela, não é receita nem despesa — e aparece dezenas de vezes no extrato. Vem DESATIVADA
    // (pedido do usuário). Não é `pulado`: dá pra reativar normalmente se quiser lançar como transferência.
    let autoIgn = false;
    if (!inst && AUTO_IGNORA.test(p.desc || "")) { status = "ignorado"; autoIgn = true; note = "Aplicação/resgate automático do banco — não é receita nem despesa. Reative se quiser lançar."; }
    const isDesp = valor < 0;
    // 1º o histórico do usuário (lançamentos parecidos), 2º as regras fixas, 3º a 1ª categoria do tipo
    const apr = learnSuggest(learn, p.desc, valor);
    const hay = learnNorm(p.desc); // sem acento: "farmácia" casa com a keyword "farmacia"
    const rule0 = apr ? null : RECON_RULES.find((r) => r.kw.some((k) => hay.includes(k.trim())));
    // o SINAL do extrato manda no tipo; a regra só escolhe categoria (uma regra marcada `tipo:"receita"`
    // num débito simplesmente não vai achar a categoria dela na árvore de despesa, e cai fora)
    const tipo = apr ? apr.tipo : (isDesp ? "despesa" : "receita");
    const tree = catTree[tipo === "receita" ? "receita" : "despesa"] || []; // reembolso usa a árvore de despesa
    const rule = rule0 ? ruleResolve(rule0.alvo, tipo) : null; // a regra só vale se o usuário tem a categoria
    const quer = apr ? apr.cat : (rule ? rule.cat : null);
    // categoria: a aprendida/da regra se ainda existir, senão a 1ª do tipo
    const catObj = (quer && tree.some((c) => c.nome === quer) ? tree.find((c) => c.nome === quer) : tree[0]) || null;
    const cat = catObj ? catObj.nome : "Outros";
    // subcategoria SEMPRE pré-preenchida: a aprendida/da regra se pertencer à categoria, senão a 1ª sub real
    // (ignora o fallback em que a única "sub" é o próprio nome da categoria)
    const firstSub = catObj ? (catObj.subs.find((s) => s !== catObj.nome) || "") : "";
    const querSub = apr ? apr.sub : (rule ? rule.sub : "");
    const sub = (querSub && catObj && catObj.subs.includes(querSub)) ? querSub : firstSub;
    const match = findReconMatch({ iso: p.iso, valor }, used);
    if (match) { used.add(match.id); status = "ignorado"; } // já existe um lançamento igual → vem marcado com X (reative p/ contar)
    const conf = Math.min((apr ? apr.conf : rule ? 85 : 55) + (match ? 12 : 0), 99);
    const sug = { tipo, cat, sub, conta: account };
    // etiqueta de imóvel aprendida (só vale na categoria de imóvel de renda — igual ao resto do app)
    if (apr && apr.imovelId && typeof IMV_CAT !== "undefined" && cat === IMV_CAT) {
      sug.imovelId = apr.imovelId; if (apr.unidadeId) sug.unidadeId = apr.unidadeId;
    }
    // palpite de imóvel: se a descrição traz o nome do imóvel/inquilino, já pré-preenche (editável)
    const guess = imvGuessFromText(p.desc, tipo);
    if (guess) {
      sug.imovelId = guess.imovelId; if (guess.unidadeId) sug.unidadeId = guess.unidadeId;
      // casou um imóvel → é lançamento de imóvel de renda: força a categoria certa (senão cairia na 1ª
      // categoria/regra genérica). Receita de inquilino ⇒ "Aluguel"; despesa do imóvel ⇒ "Outros".
      if (typeof IMV_CAT !== "undefined" && catExists(tipo, IMV_CAT)) {
        sug.cat = IMV_CAT;
        const subs = imvSubsFor(tipo), want = tipo === "receita" ? "Aluguel" : "Outros";
        sug.sub = subs.includes(want) ? want : (subs.find((s) => s !== IMV_CAT) || "");
      }
    }
    // conta de temporada (relatório ligado): crédito com o MESMO valor de um repasse do CSV do Airbnb já vem como
    // locação; "Rendimentos" da conta remunerada vai pra categoria de rendimentos. Fora dessas contas, nada muda.
    let abConf = null;
    if (tmpEnabled() && !isDesp && !inst) {
      const ab = tmpRepasseDoExtrato(p.iso, valor, repUsados), rd = !ab && /^rendimentos?$/i.test((p.desc || "").trim()) ? tmpRendimentoCat() : null;
      if (ab && ab.cat) { sug.tipo = "receita"; sug.cat = ab.cat; sug.sub = ab.sub; abConf = 97; note = `Repasse do Airbnb de ${ab.rp.d.slice(8, 10)}/${ab.rp.d.slice(5, 7)}${ab.hosp.length ? " — " + ab.hosp.join(", ") : ""}`; }
      else if (rd) { sug.tipo = "receita"; sug.cat = rd.cat; sug.sub = rd.sub; abConf = 90; }
    }
    return { id: "imp" + idx, raw: p.desc, valor: Math.abs(valor) * (isDesp ? -1 : 1), iso: p.iso, sug, conf: abConf || conf, match: match ? `${match.desc} · ${match.data}` : null, matchId: match ? match.id : null, status, note, pulado, autoIgn,
      aprend: abConf ? null : apr ? { exemplo: apr.exemplo, n: apr.n } : (rule ? { regra: true } : null) }; // de onde veio a sugestão (mostrado no card)
  });
}
let _manSeq = 0;
// "Adicionar lançamento" abre o MESMO modal de Nova transação, mas em modo conciliação
function openReconAdd() {
  state.modalRecon = true; state.modal = true; state.editTx = null;
  state.modalTipo = "despesa"; state.form = freshForm();
  if (state.reconAccount) { state.form.conta = state.reconAccount; state.form.origem = state.reconAccount; }
  state.acctMenu = null; state.pop = null;
  renderPop(); renderModal();
}
// converte o formulário do modal num item de conciliação (pendente), como se viesse do extrato
function formToRecon() {
  const v = parseValor(state.form.valor);
  const tipo = state.modalTipo === "receita" && state.form.reembolso ? "reembolso" : state.modalTipo;
  const iso = state.form.data || TODAY_ISO;
  const raw = (state.form.desc || "").trim() || TIPOS[tipo].label;
  const id = "man" + (_manSeq++);
  if (tipo === "transferencia") {
    const origem = state.form.origem || state.reconAccount, destino = state.form.destino || "—";
    const sign = destino === state.reconAccount ? 1 : -1;
    return { id, raw, valor: sign * Math.abs(v), iso, sug: { tipo: "transferencia", origem, destino }, conf: 100, match: null, status: "pendente", manual: true };
  }
  const signed = tipo === "despesa" ? -Math.abs(v) : Math.abs(v);
  const match = findReconMatch({ iso, valor: signed }, reconUsedIds());
  const sug = { tipo, cat: state.form.cat, sub: state.form.sub, conta: state.form.conta || state.reconAccount };
  if (imvEnabled() && state.form.imovelId && sug.cat === IMV_CAT) { sug.imovelId = state.form.imovelId; if (state.form.unidadeId) sug.unidadeId = state.form.unidadeId; } // etiqueta de imóvel só na categoria certa
  return { id, raw, valor: signed, iso, sug, conf: 100, match: match ? `${match.desc} · ${match.data}` : null, matchId: match ? match.id : null, status: "pendente", manual: true };
}
// cria o lançamento de ajuste (plug) do valor exato da diferença com o banco, como item pendente
// (aceitar/editar/ignorar). Positivo ⇒ receita; negativo ⇒ despesa. Categoria default = a 1ª do tipo
// (editável antes de aceitar). Some da UI assim que a diferença zera.
function reconPlug() {
  const d = reconDiff();
  if (d.banco === null || d.diff === 0) return;
  const tipo = d.diff > 0 ? "receita" : "despesa";
  const list = tipo === "receita" ? catTree.receita : catTree.despesa;
  const catObj = list[0] || { nome: "", subs: [] };
  const item = {
    id: "man" + (_manSeq++), raw: "Ajuste de saldo (conciliação)", valor: d.diff, iso: TODAY_ISO,
    sug: { tipo, cat: catObj.nome, sub: (catObj.subs && catObj.subs[0]) || "", conta: state.reconAccount },
    conf: 100, match: null, matchId: null, status: "pendente", manual: true, ajuste: true,
  };
  state.recon = [item, ...state.recon];
  state.editing = null;
  renderView();
}
function reconToTx(r) {
  const iso = r.iso || TODAY_ISO, tipo = r.sug.tipo;
  const base = { id: Date.now() + (_txSeq++), data: dataBR(iso), iso, desc: r.raw || TIPOS[tipo].label, tipo, status: "conciliado" };
  if (tipo === "transferencia") { const tf = reconTf(r); return { ...base, origem: tf.origem, destino: tf.destino || "—", valor: Math.abs(r.valor) }; }
  const list = tipo === "receita" ? catTree.receita : catTree.despesa, catObj = list.find((c) => c.nome === r.sug.cat);
  const tx = { ...base, cat: r.sug.cat, sub: r.sug.sub || (catObj && catObj.subs[0]) || "", conta: r.sug.conta, valor: tipo === "despesa" ? -Math.abs(r.valor) : Math.abs(r.valor) };
  if (imvEnabled() && r.sug.imovelId && r.sug.cat === IMV_CAT) { tx.imovelId = r.sug.imovelId; if (r.sug.unidadeId) tx.unidadeId = r.sug.unidadeId; } // etiqueta ao imóvel só na categoria certa
  return tx;
}
function addReconFile(file) {
  state.reconDone = null;
  const ext = (file.name.split(".").pop() || "").toLowerCase();
  const entry = { name: file.name, ext, parsed: ["ofx", "csv", "txt", "pdf"].includes(ext) ? null : "unsupported" };
  state.reconFiles.push(entry);
  if (entry.parsed === null) {
    const reader = new FileReader();
    reader.onerror = () => { entry.parsed = []; renderView(); };
    if (ext === "pdf") {
      reader.onload = () => { parsePDF(reader.result).then((rows) => { entry.parsed = rows; renderView(); }).catch(() => { entry.parsed = []; renderView(); }); };
      reader.readAsArrayBuffer(file);
    } else {
      reader.onload = () => { try { entry.parsed = ext === "ofx" ? parseOFX(reader.result) : parseCSV(reader.result); } catch (e) { entry.parsed = []; } renderView(); };
      reader.readAsText(file);
    }
  }
  renderView();
}
function addReconFiles(fileList) { [...fileList].forEach(addReconFile); }
// O seletor de arquivo da conciliação NÃO pode morar dentro da view: enquanto a janela do sistema está
// aberta, um redesenho assíncrono (cotações, histórico, sync/onStale) troca o `elView.innerHTML` e o
// <input> que recebe o arquivo é destruído — o change dispara num nó solto, não chega ao document e o
// arquivo some sem aviso (bug real: "não consigo adicionar o OFX"). Mesmo padrão do b3ImportPick: input
// próprio no <body>, fora da área redesenhada, removido depois de escolher.
// troca a conta DEPOIS de importar (antes só dava pelo "Reimportar", que jogava fora os arquivos). Relê o
// extrato pra conta nova em vez de só trocar o nome: cartão inverte o sinal (card-flip), e correspondências/
// dedup/aprendizado dependem da conta. Itens lançados à mão (ajuste, sem arquivo) vão junto, na conta nova.
function reconSwitchAccount(nome) {
  if (!nome || nome === state.reconAccount) return;
  const decididos = state.recon.filter((r) => r.status === "conciliado").length;
  if (decididos && !confirm(`Trocar para "${nome}" relê o extrato para essa conta.\n\nOs ${decididos} ${decididos === 1 ? "item aceito volta" : "itens aceitos voltam"} a ficar pendente${decididos === 1 ? "" : "s"} (nada foi salvo ainda).`)) { renderViewSoon(); return; }
  mclog("conciliação: trocar conta", { de: state.reconAccount, para: nome });
  const manuais = state.recon.filter((r) => r.manual).map((r) => ({ ...r, sug: { ...r.sug, conta: nome } }));
  state.reconAccount = nome;
  const all = reconAllParsed();
  state.recon = [...manuais, ...(all.length ? buildRecon(all, nome) : [])];
  state.reconPage = 0; state.editing = null; state.reconDone = null;
  renderViewSoon();
}
function reconFilePick() {
  const inp = document.createElement("input");
  inp.type = "file"; inp.multiple = true; inp.accept = ".ofx,.csv,.pdf,.xls,.xlsx,.qif,.txt";
  inp.style.display = "none"; document.body.appendChild(inp);
  inp.onchange = () => { const fs = inp.files ? [...inp.files] : []; inp.remove(); if (fs.length) addReconFiles(fs); };
  inp.click();
}
function reconAllParsed() { return state.reconFiles.reduce((a, f) => (Array.isArray(f.parsed) ? a.concat(f.parsed) : a), []); }
const ACTIONS = {
  "open-modal": openModal,
  "close-modal": closeModal,
  "save-tx": saveTx,
  "import": () => {
    state.reconDone = null; state.reconBank = "";
    const sel = document.querySelector("[data-imp-acct]");
    state.reconAccount = sel ? sel.value : (accounts.find((a) => !a.arquivada) || {}).nome;
    const all = reconAllParsed();
    if (!all.length) return; // sem arquivos lidos não há o que importar (botão fica desabilitado)
    state.recon = buildRecon(all, state.reconAccount); state.reconPage = 0;
    state.imported = true; state.editing = null; renderView();
  },
  // prosseguir SEM arquivo: entra na conciliação com a lista vazia — pra conferir o saldo do banco
  // (batimento) e/ou lançar à mão. Mesmo destino do `import`, só que sem extrato lido.
  "recon-empty": () => {
    state.reconDone = null; state.reconBank = "";
    const sel = document.querySelector("[data-imp-acct]");
    state.reconAccount = sel ? sel.value : (accounts.find((a) => !a.arquivada) || {}).nome;
    state.recon = []; state.reconFiles = []; state.reconPage = 0;
    state.imported = true; state.editing = null; renderView();
  },
  "reimport": () => { state.imported = false; state.recon = []; state.reconPage = 0; state.reconAccount = null; state.reconFiles = []; state.editing = null; state.reconBank = ""; renderView(); }, // limpa a lista tb (senão o badge fica aceso)
};

function wire() {
  document.addEventListener("click", (e) => {
    if (e.target.id === "overlay") { closeModal(); return; }
    if (e.target.id === "drill-overlay") { closeDrill(); return; }
    if (e.target.id === "pop-overlay") { closePop(); return; }
    if (e.target.closest("[data-pop-close]")) { closePop(); return; }
    // criar categoria/subcategoria inline (modal de transação / conciliação / dividir)
    const ino = e.target.closest("[data-inl-open]");
    if (ino) { const [w, lv] = ino.dataset.inlOpen.split("|"); if (inlIs(w, lv)) inlCancel(); else inlOpen(w, lv); return; }
    if (e.target.closest("[data-inl-ok]")) { inlCommit(); return; }
    if (e.target.closest("[data-inl-cancel]")) { inlCancel(); return; }
    const txo = e.target.closest("[data-tx-open]");
    if (txo) { openTxPop(txo.dataset.txOpen); return; }
    const txda = e.target.closest("[data-tx-del-ask]");
    if (txda) { if (state.pop && state.pop.kind === "tx") { state.pop.confirmDel = true; renderPop(); } return; }
    if (e.target.closest("[data-tx-del-cancel]")) { if (state.pop) state.pop.confirmDel = false; renderPop(); return; }
    const txdy = e.target.closest("[data-tx-del-yes]");
    if (txdy) { delTx(txdy.dataset.txDelYes); return; }
    const txe = e.target.closest("[data-tx-edit]");
    if (txe) { openEditTx(txe.dataset.txEdit); return; }
    if (e.target.closest("[data-add-acct]")) { openAcctForm(); return; }
    if (e.target.closest("[data-acct-form-save]")) { saveAcctForm(); return; }
    if (e.target.closest("[data-tipos-help]")) { state.pop = { kind: "tiposHelp" }; renderPop(); return; }
    // investimentos
    if (e.target.closest("[data-inv-refresh]")) { invRefreshQuotes(); return; }
    const iAdd = e.target.closest("[data-inv-add]");
    if (iAdd) { openAssetMove(iAdd.dataset.invAdd); return; }
    const iMoves = e.target.closest("[data-inv-moves]");
    if (iMoves) { openAssetMoves(iMoves.dataset.invMoves); return; }
    if (e.target.closest("[data-b3-import]")) { b3ImportPick(); return; }
    if (e.target.closest("[data-goto-b3import]")) { state.tab = "conciliacao"; state.acctDetail = null; renderView(); return; }
    // atalhos da página da conta: conciliar ESTA conta (já pré-selecionada), lançar nela, abrir o imóvel
    if (e.target.closest("[data-recon-back]")) { const n = state.reconFrom; state.reconFrom = null; openAcct(n); return; }
    const aRec = e.target.closest("[data-acct-recon]");
    if (aRec) { startReconFor(aRec.dataset.acctRecon); return; }
    const aNew = e.target.closest("[data-acct-newtx]");
    if (aNew) { openModal(); state.form.conta = aNew.dataset.acctNewtx; state.form.origem = aNew.dataset.acctNewtx; renderModal(); return; }
    const gImv = e.target.closest("[data-goto-imovel]");
    if (gImv) { const ui = imvUI(); ui.sub = "portfolio"; ui.propId = gImv.dataset.gotoImovel; ui.unitDetail = null; state.tab = "imoveis"; state.acctDetail = null; renderView(); return; }
    // conciliação de ativos (tela cheia)
    const arAcc = e.target.closest("[data-ar-accept]");
    if (arAcc) { assetReconAccept(arAcc.dataset.arAccept); return; }
    const arEd = e.target.closest("[data-ar-edit]");
    if (arEd) { assetReconEdit(arEd.dataset.arEdit); return; }
    const arIg = e.target.closest("[data-ar-ignore]");
    if (arIg) { assetReconIgnore(arIg.dataset.arIgnore); return; }
    const arRe = e.target.closest("[data-ar-reactivate]");
    if (arRe) { assetReconReactivate(arRe.dataset.arReactivate); return; }
    const arAB = e.target.closest("[data-ar-accept-broker]");
    if (arAB) { assetReconAcceptBroker(arAB.dataset.arAcceptBroker); return; }
    const arMore = e.target.closest("[data-ar-more]");
    if (arMore) { assetReconMoreGroup(arMore.dataset.arMore); return; }
    const arTog = e.target.closest("[data-ar-toggle]");
    if (arTog) { assetReconToggleGroup(arTog.dataset.arToggle); return; }
    if (e.target.closest("[data-ar-accept-all]")) { assetReconAcceptAll(); return; }
    if (e.target.closest("[data-ar-commit]")) { assetReconCommit(); return; }
    if (e.target.closest("[data-ar-cancel]")) { assetReconCancel(); return; }
    const iOpen = e.target.closest("[data-asset-open]");
    if (iOpen) { openAssetEdit(iOpen.dataset.assetOpen); return; }
    const iTipo = e.target.closest("[data-am-tipo]");
    if (iTipo) { invSetTipo(iTipo.dataset.amTipo); return; }
    if (e.target.closest("[data-inv-save]")) { saveAssetMove(); return; }
    const iDel = e.target.closest("[data-inv-del]");
    if (iDel) { openMoveDelConfirm(iDel.dataset.invDel); return; }
    const iDelC = e.target.closest("[data-move-del-confirm]");
    if (iDelC) { delAssetMove(iDelC.dataset.moveDelConfirm); return; }
    // posição: expandir movimentações + comprar mais / vender / excluir ativo (Fase 1)
    const pTog = e.target.closest("[data-pos-toggle]");
    if (pTog) { const k = pTog.dataset.posToggle; if (!state.invExpand) state.invExpand = {}; if (state.invExpand[k]) delete state.invExpand[k]; else state.invExpand[k] = true; renderView(); return; }
    const pBuy = e.target.closest("[data-pos-buy]");
    if (pBuy) { const [c, t, cl] = pBuy.dataset.posBuy.split("|"); openAssetMoveFor(c, t, cl, "compra"); return; }
    const pSell = e.target.closest("[data-pos-sell]");
    if (pSell) { const [c, t, cl] = pSell.dataset.posSell.split("|"); openAssetMoveFor(c, t, cl, "venda"); return; }
    const pProv = e.target.closest("[data-pos-prov]");
    if (pProv) { const [c, t, cl] = pProv.dataset.posProv.split("|"); openAssetMoveFor(c, t, cl, "provento"); return; }
    const pTag = e.target.closest("[data-pos-tag]");
    if (pTag) { const [c, t, cl] = pTag.dataset.posTag.split("|"); openAssetTag(c, t, cl); return; }
    if (e.target.closest("[data-assettag-save]")) { saveAssetTag(); return; }
    const pRf = e.target.closest("[data-pos-rfval]");
    if (pRf) { const [c, t] = pRf.dataset.posRfval.split("|"); openRfVal(c, t); return; }
    if (e.target.closest("[data-rfval-save]")) { saveRfVal(); return; }
    const cDim = e.target.closest("[data-comp-dim]");
    if (cDim) { state.compDim = cDim.dataset.compDim; renderView(); return; }
    const pDel = e.target.closest("[data-pos-del]");
    if (pDel) { const [c, t] = pDel.dataset.posDel.split("|"); openAssetDelConfirm(c, t); return; }
    const aDelC = e.target.closest("[data-asset-del-confirm]");
    if (aDelC) { const [c, t] = aDelC.dataset.assetDelConfirm.split("|"); confirmAssetDel(c, t); return; }
    const abt = e.target.closest("[data-abertura]");
    if (abt) { openAbertura(abt.dataset.abertura); return; }
    const abtS = e.target.closest("[data-abertura-save]");
    if (abtS) { saveAbertura(abtS.dataset.aberturaSave); return; }
    // visão patrimonial
    if (e.target.closest("[data-pat-reg]")) { registrarMes(); return; }
    if (e.target.closest("[data-pat-metas]")) { openMetas(); return; }
    if (e.target.closest("[data-metas-save]")) { saveMetas(); return; }
    if (e.target.closest("[data-pat-prem]")) { openPremissas(); return; }
    if (e.target.closest("[data-prem-save]")) { savePremissas(); return; }
    const adc = e.target.closest("[data-add-cat]");
    if (adc) { openCatForm(adc.dataset.addCat); return; }
    const ads = e.target.closest("[data-add-sub]");
    if (ads) { const [tipo, parent] = ads.dataset.addSub.split("|"); openCatForm(tipo, parent); return; }
    if (e.target.closest("[data-cat-form-save]")) { saveCatForm(); return; }
    const pr = e.target.closest("[data-pcrange]");
    if (pr) { state.pcRange = pr.dataset.pcrange; state.pcSel = null; renderView(); return; }
    const pm = e.target.closest("[data-pcmode]");
    if (pm) { state.pcMode = pm.dataset.pcmode; renderView(); return; }
    const rdr = e.target.closest("[data-rdrange]");
    if (rdr) { state.rdRange = rdr.dataset.rdrange; state.rdSel = null; renderView(); return; }
    const rds = e.target.closest("[data-rdsel]");
    if (rds) { const i = +rds.dataset.rdsel; state.rdSel = state.rdSel === i ? null : i; renderView(); return; }
    if (e.target.closest("[data-pcsel-clear]")) { state.pcSel = null; renderView(); return; }
    const dm = e.target.closest("[data-donut-month]");
    if (dm) { const [tp, dir] = dm.dataset.donutMonth.split("|"); donutMonthNav(tp, dir); return; }
    const ddr = e.target.closest("[data-donut-drill]");
    if (ddr) { const [tp, cat] = ddr.dataset.donutDrill.split("|"); donutDrill(tp, cat); return; }
    const dbk = e.target.closest("[data-donut-back]");
    if (dbk) { donutBack(dbk.dataset.donutBack); return; }
    const dtx = e.target.closest("[data-donut-tx]");
    if (dtx) { openDonutTx(dtx.dataset.donutTx); return; }
    const dsl = e.target.closest("[data-donut-slice]");
    if (dsl) { const [tp, nome] = dsl.dataset.donutSlice.split("|"); donutSelect(tp, nome); return; }
    const cei = e.target.closest("[data-ce-icon]");
    if (cei) { const inp = document.querySelector('[data-ce="nome"]'); if (inp) state.pop.curName = inp.value; state.pop.editIcon = cei.dataset.ceIcon; renderPop(); return; }
    const aei = e.target.closest("[data-ae-icon]");
    if (aei) { const gv = (s) => { const el = document.querySelector(`[data-ae="${s}"]`); return el ? el.value : null; }; const n = gv("nome"); if (n != null) state.pop.curName = n; const t = gv("tipo"); if (t != null) state.pop.curTipo = t; const sb = gv("sub"); if (sb != null) state.pop.curSub = sb; const sl = gv("saldo"); if (sl != null) state.pop.curSaldo = sl; state.pop.editIcon = aei.dataset.aeIcon; renderPop(); return; }
    const aes = e.target.closest("[data-acct-edit-save]");
    if (aes) { saveAcctEditForm(aes.dataset.acctEditSave); return; }
    const iclr = e.target.closest("[data-imp-clear]");
    if (iclr) { state.reconFiles.splice(+iclr.dataset.impClear, 1); renderView(); return; }
    const idrop = e.target.closest("[data-imp-drop]");
    if (idrop) { reconFilePick(); return; }
    const dmn = e.target.closest("[data-dash-month]");
    if (dmn) { dashMonthNav(dmn.dataset.dashMonth); return; }
    // o toggle vive DENTRO do cabeçalho clicável da categoria — tem que ser testado antes do
    // `data-cat-detail`, senão o clique abre o detalhe em vez de virar a chave
    const cnm = e.target.closest("[data-cat-nomes]");
    if (cnm) { const [tp, nm] = cnm.dataset.catNomes.split("|"); toggleCatNoMes(tp, nm); return; }
    const cdet = e.target.closest("[data-cat-detail]");
    if (cdet) { const [tp, ct, sb] = cdet.dataset.catDetail.split("|"); openCatDetail(tp, ct, sb); return; }
    if (e.target.closest("[data-cat-detail-back]")) { state.catDetail = null; renderView(); return; }
    if (e.target.closest("[data-cat-detail-edit]")) { const d = state.catDetail; d.sub ? openSubEdit(d.tipo, d.cat, d.sub) : openCatEdit(d.tipo, d.cat); return; }
    if (e.target.closest("[data-cat-detail-del]")) { const d = state.catDetail; d.sub ? openSubDelete(d.tipo, d.cat, d.sub) : openCatDelete(d.tipo, d.cat); return; }
    const cedit = e.target.closest("[data-cat-edit]");
    if (cedit) { const [tp, nm] = cedit.dataset.catEdit.split("|"); openCatEdit(tp, nm); return; }
    const cdel = e.target.closest("[data-cat-del]");
    if (cdel) { const [tp, nm] = cdel.dataset.catDel.split("|"); openCatDelete(tp, nm); return; }
    if (e.target.closest("[data-cat-rename-save]")) { saveCatRename(); return; }
    const cdc = e.target.closest("[data-cat-del-confirm]");
    if (cdc) { const [tp, nm] = cdc.dataset.catDelConfirm.split("|"); confirmCatDelete(tp, nm); return; }
    const sedit = e.target.closest("[data-sub-edit]");
    if (sedit) { const [tp, pa, su] = sedit.dataset.subEdit.split("|"); openSubEdit(tp, pa, su); return; }
    if (e.target.closest("[data-sub-rename-save]")) { saveSubRename(); return; }
    const sdela = e.target.closest("[data-sub-del-ask]");
    if (sdela) { const [tp, pa, su] = sdela.dataset.subDelAsk.split("|"); openSubDelete(tp, pa, su); return; }
    const sdelc = e.target.closest("[data-sub-del-confirm]");
    if (sdelc) { const [tp, pa, su] = sdelc.dataset.subDelConfirm.split("|"); confirmSubDelete(tp, pa, su); return; }
    if (e.target.closest("[data-nav-toggle]")) { document.querySelector(".fin-root").classList.toggle("nav-open"); return; }
    if (e.target.closest("[data-nav-close]")) { document.querySelector(".fin-root").classList.remove("nav-open"); return; }
    const tabBtn = e.target.closest("[data-tab]");
    if (tabBtn) { document.querySelector(".fin-root").classList.remove("nav-open"); if (tabBtn.dataset.tab !== "conciliacao") state.reconFrom = null; state.tab = tabBtn.dataset.tab; state.acctDetail = null; state.acctMenu = null; state.acctEdit = null; state.catDetail = null; state.assetRecon = null; renderView(); if (state.tab === "historico") loadHistorico(true); if (state.tab === "admin") loadAdmin(true); if (state.tab === "patrimonial" && hasHoldings()) { if (!quotesTs) fetchQuotes().then((ok) => { if (ok) { refreshSideNet(); renderView(); } }); fetchHistory().then((ok) => { if (ok) renderView(); }); } return; }
    if (e.target.closest("[data-recon-more]")) { state.reconPage = (state.reconPage || 40) + 40; renderViewSoon(); return; }
    if (e.target.closest("[data-crash-reset-recon]")) { crashResetRecon(); return; }
    if (e.target.closest("[data-crash-home]")) { state._erro = null; state.tab = "dashboard"; state.acctDetail = null; state.assetRecon = null; state.catDetail = null; state.editing = null; renderView(); return; }
    if (e.target.closest("[data-hist-refresh]")) { loadHistorico(true); return; }
    if (e.target.closest("[data-hist-more]")) { loadHistoricoMore(); return; }
    const hall = e.target.closest("[data-hist-day-all]");
    if (hall) { if (!state.histAll) state.histAll = new Set(); state.histAll.add(hall.dataset.histDayAll); const r = document.getElementById("hist-root"); if (r) r.innerHTML = renderHistBody(); return; }
    if (e.target.closest("[data-admin-refresh]")) { loadAdmin(true); return; }
    const hday = e.target.closest("[data-hist-day]");
    if (hday) { const k = hday.dataset.histDay; if (!state.histOpen) state.histOpen = new Set(); state.histOpen.has(k) ? state.histOpen.delete(k) : state.histOpen.add(k); const r = document.getElementById("hist-root"); if (r) r.innerHTML = renderHistBody(); return; }
    if (e.target.closest("[data-config-save-name]")) { saveConfigName(); return; }
    if (e.target.closest("[data-config-export]")) { exportBackup(); return; }
    if (e.target.closest("[data-config-import]")) { const inp = document.querySelector("[data-config-import-file]"); if (inp) inp.click(); return; }
    if (e.target.closest("[data-import-confirm]")) { commitImport(); return; }
    if (e.target.closest("[data-config-cleardemo]")) { clearDemoData(); return; }
    if (e.target.closest("[data-tour-start]")) { startTour(); return; }
    if (e.target.closest("[data-tour-next]")) { tourGo(1); return; }
    if (e.target.closest("[data-tour-prev]")) { tourGo(-1); return; }
    if (e.target.closest("[data-tour-close]")) { tourFinish(); return; }
    if (e.target.closest("[data-tour-cleardemo]")) { clearDemoData(); return; }
    if (e.target.closest("[data-clear-demo-confirm]")) { commitClearDemo(); return; }
    const filt = e.target.closest("[data-filter]");
    if (filt) { state.filter = filt.dataset.filter; renderView(); return; }
    // drill-down
    if (e.target.closest("[data-drill]")) { openDrill(); return; }
    const dMonth = e.target.closest("[data-drill-month]");
    if (dMonth) { drillMonth(dMonth.dataset.drillMonth); return; }
    const dType = e.target.closest("[data-drill-type]");
    if (dType) { drillType(dType.dataset.drillType); return; }
    const dBack = e.target.closest("[data-drill-back]");
    if (dBack) { drillBack(dBack.dataset.drillBack); return; }
    if (e.target.closest("[data-drill-close]")) { closeDrill(); return; }
    // contas
    const aMenu = e.target.closest("[data-acct-menu]");
    if (aMenu) { toggleAcctMenu(aMenu.dataset.acctMenu); return; }
    const aEdit = e.target.closest("[data-acct-edit]");
    if (aEdit) { startEditAcct(aEdit.dataset.acctEdit); return; }
    const aSave = e.target.closest("[data-acct-save]");
    if (aSave) { saveAcctName(aSave.dataset.acctSave); return; }
    if (e.target.closest("[data-acct-cancel]")) { cancelEditAcct(); return; }
    const aMove = e.target.closest("[data-acct-move]");
    if (aMove) { const [id, dir] = aMove.dataset.acctMove.split(":"); moveAcct(id, dir); return; }
    const aFora = e.target.closest("[data-acct-fora]");
    if (aFora) { toggleAcctFora(aFora.dataset.acctFora); return; }
    const aArch = e.target.closest("[data-acct-archive]");
    if (aArch) { toggleArchive(aArch.dataset.acctArchive); return; }
    const aOpen = e.target.closest("[data-acct-open]");
    if (aOpen) { openAcct(aOpen.dataset.acctOpen); return; }
    if (e.target.closest("[data-acct-back]")) { backAcct(); return; }
    // dashboard
    if (e.target.closest("[data-dash-edit]")) { state.dashEdit = !state.dashEdit; renderView(); return; }
    const dVis = e.target.closest("[data-dash-vis]");
    if (dVis) { toggleDashBlock(dVis.dataset.dashVis); return; }
    const dMove = e.target.closest("[data-dash-move]");
    if (dMove) { const [key, dir] = dMove.dataset.dashMove.split(":"); moveDash(key, dir); return; }
    const mt = e.target.closest("[data-modal-tipo]");
    if (mt) { setTipo(mt.dataset.modalTipo); return; }
    const rb = e.target.closest("[data-modal-reemb]");
    if (rb) { toggleReemb(); return; }
    const mc = e.target.closest("[data-modal-cat]");
    if (mc) { pickCat(mc.dataset.modalCat); return; }
    const ms = e.target.closest("[data-modal-sub]");
    if (ms) { pickSub(ms.dataset.modalSub); return; }
    const dset = e.target.closest("[data-date-set]");
    if (dset) { state.form.data = isoPlusDays(TODAY_ISO, +dset.dataset.dateSet); renderModal(); return; }
    if (e.target.closest("[data-recon-accept-all]")) { reconAcceptAll(); return; }
    if (e.target.closest("[data-recon-accept-dup]")) { reconAcceptDup(); return; }
    const accSim = e.target.closest("[data-recon-accept-similar]");
    if (accSim) { reconAcceptSimilar(accSim.dataset.reconAcceptSimilar); return; }
    const acc = e.target.closest("[data-recon-accept]");
    if (acc) { reconAccept(acc.dataset.reconAccept); return; }
    const edt = e.target.closest("[data-recon-edit]");
    if (edt) { reconEdit(edt.dataset.reconEdit); return; }
    const ign = e.target.closest("[data-recon-ignore]");
    if (ign) { reconIgnore(ign.dataset.reconIgnore); return; }
    const rea = e.target.closest("[data-recon-reactivate]");
    if (rea) { reconReactivate(rea.dataset.reconReactivate); return; }
    if (e.target.closest("[data-recon-commit]")) { reconCommit(); return; }
    if (e.target.closest("[data-recon-done-x]")) { state.reconDone = null; renderView(); return; }
    if (e.target.closest("[data-recon-add]")) { openReconAdd(); return; }
    if (e.target.closest("[data-recon-plug]")) { reconPlug(); return; }
    const rsp = e.target.closest("[data-recon-split]");
    if (rsp) { openReconSplit(rsp.dataset.reconSplit); return; }
    if (e.target.closest("[data-sp-add]")) { reconSplitAddPart(); return; }
    const spd = e.target.closest("[data-sp-del]");
    if (spd) { reconSplitDelPart(+spd.dataset.spDel); return; }
    if (e.target.closest("[data-sp-commit]")) { reconSplitCommit(); return; }
    const act = e.target.closest("[data-action]");
    if (act && ACTIONS[act.dataset.action]) { ACTIONS[act.dataset.action](); return; }
    // clique fora fecha o menu de conta aberto
    if (state.acctMenu && !e.target.closest(".acct-menu")) { state.acctMenu = null; renderView(); }
  });
  document.addEventListener("input", (e) => {
    // editor de divisão: valor de uma parte (só recalcula a soma, sem re-render → mantém o foco)
    const sp = e.target.closest("[data-sp]");
    if (sp) { const [idx, field] = sp.dataset.sp.split("|"); if (field === "valor") { const clean = sp.value.replace(/[^0-9.,]/g, ""); if (clean !== sp.value) sp.value = clean; reconSplitField(+idx, "valor", clean); } return; }
    const f = e.target.closest("[data-field]");
    if (!f) return;
    let v = f.value;
    if (f.dataset.field === "valor") { const clean = v.replace(/[^0-9.,]/g, ""); if (clean !== v) f.value = clean; v = clean; }
    state.form[f.dataset.field] = v;
    if (f.dataset.field === "imovelId") { state.form.unidadeId = ""; renderModal(); return; } // mostra/oculta a unidade
    updateSaveEnabled();
  });
  document.addEventListener("keydown", (e) => {
    if (e.target.closest && e.target.closest("[data-inl-input]")) { // campo "nova categoria" inline
      if (e.key === "Enter") { e.preventDefault(); inlCommit(); return; }
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); inlCancel(); return; }
    }
    if (e.key !== "Escape") return;
    if (state.pop) closePop();
    else if (state.modal) closeModal();
    else if (state.drill) closeDrill();
    else if (state.acctMenu || state.acctEdit) { state.acctMenu = null; state.acctEdit = null; renderView(); }
  });
  // gráfico de patrimônio: hover (tooltip) + arrastar (mede o período)
  document.addEventListener("mousedown", (e) => {
    const pc = e.target.closest(".pchart"); if (!pc) return;
    e.preventDefault(); pcDrag = { pc, start: pcIdxAt(pc, e.clientX) };
    pcDrawBand(pc, pcDrag.start, pcDrag.start);
  });
  document.addEventListener("mousemove", (e) => {
    if (pcDrag) { pcDrawBand(pcDrag.pc, pcDrag.start, pcIdxAt(pcDrag.pc, e.clientX)); return; }
    const pc = e.target.closest(".pchart"); if (!pc) return;
    pcShow(pc, pcIdxAt(pc, e.clientX));
  });
  document.addEventListener("mouseup", (e) => {
    if (!pcDrag) return;
    const start = pcDrag.start, end = pcIdxAt(pcDrag.pc, e.clientX); pcDrag = null;
    state.pcSel = start !== end ? { a: start, b: end } : null;
    renderView();
  });
  document.addEventListener("mouseout", (e) => {
    if (pcDrag) return;
    const pc = e.target.closest(".pchart");
    if (pc && !(e.relatedTarget && pc.contains(e.relatedTarget))) pcHide(pc);
  });
  document.addEventListener("touchstart", (e) => {
    const pc = e.target.closest(".pchart"); if (!pc) return;
    const t = e.touches[0]; pcDrag = { pc, start: pcIdxAt(pc, t.clientX) };
    pcDrawBand(pc, pcDrag.start, pcDrag.start);
  }, { passive: true });
  document.addEventListener("touchmove", (e) => {
    if (!pcDrag) return; const t = e.touches[0];
    pcDrawBand(pcDrag.pc, pcDrag.start, pcIdxAt(pcDrag.pc, t.clientX)); e.preventDefault();
  }, { passive: false });
  document.addEventListener("touchend", (e) => {
    if (!pcDrag) return;
    const t = (e.changedTouches && e.changedTouches[0]) || { clientX: 0 };
    const start = pcDrag.start, end = pcIdxAt(pcDrag.pc, t.clientX); pcDrag = null;
    state.pcSel = start !== end ? { a: start, b: end } : null;
    renderView();
  });
  // arrastar-e-soltar dos blocos do dashboard
  document.addEventListener("dragstart", (e) => {
    const row = e.target.closest("[data-dash-row]");
    if (!row) return;
    state.dragKey = row.dataset.dashRow;
    if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
    row.classList.add("dragging");
  });
  document.addEventListener("dragover", (e) => {
    if (!state.dragKey) return;
    const row = e.target.closest("[data-dash-row]");
    if (!row) return;
    e.preventDefault();
    document.querySelectorAll(".dash-edit-row.drop-over").forEach((r) => r.classList.remove("drop-over"));
    if (row.dataset.dashRow !== state.dragKey) row.classList.add("drop-over");
  });
  document.addEventListener("drop", (e) => {
    const row = e.target.closest("[data-dash-row]");
    if (!row || !state.dragKey) return;
    e.preventDefault();
    const from = state.dragKey; state.dragKey = null;
    reorderDash(from, row.dataset.dashRow);
  });
  document.addEventListener("dragend", () => {
    if (state.dragKey !== null) { state.dragKey = null; renderView(); }
    else document.querySelectorAll(".drop-over,.dragging").forEach((r) => r.classList.remove("drop-over", "dragging"));
  });
  // conciliação: enviar arquivo (seleção + arrastar-soltar)
  document.addEventListener("change", (e) => {
    const bkp = e.target.closest("[data-config-import-file]");
    if (bkp && bkp.files && bkp.files.length) { importBackup(bkp.files[0]); bkp.value = ""; return; }
    const ra = e.target.closest("[data-recon-acct]");
    if (ra) { reconSwitchAccount(ra.value); return; }
    const ia = e.target.closest("[data-imp-acct]");
    if (ia) { state.reconAccount = ia.value; return; } // mantém a conta escolhida ao re-renderizar
    const rf = e.target.closest("[data-recon-field]");
    if (rf) { const card = rf.closest("[data-recon-id]"); if (card) reconFieldChange(card.dataset.reconId, rf.dataset.reconField, rf.value); }
    // editor de divisão: selects de uma parte (cat/sub/conta/imóvel/unidade)
    const sp = e.target.closest("[data-sp]");
    if (sp) { const [idx, field] = sp.dataset.sp.split("|"); if (field !== "valor") reconSplitField(+idx, field, sp.value); return; }
    // seletor de tipo de conta (nova conta / editar): atualiza só a descrição, sem re-render
    const ts = e.target.closest('[data-af="tipo"], [data-ae="tipo"]');
    if (ts) { const h = document.querySelector("[data-tipo-hint]"); if (h) h.textContent = (TIPO_INFO[ts.value] || TIPO_INFO.banco).desc; }
    // trocar a classe no modal de ativo: RF/Caixa usam campo de valor único → re-renderiza o modal
    const amc = e.target.closest('[data-am="classe"]');
    if (amc && state.pop && state.pop.kind === "assetMove") {
      const g = (s) => { const el = document.querySelector(`[data-am="${s}"]`); return el ? el.value : undefined; };
      const patch = { classe: amc.value, contaId: g("conta") || state.pop.contaId, data: g("data"), ticker: g("ticker"), nome: g("nome") };
      const q = g("qtd"), pr = g("preco"), vl = g("valor");
      if (q !== undefined) patch.qtd = q; if (pr !== undefined) patch.preco = pr; if (vl !== undefined) patch.valor = vl;
      Object.assign(state.pop, patch); setTimeout(renderPop, 0); // fora do change: o <select> está se desfazendo
    }
    // conciliação de ativos: trocar a carteira de destino → re-dedup
    const arMap = e.target.closest("[data-ar-map]");
    if (arMap) { assetReconSetBroker(arMap.dataset.arMap, arMap.value); return; }
    // excluir categoria: trocar a categoria de destino → repopula as subcategorias
    const cdTgt = e.target.closest('[data-cd="target"]');
    if (cdTgt && state.pop) { const ss = document.querySelector('[data-cd="target-sub"]'); if (ss) ss.innerHTML = subOptionsHTML(state.pop.tipo, cdTgt.value, "", null); return; }
    // excluir subcategoria: trocar a categoria de destino → repopula as subcategorias
    const sdCat = e.target.closest('[data-sd="cat"]');
    if (sdCat && state.pop) { const ss = document.querySelector('[data-sd="target"]'); if (ss) ss.innerHTML = subOptionsHTML(state.pop.tipo, sdCat.value, "", sdCat.value === state.pop.parent ? state.pop.sub : null); return; }
  });
  // batimento: a cada tecla guarda o saldo do banco e atualiza SÓ o resultado (não a view toda,
  // senão o input é recriado e perde o foco no meio da digitação)
  document.addEventListener("input", (e) => {
    const rb = e.target.closest("[data-recon-bank]");
    if (rb) { state.reconBank = rb.value; refreshReconDiff(); }
  });
  document.addEventListener("dragover", (e) => { const d = e.target.closest("[data-imp-drop]"); if (d) { e.preventDefault(); d.classList.add("drag"); } });
  document.addEventListener("dragleave", (e) => { const d = e.target.closest("[data-imp-drop]"); if (d && !(e.relatedTarget && d.contains(e.relatedTarget))) d.classList.remove("drag"); });
  document.addEventListener("drop", (e) => {
    const d = e.target.closest("[data-imp-drop]"); if (!d) return;
    e.preventDefault(); d.classList.remove("drag");
    const files = e.dataTransfer && e.dataTransfer.files;
    if (files && files.length) addReconFiles(files);
  });
}

let _wired = false, _booted = false;
async function init() {
  elView = document.getElementById("view");
  elTitle = document.getElementById("pg-title");
  elSub = document.getElementById("pg-sub");
  elBadge = document.getElementById("nav-badge");
  elModal = document.getElementById("modal-root");
  // redimensionar a janela muda a largura do card largo (viewBox do gráfico) e o nº de colunas da grade:
  // re-renderiza o dashboard, só quando não há edição/modal em curso (senão perderia foco/estado)
  let _rsT = null;
  window.addEventListener("resize", () => {
    clearTimeout(_rsT);
    _rsT = setTimeout(() => { if (_booted && state.tab === "dashboard" && !state.modal && !state.dashEdit && !state.acctDetail && !state.assetRecon) renderView(); }, 200);
  });
  // listeners de autenticação (a tela de login existe antes do wire() do app)
  document.addEventListener("submit", (e) => {
    if (e.target.closest("[data-auth-form]")) { e.preventDefault(); submitAuth(); return; }
    if (e.target.closest("[data-setpass-form]")) { e.preventDefault(); submitSetPass(); return; }
    if (e.target.closest("[data-ua-form]")) { e.preventDefault(); submitUaAdd(); return; }
  });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && uaAberto()) uaMenu(false); });
  document.addEventListener("click", (e) => {
    if (e.target.closest("[data-landing-signup]")) { e.preventDefault(); _authState = { view: "signin", mode: "signup", email: "", msg: "" }; renderAuth(); return; }
    if (e.target.closest("[data-landing-login]")) { e.preventDefault(); _authState = { view: "signin", mode: "login", email: "", msg: "" }; renderAuth(); return; }
    if (e.target.closest("[data-landing-back]")) { e.preventDefault(); _authState = { view: "landing", mode: "login", email: "", msg: "" }; renderAuth(); return; }
    if (e.target.closest("[data-auth-google]")) { e.preventDefault(); loginGoogle(); return; }
    if (e.target.closest("[data-auth-toggle]")) { e.preventDefault(); const em = document.querySelector("[data-auth-email]"); _authState = { view: "signin", mode: _authState.mode === "signup" ? "login" : "signup", email: em ? em.value.trim() : _authState.email, msg: "" }; renderAuth(); return; }
    if (e.target.closest("[data-auth-back]")) { _authState = { view: "signin", mode: "login", email: _authState.email, msg: "" }; renderAuth(); return; }
    { const uaT = e.target.closest("[data-ua-toggle]"), uaIn = e.target.closest("#ua-menu");
      if (uaT) { e.preventDefault(); uaMenu(!uaAberto()); return; }
      if (!uaIn && uaAberto()) uaMenu(false);
      const sw = e.target.closest("[data-ua-switch]"); if (sw) { e.preventDefault(); uaTrocar(sw.dataset.uaSwitch); return; }
      const rm = e.target.closest("[data-ua-rm]"); if (rm) { e.preventDefault(); uaRemover(rm.dataset.uaRm); return; }
      if (e.target.closest("[data-ua-add]")) { e.preventDefault(); uaMenu(false); openUaAdd(""); return; }
      if (e.target.closest("[data-ua-cancel]")) { e.preventDefault(); hideAuth(); return; } }
    if (e.target.closest("[data-setpass]")) { e.preventDefault(); openSetPass(); return; }
    if (e.target.closest("[data-setpass-cancel]")) { e.preventDefault(); hideAuth(); return; }
    if (e.target.closest("[data-signout]")) { if (window.Store) Store.signOut().then(() => location.reload()).catch(() => location.reload()); return; }
  });
  if (!window.Store) { renderAuthError("Falha ao carregar o módulo de dados."); return; }
  try { await Store.init(); } catch (e) { renderAuthError("Sem conexão com o servidor. Tente recarregar."); return; }
  // outra aba (ou o sync) atualizou os dados → recarrega o modelo local e re-renderiza, pra esta
  // aba nunca ficar com estado velho (que poderia sobrescrever/apagar o que a outra aba fez).
  if (Store.onStale) Store.onStale(() => {
    if (!_booted) return;
    // Uma conciliação em andamento (arquivo já importado) é estado TRANSITÓRIO — vive só em `state`,
    // fora do modelo. Recarregar o modelo não muda nada na tela dela, mas re-renderizar destruiria a
    // edição em curso: o input de saldo perde o foco/cursor e um item sendo editado é redesenhado
    // (com outra aba aberta, o BroadcastChannel dispara isso a cada gravação da outra aba, deixando a
    // conciliação impossível de editar). Então: SEMPRE aplica o modelo (pra absorver o que a outra aba
    // fez e não empurrar dado velho no reconCommit — o "push fantasma"), mas só re-renderiza quando
    // não há edição em curso. Mesmo motivo do guard de `state.modal`.
    const busy = state.modal || state.imported || state.assetRecon; // a conciliação da B3 também é transitória
    Store.loadSnapshot().then((m) => {
      if (!m) return;
      // o snapshot novo é IGUAL ao que já está na tela (a outra aba só regravou o mesmo estado) → nada a
      // aplicar nem redesenhar. Redesenhar à toa apaga hover/tooltip, fecha <select> aberto e destrói inputs.
      try { if (JSON.stringify(m) === JSON.stringify(currentModel())) return; } catch (e) {}
      applyModel(m); catsNovasRepor(); refreshDataLabels(); if (!busy) renderView();
    }).catch(() => {});
  });
  Store.onAuth((authed) => { if (authed) boot(); else showLogin(); });
  if (Store.isAuthed()) boot(); else showLogin();
}

// mostra/esconde o botão de nav Admin conforme state.isAdmin (fica display:none por padrão no HTML)
function updateAdminNav() {
  const b = document.getElementById("nav-admin");
  if (b) b.style.display = state.isAdmin && !navHidden().includes("admin") ? "" : "none";
}
// reflete o usuário logado na sidebar (nome/e-mail/inicial) — antes era "Henrique" fixo
function updateSidebarUser() {
  const u = window.Store && Store.user; if (!u) return;
  const meta = u.user_metadata || {};
  const nome = meta.full_name || meta.name || (u.email ? u.email.split("@")[0] : "Você");
  const nameEl = document.querySelector(".ua-btn .u-name");
  const subEl = document.querySelector(".ua-btn .u-sub");
  const avEl = document.querySelector(".ua-btn .avatar");
  if (nameEl) nameEl.textContent = nome;
  if (subEl) subEl.textContent = u.email || "conta pessoal";
  if (avEl) {
    avEl.textContent = (nome.trim()[0] || "?").toUpperCase();
    // com mais de uma conta no aparelho, cada uma tem a sua cor — pra bater o olho e saber onde está
    const cs = uaContas(), eu = cs.find((c) => c.atual);
    avEl.className = "avatar" + (cs.length > 1 && eu ? uaCor(eu.pos) : "");
  }
}

// ---------------------------------------------------------------- contas neste aparelho (trocar sem senha)
// O clique no usuário da barra lateral abre a lista de contas guardadas NESTE navegador; trocar é um
// clique (a página recarrega já na outra conta). Cada conta segue isolada — nada de uma entra nos
// números da outra. A sessão fica no Store (`Store.contas/contaTrocar/contaAdicionar/contaRemover`).
function uaContas() { try { return (window.Store && Store.contas) ? Store.contas() : []; } catch (e) { return []; } }
function uaCor(pos) { return pos > 0 ? " c" + (((pos - 1) % 4) + 1) : ""; }
function uaNome(c) { return c.nome || (c.email ? c.email.split("@")[0] : "Conta"); }
function uaAberto() { const m = document.getElementById("ua-menu"); return !!m && !m.hidden; }
function uaMenuHTML() {
  const cs = uaContas();
  const rows = cs.map((c) => {
    const nome = uaNome(c);
    const corpo = `<span class="avatar${uaCor(c.pos)}">${_esc((nome.trim()[0] || "?").toUpperCase())}</span>
      <span class="ua-txt"><span class="u-name">${_esc(nome)}</span><span class="u-sub">${_esc(c.atual ? c.email : (c.expirada ? "pede a senha de novo" : c.email))}</span></span>`;
    return c.atual
      ? `<div class="ua-item"><div class="ua-row atual">${corpo}<span class="ua-check" title="Conta em uso">${ic("check", 16)}</span></div></div>`
      : `<div class="ua-item"><button class="ua-row" data-ua-switch="${attr(c.id)}" title="Entrar em ${attr(nome)}">${corpo}</button>
          <button class="ua-rm" data-ua-rm="${attr(c.id)}" title="Tirar esta conta deste aparelho">${ic("x", 14)}</button></div>`;
  }).join("");
  return `<div class="ua-h">Contas neste aparelho</div>${rows}
    <button class="ua-add" data-ua-add><span class="ua-plus">${ic("plus", 15)}</span>Adicionar outra conta</button>
    ${cs.length > 1 ? "" : `<div class="ua-note">Vincule outra conta (ex.: a do Airbnb) e troque com um clique, sem digitar a senha. Os dados de cada uma ficam separados.</div>`}`;
}
function uaMenu(abrir) {
  const m = document.getElementById("ua-menu"), b = document.querySelector("[data-ua-toggle]"); if (!m) return;
  m.hidden = !abrir; if (abrir) m.innerHTML = uaMenuHTML();
  if (b) b.setAttribute("aria-expanded", abrir ? "true" : "false");
}
function uaAviso(titulo, texto, erro) {
  const g = document.getElementById("auth-gate"); if (!g) return;
  g.innerHTML = `<div class="auth-overlay"><div class="auth-card"><div class="${erro ? "auth-ic err" : "auth-brand"}">${ic(erro ? "x" : "wallet", 28)}</div><h2>${_esc(titulo)}</h2><p>${_esc(texto)}</p>${erro ? `<button class="auth-btn" data-ua-cancel>Voltar</button>` : `<div class="auth-spin"></div>`}</div></div>`;
}
let _uaTrocando = false;
async function uaTrocar(uid) {
  if (_uaTrocando) return;
  const c = uaContas().find((x) => x.id === uid); if (!c) return;
  uaMenu(false);
  if (c.expirada) { openUaAdd(c.email, "A sessão dessa conta expirou neste aparelho — digite a senha mais uma vez."); return; }
  if ((state.imported || state.assetRecon || state.modal) && !confirm("Há uma edição em andamento (conciliação ou lançamento aberto) que ainda não foi salva. Trocar de conta agora descarta essa edição. Trocar mesmo assim?")) return;
  _uaTrocando = true;
  document.querySelector(".fin-root").classList.remove("nav-open");
  uaAviso("Entrando em " + uaNome(c) + "…", "Salvando o que estava pendente e carregando a outra conta.");
  // grava já o que estiver no debounce: o cache local da conta que sai é descartado na troca
  try { clearTimeout(_saveT); if (_bootDone) await Store.saveSnapshot(currentModel()); } catch (e) {}
  let r; try { r = await Store.contaTrocar(uid); } catch (e) { r = { error: "offline" }; }
  if (r && r.ok) { location.reload(); return; }
  _uaTrocando = false;
  if (r && r.error === "expirada") { openUaAdd(c.email, "A sessão dessa conta expirou neste aparelho — digite a senha mais uma vez."); return; }
  if (r && r.error === "pendente") { uaAviso("Ainda não deu pra trocar", "Há alterações desta conta que ainda não subiram para a nuvem. Espere alguns segundos (ou confira a conexão) e tente de novo — assim nada se perde.", true); return; }
  uaAviso("Sem conexão", "Trocar de conta precisa de internet. Confira a conexão e tente de novo.", true);
}
async function uaRemover(uid) {
  const c = uaContas().find((x) => x.id === uid); if (!c) return;
  if (!confirm("Tirar " + uaNome(c) + " deste aparelho? Os dados da conta continuam intactos; para voltar a entrar nela aqui será preciso a senha.")) return;
  try { await Store.contaRemover(uid); } catch (e) {}
  updateSidebarUser(); uaMenu(true);
}
function openUaAdd(email, aviso) { const g = document.getElementById("auth-gate"); if (!g) return;
  document.querySelector(".fin-root").classList.remove("nav-open");
  g.innerHTML = `<div class="auth-overlay"><div class="auth-card"><div class="auth-brand">${ic("wallet", 26)}</div><h2>${email ? "Entrar de novo" : "Adicionar outra conta"}</h2>
    <p>${_esc(aviso || "Entre uma vez com o e-mail e a senha da outra conta. Depois disso, é só clicar no seu nome para trocar — sem senha. Os dados de cada conta continuam separados.")}</p>
    <form data-ua-form>
      <input type="email" data-ua-email placeholder="E-mail da outra conta" autocomplete="off" value="${attr(email || "")}" required>
      <input type="password" data-ua-pass placeholder="Senha" autocomplete="off" required>
      <button class="auth-btn" type="submit">Vincular e entrar</button>
    </form>
    <p class="auth-msg" data-ua-msg></p>
    <button class="auth-btn ghost" data-ua-cancel>Cancelar</button></div></div>`;
  const inp = g.querySelector(email ? "[data-ua-pass]" : "[data-ua-email]"); if (inp) setTimeout(() => inp.focus(), 0);
}
async function submitUaAdd() {
  const em = document.querySelector("[data-ua-email]"), pw = document.querySelector("[data-ua-pass]"), msgEl = document.querySelector("[data-ua-msg]");
  const email = em ? em.value.trim() : "", password = pw ? pw.value : "";
  const diz = (t, cls) => { if (msgEl) { msgEl.textContent = t; msgEl.className = "auth-msg" + (cls ? " " + cls : ""); } };
  if (!email || !password) return;
  diz("Conferindo…");
  let r; try { r = await Store.contaAdicionar(email, password); } catch (e) { r = { error: e }; }
  if (r.error) {
    const raw = String(r.error.message || "").toLowerCase();
    diz(raw === "mesma-conta" ? "Essa é a conta em que você já está." : raw.includes("invalid") ? "E-mail ou senha incorretos." : raw.includes("not confirmed") ? "Essa conta ainda não confirmou o e-mail." : "Não consegui entrar nessa conta. Confira a conexão e tente de novo.", "err");
    return;
  }
  updateSidebarUser();
  uaTrocar(r.id);
}

// começo utilizável para um usuário novo: 2 contas zeradas + categorias comuns (BR). Sem lançamentos.
function defaultSeedModel() {
  const cat = (nome, subs) => ({ nome, subs, total: 0 });
  return {
    accounts: [
      { id: "cc", nome: "Conta Corrente", sub: "Banco", tipo: "banco", saldo: 0, grupo: "fin", arquivada: false, ordem: 0 },
      { id: "cart", nome: "Carteira", sub: "Dinheiro", tipo: "dinheiro", saldo: 0, grupo: "fin", arquivada: false, ordem: 1 },
    ],
    catTree: {
      receita: [
        cat("Salário", ["Salário", "Adiantamento", "13º / Férias"]),
        cat("Renda extra", ["Freelance", "Vendas", "Bonificação"]),
        cat("Rendimentos", ["Juros", "Dividendos"]),
        cat("Outros", ["Reembolsos", "Presentes"]),
      ],
      despesa: [
        cat("Moradia", ["Aluguel", "Condomínio", "Energia", "Água", "Internet"]),
        cat("Alimentação", ["Supermercado", "Restaurante", "Delivery"]),
        cat("Transporte", ["Combustível", "Aplicativos", "Transporte público", "Manutenção"]),
        cat("Saúde", ["Plano de saúde", "Farmácia", "Consultas"]),
        cat("Lazer", ["Streaming", "Bares e restaurantes", "Viagens"]),
        cat("Compras", ["Roupas", "Eletrônicos", "Casa"]),
        cat("Educação", ["Cursos", "Livros"]),
        cat("Outros", ["Taxas e tarifas", "Diversos"]),
      ],
    },
    tx: [], dashOrder: state.dashOrder.slice(), prefs: {},
  };
}

// começo COM DADOS DE EXEMPLO p/ o usuário novo entender o app (contas, lançamentos no mês atual e no
// anterior, 1 carteira com ativos). Marcado com prefs.demo=true → botão "zerar" e o tour reconhecem.
function exampleSeedModel() {
  const base = defaultSeedModel();
  const ym = TODAY_ISO.slice(0, 7);                                  // mês atual (YYYY-MM)
  const y = +TODAY_ISO.slice(0, 4), m = +TODAY_ISO.slice(5, 7);
  const pm = m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`; // mês anterior
  const dd = (yms, d) => `${yms}-${String(d).padStart(2, "0")}`;
  let n = 0; const id = () => "ex" + (++n);
  const mk = (tipo, yms, d, extra) => Object.assign({ id: id(), tipo, iso: dd(yms, d), data: dataBR(dd(yms, d)), status: "conciliado" }, extra);
  const desp = (yms, d, cat, sub, conta, v, desc) => mk("despesa", yms, d, { desc, valor: -Math.abs(v), cat, sub, conta });
  const rec = (yms, d, cat, sub, conta, v, desc) => mk("receita", yms, d, { desc, valor: Math.abs(v), cat, sub, conta });
  const transf = (yms, d, origem, destino, v, desc) => mk("transferencia", yms, d, { desc, valor: Math.abs(v), origem, destino });
  const reemb = (yms, d, cat, sub, conta, v, desc) => mk("reembolso", yms, d, { desc, valor: Math.abs(v), cat, sub, conta });
  const CC = "Conta Corrente", CART = "Carteira", NB = "Nubank", INV = "Investimentos";
  const tx = [
    rec(pm, 5, "Salário", "Salário", CC, 7500, "Salário"),
    desp(pm, 10, "Moradia", "Aluguel", CC, 1800, "Aluguel"),
    desp(pm, 12, "Alimentação", "Supermercado", CC, 620, "Supermercado do mês"),
    desp(pm, 15, "Moradia", "Energia", CC, 180, "Conta de luz"),
    desp(pm, 18, "Alimentação", "Restaurante", NB, 95, "Jantar fora"),
    desp(pm, 20, "Transporte", "Combustível", NB, 250, "Gasolina"),
    desp(pm, 22, "Lazer", "Streaming", NB, 55, "Assinaturas"),
    rec(pm, 25, "Renda extra", "Freelance", CC, 1200, "Projeto freelance"),
    transf(pm, 26, CC, INV, 1000, "Aporte mensal"),
    desp(pm, 28, "Saúde", "Farmácia", CC, 70, "Farmácia"),
    rec(ym, 5, "Salário", "Salário", CC, 7500, "Salário"),
    desp(ym, 1, "Moradia", "Aluguel", CC, 1800, "Aluguel"),
    desp(ym, 2, "Alimentação", "Supermercado", CC, 410, "Feira e mercado"),
    desp(ym, 2, "Transporte", "Aplicativos", NB, 32, "Corrida de app"),
    reemb(ym, 2, "Transporte", "Aplicativos", CC, 32, "Reembolso da corrida"),
  ];
  const accounts = [
    { id: "cc", nome: CC, sub: "Banco", tipo: "banco", saldo: 4380, grupo: "fin", arquivada: false, ordem: 0, icon: "landmark" },
    { id: "nb", nome: NB, sub: "Cartão de crédito", tipo: "cartao", saldo: -432, grupo: "fin", arquivada: false, ordem: 1, icon: "credit-card" },
    { id: "cart", nome: CART, sub: "Dinheiro", tipo: "banco", saldo: 120, grupo: "fin", arquivada: false, ordem: 2, icon: "banknote" },
    { id: "inv", nome: INV, sub: "Corretora", tipo: "invest", saldo: 300, grupo: "fin", arquivada: false, ordem: 3, icon: "invest" },
  ];
  const assetMoves = [
    { id: "am1", contaId: "inv", iso: dd(pm, 15), ticker: "HGLG11", nome: "CSHG Logística", classe: "fii", tipo: "compra", qtd: 10, preco: 160 },
    { id: "am2", contaId: "inv", iso: dd(pm, 16), ticker: "ITSA4", nome: "Itaúsa", classe: "acao", tipo: "compra", qtd: 100, preco: 9.5 },
    { id: "am3", contaId: "inv", iso: dd(ym, 1), ticker: "HGLG11", nome: "CSHG Logística", classe: "fii", tipo: "provento", qtd: 1, preco: 12 },
  ];
  return { accounts, catTree: base.catTree, tx, dashOrder: state.dashOrder.slice(), prefs: { demo: true }, assetMoves };
}

// self-heal: um usuário sem NENHUMA categoria (seed antigo/parcial vindo de código em cache velho)
// não consegue nem lançar transação. Injeta o conjunto padrão e persiste. Idempotente — só age
// quando está realmente vazio; não mexe nas categorias de quem já tem as suas.
let _bootIncompleto = false; // boot sem snapshot e sem conseguir confirmar o servidor (ver boot())
function ensureSeeded() {
  if (_bootIncompleto) return; // "sem categorias" aqui é falta de dados carregados, não conta nova
  if (catTree.receita.length || catTree.despesa.length) return;
  const def = defaultSeedModel();
  catTree.receita.push(...def.catTree.receita.map(cloneCat));
  catTree.despesa.push(...def.catTree.despesa.map(cloneCat));
  if (!accounts.length) def.accounts.forEach((a) => accounts.push(a));
  saveState();
}
// "dinheiro" foi unificado em "banco". Converte contas antigas (preservando o ícone de cédula p/
// não mudar a cara) e persiste só se houve mudança. Idempotente — usuário sem 'dinheiro' não faz nada.
function normalizeAcctTipos() {
  let mudou = false;
  accounts.forEach((a) => { if (a.tipo === "dinheiro") { a.tipo = "banco"; a.grupo = a.grupo || "fin"; if (!a.icon) a.icon = "banknote"; mudou = true; } });
  if (mudou) saveState();
}

/* ---------- onboarding: walkthrough (5 passos) + zerar dados de exemplo ---------- */
const TOUR_STEPS = [
  { tab: "dashboard", icon: "layout", title: "Visão geral", text: "Seu mês num relance: receitas, despesas, resultado, gastos por categoria e as últimas transações — tudo calculado dos seus lançamentos reais." },
  { tab: "contas", icon: "wallet", title: "Contas e cartões", text: "Reúna contas, dinheiro, cartões e carteiras de investimento num lugar só. Cada uma mostra o saldo atual; as de investimento separam caixa, aplicado e valor de mercado." },
  { tab: "transacoes", icon: "transfer", title: "Lançar é rápido", text: "Registre receitas, despesas, transferências e reembolsos pelo botão “Nova transação”. Categorias e subcategorias mantêm tudo organizado." },
  { tab: "patrimonial", icon: "trending-up", title: "Investimentos a mercado", text: "Ações, FIIs, ETFs e renda fixa com preço médio, cotação, proventos e alocação por classe e objetivo — a carteira valorizada de verdade." },
  { tab: "conciliacao", icon: "checklist", title: "Importe e concilie", text: "Leia o extrato do banco (PDF/OFX/CSV) ou da B3, bata o saldo e lance só o que falta — sem digitar tudo à mão." },
];
function maybeStartTour() { if (state.prefs && state.prefs.demo && !state.prefs.tourDone) startTour(); }
function startTour() { state.tour = 0; gotoTourTab(); renderTour(); }
function gotoTourTab() {
  const step = TOUR_STEPS[state.tour]; if (!step) return;
  state.tab = step.tab; state.acctDetail = null; state.acctMenu = null; state.assetRecon = null; state.catDetail = null;
  renderView();
}
function tourGo(delta) {
  if (state.tour == null) return;
  const nx = state.tour + delta;
  if (nx < 0) return;
  if (nx >= TOUR_STEPS.length) { tourFinish(); return; }
  state.tour = nx; gotoTourTab(); renderTour();
}
function tourFinish() {
  state.tour = null;
  state.prefs = Object.assign({}, state.prefs, { tourDone: true });
  saveState(); renderTour();
}
function renderTour() {
  const el = document.getElementById("tour-root"); if (!el) return;
  if (state.tour == null) { el.innerHTML = ""; return; }
  const i = state.tour, step = TOUR_STEPS[i], n = TOUR_STEPS.length, last = i === n - 1;
  const dots = TOUR_STEPS.map((_, k) => `<span class="tour-dot${k === i ? " on" : ""}"></span>`).join("");
  el.innerHTML = `<div class="overlay tour-overlay"><div class="tour-card">
    <button class="x tour-x" data-tour-close>${ic("x", 18)}</button>
    <div class="tour-ic">${ic(step.icon, 26)}</div>
    <div class="tour-step">Passo ${i + 1} de ${n}</div>
    <h3>${step.title}</h3>
    <p>${step.text}</p>
    <div class="tour-dots">${dots}</div>
    <div class="tour-foot">
      ${i > 0 ? `<button class="mini-btn" data-tour-prev>${ic("arrow-left", 14)} Voltar</button>` : `<button class="mini-btn" data-tour-close>Pular</button>`}
      <button class="mini-btn primary" data-tour-next>${last ? `${ic("check", 14)} Concluir` : `Próximo ${ic("arrow-right", 14)}`}</button>
    </div>
    ${last ? `<button class="tour-clear" data-tour-cleardemo>${ic("trash", 14)} Já entendi — zerar o exemplo e começar do zero</button>` : ""}
  </div></div>`;
}
// abre a confirmação de zerar (fecha o tour antes pra não empilhar overlays)
function clearDemoData() { state.tour = null; renderTour(); state.pop = { kind: "confirmClearDemo" }; renderPop(); }
function commitClearDemo() {
  applyModel(defaultSeedModel());   // starter vazio: 2 contas zeradas + categorias, sem lançamentos
  state.prefs = {};                 // some com demo/tourDone e qualquer preferência do exemplo
  state.pop = null; state.tour = null;
  refreshSideNet(); refreshDataLabels();
  saveState();
  state.tab = "dashboard";
  renderView(); renderModal(); renderPop(); renderTour();
}

// carrega os dados (do IndexedDB; puxa/semeia se preciso) e sobe o app
async function boot() {
  if (_booted) return; _booted = true;
  hideAuth();
  const seedModel = currentModel(); // estado inicial = OF_DATA (local) ou mock; usado só p/ 1º seed
  let model = await Store.loadSnapshot();
  if (!model) {
    // 1º acesso neste aparelho: sem snapshot local, precisamos puxar da nuvem antes de mostrar a tela.
    // Mostra "carregando" pra não exibir o shell vazio (R$ 0,00) durante os segundos do sync.
    renderAuthLoading();
    try { await Store.sync(); } catch (e) { /* offline: segue com o que tiver */ }
    model = await Store.loadSnapshot();
  }
  if (!model) {
    // 1ª vez neste usuário: se o servidor está vazio, semeia um começo utilizável
    // (dados reais locais OF em dev; senão o starter genérico com contas e categorias padrão).
    let remoteEmpty = true;
    try { remoteEmpty = await Store.isRemoteEmpty(); } catch (e) { remoteEmpty = false; }
    if (remoteEmpty) { const starter = OF ? seedModel : exampleSeedModel(); await Store.seed(starter); model = starter; }
    // Sem snapshot local E o servidor NÃO está vazio (ou nem deu pra perguntar, ex.: pull falhou por
    // rede): entramos em modo degradado, com um modelo vazio que NÃO representa a conta. Marcar isso
    // é essencial — semear/gravar por cima daqui criaria categorias fantasma e, pior, um estado local
    // vazio que o sync poderia tentar propagar.
    else { model = { accounts: [], catTree: { receita: [], despesa: [] }, tx: [], dashOrder: state.dashOrder.slice() }; _bootIncompleto = true; }
  }
  applyModel(model);
  ensureSeeded(); // self-heal: injeta categorias/contas padrão se o usuário ficou sem nenhuma
  normalizeAcctTipos(); // migra contas 'dinheiro' → 'banco' (tipo unificado)
  loadQuotesCache(); loadHistCache(); // cotações e histórico em cache → valor de mercado já sai no 1º render
  refreshDataLabels();
  hideAuth(); // remove o "carregando", se estava
  if (!_wired) { wire(); _wired = true; }
  // ANTES de desenhar: o modelo em memória já é o da conta, então gravar é seguro. Se ficasse depois do
  // render, uma exceção de desenho deixaria `saveState()` mudo PARA SEMPRE e o usuário perderia tudo que
  // fizesse na sessão sem nenhum aviso.
  _bootDone = true;
  setInterval(() => {
    if (!state.imported) return; // só durante uma conciliação aberta — fora dela não há o que vigiar
    const nos = document.getElementsByTagName("*").length;
    mclog("batimento (conciliação aberta)", { nos, cards: document.querySelectorAll("[data-recon-id]").length,
      itens: state.recon.length, editando: state.editing || null, kb: elView ? Math.round(elView.innerHTML.length / 1024) : 0 });
  }, 3000);
  mclog("app iniciado", { versao: APP_VERSION || "(?)", lancamentos: state.tx.length, contas: accounts.length,
    categorias: catTree.receita.length + catTree.despesa.length });
  renderView(); renderModal(); renderPop();
  // é admin? (RPC no banco) → revela a aba Admin. Silencioso pra quem não é.
  if (Store.isAdmin) Store.isAdmin().then((ok) => { state.isAdmin = !!ok; updateAdminNav(); }).catch(() => {});
  // onboarding: abre a apresentação sozinha na 1ª vez de uma conta com dados de exemplo
  maybeStartTour();
  // cotações frescas em segundo plano (só se houver ativos lançados)
  if (hasHoldings()) { fetchQuotes().then((ok) => { if (ok) { refreshSideNet(); renderView(); } }); fetchHistory().then((ok) => { if (ok) renderView(); }); }
  // pull em segundo plano: se outro aparelho mudou, atualiza a tela — mas NÃO re-renderiza por cima de um
  // fluxo transitório aberto (modal/conciliação de extrato/conciliação da B3), senão a tela "pisca" e some.
  Store.sync().then((r) => { if (r && r.pulled && r.model) { applyModel(r.model); refreshDataLabels(); if (!(state.modal || state.imported || state.assetRecon)) renderView(); } }).catch(() => {});
}

function refreshDataLabels() {
  const netEl = document.getElementById("side-net-val");
  if (netEl) netEl.textContent = fmt(netWorth());
  updateSidebarUser();
  // título e seletor de mês refletem o mês real com lançamentos (não "Julho 2026" fixo)
  const ym = refMonthYM();
  const cap = ym ? monthLabel(ym) : "";
  PAGE.dashboard[1] = cap ? `Como está seu dinheiro em ${cap}` : "Suas finanças pessoais";
  if (elSub && state.tab === "dashboard") elSub.textContent = PAGE.dashboard[1];
  const monthEl = document.querySelector(".month");
  if (monthEl && monthEl.childNodes[0]) monthEl.childNodes[0].textContent = (cap ? cap.toLowerCase() : "sem lançamentos") + " ";
  const demo = document.querySelector(".pill-demo");
  if (demo) demo.style.display = "none"; // não é mais "dados de exemplo" — vem do banco
}

/* ---------- tela de login (e-mail + senha; Google desativado por ora) ---------- */
const AUTH_GOOGLE = false; // liga o botão "Entrar com Google" quando o provedor estiver ativo no Supabase
const GOOGLE_SVG = `<svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg>`;
let _authState = { view: "signin", mode: "login", email: "", msg: "" };
function showLogin() { _booted = false; _authState = { view: "landing", mode: "login", email: "", msg: "" }; renderAuth(); }
function hideAuth() { const g = document.getElementById("auth-gate"); if (g) g.innerHTML = ""; }
function renderAuthError(msg) { _authState = { view: "error", mode: "login", email: "", msg }; renderAuth(); }
function renderAuthLoading() {
  const g = document.getElementById("auth-gate"); if (!g) return;
  g.innerHTML = `<div class="auth-overlay"><div class="auth-card"><div class="auth-brand">${ic("wallet", 30)}</div><h2>Carregando seus dados…</h2><p>Sincronizando com a nuvem. No primeiro acesso deste aparelho isso leva alguns segundos.</p><div class="auth-spin"></div></div></div>`;
}
// landing de quem chega deslogado: overview + diferenciais + CTA (abre o card de login/criar conta)
function renderLanding() {
  const g = document.getElementById("auth-gate"); if (!g) return;
  const feats = [
    ["rotate", "Funciona offline e sincroniza", "Seus dados vivem no aparelho e sincronizam sozinhos entre celular e computador — sem depender de conexão pra usar."],
    ["upload", "Importe da B3 e do banco", "Leia PDF de extrato do banco e da área do investidor da B3 (compras, vendas e proventos) e concilie com um clique."],
    ["trending-up", "Investimentos a preço de mercado", "Ações, FIIs, ETFs e renda fixa com preço médio, cotação atual, proventos e a carteira valorizada de verdade."],
    ["checklist", "Conciliação bancária", "Compare o extrato com o que já lançou, bata o saldo na vírgula e lance só o que falta."],
    ["layout", "Categorias e gráficos claros", "Receitas, despesas e reembolsos organizados, com pizzas e evolução mês a mês do seu dinheiro."],
    ["shield", "Privado por padrão", "Cada conta só enxerga os próprios dados (isolados no banco). Exporte um backup completo quando quiser."],
  ];
  g.innerHTML = `<div class="landing">
    <div class="landing-inner">
      <header class="lp-hero">
        <div class="lp-brand"><span class="lp-mark">${ic("wallet", 30)}</span><span class="lp-brandname">Meu Caixa</span></div>
        <h1 class="lp-title">Suas finanças pessoais, <span>do jeito que fazem sentido.</span></h1>
        <p class="lp-sub">Controle de contas, cartões e investimentos num só lugar — com importação de extratos, conciliação bancária e a carteira a preço de mercado. Simples, privado e sincronizado entre seus aparelhos.</p>
        <div class="lp-cta">
          <button class="auth-btn lp-primary" data-landing-signup>Criar conta grátis</button>
          <button class="auth-btn ghost lp-secondary" data-landing-login>Entrar</button>
        </div>
      </header>
      <div class="lp-grid">
        ${feats.map(([i, t, d]) => `<div class="lp-card"><span class="lp-ic">${ic(i, 20)}</span><h3>${t}</h3><p>${d}</p></div>`).join("")}
      </div>
      <footer class="lp-foot">
        <p>Já tem conta? <a href="#" data-landing-login>Entrar</a></p>
        <span class="lp-ver">Meu Caixa${APP_VERSION ? ` · versão ${APP_VERSION}` : ""}</span>
      </footer>
    </div>
  </div>`;
}
function renderAuth() {
  const g = document.getElementById("auth-gate"); if (!g) return;
  const s = _authState;
  if (s.view === "landing") { renderLanding(); return; }
  let inner;
  if (s.view === "sent") {
    inner = `<div class="auth-ic">${ic("check", 26)}</div><h2>Confirme seu e-mail</h2>
      <p>Enviamos um link de confirmação para <b>${s.email}</b>. Abra-o para ativar a conta e depois entre com sua senha.</p>
      <button class="auth-btn ghost" data-auth-back>Voltar ao login</button>`;
  } else if (s.view === "error") {
    inner = `<div class="auth-ic err">${ic("circle-alert", 26)}</div><h2>Ops</h2><p>${s.msg}</p>
      <button class="auth-btn" onclick="location.reload()">Recarregar</button>`;
  } else {
    const signup = s.mode === "signup", busy = s.view === "busy";
    const google = AUTH_GOOGLE
      ? `<button class="auth-btn google" data-auth-google>${GOOGLE_SVG}<span>Entrar com Google</span></button><div class="auth-or"><span>ou com seu e-mail</span></div>`
      : "";
    inner = `<div class="auth-brand">${ic("wallet", 30)}</div><h2>Meu Caixa</h2>
      <p>${signup ? "Crie sua conta — seus dados ficam privados e sincronizados entre aparelhos." : "Entre para acessar suas finanças, privadas e sincronizadas entre aparelhos."}</p>
      ${google}
      <form data-auth-form>
        <input type="email" data-auth-email value="${attr(s.email)}" placeholder="voce@email.com" autocomplete="email" required>
        <input type="password" data-auth-pass placeholder="Senha" autocomplete="${signup ? "new-password" : "current-password"}" minlength="6" required>
        <button class="auth-btn" type="submit"${busy ? " disabled" : ""}>${busy ? "Aguarde…" : signup ? "Criar conta" : "Entrar"}</button>
      </form>
      ${s.msg ? `<p class="auth-msg err">${s.msg}</p>` : ""}
      <p class="auth-switch">${signup ? "Já tem conta?" : "Ainda não tem conta?"} <a href="#" data-auth-toggle>${signup ? "Entrar" : "Criar conta"}</a></p>
      <p class="auth-switch"><a href="#" data-landing-back>${ic("arrow-left", 13)} Voltar à apresentação</a></p>`;
  }
  g.innerHTML = `<div class="auth-overlay"><div class="auth-card">${inner}</div></div>`;
  const inp = g.querySelector(s.email ? "[data-auth-pass]" : "[data-auth-email]"); if (inp) setTimeout(() => inp.focus(), 0);
}
async function loginGoogle() {
  try { const { error } = await Store.signInWithGoogle(); if (error) throw error; /* redireciona pro Google */ }
  catch (e) { _authState = Object.assign({}, _authState, { view: "signin", msg: "Não consegui abrir o login do Google." }); renderAuth(); }
}
async function submitAuth() {
  const em = document.querySelector("[data-auth-email]"), pw = document.querySelector("[data-auth-pass]");
  const email = em ? em.value.trim() : "", password = pw ? pw.value : "";
  const signup = _authState.mode === "signup";
  if (!email || password.length < 6) { _authState = Object.assign({}, _authState, { view: "signin", email, msg: "Informe e-mail e uma senha de 6+ caracteres." }); renderAuth(); return; }
  _authState = { view: "busy", mode: _authState.mode, email, msg: "" }; renderAuth();
  try {
    if (signup) {
      const { data, error } = await Store.signUpPassword(email, password);
      if (error) throw error;
      // sem sessão = projeto exige confirmação por e-mail; com sessão = entra direto (onAuthStateChange → boot)
      if (!data.session) { _authState = { view: "sent", mode: "login", email, msg: "" }; renderAuth(); }
    } else {
      const { error } = await Store.signInPassword(email, password);
      if (error) throw error; // sucesso → onAuthStateChange dispara boot()
    }
  } catch (e) {
    const raw = (e && e.message || "").toLowerCase();
    let msg = signup ? "Não consegui criar a conta. Tente novamente." : "E-mail ou senha incorretos.";
    if (raw.includes("already registered") || raw.includes("already exists")) msg = "Esse e-mail já tem conta. Faça login.";
    else if (raw.includes("not confirmed")) msg = "Confirme seu e-mail antes de entrar (verifique sua caixa de entrada).";
    else if (raw.includes("password")) msg = "Senha muito curta (mínimo 6 caracteres).";
    _authState = { view: "signin", mode: _authState.mode, email, msg }; renderAuth();
  }
}
// definir/alterar senha (usuário já logado) — bootstrap sem depender de e-mail
function openSetPass() { const g = document.getElementById("auth-gate"); if (!g) return;
  g.innerHTML = `<div class="auth-overlay"><div class="auth-card"><div class="auth-brand">${ic("wallet", 26)}</div><h2>Definir senha</h2>
    <p>Escolha uma senha para entrar por e-mail + senha neste e em outros aparelhos.</p>
    <form data-setpass-form>
      <input type="password" data-setpass-pass placeholder="Nova senha (6+ caracteres)" autocomplete="new-password" minlength="6" required>
      <button class="auth-btn" type="submit">Salvar senha</button>
    </form>
    <p class="auth-msg" data-setpass-msg></p>
    <button class="auth-btn ghost" data-setpass-cancel>Cancelar</button></div></div>`;
  const inp = g.querySelector("[data-setpass-pass]"); if (inp) setTimeout(() => inp.focus(), 0);
}
async function submitSetPass() {
  const pw = document.querySelector("[data-setpass-pass]"), msgEl = document.querySelector("[data-setpass-msg]");
  const password = pw ? pw.value : "";
  if (password.length < 6) { if (msgEl) { msgEl.textContent = "A senha precisa ter ao menos 6 caracteres."; msgEl.className = "auth-msg err"; } return; }
  if (msgEl) { msgEl.textContent = "Salvando…"; msgEl.className = "auth-msg"; }
  try { const { error } = await Store.setPassword(password); if (error) throw error;
    if (msgEl) { msgEl.textContent = "Senha definida! Já pode entrar por e-mail + senha."; msgEl.className = "auth-msg ok"; }
    setTimeout(hideAuth, 1400);
  } catch (e) { if (msgEl) { msgEl.textContent = "Não consegui salvar. Tente novamente."; msgEl.className = "auth-msg err"; } }
}

document.addEventListener("DOMContentLoaded", init);
