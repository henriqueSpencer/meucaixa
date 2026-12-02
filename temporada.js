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
  tmpData().reservas.forEach((r) => { for (let ym = (r.i || "").slice(0, 7); ym && ym <= (r.f || "").slice(0, 7); ym = tmpYmNext(ym)) s.add(ym); });
  return [...s].sort();
}
const tmpYmNext = (ym) => { const [y, m] = ym.split("-").map(Number); return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`; };
// mês em foco: o escolhido; senão o último mês COM lançamento (relatório costuma ser do mês fechado)
function tmpYM() {
  const ms = tmpMonths(), ui = tmpUI();
  if (ui.ym && ms.includes(ui.ym)) return ui.ym;
  const hoje = TODAY_ISO.slice(0, 7), com = txMonths().filter((m) => m <= hoje); return com.length ? com[com.length - 1] : hoje;
}
const tmpR = (v) => "R$ " + Math.round(Math.abs(numOr0(v))).toLocaleString("pt-BR");
const tmpRS = (v) => (numOr0(v) < 0 ? "−" : "") + tmpR(v);
const tmpPct = (v) => Math.round(v * 100) + "%";

/* ---------- cálculo do mês ---------- */
function tmpCalc(ym) {
  const d = tmpData(), fora = catsFora(), nr = new Set(d.naoRec);
  const R = {}, D = {}, I = {};
  const add = (map, t, v) => {
    const c = t.cat || "Sem categoria";
    const o = map[c] || (map[c] = { nome: c, total: 0, subs: {}, tx: [] });
    o.total += v; const s = t.sub || ""; o.subs[s] = (o.subs[s] || 0) + v; o.tx.push(t);
  };
  state.tx.forEach((t) => {
    if ((t.iso || "").slice(0, 7) !== ym) return;
    const v = Math.abs(numOr0(t.valor));
    if (t.tipo === "receita") { if (!foraDoMes(fora, t)) add(R, t, v); }
    else if (t.tipo === "despesa" || t.tipo === "reembolso") add(foraDoMes(fora, t) ? I : D, t, t.tipo === "reembolso" ? -v : v); // reembolso abate
  });
  const lista = (map) => Object.values(map).filter((o) => Math.abs(o.total) > 0.005).sort((a, b) => b.total - a.total);
  const soma = (l) => l.reduce((s, o) => s + o.total, 0);
  const recCats = lista(R), desp = lista(D), invCats = lista(I);
  const recorr = desp.filter((o) => !nr.has(o.nome)), naoRec = desp.filter((o) => nr.has(o.nome));
  const rec = soma(recCats), cRec = soma(recorr), cNao = soma(naoRec), custos = cRec + cNao;
  const [y, m] = ym.split("-").map(Number); const dias = new Date(y, m, 0).getDate();
  const ab = tmpAirbnbMes(ym), doAirbnb = !!(ab && ab.noites > 0);
  const noites = doAirbnb ? ab.noites : Math.max(0, numOr0(d.noites[ym]));
  return {
    ab, doAirbnb,
    ym, rec, recCats, recorr, naoRec, cRec, cNao, custos, resultado: rec - custos,
    margem: rec > 0 ? (rec - custos) / rec : null,
    invCats, invest: soma(invCats),
    dias, noites, ocup: noites ? Math.min(1, noites / dias) : null,
    // com reservas do Airbnb: diária = o que o hóspede pagou por noite, sem a limpeza; sem elas: receita do banco ÷ noites digitadas
    diaria: !noites ? null : doAirbnb ? (ab.bruto - ab.limp) / noites : rec / noites,
    vazio: !recCats.length && !desp.length && !invCats.length,
  };
}
// média dos até 3 meses com lançamento ANTERIORES ao mês em foco — a régua do "comparado a quê?"
function tmpMedia(ym) {
  const ms = mesesFechados(3, ym); if (!ms.length) return null;
  const cs = ms.map(tmpCalc), n = cs.length, avg = (k) => cs.reduce((s, c) => s + c[k], 0) / n;
  const comN = cs.filter((c) => c.noites > 0);
  return { n, rec: avg("rec"), custos: avg("custos"), resultado: avg("resultado"),
    diaria: comN.length ? comN.reduce((s, c) => s + c.diaria * c.noites, 0) / comN.reduce((s, c) => s + c.noites, 0) : null };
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

/* ---------- tela ---------- */
function tmpCatRows(grupo, cats, base, podeMover) {
  const ui = tmpUI();
  return cats.map((o) => {
    const key = grupo + "|" + o.nome, aberto = !!ui.open[key];
    const w = base > 0 ? Math.max(2, Math.min(100, Math.abs(o.total) / base * 100)) : 0;
    let det = "";
    if (aberto) {
      const subs = Object.keys(o.subs).filter((s) => s && Math.abs(o.subs[s]) > 0.005).sort((a, b) => o.subs[b] - o.subs[a]);
      const txs = o.tx.slice().sort((a, b) => Math.abs(numOr0(b.valor)) - Math.abs(numOr0(a.valor)));
      det = `<div class="tmp-det">
        ${subs.length ? `<div class="tmp-subs">${subs.map((s) => `<span class="tmp-sub">${_esc(s)} <b class="num">${tmpR(o.subs[s])}</b></span>`).join("")}</div>` : ""}
        ${txs.map((t) => `<div class="tmp-tx" data-tx-open="${attr(t.id)}"><span class="tmp-tx-d num">${_esc((t.data || "").slice(0, 5))}</span><span class="tmp-tx-n">${_esc(t.desc || "")}${t.sub ? ` <i>· ${_esc(t.sub)}</i>` : ""}${t.tipo === "reembolso" ? " <i>· reembolso</i>" : ""}</span><span class="num">${t.tipo === "reembolso" ? "+" : ""}${fmtNum(t.valor)}</span></div>`).join("")}
        ${podeMover ? `<button class="tmp-move" data-tmp-move="${attr(o.nome)}">mover “${_esc(o.nome)}” para ${grupo === "nrec" ? "custos recorrentes" : "não recorrentes"}</button>` : ""}
      </div>`;
    }
    return `<div class="tmp-cat${aberto ? " open" : ""}">
      <button class="tmp-cat-h" data-tmp-open="${attr(key)}" aria-expanded="${aberto}">
        <span class="tmp-chev"></span><span class="tmp-cat-n">${_esc(o.nome)}</span>
        <span class="tmp-bar"><i class="${grupo === "rec" ? "pos" : grupo === "inv" ? "inv" : "neg"}" style="width:${w}%"></i></span>
        <span class="tmp-cat-v num">${tmpR(o.total)}</span>
      </button>${det}</div>`;
  }).join("");
}
function tmpSecao(titulo, total, sinal, corpo, nota) {
  return `<div class="tmp-sec"><div class="tmp-sec-h"><span>${titulo}${nota ? ` <i>${nota}</i>` : ""}</span><b class="num">${sinal}${tmpR(total)}</b></div>${corpo}</div>`;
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
  return `<div class="card tmp-card"><div class="card-head"><h3>Últimos ${ms.length} meses</h3><div class="legend"><span><i style="background:var(--pos)"></i>receita</span><span><i style="background:var(--neg)"></i>custos</span><span>número = resultado</span></div></div>
    <svg viewBox="0 0 ${W} ${H}" class="tmp-trend" role="img" aria-label="Receita, custos e resultado dos últimos meses">${bars}</svg></div>`;
}
function tmpSociosHTML(c) {
  const d = tmpData(); const tot = d.socios.reduce((s, x) => s + numOr0(x.pct), 0);
  const rows = d.socios.map((s, i) => `<div class="tmp-soc">
      <input class="tmp-in" data-tmp-soc="${i}|nome" value="${attr(s.nome || "")}" placeholder="Nome" aria-label="Nome do sócio">
      <span class="tmp-soc-p"><input class="tmp-in num" data-tmp-soc="${i}|pct" value="${attr(numOr0(s.pct))}" inputmode="decimal" aria-label="Participação em %">%</span>
      <b class="num ${c.resultado < 0 ? "neg" : ""}">${tmpRS(c.resultado * numOr0(s.pct) / 100)}</b>
      <button class="tmp-x" data-tmp-soc-del="${i}" aria-label="Remover sócio">✕</button>
    </div>`).join("");
  return `<div class="tmp-sec tmp-socios"><div class="tmp-sec-h"><span>Divisão do resultado</span>${d.socios.length && Math.abs(tot - 100) > 0.01 ? `<i class="tmp-warn">as participações somam ${tot}%, não 100%</i>` : ""}</div>
    ${rows || `<p class="tmp-hint">Cadastre quem divide o imóvel para o relatório mostrar a parte de cada um.</p>`}
    <button class="tmp-move" data-tmp-soc-add>+ adicionar sócio</button></div>`;
}
function viewTemporada() {
  if (!tmpEnabled()) return `<div class="tmp-root"><div class="card">Relatório de temporada desativado. Ative em Configurações.</div></div>`;
  const d = tmpData(), ym = tmpYM(), ms = tmpMonths(), i = ms.indexOf(ym);
  const c = tmpCalc(ym), med = tmpMedia(ym), n = med ? med.n : 0;
  const corrente = ym === TODAY_ISO.slice(0, 7);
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
      <button class="ghost" data-tmp-share="imagem">Gerar imagem</button></div>
  </div>${corrente ? `<p class="tmp-hint tmp-parcial">Mês em andamento — os números ainda vão mudar.</p>` : ""}`;
  const kpi = (rot, val, extra, cls) => `<div class="tmp-kpi"><span class="tmp-kpi-l">${rot}</span><b class="tmp-kpi-v num ${cls || ""}">${val}</b>${extra}</div>`;
  const kpis = `<div class="tmp-kpis">
    ${kpi("Receita de locações", tmpR(c.rec), tmpDeltaHTML(med && tmpDelta(c.rec, med.rec), n))}
    <div class="tmp-kpi"><span class="tmp-kpi-l">Diária média</span><b class="tmp-kpi-v num">${c.diaria != null ? tmpR(c.diaria) : "—"}</b>
      ${c.doAirbnb ? `<span class="tmp-noites"><b>${c.noites}</b> noites de ${c.dias} · ocupação <b>${tmpPct(c.ocup)}</b></span><span class="tmp-dl">das reservas do Airbnb · sem a taxa de limpeza</span>`
        : `<label class="tmp-noites"><input class="tmp-in num" data-tmp-noites="${ym}" value="${c.noites || ""}" inputmode="numeric" placeholder="0" aria-label="Noites ocupadas no mês"> noites de ${c.dias}${c.ocup != null ? ` · ocupação <b>${tmpPct(c.ocup)}</b>` : ""}</label>`}
      ${c.noites ? (med && med.diaria != null ? tmpDeltaHTML(tmpDelta(c.diaria, med.diaria), n) : "") : `<span class="tmp-dl">informe as noites ou importe o CSV do Airbnb</span>`}</div>
    ${kpi("Custos", tmpR(c.custos), tmpDeltaHTML(med && tmpDelta(c.custos, med.custos, true), n))}
    ${kpi("Resultado", tmpRS(c.resultado), `<span class="tmp-dl">${c.margem != null ? `margem <b>${tmpPct(c.margem)}</b>` : ""}</span>${tmpDeltaHTML(med && tmpDelta(c.resultado, med.resultado), n)}`, c.resultado < 0 ? "neg" : "pos")}
  </div>`;
  const base = Math.max(c.rec, c.custos, 1);
  const dre = c.vazio ? `<p class="tmp-hint">Nenhum lançamento em ${monthLabel(ym)}. Importe o extrato da conta na aba Conciliação.</p>` : `
    ${tmpSecao("Receita de locações", c.rec, "", tmpCatRows("rec", c.recCats, base, false))}
    ${tmpSecao("Custos recorrentes", c.cRec, "−", tmpCatRows("crec", c.recorr, base, true) || `<p class="tmp-hint">Nada neste mês.</p>`, c.rec > 0 ? tmpPct(c.cRec / c.rec) + " da receita" : "")}
    ${tmpSecao("Não recorrentes", c.cNao, "−", tmpCatRows("nrec", c.naoRec, base, true) || `<p class="tmp-hint">Nada neste mês. Abra uma categoria acima para movê-la para cá.</p>`, c.rec > 0 && c.cNao > 0 ? tmpPct(c.cNao / c.rec) + " da receita" : "")}
    <div class="tmp-total"><span>Resultado do mês${c.margem != null ? ` <i>margem ${tmpPct(c.margem)}</i>` : ""}</span><b class="num ${c.resultado < 0 ? "neg" : "pos"}">${tmpRS(c.resultado)}</b></div>
    ${c.invCats.length ? tmpSecao("Fora do resultado do mês", c.invest, "", tmpCatRows("inv", c.invCats, Math.max(base, c.invest), false), "investimento no imóvel, retiradas") : ""}`;
  return `<div class="tmp-root">${head}${kpis}${tmpAirbnbHTML(c)}
    <div class="card tmp-card"><div class="card-head"><h3>Demonstrativo de ${monthLabel(ym)}</h3><span class="card-sub">toque numa categoria para abrir</span></div>${dre}${c.vazio ? "" : tmpSociosHTML(c)}</div>
    ${tmpTrendSVG(ym)}${tmpReceberHTML()}</div>`;
}

