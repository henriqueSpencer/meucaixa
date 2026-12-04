/* temporada.js — Relatório gerencial de aluguel por temporada (Airbnb).
   Script clássico, carregado ANTES do app.js (o registry VIEWS referencia viewTemporada em parse-time).
   OPCIONAL: só aparece em conta com `prefs.temporada.enabled` (chave em Configurações) — contas sem a
   chave não veem nada deste módulo. Não toca em store.js nem em lançamento nenhum: é só LEITURA das
   transações da conta + três coisas guardadas em `prefs.temporada`:
     nome    — nome do imóvel (título do relatório)
     noites  — { "YYYY-MM": n } noites ocupadas no mês (o extrato do banco não traz isso)
     naoRec  — [nomes de categoria de despesa] que entram em "Não recorrentes" (o resto é recorrente)
     socios  — [{ nome, pct }] divisão do resultado
   Categoria com "conta no mês" desligada (aba Categorias) sai do resultado e aparece como investimento. */

function tmpData() {
  if (!state.prefs.temporada) state.prefs.temporada = { enabled: false };
  const d = state.prefs.temporada;
  if (!d.noites) d.noites = {}; if (!d.naoRec) d.naoRec = []; if (!d.socios) d.socios = [];
  if (!d.reservas) d.reservas = []; if (!d.repasses) d.repasses = [];
  return d;
}
function tmpEnabled() { return !!(state.prefs && state.prefs.temporada && state.prefs.temporada.enabled); }
function tmpUI() { if (!state.tmp) state.tmp = { ym: null, open: {} }; return state.tmp; }
function tmpSave() { scheduleSave(); renderViewSoon(); }
// meses navegáveis: os do extrato + os que têm reserva do Airbnb (inclusive futuros, pra ver o que já está vendido)
function tmpMonths() {
  const s = new Set(monthsAxis());
  tmpData().reservas.forEach((r) => { const pg = (r.pago || r.prev || "").slice(0, 7); if (pg) s.add(pg); for (let ym = (r.i || "").slice(0, 7); ym && ym <= (r.f || "").slice(0, 7); ym = tmpYmNext(ym)) s.add(ym); });
  return [...s].sort();
}
const tmpYmNext = (ym) => { const [y, m] = ym.split("-").map(Number); return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`; };
// mês em foco: o escolhido; senão o último mês COM lançamento (relatório costuma ser do mês fechado)
function tmpYM() {
  const ms = tmpMonths(), ui = tmpUI();
  if (ui.ym && ms.includes(ui.ym)) return ui.ym;
  const hoje = TODAY_ISO.slice(0, 7), com = ms.filter((m) => m < hoje); return com.length ? com[com.length - 1] : hoje; // abre no último mês FECHADO
}
const tmpR = (v) => "R$ " + Math.round(Math.abs(numOr0(v))).toLocaleString("pt-BR");
const tmpRS = (v) => (numOr0(v) < 0 ? "−" : "") + tmpR(v);
const tmpPct = (v) => Math.round(v * 100) + "%";

/* ---------- repasse do Airbnb ⇄ depósito no extrato ----------
   É aqui que os dois arquivos se encontram. O CSV do Airbnb diz "em 24/08 repassei R$ 579,88, referente à
   reserva X"; o extrato do banco mostra "24/08 Pix recebido R$ 579,88". Mesmo valor, data próxima = é o
   mesmo dinheiro. Casado, o depósito deixa de contar como receita avulsa (senão somaria em dobro) e a
   linha da hospedagem ganha o "✓ no extrato". */
function tmpCasamento() {
  const d = tmpData(), usados = new Set(), porRef = {}, txIds = new Set();
  if (!d.repasses.length) return { porRef, txIds };
  const cand = state.tx.filter((t) => t.tipo === "receita" && t.iso);
  d.repasses.forEach((rp) => {
    const dia = tmpDia(rp.d); let best = null, bd = 99;
    cand.forEach((t) => {
      if (usados.has(t.id) || Math.abs(Math.abs(numOr0(t.valor)) - rp.v) > 0.011) return;
      const df = tmpDia(t.iso) - dia; if (df < -2 || df > 7) return;
      if (Math.abs(df) < bd) { bd = Math.abs(df); best = t; }
    });
    if (best) { usados.add(best.id); porRef[rp.ref] = best; txIds.add(best.id); }
  });
  return { porRef, txIds };
}
// usado pela conciliação (buildRecon): um crédito do extrato que é um repasse do Airbnb já vem classificado
function tmpRepasseDoExtrato(iso, valor, usados) {
  if (!tmpEnabled() || !iso || !(valor > 0)) return null;
  const d = tmpData(), dia = tmpDia(iso);
  const rp = d.repasses.find((x) => !usados.has(x.ref) && Math.abs(x.v - valor) <= 0.011 && dia - tmpDia(x.d) >= -2 && dia - tmpDia(x.d) <= 7);
  if (!rp) return null; usados.add(rp.ref);
  const hosp = d.reservas.filter((r) => r.pago === rp.d || (r.ajs || []).some((a) => a.d === rp.d)).map((r) => r.h).filter(Boolean);
  const tree = catTree.receita || [];
  const c = tree.find((x) => (x.subs || []).some((s) => /airbnb/i.test(s))) || tree.find((x) => /loca|hosped|alugu/i.test(x.nome));
  return { rp, hosp, cat: c ? c.nome : null, sub: c ? ((c.subs || []).find((s) => /airbnb/i.test(s)) || "") : "" };
}
function tmpRendimentoCat() { // "Rendimentos" diários da conta remunerada → Outras receitas › Rendimentos da conta (se existir)
  const c = (catTree.receita || []).find((x) => (x.subs || []).some((s) => /rendiment/i.test(s)));
  return c ? { cat: c.nome, sub: c.subs.find((s) => /rendiment/i.test(s)) } : null;
}
// noites DORMIDAS no mês (ocupação é sempre de calendário): reserva que atravessa a virada conta em cada mês
function tmpNm(r, ym) { // noites desta reserva que caem DENTRO do mês (cancelada = 0: a noite ficou livre)
  if (!r.i || !r.f || /cancel/i.test(r.st || "")) return 0;
  const [y, m] = ym.split("-").map(Number), ini = Date.UTC(y, m - 1, 1) / 864e5, fim = Date.UTC(y, m, 1) / 864e5;
  const a = tmpDia(r.i), b = Math.max(tmpDia(r.f), a + 1); return Math.max(0, Math.min(b, fim) - Math.max(a, ini));
}
function tmpNoitesMes(ym) { return tmpData().reservas.reduce((s, r) => s + tmpNm(r, ym), 0); }

/* ---------- cálculo do mês ----------
   RECEITA  = hospedagens PAGAS no mês (linhas do CSV do Airbnb, pela data do repasse — é a mesma data em
              que o dinheiro cai no banco) + outras receitas do extrato que não são repasse do Airbnb.
   DESPESAS = lançamentos de despesa do extrato, por categoria (reembolso abate).
   Sem CSV do Airbnb importado, a receita vem toda do extrato, por categoria. */
function tmpCalc(ym) {
  const d = tmpData(), fora = catsFora(), cas = tmpCasamento();
  const R = {}, D = {}, FS = {}, FE = {};
  const add = (map, t, v) => {
    const c = t.cat || "Sem categoria";
    const o = map[c] || (map[c] = { nome: c, total: 0, subs: {}, tx: [] });
    o.total += v; const s = t.sub || ""; o.subs[s] = (o.subs[s] || 0) + v; o.tx.push(t);
  };
  let txNoMes = 0;
  state.tx.forEach((t) => {
    if ((t.iso || "").slice(0, 7) !== ym) return;
    const v = Math.abs(numOr0(t.valor));
    if (t.tipo === "receita") { txNoMes++; if (foraDoMes(fora, t)) add(FE, t, v); else if (!cas.txIds.has(t.id)) add(R, t, v); }
    else if (t.tipo === "despesa" || t.tipo === "reembolso") { txNoMes++; add(foraDoMes(fora, t) ? FS : D, t, t.tipo === "reembolso" ? -v : v); } // reembolso abate
  });
  // na ordem da árvore de categorias (não por valor): a folha fica com o MESMO desenho todo mês, e é isso que deixa comparar
  const lista = (map, tipo) => { const ord = (catTree[tipo] || []).map((x) => x.nome), ix = (n) => { const i = ord.indexOf(n); return i < 0 ? 999 : i; };
    return Object.values(map).filter((o) => Math.abs(o.total) > 0.005).sort((a, b) => ix(a.nome) - ix(b.nome) || b.total - a.total); };
  const soma = (l) => l.reduce((s, o) => s + o.total, 0);
  // hospedagens: uma linha por linha do CSV paga neste mês (reserva ou ajuste) + as confirmadas com repasse previsto nele
  const est = [], repDe = {}; d.repasses.forEach((x) => { (repDe[x.d] = repDe[x.d] || []).push(x); });
  const noExtrato = (dt) => { const tx = (repDe[dt] || []).map((x) => cas.porRef[x.ref]).find(Boolean); return tx ? tx.iso : null; };
  d.reservas.forEach((r) => {
    const cancel = /cancel/i.test(r.st || ""), l0 = numOr0(r.liq0), t0 = numOr0(r.taxa0);
    if (r.pago && r.pago.slice(0, 7) === ym && (l0 || t0)) est.push({ k: "reserva", r, d: r.pago, liq: l0, taxa: t0, bruto: l0 + t0, limp: numOr0(r.limp), n: cancel ? 0 : r.n, cancel, ext: noExtrato(r.pago) });
    (r.ajs || []).forEach((a) => { if (a.d.slice(0, 7) === ym) est.push({ k: "ajuste", r, d: a.d, liq: a.v, taxa: -numOr0(a.t), bruto: a.v - numOr0(a.t), limp: 0, n: 0, ext: noExtrato(a.d) }); });
    if (!r.pago && !cancel && (r.prev || r.i || "").slice(0, 7) === ym) est.push({ k: "pend", r, d: r.prev || r.i, liq: l0, taxa: t0, bruto: l0 + t0, limp: numOr0(r.limp), n: r.n });
  });
  // + hospedagens que DORMIRAM neste mês mas foram (ou serão) pagas em outro: não somam valor aqui, mas é delas
  // que sai parte da ocupação — listadas, a conta das noites fecha na própria tabela
  const nasLinhas = new Set(est.map((e) => e.r.c));
  d.reservas.forEach((r) => { if (!nasLinhas.has(r.c) && tmpNm(r, ym) > 0) est.push({ k: "fora", r, d: r.pago || r.prev || r.i, liq: 0, taxa: 0, bruto: 0, limp: 0, n: r.n }); });
  // as noites de uma reserva entram UMA vez: na linha dela; se neste mês só há o ajuste, é ele que as carrega
  const jaContou = new Set(); est.slice().sort((x, y) => (x.k === "ajuste") - (y.k === "ajuste")).forEach((e) => { e.nm = jaContou.has(e.r.c) ? 0 : tmpNm(e.r, ym); jaContou.add(e.r.c); });
  est.sort((a, b) => (a.r.i || "").localeCompare(b.r.i || "") || a.d.localeCompare(b.d));
  const pagas = est.filter((e) => e.k === "reserva" || e.k === "ajuste"), pend = est.filter((e) => e.k === "pend");
  const sum = (l, k) => l.reduce((s, e) => s + e[k], 0);
  const recCats = lista(R, "receita"), desp = lista(D, "despesa");
  const recAb = sum(pagas, "liq"), outras = soma(recCats), rec = recAb + outras;
  const custos = soma(desp);
  const [y, m] = ym.split("-").map(Number), dias = new Date(y, m, 0).getDate();
  const nAb = d.reservas.length ? tmpNoitesMes(ym) : 0, doAirbnb = nAb > 0;
  const noites = doAirbnb ? nAb : Math.max(0, numOr0(d.noites[ym]));
  // diária média NA MESMA BASE da ocupação: de cada reserva, (pago pelo hóspede − limpeza) ÷ noites dela × noites neste mês
  let dNum = 0; d.reservas.forEach((r) => { const nm = tmpNm(r, ym); if (nm && r.n) { const v = tmpResv(r); dNum += (v.bruto - v.limp) / r.n * nm; } });
  const foraSai = lista(FS, "despesa"), foraEntra = lista(FE, "receita");
  return {
    ym, est, pagas, pend, recAb, brutoAb: sum(pagas, "bruto"), taxaAb: sum(pagas, "taxa"), aReceber: sum(pend, "liq"),
    semExtrato: pagas.filter((e) => !e.ext).length, txNoMes,
    recCats, outras, rec, desp, custos, resultado: rec - custos,
    margem: rec > 0 ? (rec - custos) / rec : null,
    foraSai, foraEntra, invest: soma(foraSai), aportes: soma(foraEntra),
    dias, noites, doAirbnb, ocup: noites ? Math.min(1, noites / dias) : null,
    diaria: doAirbnb ? dNum / noites : (noites ? rec / noites : null),
    vazio: !est.length && !recCats.length && !desp.length && !foraSai.length && !foraEntra.length,
  };
}
// média dos até 3 meses com movimento ANTERIORES ao mês em foco — a régua do "comparado a quê?"
function tmpMedia(ym) {
  const cs = tmpMonths().filter((m) => m < ym).map(tmpCalc).filter((c) => !c.vazio && (c.rec || c.custos)).slice(-3);
  if (!cs.length) return null;
  const n = cs.length, avg = (k) => cs.reduce((s, c) => s + c[k], 0) / n, comD = cs.filter((c) => c.diaria != null);
  return { n, rec: avg("rec"), custos: avg("custos"), resultado: avg("resultado"), diaria: comD.length ? comD.reduce((s, c) => s + c.diaria, 0) / comD.length : null };
}
// variação contra a média; `ruimSeSobe` inverte a cor (custo subindo é ruim)
function tmpDelta(cur, med, ruimSeSobe) {
  if (med == null || Math.abs(med) < 0.005) return null;
  const p = (cur - med) / Math.abs(med); const sobe = p >= 0;
  return { p, txt: `${sobe ? "▲" : "▼"} ${Math.abs(Math.round(p * 100))}%`, bom: Math.abs(p) < 0.005 ? null : (sobe !== !!ruimSeSobe) };
}
function tmpDeltaHTML(dl, n) {
  if (!dl) return `<span class="tmp-dl">sem meses anteriores</span>`;
  return `<span class="tmp-dl ${dl.bom == null ? "" : dl.bom ? "ok" : "bad"}">${dl.txt} <i>vs. média de ${n} ${n === 1 ? "mês" : "meses"}</i></span>`;
}

/* ---------- tela: uma "prestação de contas" do mês ---------- */
const tmpDM = (iso) => (iso ? iso.slice(8, 10) + "/" + iso.slice(5, 7) : "—");
const tmpV2 = (v) => (numOr0(v) < 0 ? "−" : "") + "R$ " + fmtNum(v);
// "3" quando a estadia inteira é do mês; "2 de 4" quando atravessa a virada; "—" pra ajuste/cancelada
const tmpNoiTxt = (e) => (e.cancel || !e.r.n || (e.k === "ajuste" && !e.nm) ? "—" : e.nm < e.r.n ? `${e.nm} de ${e.r.n}` : String(e.r.n));
function tmpEstadiasHTML(c) {
  if (!c.est.length) return "";
  const linhas = c.est.map((e) => {
    const r = e.r;
    const tag = e.k === "ajuste" ? `<em class="bad">ajuste</em>` : e.cancel ? `<em class="bad">cancelada</em>` : "";
    const st = e.k === "fora" ? `<em class="mut">${e.r.pago ? "paga" : "a receber"} em ${MES3[+e.d.slice(5, 7) - 1].toLowerCase()}</em>` : e.k === "pend" ? `<em>a receber ${tmpDM(e.d)}</em>` : e.ext ? `<em class="ok" title="Depósito localizado no extrato em ${tmpDM(e.ext)}">✓ extrato</em>` : `<i class="tmp-nx" title="Repasse de ${tmpDM(e.d)} ainda não localizado no extrato">—</i>`;
    return `<div class="tmp-h-r${e.k === "pend" || e.k === "fora" ? " pend" : ""}"><span class="tmp-h-n">${_esc(r.h || "—")} ${tag}</span><span class="num">${tmpDM(r.i)}</span><span class="num">${tmpDM(r.f)}</span><span class="c-canal">Airbnb</span><span class="num c-noi">${tmpNoiTxt(e)}</span>${e.k === "fora" ? `<span class="num c-bru">—</span><span class="num c-tax">—</span><span class="num tmp-h-l">—</span>` : `<span class="num c-bru">${tmpV2(e.bruto)}</span><span class="num c-tax">${tmpV2(-e.taxa)}</span><span class="num tmp-h-l">${tmpV2(e.liq)}</span>`}<span class="c-st">${st}</span></div>`;
  }).join("");
  const nn = c.est.reduce((s, e) => s + e.nm, 0);
  return `<div class="tmp-sheet-sec"><h4>Hospedagens</h4>
    <div class="tmp-h">
      <div class="tmp-h-r cab"><span>Hóspede</span><span>Check-in</span><span>Check-out</span><span class="c-canal">Canal</span><span class="c-noi">Noites no mês</span><span class="c-bru">Pago pelo hóspede</span><span class="c-tax">Taxa do Airbnb</span><span>Receita líquida</span><span class="c-st"></span></div>
      ${linhas}
      <div class="tmp-h-r tot"><span>Recebido no mês</span><span></span><span></span><span class="c-canal"></span><span class="num c-noi">${nn || ""}</span><span class="num c-bru">${tmpV2(c.brutoAb)}</span><span class="num c-tax">${tmpV2(-c.taxaAb)}</span><span class="num tmp-h-l">${tmpV2(c.recAb)}</span><span class="c-st"></span></div>
      ${c.aReceber > 0.005 ? `<div class="tmp-h-r tot pend"><span>Ainda a receber neste mês</span><span></span><span></span><span class="c-canal"></span><span class="c-noi"></span><span class="c-bru"></span><span class="c-tax"></span><span class="num tmp-h-l">${tmpV2(c.aReceber)}</span><span class="c-st"></span></div>` : ""}
    </div>
    <p class="tmp-hint">A <b>ocupação</b> conta as noites dormidas em ${monthLabel(c.ym)} (${nn} de ${c.dias}), mesmo quando o pagamento caiu em outro mês. Os <b>valores</b> entram no mês em que o Airbnb pagou.</p>
    ${c.semExtrato ? `<p class="tmp-hint">${c.txNoMes ? `${c.semExtrato} ${c.semExtrato === 1 ? "linha ainda não foi localizada" : "linhas ainda não foram localizadas"} no extrato do banco (mesmo valor, data próxima).` : "O extrato do banco deste mês ainda não foi importado — os valores acima vêm do CSV do Airbnb."}</p>` : ""}</div>`;
}
// cor de cada categoria de despesa: pela POSIÇÃO na árvore, então a mesma categoria tem a mesma cor em todo mês e em toda peça
const TMP_COR = ["#C2703D", "#5B7C99", "#8A5A83", "#B8963E", "#6F8F6A", "#8C8C7A"];
function tmpCor(nome) { const i = (catTree.despesa || []).filter((x) => x.contaNoMes !== false).findIndex((x) => x.nome === nome); return TMP_COR[(i < 0 ? TMP_COR.length - 1 : i) % TMP_COR.length]; }
// categoria = a visão resumida (uma linha, um total); subcategoria = o detalhe; lançamentos embaixo da sub.
// Categoria com mais de 8 lançamentos mostra só as subs e abre no clique.
function tmpItensHTML(grupo, cats, sinal, comCor) {
  const ui = tmpUI();
  return cats.map((o) => {
    const key = grupo + "|" + o.nome, aberto = !!ui.open[key], muitos = o.tx.length > 8, mostra = !muitos || aberto;
    const arv = ((catTree[grupo === "rec" || grupo === "fe" ? "receita" : "despesa"] || []).find((x) => x.nome === o.nome) || {}).subs || [];
    const ix = (n) => { const i = arv.indexOf(n); return i < 0 ? 999 : i; };
    const subs = Object.keys(o.subs).sort((a, b) => ix(a) - ix(b));
    const corpo = subs.map((s) => {
      const txs = o.tx.filter((t) => (t.sub || "") === s).sort((a, b) => (a.iso || "").localeCompare(b.iso || ""));
      const itens = !mostra ? "" : txs.map((t) => { const v = (t.tipo === "reembolso" ? -1 : 1) * Math.abs(numOr0(t.valor)) * sinal; return `<div class="tmp-i" data-tx-open="${attr(t.id)}"><span class="num tmp-i-d">${tmpDM(t.iso)}</span><span class="tmp-i-n">${_esc(t.desc || "")}${t.tipo === "reembolso" ? ` <em class="ok">reembolso</em>` : ""}</span><span class="num">${tmpV2(v)}</span></div>`; }).join("");
      return `<div class="tmp-s"><span>${_esc(s || "Sem subcategoria")}${txs.length > 1 ? ` <i>${txs.length}×</i>` : ""}</span><b class="num">${tmpV2(o.subs[s] * sinal)}</b></div>${itens}`;
    }).join("");
    return `<div class="tmp-c"><div class="tmp-c-h"><span>${comCor ? `<i class="tmp-dot" style="background:${tmpCor(o.nome)}"></i>` : ""}${_esc(o.nome)}</span><b class="num">${tmpV2(o.total * sinal)}</b></div>${corpo}
      ${muitos ? `<div class="tmp-c-acts"><button class="tmp-move" data-tmp-open="${attr(key)}">${aberto ? "esconder os lançamentos" : `ver os ${o.tx.length} lançamentos`}</button></div>` : ""}</div>`;
  }).join("");
}
// "para onde foi a receita": uma barra só, cada categoria de despesa um trecho e o que sobrou em verde
function tmpBarraHTML(c) {
  if (!(c.rec > 0) && !(c.custos > 0)) return "";
  const base = Math.max(c.rec, c.custos), seg = c.desp.filter((o) => o.total > 0).map((o) => ({ n: o.nome, v: o.total, cor: tmpCor(o.nome) }));
  if (c.resultado > 0) seg.push({ n: "Resultado", v: c.resultado, cor: "var(--pos)", res: true });
  const pc = (v) => (c.rec > 0 ? tmpPct(v / c.rec) : "");
  return `<div class="tmp-onde"><div class="tmp-onde-t">Para onde foi a receita${c.resultado < 0 ? ` <em class="bad">as despesas passaram da receita em ${tmpR(-c.resultado)}</em>` : ""}</div>
    <div class="tmp-onde-b" role="img" aria-label="Divisão da receita entre despesas e resultado">${seg.map((x) => `<i style="width:${(x.v / base * 100).toFixed(2)}%;background:${x.cor}" title="${attr(x.n)}: ${tmpR(x.v)}"></i>`).join("")}</div>
    <div class="tmp-onde-l">${seg.map((x) => `<span${x.res ? ` class="res"` : ""}><i style="background:${x.cor}"></i>${_esc(x.n)} <b class="num">${tmpR(x.v)}</b>${pc(x.v) ? ` <u>${pc(x.v)}</u>` : ""}</span>`).join("")}</div></div>`;
}
function tmpSheetSec(titulo, total, corpo, nota) {
  return `<div class="tmp-sheet-sec"><h4>${titulo}${nota ? ` <i>${nota}</i>` : ""}<b class="num">${tmpV2(total)}</b></h4>${corpo}</div>`;
}
function tmpTrendSVG(ym) {
  const ms = tmpMonths().filter((m) => m <= ym).slice(-6); if (ms.length < 2) return "";
  const cs = ms.map(tmpCalc); const top = Math.max(1, ...cs.map((c) => Math.max(c.rec, c.custos)));
  const W = 600, H = 150, base = 112, col = W / ms.length, bw = Math.min(26, col * 0.24);
  const h = (v) => Math.max(0, v) / top * 92;
  const bars = cs.map((c, i) => {
    const cx = col * i + col / 2, foco = c.ym === ym;
    return `<g class="tmp-tr${foco ? " foco" : ""}" data-tmp-goto="${c.ym}">
      <rect x="${col * i + 3}" y="4" width="${col - 6}" height="${H - 6}" rx="8" class="tmp-tr-bg"/>
      <rect x="${cx - bw - 2}" y="${base - h(c.rec)}" width="${bw}" height="${h(c.rec)}" rx="3" fill="var(--pos)"/>
      <rect x="${cx + 2}" y="${base - h(c.custos)}" width="${bw}" height="${h(c.custos)}" rx="3" fill="var(--neg)"/>
      <text x="${cx}" y="${base + 15}" text-anchor="middle" class="tmp-tr-m">${MES3[+c.ym.slice(5, 7) - 1]}</text>
      <text x="${cx}" y="${base + 31}" text-anchor="middle" class="tmp-tr-v ${c.resultado < 0 ? "neg" : ""}">${c.resultado < 0 ? "−" : ""}${fmtCompact(Math.abs(c.resultado))}</text>
    </g>`;
  }).join("");
  return `<div class="card tmp-card"><div class="card-head"><h3>Últimos ${ms.length} meses</h3><div class="legend"><span><i style="background:var(--pos)"></i>receita</span><span><i style="background:var(--neg)"></i>despesas</span><span>número = resultado</span></div></div>
    <svg viewBox="0 0 ${W} ${H}" class="tmp-trend" role="img" aria-label="Receita, despesas e resultado dos últimos meses">${bars}</svg></div>`;
}
function tmpSociosHTML(c) {
  const d = tmpData(); const tot = d.socios.reduce((s, x) => s + numOr0(x.pct), 0);
  const rows = d.socios.map((s, i) => `<div class="tmp-soc">
      <input class="tmp-in" data-tmp-soc="${i}|nome" value="${attr(s.nome || "")}" placeholder="Nome" aria-label="Nome do sócio">
      <span class="tmp-soc-p"><input class="tmp-in num" data-tmp-soc="${i}|pct" value="${attr(numOr0(s.pct))}" inputmode="decimal" aria-label="Participação em %">%</span>
      <b class="num ${c.resultado < 0 ? "neg" : ""}">${tmpV2(c.resultado * numOr0(s.pct) / 100)}</b>
      <button class="tmp-x" data-tmp-soc-del="${i}" aria-label="Remover sócio">✕</button>
    </div>`).join("");
  return `<div class="tmp-sheet-sec tmp-socios"><h4>Divisão do resultado${d.socios.length && Math.abs(tot - 100) > 0.01 ? ` <i class="tmp-warn">as participações somam ${tot}%, não 100%</i>` : ""}</h4>
    ${rows || `<p class="tmp-hint">Cadastre quem divide o imóvel para o relatório mostrar a parte de cada um.</p>`}
    <button class="tmp-move" data-tmp-soc-add>+ adicionar sócio</button></div>`;
}
function viewTemporada() {
  if (!tmpEnabled()) return `<div class="tmp-root"><div class="card">Relatório de temporada desativado. Ative em Configurações.</div></div>`;
  const d = tmpData(), ym = tmpYM(), ms = tmpMonths(), i = ms.indexOf(ym);
  const c = tmpCalc(ym), med = tmpMedia(ym), n = med ? med.n : 0;
  const corrente = ym === TODAY_ISO.slice(0, 7), futuro = ym > TODAY_ISO.slice(0, 7);
  const head = `<div class="tmp-head">
    <input class="tmp-nome" data-tmp-nome value="${attr(d.nome || "")}" placeholder="Nome do imóvel" aria-label="Nome do imóvel">
    <div class="stmt-nav">
      <button class="stmt-arrow" data-tmp-month="prev" ${i <= 0 ? "disabled" : ""} aria-label="Mês anterior">${ic("arrow-left", 15)}</button>
      <b class="tmp-mes">${monthLabel(ym)}</b>
      <button class="stmt-arrow" data-tmp-month="next" ${i < 0 || i >= ms.length - 1 ? "disabled" : ""} aria-label="Próximo mês">${ic("arrow-right", 15)}</button>
    </div>
    <div class="tmp-acts"><span class="tmp-msg" data-tmp-msg></span>
      <button class="ghost" data-tmp-import>Importar do Airbnb</button>
      <button class="ghost" data-tmp-share="texto">Copiar resumo</button>
      <button class="ghost" data-tmp-share="imagem">Imagem</button>
      <button class="cta" data-tmp-share="pdf">Baixar PDF</button></div>
  </div>${corrente ? `<p class="tmp-hint tmp-parcial">Mês em andamento — os números ainda vão mudar.</p>` : futuro ? `<p class="tmp-hint tmp-parcial">Mês futuro — só o que já está reservado.</p>` : ""}`;
  const kpi = (rot, val, extra, cls) => `<div class="tmp-kpi"><span class="tmp-kpi-l">${rot}</span><b class="tmp-kpi-v num ${cls || ""}">${val}</b>${extra}</div>`;
  const kpis = `<div class="tmp-kpis">
    ${kpi("Receita líquida", tmpR(c.rec), tmpDeltaHTML(med && tmpDelta(c.rec, med.rec), n))}
    ${kpi("Despesas", tmpR(c.custos), tmpDeltaHTML(med && tmpDelta(c.custos, med.custos, true), n))}
    ${kpi("Resultado", tmpRS(c.resultado), `<span class="tmp-dl">${c.margem != null ? `margem <b>${tmpPct(c.margem)}</b>` : ""}</span>${tmpDeltaHTML(med && tmpDelta(c.resultado, med.resultado), n)}`, c.resultado < 0 ? "neg" : "pos")}
    <div class="tmp-kpi"><span class="tmp-kpi-l">Ocupação</span><b class="tmp-kpi-v num">${c.ocup != null ? tmpPct(c.ocup) : "—"}</b>
      ${c.doAirbnb ? `<span class="tmp-noites"><b>${c.noites}</b> de ${c.dias} noites</span>` : `<label class="tmp-noites"><input class="tmp-in num" data-tmp-noites="${ym}" value="${c.noites || ""}" inputmode="numeric" placeholder="0" aria-label="Noites ocupadas no mês"> de ${c.dias} noites</label>`}
      <span class="tmp-dl">${c.diaria != null ? `diária média <b>${tmpR(c.diaria)}</b> <i>sem limpeza</i>` : "informe as noites ou importe o CSV do Airbnb"}</span></div>
  </div>`;
  const semAb = !d.reservas.length ? `<div class="tmp-ab-vazio"><div><b>Reservas do Airbnb</b>
      <p class="tmp-hint">No site do Airbnb: <b>Hoje → Menu → Ganhos</b>, escolha <b>Pagos</b> (e depois <b>Programados</b>), clique em <b>Exportar CSV</b> e traga os arquivos pra cá. Com eles o relatório lista cada hospedagem e calcula ocupação e diária média sozinho.</p></div>
      <button class="cta" data-tmp-import>Importar CSV do Airbnb</button></div>` : "";
  const corpo = c.vazio ? `<p class="tmp-hint">Nada em ${monthLabel(ym)}: nenhuma hospedagem paga e nenhum lançamento no extrato.</p>` : `
    ${tmpEstadiasHTML(c)}
    ${c.recCats.length ? tmpSheetSec(c.est.length ? "Outras receitas" : "Receitas", c.outras, tmpItensHTML("rec", c.recCats, 1, false)) : ""}
    ${tmpSheetSec("Despesas e manutenções", -c.custos, tmpItensHTML("desp", c.desp, -1, true) || `<p class="tmp-hint">Nenhuma despesa lançada neste mês.</p>`)}
    <div class="tmp-fecha">
      <div><span>Receita líquida</span><b class="num">${tmpV2(c.rec)}</b></div>
      <div><span>Despesas</span><b class="num">${tmpV2(-c.custos)}</b></div>
      <div class="res"><span>Resultado do mês${c.margem != null ? ` <i>margem ${tmpPct(c.margem)}</i>` : ""}</span><b class="num ${c.resultado < 0 ? "neg" : "pos"}">${tmpV2(c.resultado)}</b></div>
    </div>
    ${c.foraSai.length || c.foraEntra.length ? `<div class="tmp-sheet-sec"><h4>Fora do resultado do mês <i>aportes, investimento no imóvel, retiradas</i></h4>${tmpItensHTML("fe", c.foraEntra, 1, false)}${tmpItensHTML("fs", c.foraSai, -1, false)}</div>` : ""}
    ${tmpSociosHTML(c)}`;
  return `<div class="tmp-root">${head}${kpis}
    <div class="card tmp-card tmp-sheet"><div class="tmp-sheet-top"><div><b>${_esc(d.nome || "Prestação de contas")}</b><span>${monthLabel(ym)}</span></div></div>${semAb}${c.vazio ? "" : tmpBarraHTML(c)}${corpo}</div>
    ${tmpTrendSVG(ym)}${tmpReceberHTML()}</div>`;
}

/* ---------- compartilhar: texto (WhatsApp) e imagem ---------- */
function tmpResumoTexto(ym) {
  const d = tmpData(), c = tmpCalc(ym), med = tmpMedia(ym), L = [];
  L.push(`*${d.nome ? d.nome + " — " : ""}${monthLabel(ym)}*`, "");
  if (c.est.length) {
    L.push(`*Hospedagens: ${tmpR(c.recAb)}*`);
    c.est.filter((e) => e.k !== "fora").forEach((e) => L.push(`• ${tmpDM(e.r.i)} → ${tmpDM(e.r.f)}${e.n ? ` · ${e.n} ${e.n === 1 ? "noite" : "noites"}` : ""}: ${tmpRS(e.liq)}${e.k === "ajuste" ? " (ajuste)" : e.cancel ? " (cancelada)" : e.k === "pend" ? " (a receber)" : ""}`));
  }
  if (c.noites) L.push(`${c.noites} de ${c.dias} noites ocupadas (${tmpPct(c.ocup)})${c.diaria != null ? ` · diária média ${tmpR(c.diaria)}` : ""}`);
  const subsDe = (o) => { const ks = Object.keys(o.subs).filter((k) => k && Math.abs(o.subs[k]) > 0.005); return ks.length > 1 || (ks.length === 1 && ks[0] !== o.nome) ? ` (${ks.map((k) => `${k} ${tmpR(o.subs[k])}`).join(" · ")})` : ""; };
  const bloco = (tit, tot, cats) => { if (!cats.length) return; L.push("", `*${tit}: ${tmpR(tot)}*`); cats.forEach((o) => L.push(`• ${o.nome}: ${tmpR(o.total)}${subsDe(o)}`)); };
  bloco(c.est.length ? "Outras receitas" : "Receitas", c.outras, c.recCats);
  bloco("Despesas e manutenções", c.custos, c.desp);
  L.push("", `*Resultado: ${tmpRS(c.resultado)}*${c.margem != null ? ` (margem ${tmpPct(c.margem)})` : ""}`);
  const dl = med && tmpDelta(c.resultado, med.resultado);
  if (dl) L.push(`Média dos ${med.n} meses anteriores: ${tmpRS(med.resultado)} (${dl.txt})`);
  if (c.foraSai.length) bloco("Fora do resultado (investimento, retiradas)", c.invest, c.foraSai);
  const ar = tmpReceber(); if (ar.n) L.push("", `A receber do Airbnb: ${tmpR(ar.total)} em ${ar.n} ${ar.n === 1 ? "reserva confirmada" : "reservas confirmadas"}`);
  if (d.socios.length) { L.push("", "Divisão:"); d.socios.forEach((s) => L.push(`• ${s.nome || "—"} (${numOr0(s.pct)}%): ${tmpRS(c.resultado * numOr0(s.pct) / 100)}`)); }
  return L.join("\n");
}
function tmpMsg(txt) {
  const el = document.querySelector("[data-tmp-msg]"); if (!el) return;
  el.textContent = txt; clearTimeout(tmpMsg._t); tmpMsg._t = setTimeout(() => { el.textContent = ""; }, 4000);
}
async function tmpShareTexto(ym) {
  const txt = tmpResumoTexto(ym);
  try { await navigator.clipboard.writeText(txt); tmpMsg("Resumo copiado — é só colar no grupo"); }
  catch (e) { window.prompt("Copie o resumo:", txt); }
}
// desenha a prestação de contas num canvas (sem lib). Cores fixas do tema claro: a imagem vai pra fora do app.
function tmpCanvas(ym) {
  const d = tmpData(), c = tmpCalc(ym), med = tmpMedia(ym);
  const W = 1080, P = 64, F = "Inter, system-ui, -apple-system, sans-serif";
  const INK = "#1B1D17", SUB = "#6C6E62", POS = "#2E9E6B", NEG = "#C24A38", HAIR = "#E0DBCB";
  const linhas = []; // {k:"h"|"c"|"t"|"gap", l, r, cor}
  const bloco = (tit, tot, sinal, cats, comSubs) => { if (!cats.length) return; linhas.push({ k: "h", l: tit, r: sinal + tmpR(tot) });
    cats.forEach((o) => { linhas.push({ k: "c", l: o.nome, r: tmpR(o.total), forte: comSubs }); if (comSubs) Object.keys(o.subs).filter((k) => k && Math.abs(o.subs[k]) > 0.005).forEach((k) => linhas.push({ k: "s", l: k, r: tmpR(o.subs[k]) })); });
    linhas.push({ k: "gap" }); };
  if (c.est.length) {
    linhas.push({ k: "h", l: "Hospedagens", r: tmpR(c.recAb) });
    c.est.filter((e) => e.k !== "fora").forEach((e) => linhas.push({ k: "c", l: `${tmpDM(e.r.i)} → ${tmpDM(e.r.f)}  ·  ${(e.r.h || "").split(" ")[0]}${e.n ? `  ·  ${e.n} ${e.n === 1 ? "noite" : "noites"}` : ""}${e.k === "ajuste" ? "  (ajuste)" : e.cancel ? "  (cancelada)" : e.k === "pend" ? "  (a receber)" : ""}`, r: tmpRS(e.liq) }));
    linhas.push({ k: "gap" });
  }
  bloco(c.est.length ? "Outras receitas" : "Receitas", c.outras, "", c.recCats);
  bloco("Despesas e manutenções", c.custos, "−", c.desp, true);
  linhas.push({ k: "t", l: "Resultado do mês" + (c.margem != null ? `  ·  margem ${tmpPct(c.margem)}` : ""), r: tmpRS(c.resultado), cor: c.resultado < 0 ? NEG : POS });
  const dl = med && tmpDelta(c.resultado, med.resultado);
  if (dl) linhas.push({ k: "c", l: `Média dos ${med.n} meses anteriores`, r: `${tmpRS(med.resultado)}  ${dl.txt}` });
  if (c.foraSai.length) { linhas.push({ k: "gap" }); bloco("Fora do resultado (investimento, retiradas)", c.invest, "", c.foraSai); }
  const ar = tmpReceber(); if (ar.n) linhas.push({ k: "gap" }, { k: "h", l: `A receber do Airbnb (${ar.n} ${ar.n === 1 ? "reserva" : "reservas"})`, r: tmpR(ar.total) });
  if (d.socios.length) { linhas.push({ k: "gap" }, { k: "h", l: "Divisão do resultado", r: "" }); d.socios.forEach((s) => linhas.push({ k: "c", l: `${s.nome || "—"} (${numOr0(s.pct)}%)`, r: tmpRS(c.resultado * numOr0(s.pct) / 100) })); }
  const alt = { h: 58, c: 46, s: 38, t: 76, gap: 22 };
  const topo = 330, H = topo + linhas.reduce((s, l) => s + alt[l.k], 0) + 110;
  const cv = document.createElement("canvas"); cv.width = W; cv.height = H; const g = cv.getContext("2d");
  g.fillStyle = "#FAF8F1"; g.fillRect(0, 0, W, H);
  g.textBaseline = "alphabetic"; g.fillStyle = INK; g.font = `700 50px ${F}`; g.fillText(d.nome || "Prestação de contas", P, 104);
  g.fillStyle = SUB; g.font = `500 32px ${F}`; g.fillText(monthLabel(ym), P, 152);
  const kp = [["Receita líquida", tmpR(c.rec), INK], ["Despesas", tmpR(c.custos), INK], ["Resultado", tmpRS(c.resultado), c.resultado < 0 ? NEG : POS]];
  const kw = (W - 2 * P) / 3;
  kp.forEach((k, i) => { const x = P + kw * i; g.fillStyle = SUB; g.font = `500 26px ${F}`; g.fillText(k[0], x, 214); g.fillStyle = k[2]; g.font = `700 44px ${F}`; g.fillText(k[1], x, 262); });
  g.fillStyle = SUB; g.font = `500 28px ${F}`;
  g.fillText(c.noites ? `${c.noites} de ${c.dias} noites  ·  ocupação ${tmpPct(c.ocup)}${c.diaria != null ? `  ·  diária média ${tmpR(c.diaria)}` : ""}` : "", P, 306);
  let y = topo; g.strokeStyle = HAIR; g.lineWidth = 2; g.beginPath(); g.moveTo(P, y - 4); g.lineTo(W - P, y - 4); g.stroke(); y += 14;
  const par = (l, r, fonte, corL, corR, yy, recuo) => { g.font = fonte; g.textAlign = "left"; g.fillStyle = corL; g.fillText(l, P + (recuo || 0), yy); g.textAlign = "right"; g.fillStyle = corR; g.fillText(r, W - P, yy); g.textAlign = "left"; };
  linhas.forEach((l) => {
    if (l.k === "h") par(l.l, l.r, `700 32px ${F}`, INK, INK, y + 40);
    else if (l.k === "c") par(l.l, l.r, `${l.forte ? 600 : 400} 29px ${F}`, l.forte ? INK : SUB, INK, y + 32, 26);
    else if (l.k === "s") par(l.l, l.r, `400 25px ${F}`, SUB, SUB, y + 27, 54);
    else if (l.k === "t") { g.beginPath(); g.moveTo(P, y + 8); g.lineTo(W - P, y + 8); g.stroke(); par(l.l, l.r, `700 36px ${F}`, INK, l.cor, y + 58); }
    y += alt[l.k];
  });
  g.fillStyle = "#9A9B8C"; g.font = `400 22px ${F}`; g.fillText(`Gerado em ${TODAY_ISO.split("-").reverse().join("/")} · MeuCaixa`, P, H - 44);
  return cv;
}
function tmpShareImagem(ym) {
  const cv = tmpCanvas(ym), nome = `relatorio-${ym}.png`;
  cv.toBlob(async (blob) => {
    if (!blob) { tmpMsg("Não consegui gerar a imagem"); return; }
    const file = new File([blob], nome, { type: "image/png" });
    try { if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file] }); return; } } catch (e) { if (e && e.name === "AbortError") return; }
    const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = nome; document.body.appendChild(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500); tmpMsg("Imagem baixada");
  }, "image/png");
}

/* ---------- PDF do mês (prestação de contas, pra mandar aos proprietários) ----------
   UMA página A4, com cara de documento contábil: cabeçalho, quadro-resumo e tabelas com grade — sem
   cartões, barras coloridas nem etiquetas. Sem lib: a folha é desenhada em canvas, vira um JPEG e um
   escritor de PDF mínimo (`tmpPdfDeJpegs`) embrulha a imagem.
   Caber em uma página é regra, não sorte: o conteúdo é montado como uma lista de linhas de altura
   conhecida e o desenho escolhe o MAIOR corpo de letra que cabe; se nem no corpo mínimo couber, reduz o
   detalhe das despesas (lançamento → subcategoria → categoria) e tenta de novo. */
function tmpPdfPaginas(ym) {
  const d = tmpData(), c = tmpCalc(ym);
  const W = 1240, H = 1754, M = 72, K = 2, LW = W - 2 * M, R = W - M;
  const SANS = "'Helvetica Neue', Helvetica, Arial, sans-serif", SERIF = "Georgia, 'Times New Roman', serif";
  const INK = "#111111", SUB = "#444444", FRACO = "#777777", GRADE = "#BDBDBD", BORDA = "#333333", CINZA = "#EFEFEF";
  const cv = document.createElement("canvas"); cv.width = W * K; cv.height = H * K;
  const g = cv.getContext("2d"); g.scale(K, K); g.fillStyle = "#FFFFFF"; g.fillRect(0, 0, W, H); g.textBaseline = "alphabetic";
  const tx = (s, x, y, font, cor, al) => { g.font = font; g.fillStyle = cor || INK; g.textAlign = al || "left"; g.fillText(String(s), x, y); };
  const corta = (s, max, font) => { s = String(s == null ? "" : s); g.font = font; if (g.measureText(s).width <= max) return s; while (s.length > 1 && g.measureText(s + "…").width > max) s = s.slice(0, -1); return s + "…"; };
  const reta = (x1, y1, x2, y2, cor, w) => { g.strokeStyle = cor; g.lineWidth = w || 1; g.beginPath(); g.moveTo(x1, y1); g.lineTo(x2, y2); g.stroke(); };
  const mesNum = `${ym.slice(5, 7)}/${ym.slice(0, 4)}`, hoje = TODAY_ISO.split("-").reverse().join("/");
  const v2 = (v) => (numOr0(v) < 0 ? "-" : "") + fmtNum(v); // valores sem "R$" dentro das tabelas (a unidade vai no cabeçalho)

  /* conteúdo como lista de linhas: { h: altura em unidades, f(y, u) } — `u` = altura de uma linha de tabela */
  function montar(det) {
    const L = [], add = (h, f) => L.push({ h, f }), esp = (h) => add(h, null);
    // tabela com grade: cols = [{w, al}], linha = { cel: [...], tipo: "cab" | "tot" | "grupo" | undefined, fraco }
    const tabela = (cols, linhas, x0) => {
      const X = [x0 == null ? M : x0]; cols.forEach((cl) => X.push(X[X.length - 1] + cl.w)); const xf = X[X.length - 1], xi = X[0];
      linhas.forEach((ln, i) => add(1, (y, u) => {
        const fs = u * 0.55, forte = ln.tipo === "cab" || ln.tipo === "tot" || ln.tipo === "grupo";
        if (ln.tipo === "cab" || ln.tipo === "grupo") { g.fillStyle = CINZA; g.fillRect(xi, y, xf - xi, u); }
        ln.cel.forEach((t, k) => { if (t === "" || t == null) return; const cl = cols[k], font = `${forte ? 700 : 400} ${ln.tipo === "cab" ? fs * 0.86 : fs}px ${SANS}`, pad = u * 0.3, larg = (ln.span && k === 0 ? xf - xi - cols[cols.length - 1].w : cl.w) - 2 * pad;
          const s = corta(t, larg, font), al = ln.tipo === "cab" && cl.al === "right" ? "right" : cl.al || "left";
          tx(s, al === "right" ? X[k + 1] - pad : al === "center" ? (X[k] + X[k + 1]) / 2 : X[k] + pad, y + u * 0.69, font, ln.fraco ? FRACO : INK, al); });
        reta(xi, y + u, xf, y + u, ln.tipo === "cab" || linhas[i + 1] && linhas[i + 1].tipo === "tot" ? BORDA : GRADE, 1);
        (ln.span ? [X[0], X[X.length - 2], xf] : X).forEach((x) => reta(x, y, x, y + u, GRADE, 1));
        if (i === 0) reta(xi, y, xf, y, BORDA, 1.2);
        if (i === linhas.length - 1) reta(xi, y + u, xf, y + u, BORDA, 1.2);
        reta(xi, y, xi, y + u, BORDA, 1.2); reta(xf, y, xf, y + u, BORDA, 1.2);
      }));
    };
    const titulo = (t) => { esp(0.75); add(1.05, (y, u) => tx(t, M, y + u * 0.72, `700 ${u * 0.6}px ${SANS}`, INK)); };
    // cabeçalho
    add(2.1, (y, u) => { tx((d.nome || "Imóvel").toUpperCase(), M, y + u * 1.25, `700 ${u * 1.15}px ${SERIF}`, INK);
      tx("PRESTAÇÃO DE CONTAS", R, y + u * 0.75, `700 ${u * 0.56}px ${SANS}`, INK, "right"); tx(`Competência ${mesNum}`, R, y + u * 1.5, `400 ${u * 0.56}px ${SANS}`, SUB, "right"); });
    add(0.5, (y) => { reta(M, y + 2, R, y + 2, BORDA, 2); reta(M, y + 7, R, y + 7, BORDA, 0.8); });
    esp(0.5);
    // quadro-resumo: 5 células
    add(2.2, (y, u) => {
      const cel = [["Receita líquida (R$)", fmtNum(c.rec)], ["Despesas (R$)", fmtNum(c.custos)], ["Resultado (R$)", v2(c.resultado)], ["Ocupação", c.ocup != null ? `${tmpPct(c.ocup)}  (${c.noites}/${c.dias} noites)` : "—"], ["Diária média (R$)", c.diaria != null ? fmtNum(c.diaria) : "—"]];
      const w = LW / cel.length; g.strokeStyle = BORDA; g.lineWidth = 1.2; g.strokeRect(M, y, LW, u * 2.2);
      cel.forEach((k, i) => { const x = M + w * i; if (i) reta(x, y, x, y + u * 2.2, GRADE, 1); tx(k[0], x + u * 0.35, y + u * 0.78, `400 ${u * 0.47}px ${SANS}`, SUB); tx(corta(k[1], w - u * 0.6, `700 ${u * 0.74}px ${SANS}`), x + u * 0.35, y + u * 1.75, `700 ${u * 0.74}px ${SANS}`, INK); });
    });
    // 1. hospedagens
    let n = 1;
    if (c.est.length) {
      titulo(`${n++}. Hospedagens`);
      const cols = [{ w: 0.30 }, { w: 0.085, al: "center" }, { w: 0.085, al: "center" }, { w: 0.08, al: "center" }, { w: 0.10, al: "center" }, { w: 0.125, al: "right" }, { w: 0.105, al: "right" }, { w: 0.12, al: "right" }].map((x) => ({ w: x.w * LW, al: x.al }));
      const lin = [{ tipo: "cab", cel: ["Hóspede", "Check-in", "Check-out", "Canal", "Noites no mês", "Pago p/ hóspede", "Taxa Airbnb", "Líquido (R$)"] }];
      c.est.forEach((e) => { const r = e.r, fora = e.k === "fora", obs = e.k === "ajuste" ? " (ajuste)" : e.cancel ? " (cancelada)" : fora ? ` (${r.pago ? "paga" : "a receber"} em ${MES3[+e.d.slice(5, 7) - 1].toLowerCase()})` : e.k === "pend" ? ` (a receber ${tmpDM(e.d)})` : "";
        lin.push({ fraco: fora || e.k === "pend", cel: [(r.h || "—") + obs, tmpDM(r.i), tmpDM(r.f), "Airbnb", tmpNoiTxt(e), fora ? "—" : v2(e.bruto), fora ? "—" : v2(-e.taxa), fora ? "—" : v2(e.liq)] }); });
      lin.push({ tipo: "tot", cel: ["Total recebido no mês", "", "", "", String(c.noites || ""), v2(c.brutoAb), v2(-c.taxaAb), v2(c.recAb)] });
      if (c.aReceber > 0.005) lin.push({ fraco: true, cel: ["A receber neste mês", "", "", "", "", "", "", v2(c.aReceber)] });
      tabela(cols, lin);
    }
    // lançamentos por categoria (receitas avulsas, despesas, fora do resultado) — mesma tabela, detalhe conforme `det`
    const colsL = [{ w: 0.27 * LW }, { w: 0.47 * LW }, { w: 0.10 * LW, al: "center" }, { w: 0.16 * LW, al: "right" }];
    const lancs = (listas, total, rotTotal) => {
      const lin = [{ tipo: "cab", cel: [det ? "Categoria / subcategoria" : "Categoria", det === 2 ? "Descrição" : "", det === 2 ? "Data" : "", "Valor (R$)"] }];
      listas.forEach(([cats, sinal]) => cats.forEach((o) => {
        lin.push({ tipo: det ? "grupo" : undefined, span: true, cel: [o.nome, "", "", v2(o.total * sinal)] });
        if (!det) return;
        const arv = ((catTree.despesa || []).concat(catTree.receita || []).find((x) => x.nome === o.nome) || {}).subs || [], ix = (s) => { const i = arv.indexOf(s); return i < 0 ? 999 : i; };
        Object.keys(o.subs).sort((a, b) => ix(a) - ix(b)).forEach((sb) => {
          const txs = o.tx.filter((t) => (t.sub || "") === sb).sort((a, b) => (a.iso || "").localeCompare(b.iso || "")), nome = "   " + (sb || "Sem subcategoria");
          if (det === 2 && txs.length <= 5) txs.forEach((t, k) => lin.push({ cel: [k ? "" : nome, (t.desc || "") + (t.tipo === "reembolso" ? " (reembolso)" : ""), tmpDM(t.iso), v2((t.tipo === "reembolso" ? -1 : 1) * Math.abs(numOr0(t.valor)) * sinal)] }));
          else lin.push({ cel: [nome, txs.length > 1 ? `${txs.length} lançamentos` : (det === 2 && txs[0] ? txs[0].desc || "" : ""), det === 2 && txs.length === 1 ? tmpDM(txs[0].iso) : "", v2(o.subs[sb] * sinal)] });
        });
      }));
      if (rotTotal) lin.push({ tipo: "tot", span: true, cel: [rotTotal, "", "", v2(total)] });
      tabela(colsL, lin);
    };
    if (c.recCats.length) { titulo(`${n++}. ${c.est.length ? "Outras receitas" : "Receitas"}`); lancs([[c.recCats, 1]], c.outras, "Total"); }
    titulo(`${n++}. Despesas e manutenções`);
    if (c.desp.length) lancs([[c.desp, -1]], -c.custos, "Total de despesas"); else add(1, (y, u) => tx("Nenhuma despesa lançada no mês.", M, y + u * 0.7, `400 ${u * 0.55}px ${SANS}`, SUB));
    // resumo + divisão, lado a lado
    titulo(`${n++}. Resultado do mês`);
    const esq = [{ cel: ["Receita de hospedagens", v2(c.recAb)] }, { cel: ["Outras receitas", v2(c.outras)] }, { cel: ["(−) Despesas e manutenções", v2(-c.custos)] }, { tipo: "tot", cel: ["Resultado do mês", v2(c.resultado)] }];
    const dir = d.socios.length ? [{ tipo: "cab", cel: ["Divisão do resultado", "Part.", "Valor (R$)"] }].concat(d.socios.map((s) => ({ cel: [s.nome || "—", `${numOr0(s.pct)}%`, v2(c.resultado * numOr0(s.pct) / 100)] }))) : [];
    const wE = d.socios.length ? LW * 0.47 : LW * 0.55, ini = L.length;
    tabela([{ w: wE * 0.66 }, { w: wE * 0.34, al: "right" }], esq);
    if (dir.length) { const fim = L.length, wD = LW * 0.47, x0 = R - wD, base = L.slice(ini, fim); // a tabela da direita é desenhada nas mesmas linhas da esquerda
      const tmp = L.length; tabela([{ w: wD * 0.5 }, { w: wD * 0.2, al: "center" }, { w: wD * 0.3, al: "right" }], dir, x0); const extra = L.splice(tmp);
      extra.forEach((ln, i) => { if (base[i]) { const f0 = base[i].f; base[i].f = (y, u) => { f0(y, u); ln.f(y, u); }; } else L.push(ln); }); }
    if (c.foraEntra.length || c.foraSai.length) { titulo(`${n++}. Fora do resultado (aportes, investimento no imóvel, retiradas)`); lancs([[c.foraEntra, 1], [c.foraSai, -1]], 0, null); }
    // observações
    esp(0.7);
    const obs = [`Ocupação e diária média consideram as noites dormidas em ${mesNum}; os valores entram no mês em que o Airbnb fez o repasse.`];
    const ar = tmpReceber(); if (ar.n) obs.push(`Reservas já confirmadas a receber do Airbnb: R$ ${fmtNum(ar.total)} (${ar.n} ${ar.n === 1 ? "reserva" : "reservas"}).`);
    obs.forEach((t) => add(0.8, (y, u) => tx(corta(t, LW, `400 ${u * 0.48}px ${SANS}`), M, y + u * 0.6, `400 ${u * 0.48}px ${SANS}`, SUB)));
    return L;
  }
  // escolhe detalhe e corpo: maior `u` que cabe (teto 31 ≈ corpo 8pt; piso 22 ≈ corpo 6pt), reduzindo o detalhe se preciso
  const topo = M, rodape = 46, disp = H - topo - M - rodape;
  let L, u;
  for (const det of [2, 1, 0]) { L = montar(det); const tot = L.reduce((s, l) => s + l.h, 0); u = Math.min(31, disp / tot); if (u >= 22 || det === 0) break; }
  let y = topo; L.forEach((l) => { if (l.f) l.f(y, u); y += l.h * u; });
  reta(M, H - M - 18, R, H - M - 18, GRADE, 1);
  tx(`${d.nome ? d.nome + " · " : ""}Prestação de contas ${mesNum}`, M, H - M + 4, `400 14px ${SANS}`, FRACO); tx(`Emitido em ${hoje}`, R, H - M + 4, `400 14px ${SANS}`, FRACO, "right");
  return [cv];
}
// escritor de PDF mínimo: uma página A4 por JPEG. `jpegs` = [{ bytes: Uint8Array, w, h }]
function tmpPdfDeJpegs(jpegs) {
  const enc = new TextEncoder(), partes = [], offs = []; let len = 0;
  const push = (x) => { const b = typeof x === "string" ? enc.encode(x) : x; partes.push(b); len += b.length; };
  const obj = (n, corpo) => { offs[n] = len; push(`${n} 0 obj\n`); corpo(); push(`\nendobj\n`); };
  push("%PDF-1.4\n%âãÏÓ\n");
  obj(1, () => push("<< /Type /Catalog /Pages 2 0 R >>"));
  obj(2, () => push(`<< /Type /Pages /Count ${jpegs.length} /Kids [${jpegs.map((_, i) => `${3 + 3 * i} 0 R`).join(" ")}] >>`));
  jpegs.forEach((p, i) => {
    const a = 3 + 3 * i, cont = "q 595.28 0 0 841.89 0 0 cm /Im0 Do Q";
    obj(a, () => push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595.28 841.89] /Resources << /XObject << /Im0 ${a + 2} 0 R >> >> /Contents ${a + 1} 0 R >>`));
    obj(a + 1, () => push(`<< /Length ${cont.length} >>\nstream\n${cont}\nendstream`));
    obj(a + 2, () => { push(`<< /Type /XObject /Subtype /Image /Width ${p.w} /Height ${p.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${p.bytes.length} >>\nstream\n`); push(p.bytes); push("\nendstream"); });
  });
  const xref = len, total = 3 + 3 * jpegs.length;
  push(`xref\n0 ${total}\n0000000000 65535 f \n`); for (let k = 1; k < total; k++) push(String(offs[k]).padStart(10, "0") + " 00000 n \n");
  push(`trailer\n<< /Size ${total} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`);
  return new Blob(partes, { type: "application/pdf" });
}
function tmpPdfBlob(ym) {
  return tmpPdfDeJpegs(tmpPdfPaginas(ym).map((cv) => { const b = atob(cv.toDataURL("image/jpeg", 0.9).split(",")[1]), u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return { bytes: u, w: cv.width, h: cv.height }; }));
}
async function tmpSharePdf(ym) {
  let blob; try { blob = tmpPdfBlob(ym); } catch (e) { tmpMsg("Não consegui gerar o PDF"); mclog("temporada: erro no PDF", { msg: String(e && e.message) }); return; }
  const slug = (tmpData().nome || "relatorio").normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-|-$/g, "").toLowerCase() || "relatorio";
  const nome = `${slug}-${ym}.pdf`, file = new File([blob], nome, { type: "application/pdf" });
  // no celular abre a folha de compartilhar (WhatsApp direto); no computador baixa o arquivo
  try { if (matchMedia("(hover:none)").matches && navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file] }); return; } } catch (e) { if (e && e.name === "AbortError") return; }
  const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = nome; document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 800); tmpMsg("PDF baixado: " + nome);
}