/* ---------- compartilhar: texto (WhatsApp) e imagem ---------- */
function tmpResumoTexto(ym) {
  const d = tmpData(), c = tmpCalc(ym), med = tmpMedia(ym), L = [];
  L.push(`*${d.nome ? d.nome + " — " : ""}${monthLabel(ym)}*`, "");
  L.push(`Receita de locações: ${tmpR(c.rec)}`);
  if (c.noites) L.push(`${c.doAirbnb ? c.ab.reservas + " reservas · " : ""}${c.noites} noites · ocupação ${tmpPct(c.ocup)} · diária média ${tmpR(c.diaria)}`);
  if (c.doAirbnb) L.push(`Airbnb: hóspedes pagaram ${tmpR(c.ab.bruto)} · taxa do Airbnb ${tmpR(c.ab.taxa)} · líquido ${tmpR(c.ab.liq)}`);
  const bloco = (tit, tot, cats) => { if (!cats.length) return; L.push("", `${tit}: ${tmpR(tot)}`); cats.forEach((o) => L.push(`• ${o.nome}: ${tmpR(o.total)}`)); };
  bloco("Custos recorrentes", c.cRec, c.recorr); bloco("Não recorrentes", c.cNao, c.naoRec);
  L.push("", `*Resultado: ${tmpRS(c.resultado)}*${c.margem != null ? ` (margem ${tmpPct(c.margem)})` : ""}`);
  const dl = med && tmpDelta(c.resultado, med.resultado);
  if (dl) L.push(`Média dos ${med.n} meses anteriores: ${tmpRS(med.resultado)} (${dl.txt})`);
  if (c.invCats.length) bloco("Fora do resultado (investimento, retiradas)", c.invest, c.invCats);
  const ar = tmpReceber(); if (ar.n) L.push("", `A receber do Airbnb: ${tmpR(ar.total)} em ${ar.n} ${ar.n === 1 ? "reserva" : "reservas"} já confirmadas`);
  if (d.socios.length) { L.push("", "Divisão:"); d.socios.forEach((s) => L.push(`• ${s.nome || "—"} (${numOr0(s.pct)}%): ${tmpRS(c.resultado * numOr0(s.pct) / 100)}`)); }
  return L.join("\n");
}
function tmpMsg(txt) {
  const el = document.querySelector("[data-tmp-msg]"); if (!el) return;
  el.textContent = txt; clearTimeout(tmpMsg._t); tmpMsg._t = setTimeout(() => { el.textContent = ""; }, 3000);
}
async function tmpShareTexto(ym) {
  const txt = tmpResumoTexto(ym);
  try { await navigator.clipboard.writeText(txt); tmpMsg("Resumo copiado — é só colar no grupo"); }
  catch (e) { state.pop = null; window.prompt("Copie o resumo:", txt); }
}
// desenha o relatório num canvas (sem lib). Cores fixas do tema claro: a imagem vai pra fora do app.
function tmpCanvas(ym) {
  const d = tmpData(), c = tmpCalc(ym), med = tmpMedia(ym);
  const W = 1080, P = 64, F = "Inter, system-ui, -apple-system, sans-serif";
  const INK = "#1B1D17", SUB = "#6C6E62", POS = "#2E9E6B", NEG = "#C24A38", HAIR = "#E0DBCB";
  const linhas = []; // {k:"h"|"c"|"t"|"gap", l, r, cor}
  const bloco = (tit, tot, sinal, cats) => { if (!cats.length) return; linhas.push({ k: "h", l: tit, r: sinal + tmpR(tot) }); cats.forEach((o) => linhas.push({ k: "c", l: o.nome, r: tmpR(o.total) })); linhas.push({ k: "gap" }); };
  bloco("Receita de locações", c.rec, "", c.recCats);
  bloco("Custos recorrentes", c.cRec, "−", c.recorr);
  bloco("Não recorrentes", c.cNao, "−", c.naoRec);
  linhas.push({ k: "t", l: "Resultado do mês" + (c.margem != null ? `  ·  margem ${tmpPct(c.margem)}` : ""), r: tmpRS(c.resultado), cor: c.resultado < 0 ? NEG : POS });
  const dl = med && tmpDelta(c.resultado, med.resultado);
  if (dl) linhas.push({ k: "c", l: `Média dos ${med.n} meses anteriores`, r: `${tmpRS(med.resultado)}  ${dl.txt}` });
  if (c.invCats.length) { linhas.push({ k: "gap" }); bloco("Fora do resultado (investimento, retiradas)", c.invest, "", c.invCats); }
  const ar = tmpReceber(); if (ar.n) linhas.push({ k: "gap" }, { k: "h", l: `A receber do Airbnb (${ar.n} ${ar.n === 1 ? "reserva" : "reservas"})`, r: tmpR(ar.total) });
  if (d.socios.length) { linhas.push({ k: "gap" }, { k: "h", l: "Divisão do resultado", r: "" }); d.socios.forEach((s) => linhas.push({ k: "c", l: `${s.nome || "—"} (${numOr0(s.pct)}%)`, r: tmpRS(c.resultado * numOr0(s.pct) / 100) })); }
  const alt = { h: 58, c: 46, t: 76, gap: 22 };
  const topo = 330, H = topo + linhas.reduce((s, l) => s + alt[l.k], 0) + 110;
  const cv = document.createElement("canvas"); cv.width = W; cv.height = H; const g = cv.getContext("2d");
  g.fillStyle = "#FAF8F1"; g.fillRect(0, 0, W, H);
  g.textBaseline = "alphabetic"; g.fillStyle = INK; g.font = `700 50px ${F}`; g.fillText(d.nome || "Relatório do imóvel", P, 104);
  g.fillStyle = SUB; g.font = `500 32px ${F}`; g.fillText(monthLabel(ym), P, 152);
  // três números do topo
  const kp = [["Receita", tmpR(c.rec), INK], ["Custos", tmpR(c.custos), INK], ["Resultado", tmpRS(c.resultado), c.resultado < 0 ? NEG : POS]];
  const kw = (W - 2 * P) / 3;
  kp.forEach((k, i) => { const x = P + kw * i; g.fillStyle = SUB; g.font = `500 26px ${F}`; g.fillText(k[0], x, 214); g.fillStyle = k[2]; g.font = `700 44px ${F}`; g.fillText(k[1], x, 262); });
  g.fillStyle = SUB; g.font = `500 28px ${F}`;
  g.fillText(c.noites ? `${c.doAirbnb ? c.ab.reservas + " reservas  ·  " : ""}${c.noites} noites  ·  ocupação ${tmpPct(c.ocup)}  ·  diária média ${tmpR(c.diaria)}` : "", P, 306);
  let y = topo; g.strokeStyle = HAIR; g.lineWidth = 2; g.beginPath(); g.moveTo(P, y - 4); g.lineTo(W - P, y - 4); g.stroke(); y += 14;
  const par = (l, r, fonte, corL, corR, yy, recuo) => { g.font = fonte; g.textAlign = "left"; g.fillStyle = corL; g.fillText(l, P + (recuo || 0), yy); g.textAlign = "right"; g.fillStyle = corR; g.fillText(r, W - P, yy); g.textAlign = "left"; };
  linhas.forEach((l) => {
    if (l.k === "h") par(l.l, l.r, `700 32px ${F}`, INK, INK, y + 40);
    else if (l.k === "c") par(l.l, l.r, `400 29px ${F}`, SUB, INK, y + 32, 26);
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

/* ---------- eventos (delegação própria, prefixo data-tmp-) ---------- */
document.addEventListener("click", (e) => {
  const q = (s) => e.target.closest(s);
  let el;
  if ((el = q("[data-tmp-month]"))) { const ms = tmpMonths(), i = ms.indexOf(tmpYM()), j = i + (el.dataset.tmpMonth === "prev" ? -1 : 1); if (ms[j]) { tmpUI().ym = ms[j]; renderViewSoon(); } return; }
  if ((el = q("[data-tmp-goto]"))) { tmpUI().ym = el.dataset.tmpGoto; renderViewSoon(); return; }
  if ((el = q("[data-tmp-open]"))) { const o = tmpUI().open, k = el.dataset.tmpOpen; if (o[k]) delete o[k]; else o[k] = true; renderViewSoon(); return; }
  if ((el = q("[data-tmp-move]"))) { const d = tmpData(), n = el.dataset.tmpMove, i = d.naoRec.indexOf(n); if (i >= 0) d.naoRec.splice(i, 1); else d.naoRec.push(n); tmpUI().open = {}; tmpSave(); return; }
  if (q("[data-tmp-import]")) { tmpImportPick(); return; }
  if ((el = q("[data-tmp-share]"))) { if (el.dataset.tmpShare === "texto") tmpShareTexto(tmpYM()); else tmpShareImagem(tmpYM()); return; }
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
// o mês pelas NOITES dormidas (competência): reserva que atravessa a virada entra em cada mês na proporção das noites
function tmpAirbnbMes(ym) {
  const d = tmpData(); if (!d.reservas.length) return null;
  const [y, m] = ym.split("-").map(Number), ini = Date.UTC(y, m - 1, 1) / 864e5, fim = Date.UTC(y, m, 1) / 864e5;
  const o = { reservas: 0, noites: 0, bruto: 0, taxa: 0, limp: 0, liq: 0, aReceber: 0, lista: [] };
  d.reservas.forEach((r) => {
    if (!r.i || !r.f) return;
    const a = tmpDia(r.i), b = Math.max(tmpDia(r.f), a + 1), nm = Math.max(0, Math.min(b, fim) - Math.max(a, ini)); if (!nm) return;
    const v = tmpResv(r), parte = nm / (b - a);
    if (!v.cancel) { o.noites += nm; o.reservas++; } // cancelada pode ter pago multa, mas a noite ficou livre
    o.bruto += v.bruto * parte; o.taxa += v.taxa * parte; o.limp += v.limp * parte; o.liq += v.liq * parte;
    if (v.pend) o.aReceber += v.liq * parte;
    o.lista.push({ r, v, nm, parte });
  });
  // caixa: repasses pela data em que o Airbnb diz que o dinheiro fica disponível no banco
  o.repasses = d.repasses.filter((x) => (x.disp || x.d).slice(0, 7) === ym); o.caixa = o.repasses.reduce((s, x) => s + x.v, 0);
  return o.lista.length || o.repasses.length ? o : null;
}
function tmpReceber() {
  const l = tmpData().reservas.filter((r) => !r.pago && !/cancel/i.test(r.st || "")).sort((a, b) => (a.prev || a.i || "").localeCompare(b.prev || b.i || ""));
  return { n: l.length, total: l.reduce((s, r) => s + tmpResv(r).liq, 0), lista: l };
}
const tmpDM = (iso) => (iso ? iso.slice(8, 10) + "/" + iso.slice(5, 7) : "—");
function tmpAirbnbHTML(c) {
  const d = tmpData(), ab = c.ab, ui = tmpUI();
  if (!d.reservas.length) return `<div class="card tmp-card tmp-ab-vazio"><div><h3>Reservas do Airbnb</h3>
      <p class="tmp-hint">No site do Airbnb: <b>Hoje → Menu → Ganhos</b>, escolha <b>Pagos</b> (e depois <b>Programados</b>), clique em <b>Exportar CSV</b> e traga os arquivos pra cá. Com eles o relatório calcula noites, ocupação, diária média e a taxa do Airbnb sozinho.</p></div>
      <button class="cta" data-tmp-import>Importar CSV do Airbnb</button></div>`;
  if (!ab) return `<div class="card tmp-card"><div class="card-head"><h3>Reservas do Airbnb</h3></div><p class="tmp-hint">Nenhuma reserva nem repasse do Airbnb em ${monthLabel(c.ym)}.</p></div>`;
  const aberto = !!ui.open["ab|lista"], estMedia = ab.reservas ? ab.noites / ab.reservas : 0;
  const n = (rot, val, sub) => `<div class="tmp-abn"><span>${rot}</span><b class="num">${val}</b>${sub ? `<i>${sub}</i>` : ""}</div>`;
  const dif = c.rec - ab.caixa;
  const lista = !aberto ? "" : `<div class="tmp-ab-lista"><div class="tmp-ab-r tmp-ab-cab"><span>estadia</span><span>hóspede</span><span class="tmp-ab-n">neste mês</span><span>bruto</span><span class="tmp-ab-l">líquido</span></div>${ab.lista.slice().sort((a, b) => a.r.i.localeCompare(b.r.i)).map(({ r, v, nm }) => {
    const tag = v.cancel ? `<em class="bad">cancelada</em>` : v.pend ? `<em>a receber ${tmpDM(r.prev)}</em>` : v.aj ? `<em class="bad">ajuste ${tmpRS(v.aj)}</em>` : "";
    return `<div class="tmp-ab-r"><span class="num">${tmpDM(r.i)} → ${tmpDM(r.f)}</span><span class="tmp-ab-h">${_esc(r.h || "—")} ${tag}</span><span class="num tmp-ab-n">${nm < r.n ? `${nm} de ${r.n}` : r.n} ${r.n === 1 ? "noite" : "noites"}</span><span class="num">${tmpR(v.bruto)}</span><span class="num tmp-ab-l">${tmpR(v.liq)}</span></div>`;
  }).join("")}</div>`;
  return `<div class="card tmp-card">
    <div class="card-head"><h3>Reservas do Airbnb em ${monthLabel(c.ym)}</h3><span class="card-sub">pelas noites dormidas no mês</span></div>
    <div class="tmp-abns">
      ${n("Reservas", ab.reservas, estMedia ? `estadia média ${estMedia.toFixed(1).replace(".", ",")} noites` : "")}
      ${n("Hóspedes pagaram", tmpR(ab.bruto), `inclui ${tmpR(ab.limp)} de limpeza`)}
      ${n("Taxa do Airbnb", "−" + tmpR(ab.taxa), ab.bruto > 0 ? tmpPct(ab.taxa / ab.bruto) + " do bruto" : "")}
      ${n("Líquido das estadias", tmpR(ab.liq), ab.aReceber > 0.005 ? `${tmpR(ab.aReceber)} ainda a receber` : "tudo já pago")}
    </div>
    <div class="tmp-ab-caixa"><span>Repasses do Airbnb com data de crédito em ${monthLabel(c.ym)}: <b class="num">${tmpR(ab.caixa)}</b> em ${ab.repasses.length}</span>
      <span>${c.rec > 0 ? `Receita lançada no extrato: <b class="num">${tmpR(c.rec)}</b>${Math.abs(dif) > 1 ? ` <em class="bad">diferença de ${tmpRS(dif)}</em>` : ` <em class="ok">bate</em>`}` : `Nenhuma receita lançada no extrato deste mês ainda.`}</span></div>
    <button class="tmp-move" data-tmp-open="ab|lista">${aberto ? "esconder" : "ver"} as ${ab.lista.length} reservas</button>${lista}</div>`;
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