/* ---------- eventos (delegação própria, prefixo data-tmp-) ---------- */
document.addEventListener("click", (e) => {
  const q = (s) => e.target.closest(s);
  let el;
  if ((el = q("[data-tmp-month]"))) { const ms = tmpMonths(), i = ms.indexOf(tmpYM()), j = i + (el.dataset.tmpMonth === "prev" ? -1 : 1); if (ms[j]) { tmpUI().ym = ms[j]; renderViewSoon(); } return; }
  if ((el = q("[data-tmp-goto]"))) { tmpUI().ym = el.dataset.tmpGoto; renderViewSoon(); return; }
  if ((el = q("[data-tmp-open]"))) { const o = tmpUI().open, k = el.dataset.tmpOpen; if (o[k]) delete o[k]; else o[k] = true; renderViewSoon(); return; }
  if ((el = q("[data-tmp-move]"))) { const d = tmpData(), n = el.dataset.tmpMove, i = d.naoRec.indexOf(n); if (i >= 0) d.naoRec.splice(i, 1); else d.naoRec.push(n); tmpUI().open = {}; tmpSave(); return; }
  if (q("[data-tmp-import]")) { tmpImportPick(); return; }
  if ((el = q("[data-tmp-share]"))) { const k = el.dataset.tmpShare; if (k === "texto") tmpShareTexto(tmpYM()); else if (k === "pdf") tmpSharePdf(tmpYM()); else tmpShareImagem(tmpYM()); return; }
  if (q("[data-tmp-soc-add]")) { const d = tmpData(); const resto = Math.max(0, 100 - d.socios.reduce((s, x) => s + numOr0(x.pct), 0)); d.socios.push({ nome: "", pct: resto }); tmpSave(); return; }
  if ((el = q("[data-tmp-soc-del]"))) { tmpData().socios.splice(+el.dataset.tmpSocDel, 1); tmpSave(); return; }
});
document.addEventListener("change", (e) => {
  const t = e.target; if (!t || !t.closest) return;
  if (t.closest("[data-tmp-enable]")) { const d = tmpData(); d.enabled = t.checked; if (!d.enabled && state.tab === "temporada") state.tab = "dashboard"; tmpSave(); return; }
  if (t.closest("[data-tmp-nome]")) { tmpData().nome = t.value.trim(); tmpSave(); return; }
  if (t.closest("[data-tmp-noites]")) { const d = tmpData(), ym = t.dataset.tmpNoites, n = Math.max(0, Math.round(numOr0(String(t.value).replace(",", ".")))); if (n) d.noites[ym] = n; else delete d.noites[ym]; tmpSave(); return; }
  if (t.closest("[data-tmp-soc]")) { const [i, campo] = t.dataset.tmpSoc.split("|"); const s = tmpData().socios[+i]; if (!s) return; s[campo] = campo === "pct" ? Math.max(0, numOr0(String(t.value).replace(",", "."))) : t.value.trim(); tmpSave(); return; }
});

/* =================================================================================
   RESERVAS DO AIRBNB — importadas do CSV de Ganhos (Hoje → Menu → Ganhos → Exportar CSV)
   O Airbnb não tem API pra anfitrião; o CSV traz, por reserva: datas, noites, o que o hóspede pagou
   ao anfitrião (bruto), a taxa de serviço e a limpeza. Dois arquivos, mesmo importador:
     "Pagos"       — tem a coluna "Pago": linhas Payout (o depósito) + Reserva/Ajuste que o compõem
     "Programados" — reservas confirmadas que ainda vão ser pagas
   Guardado em prefs.temporada.reservas (por código de confirmação) e .repasses (por código de
   referência) — reimportar o mesmo arquivo não duplica. Telefone do hóspede NÃO é guardado.
   ================================================================================= */
function tmpCsvRows(text) {
  const rows = []; let row = [], cur = "", q = false; text = String(text || "").replace(/^﻿/, "");
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch; }
    else if (ch === '"') q = true;
    else if (ch === ",") { row.push(cur); cur = ""; }
    else if (ch === "\n") { row.push(cur); rows.push(row); row = []; cur = ""; }
    else if (ch !== "\r") cur += ch;
  }
  if (cur !== "" || row.length) { row.push(cur); rows.push(row); }
  return rows.filter((r) => r.some((c) => c !== ""));
}
// aceita 2306.37, "118,93" e 1.234,56 — o separador que vem por último é o decimal
const tmpNum = (s) => {
  s = String(s == null ? "" : s).trim().replace(/[^\d,.\-]/g, ""); if (!s) return 0;
  s = s.lastIndexOf(",") > s.lastIndexOf(".") ? s.replace(/\./g, "").replace(",", ".") : s.replace(/,/g, "");
  const n = parseFloat(s); return isFinite(n) ? n : 0;
};
function tmpAirbnbParse(text) {
  const rows = tmpCsvRows(text); if (!rows.length) return null;
  const H = rows[0].map((h) => h.trim().toLowerCase());
  const col = (...ns) => { for (const n of ns) { const i = H.indexOf(n); if (i >= 0) return i; } return -1; };
  const ix = { data: col("data", "date"), disp: col("disponível por data", "arriving by date"), tipo: col("tipo", "type"), cod: col("código de confirmação", "confirmation code"),
    st: col("status da reserva", "booking status"), rs: col("data da reserva", "booking date"), ini: col("data de início", "start date"), fim: col("data de término", "end date"),
    n: col("noites", "nights"), h: col("hóspede", "guest"), an: col("anúncio", "listing"), ref: col("código de referência", "reference code"), valor: col("valor", "amount"),
    pago: col("pago", "paid out"), taxa: col("taxa de serviço", "service fee"), limp: col("taxa de limpeza", "cleaning fee") };
  if (ix.data < 0 || ix.tipo < 0 || ix.cod < 0 || ix.valor < 0 || ix.ini < 0) return null;
  // o export vem em MM/DD/AAAA; se algum "mês" passar de 12 o arquivo está em DD/MM
  const body = rows.slice(1), dcols = [ix.data, ix.disp, ix.rs, ix.ini, ix.fim].filter((i) => i >= 0);
  const dmy = body.some((r) => dcols.some((i) => { const m = (r[i] || "").match(/^(\d{1,2})\//); return m && +m[1] > 12; }));
  const iso = (v) => { const m = String(v || "").trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/); if (!m) return ""; const [a, b] = dmy ? [m[2], m[1]] : [m[1], m[2]]; return `${m[3]}-${a.padStart(2, "0")}-${b.padStart(2, "0")}`; };
  const g = (r, i) => (i >= 0 ? (r[i] || "").trim() : "");
  const pagos = ix.pago >= 0, out = { tipo: pagos ? "pagos" : "futuros", reservas: [], ajustes: [], repasses: [], ignoradas: 0 };
  body.forEach((r) => {
    const tipo = g(r, ix.tipo).toLowerCase(), cod = g(r, ix.cod), data = iso(g(r, ix.data));
    if (tipo === "payout") { const v = tmpNum(g(r, ix.pago)); if (data && v) out.repasses.push({ d: data, disp: iso(g(r, ix.disp)) || data, v, ref: g(r, ix.ref) || data + "|" + v }); return; }
    if (!cod || !data) { out.ignoradas++; return; }
    const base = { c: cod, st: g(r, ix.st), rs: iso(g(r, ix.rs)), i: iso(g(r, ix.ini)), f: iso(g(r, ix.fim)), n: Math.round(tmpNum(g(r, ix.n))), h: g(r, ix.h), an: g(r, ix.an) };
    if (tipo === "reserva" || tipo === "reservation") out.reservas.push(Object.assign(base, { liq0: tmpNum(g(r, ix.valor)), taxa0: tmpNum(g(r, ix.taxa)), limp: tmpNum(g(r, ix.limp)), pago: pagos ? data : null, prev: pagos ? null : data }));
    else out.ajustes.push({ base, d: data, v: tmpNum(g(r, ix.valor)), t: tmpNum(g(r, ix.taxa)) }); // ajuste, resolução, crédito… mexem no valor de uma reserva
  });
  return out;
}
function tmpAirbnbMerge(p) {
  const d = tmpData(), by = {}; d.reservas.forEach((r) => { by[r.c] = r; });
  let novas = 0, atual = 0, rep = 0;
  if (p.tipo === "futuros") { // o arquivo de programados é a foto de TUDO que falta pagar: o que era pendente e saiu dele não vale mais
    const tem = new Set(p.reservas.map((r) => r.c));
    d.reservas = d.reservas.filter((r) => r.pago || tem.has(r.c)); Object.keys(by).forEach((k) => { if (!d.reservas.includes(by[k])) delete by[k]; });
  }
  p.reservas.forEach((r) => {
    const o = by[r.c];
    if (!o) { r.ajs = []; d.reservas.push(r); by[r.c] = r; novas++; return; }
    if (o.pago && !r.pago) return; // já está paga: o arquivo de programados não rebaixa
    Object.assign(o, r, { ajs: o.ajs || [] }); atual++;
  });
  p.ajustes.forEach((a) => {
    let o = by[a.base.c];
    if (!o) { o = Object.assign(a.base, { liq0: 0, taxa0: 0, limp: 0, pago: a.d, prev: null, ajs: [] }); d.reservas.push(o); by[o.c] = o; novas++; }
    if (!o.ajs) o.ajs = [];
    if (!o.ajs.some((x) => x.d === a.d && x.v === a.v)) o.ajs.push({ d: a.d, v: a.v, t: a.t });
  });
  const refs = new Set(d.repasses.map((x) => x.ref));
  p.repasses.forEach((x) => { if (!refs.has(x.ref)) { d.repasses.push(x); refs.add(x.ref); rep++; } });
  d.reservas.sort((a, b) => (a.i || "").localeCompare(b.i || "")); d.repasses.sort((a, b) => a.d.localeCompare(b.d));
  return { novas, atual, rep };
}
// valores finais de uma reserva: o ajuste soma no líquido e devolve parte da taxa; bruto = líquido + taxa
function tmpResv(r) {
  const ajs = r.ajs || [], aj = ajs.reduce((s, x) => s + x.v, 0);
  const liq = numOr0(r.liq0) + aj, taxa = Math.max(0, numOr0(r.taxa0) - ajs.reduce((s, x) => s + numOr0(x.t), 0));
  return { liq, taxa, bruto: liq + taxa, limp: numOr0(r.limp), aj, cancel: /cancel/i.test(r.st || ""), pend: !r.pago };
}
const tmpDia = (iso) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 864e5;
function tmpReceber() {
  const l = tmpData().reservas.filter((r) => !r.pago && !/cancel/i.test(r.st || "")).sort((a, b) => (a.prev || a.i || "").localeCompare(b.prev || b.i || ""));
  return { n: l.length, total: l.reduce((s, r) => s + tmpResv(r).liq, 0), lista: l };
}
function tmpReceberHTML() {
  const ar = tmpReceber(); if (!ar.n) return "";
  return `<div class="card tmp-card"><div class="card-head"><h3>A receber do Airbnb</h3><b class="num tmp-ar-t">${tmpR(ar.total)}</b></div>
    <p class="tmp-hint">${ar.n} ${ar.n === 1 ? "reserva confirmada" : "reservas confirmadas"} que ainda não foram pagas. O Airbnb costuma repassar no dia seguinte ao check-in.</p>
    <div class="tmp-ab-lista">${ar.lista.map((r) => { const v = tmpResv(r); return `<div class="tmp-ab-r"><span class="num">${tmpDM(r.i)} → ${tmpDM(r.f)}</span><span class="tmp-ab-h">${_esc(r.h || "—")} <em>repasse ${tmpDM(r.prev)}</em></span><span class="num tmp-ab-n">${r.n} ${r.n === 1 ? "noite" : "noites"}</span><span class="num">${tmpR(v.bruto)}</span><span class="num tmp-ab-l">${tmpR(v.liq)}</span></div>`; }).join("")}</div></div>`;
}
// o <input type=file> é criado no <body>, fora da view: dentro dela um redesenho assíncrono o destruiria
// com o seletor do sistema aberto (mesma regra do reconFilePick)
function tmpImportPick() {
  const inp = document.createElement("input"); inp.type = "file"; inp.accept = ".csv,text/csv"; inp.multiple = true; inp.style.display = "none";
  document.body.appendChild(inp);
  inp.addEventListener("change", async () => {
    const files = [...(inp.files || [])]; inp.remove(); if (!files.length) return;
    let novas = 0, atual = 0, rep = 0, ruins = 0;
    // "pagos" antes de "programados": assim o que já foi pago não entra como pendente e é rebaixado depois
    const lidos = []; for (const f of files) { const p = tmpAirbnbParse(await f.text()); if (p) lidos.push(p); else ruins++; }
    lidos.sort((a, b) => (a.tipo === "pagos" ? 0 : 1) - (b.tipo === "pagos" ? 0 : 1)).forEach((p) => { const r = tmpAirbnbMerge(p); novas += r.novas; atual += r.atual; rep += r.rep; });
    scheduleSave(); renderView();
    tmpMsg(lidos.length ? `${novas} reservas novas, ${atual} atualizadas, ${rep} repasses${ruins ? ` · ${ruins} arquivo não reconhecido` : ""}` : "Não reconheci o arquivo como CSV de ganhos do Airbnb");
  });
  inp.click();
}
