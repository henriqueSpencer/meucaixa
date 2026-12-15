# MeuCaixa — instruções para o Claude

App de **controle financeiro pessoal**, multiusuário (cada login vê só os próprios dados; usuários reais: Henrique, a mãe dele e a conta do Airbnb). SPA em **HTML/CSS/JS puro, sem build**.
No ar em **https://meucaixa.pages.dev**. Repo **público** `henriqueSpencer/meucaixa`.

## Como rodar local
```bash
cd ~/Documents/Investimentos/meu_caixa && python3 -m http.server 5173   # → http://127.0.0.1:5173
```
Precisa de internet + login (magic-link). O app **exige autenticação** antes de mostrar qualquer dado.
Cache-busting: `styles.css`/`app.js`/`store.js` usam `?v=N` no `index.html` — **bump o N ao editar**,
senão o navegador serve a versão antiga. (`vendor/supabase.js` não tem versão; é fixo.)
**Se precisar da Pages Function** (`/api/history/*`, usada só pelo gráfico "Carteira a mercado"), o
`python3 -m http.server` NÃO a serve — use `wrangler pages dev`:
```bash
DIST=$(mktemp -d); git archive HEAD | tar -x -C "$DIST"; npx wrangler@latest pages dev "$DIST" --port 5173
```
⚠️ o `wrangler pages dev` serve uma **cópia congelada** (`git archive`), não os arquivos ao vivo — ao
editar, **reconstrua o DIST e reinicie**. Pro resto do app (inclusive importar da B3, que roda pdf.js no
navegador) o `python3 -m http.server` basta e reflete edições na hora.

## Arquitetura (produção)
Frontend estático no **Cloudflare Pages** (CDN, sem cold start) falando **direto com o Supabase**
(sem servidor próprio). Persistência **offline-first**:
- **`store.js`** — `window.Store`. IndexedDB é a **fonte da verdade local**; sincroniza com o Postgres
  do Supabase. **`sync()` = PULL primeiro, depois MERGE 3-vias, depois PUSH** (ordem importa!): puxa as
  linhas com `updated_at > cursor`, reconstrói o estado remoto e faz um **merge por linha** entre `base`
  (último servidor confirmado = `lastSynced`), `local` (snapshot) e `remote`. Uma linha só é **empurrada**
  quando difere da base (edição/inclusão/exclusão minha genuína) **E** o servidor NÃO a alterou; se o
  servidor mudou, o **remoto vence** (inclui conflito). Deleções = tombstone na coluna `deleted`. Isso
  substituiu o antigo *push-antes-de-pull* que empurrava valor local obsoleto por cima de um mais novo do
  servidor com `updated_at` sempre fresco no upsert — o **"push fantasma"** que revertia dados no reload
  sem o usuário ter editado nada (bug real: Loft `alocado 40000→37000`). O cursor **não** avança além dos
  próprios writes (re-puxá-los é benigno; avançar poderia pular uma mudança concorrente de outro aparelho).
  **Incidente de perda de dados (14/09/2026) — leia antes de mexer no sync.** 56 lançamentos e uma
  subcategoria recém-criados no desktop foram APAGADOS no servidor quando o app abriu no celular.
  Cadeia: (1) o autosync (`setInterval` 20s, `visibilitychange`, `online`, `scheduleSync`) chama
  `sync()` e **descarta o retorno** — só o `boot()` consumia `{pulled, model}`; (2) o `sync()` gravava
  o snapshot novo no IndexedDB e avisava as outras abas por `bcPost`, mas **`BroadcastChannel` não
  entrega ao próprio remetente**, então o app DESTA aba nunca soube e seguiu com o modelo velho em
  memória; (3) a proteção de `saveSnapshot` (`curV > _snapVer`) não pegou, porque foi o próprio sync
  quem avançou `_snapVer`; (4) a gravação seguinte do modelo velho tirou do snapshot as linhas
  recém-chegadas → `local` sem elas + `base` com elas = **tombstone** no sync seguinte. Correções:
  **`notifyStale()`** (o sync avisa o app local, não só as outras abas), **`_pendingApply`** (enquanto
  o app não reaplicar o estado vindo do servidor, `saveSnapshot` recusa gravar e pede reaplicação;
  `readSnapshot()` interno não zera o flag, só o `loadSnapshot()` público — que é o app dizendo "adotei
  este estado"), **trava de exclusão em massa** (`BULK_DEL_MAX=15`: uma leva grande de tombstones não
  sobe de primeira — zera o cursor, força reconciliar com o servidor e só passa se a ausência se
  confirmar na rodada seguinte) e **`_bootIncompleto`** no app (boot sem snapshot e sem confirmar o
  servidor não semeia nem grava — "sem categorias" ali é falta de dados, não conta nova).
  Regressão em `t_sync.js` (scratchpad): store real contra um Supabase falso; **falha no código
  anterior** (56 tombstones) e passa no corrigido, com exclusão genuína de 1 linha ainda subindo.
  Lógica pura e testável: `_mergeRows`/`_modelToRows`/`_rowsToModel`. **Multi-usuário**: cada conta só vê
  seus dados (RLS `user_id = auth.uid()`); o upsert usa
  `onConflict: "user_id,id"`. **PK é composta `(user_id, id)`** em todas as tabelas (migração
  `composite_pk_per_user`) — sem isso, os ids determinísticos de categoria (`c|tipo|nome`) colidiriam
  entre usuários numa PK global. O FK self de `categories` (parent) também é composto `(user_id, parent_id)`.
  **Robustez do sync (aprendido na marra):** (1) o pull **pagina** com `.range()` (`selectAll`) — o
  PostgREST corta em 1000 linhas/req, e sem paginar um aparelho novo baixava só 1000 das N transações;
  (2) **cache por-usuário**: `loadSnapshot` descarta o snapshot se o `uid` gravado ≠ usuário logado,
  `saveSnapshot` carimba o `uid`, `signOut` limpa — senão, ao trocar de conta no mesmo navegador o novo
  usuário via os dados do anterior (era só local; o servidor sempre isolou via RLS); (3) **guarda
  anti-corrida**: se o snapshot local mudou durante o sync (edição não-enviada, ex.: arquivar), NÃO aplica
  o merge nem avança o cursor — compara a **forma canônica** (`modelToRows`, não o modelo cru, senão um
  re-save benigno dá falso-positivo e atrasa dados novos) e reconcilia no próximo ciclo; (4) **`SYNC_VERSION`** (const no `store.js`):
  bump força descartar snapshot/cursor/lastSynced e re-puxar tudo (usado quando um bug de sync exige
  limpar o cache de todos). Testes desses casos ficam em node (fake-indexeddb + stub Supabase).
- **`app.js`** — o app usa o modelo em memória (`accounts` / `catTree` / `state.tx` / `state.dashOrder`).
  `currentModel()`/`applyModel()` fazem a ponte; `store.js` converte modelo⇄linhas (`_modelToRows`/
  `_rowsToModel`) e faz o diff. Categorias têm **ids determinísticos por nome** (`c|tipo|nome`,
  `c|tipo|pai|sub`) — renomear = id novo + tombstone do velho. Transações referenciam cat/sub/conta
  **por nome** (coluna do banco é `descricao`, não `desc`).
- **Login**: **e-mail + senha** (`Store.signInPassword`/`signUpPassword`; tela com toggle Entrar⇄Criar
  conta). Cliente supabase-js com `flowType:"pkce"` + `detectSessionInUrl`. `init()` → gate de auth
  (`renderAuth`); `boot()` carrega do IndexedDB (ou puxa/semeia) e sobe o app. A sidebar mostra o usuário
  logado (`Store.user`, via `updateSidebarUser`) + botões **"definir senha"** (ícone chave,
  `Store.setPassword`→`updateUser`, bootstrap sem e-mail p/ contas criadas por link mágico) e "sair".
  Código de **Google OAuth** (`Store.signInWithGoogle`, PKCE) está pronto mas **desativado** pelo flag
  `AUTH_GOOGLE=false` no `app.js` — pra ligar: ativar provedor no Supabase (Google Cloud OAuth Client Web
  + redirect `.../auth/v1/callback`; Providers → Google com client id/secret) e virar o flag. Magic-link
  (`Store.signIn`) segue no `store.js` como recurso de recuperação, fora da UI.
  Obs.: p/ signup sem fricção de e-mail, desligar "Confirm email" no Supabase Auth (senão o app mostra
  "Confirme seu e-mail" após criar conta).
- **Várias contas no mesmo aparelho — trocar sem senha** (dez/2026; `Store.contas/contaAdicionar/contaTrocar/
  contaRemover`, UI `ua*` no `app.js`, menu `#ua-menu` que abre ao clicar no usuário da barra lateral). É um
  **seletor de contas no navegador** (como o do Google), **não** compartilhamento no servidor: `localStorage
  mc_contas` guarda o par de tokens de cada conta vinculada (`{uid:{email,nome,at,rt}}`, mantido em dia pelo
  `onAuthStateChange`, porque o refresh troca o token). Vincular = entrar uma vez com e-mail+senha por um
  **cliente avulso** (`persistSession:false`, `storageKey` próprio) que não derruba a sessão ativa; trocar =
  `sb.auth.setSession()` + `location.reload()`. RLS, tabelas e sync **não mudaram** — cada conta segue isolada e
  nada de uma entra nos números da outra (era o pedido: a conta do Airbnb acessível, mas fora da Visão geral
  pessoal). Vale **por aparelho** (vincula-se uma vez em cada navegador/PWA). Regras que não podem quebrar,
  porque o cache local (IndexedDB) é de UMA conta por vez: (1) `contaTrocar` só troca depois de **empurrar tudo
  que está pendente** (`temPendencia()` = `mergeRows(local, lastSynced, null).push` vazio; senão devolve
  `"pendente"` e fica onde está) — o snapshot da conta que sai é descartado; (2) **`_congelado`**: no instante em
  que o uid logado muda com o app aberto (troca aqui ou em outra aba — o supabase-js propaga a sessão entre abas,
  e há um `{troca:true}` no BroadcastChannel de reforço), `saveSnapshot`/`sync` viram no-op e a página recarrega;
  sem isso o modelo em memória de uma conta seria gravado e empurrado na outra; (3) token guardado que caducou
  (ex.: "Sair" em outro aparelho é global) → `"expirada"`, a UI pede a senha de novo; falha de rede **não**
  descarta o token; (4) **"Sair" vale pro aparelho**: encerra e apaga todas as contas vinculadas ali. Avatar
  ganha cor por conta (`uaCor`, `.avatar.c1..c4`) quando há mais de uma. Testes: `t_contas.js` (store real ×
  Supabase falso com 2 usuários e RLS simulado) e `t_ui.js` (jsdom). Alternativa descartada por ora: delegação
  no servidor (tabela de acesso + RLS `user_id in (…)` + "agir como") — funcionaria em qualquer aparelho sem
  vincular, mas mexe no RLS e no motor de sync de todas as tabelas.
- **Onboarding de usuário novo**: se o servidor está vazio (0 contas, `isRemoteEmpty` checa `accounts`),
  `boot()` semeia `defaultSeedModel()` — 2 contas zeradas (Conta Corrente, Carteira) + categorias comuns
  BR, sem lançamentos. Além disso, `ensureSeeded()` (no boot, após `applyModel`) faz **self-heal**: se o
  usuário ficou **sem nenhuma categoria** (seed parcial / código antigo em cache), injeta o conjunto
  padrão e persiste — senão não dá nem pra lançar transação. Usuário com dados nunca cai nesses caminhos.
- **Telas (`VIEWS`/`PAGE`, aba via `data-tab`)**: `dashboard`, `patrimonial` (cockpit de investimentos),
  `contas`, `transacoes`, `conciliacao`, `categorias`, `historico` (audit git-like), `config`
  (Configurações). Nova aba = entrada em `VIEWS` + `PAGE` + botão `data-tab` no `index.html` (as funções
  `view*` são globais). Duas telas **tomam a área de conteúdo fora do sistema de abas** (como o detalhe de
  conta): `viewAcctDetail` (quando `state.acctDetail`) e `viewAssetRecon` (quando `state.assetRecon`) — o
  `renderView` checa esses states antes de cair no `VIEWS[state.tab]`.
- **Menu lateral configurável por conta** (`prefs.navOrder` / `prefs.navHidden`; `NAV_PADRAO`, `navOrder`,
  `navHidden`, `navApply` chamado em todo `renderViewInner`, editor `navEditorHTML` no card "Menu lateral" das
  Configurações com ▲▼ e olho): reordena os botões `.nav-i` no DOM (só quando a ordem muda) e esconde os
  marcados. Esconder tira só o botão — a tela segue acessível por atalho e nenhum dado muda. "Configurações"
  nunca esconde; abas de módulo (Imóveis/Relatório/Admin) dependem de `navDisponivel`. **"Transações" vem
  escondida por padrão em toda conta** (`NAV_OCULTO_PADRAO`, pedido do usuário) enquanto `prefs.navHidden` não
  existir; quem mexer no olho passa a ter a própria lista gravada. A ordem padrão não muda sem prefs.
- **Configurações (`viewConfig`)**: perfil (nome editável via `Store.updateName`→`user_metadata.full_name`;
  e-mail read-only), segurança (alterar senha, reusa `data-setpass`), seus dados (resumo + `exportBackup`
  = download JSON do `currentModel`), aparência (tema segue o sistema), sessão (sair) + versão (`APP_VERSION`).
- **Visão geral acionável** (revisão por Tufte / DIKW / métrica acionável × de vaidade): a tela responde
  “comparado a quê?” em todo número. **Um seletor de mês só** (`state.dashMonth`/`dashMonthYM()`/
  `dashMonthNav`) manda em TODOS os blocos de mês — as setas do bloco de categorias escrevem no mesmo
  estado (`donutMonthNav` delega), pra não existirem dois seletores discordando. Peças:
  - **`statementBand()`** deixou de ser "Patrimônio líquido" em corpo grande (métrica de vaidade: sobe com
    aporte, mercado e valorização, não mede escolha do mês) e virou **o mês contra o próprio normal**:
    gasto até hoje, **ritmo projetado** (`gasto ÷ fração do mês`), média dos meses fechados **anteriores ao
    mês em foco**, barra com marca do esperado, e **Reserva** (`caixa ÷ gasto médio`). Em **mês fechado** o
    texto troca projeção por total final e a etiqueta vira "na média" (não "no ritmo").
  - **`monthProgress`/`mesesFechados(n, antes)`/`gastoMedio`/`caixaDisponivel`/`reservaMeses`**: toda média
    exclui o mês corrente (está pela metade). `caixaDisponivel` = só contas `grupo:"fin"` (cartão entra
    negativo); imóvel/alocação ficam fora — não paga boleto. Caixa negativo ⇒ reserva **0**, não "−X meses".
  - **`blkForaDoPadrao`/`foraDoPadrao()`**: categorias cujo gasto já passou do ritmo delas. A régua é o
    **histórico da própria categoria** (quanto dela costuma estar gasto até o dia D), **não** a fração do
    calendário — supor gasto uniforme fazia o bloco acusar "Fixos +275%" todo mês, porque aluguel e
    assinatura caem em dia certo. Corte duplo: excedente ≥ R$50 **e** ≥25% de um mês típico da categoria.
  - **`blkPotes`/`potesMedia()`**: barra Fixos·Sobrevivência·Lazer·Extras (média dos 12 meses fechados) →
    "o que já estava decidido × o que dá pra mexer". **Se esconde** (render "") quando a conta não usa a
    estrutura Kakeibo; `viewDashboard` filtra blocos vazios.
  - **`xp(titulo, formula, conta, nota)`**: o "?" que abre a **fórmula preenchida com os números reais**.
    Puro CSS (hover + `tabindex`/`:focus` p/ toque). ⚠️ o popover **não pode ter ancestral com
    `overflow:hidden`** (o `.statement` tinha, e cortava) e ancora **pelo lado do "?"**, não centralizado —
    centralizar jogava metade pra fora e o `.fin-root` tem `overflow-x:clip`.
  - **Roscas de categoria**: o usuário preferiu rosca a barras. Cada linha da legenda tem **duas linhas**:
    `N% do mês` (parte do total — o que a fatia mostra) e `▲/▼ N%` (variação vs. média dos 3 meses
    anteriores, `catMediaAnterior`). **A seta é obrigatória**: dois números em % lado a lado sem marcação
    se confundem. Numa linha só não cabe — o nome fica com ~30px em card de meia largura.
  - **Esconder bloco** (`prefs.dashHidden`, array de chaves; `dashHidden`/`dashIsHidden`/`toggleDashBlock`,
  botão-olho `data-dash-vis` em cada linha do "Personalizar página"): a ordem (`dashOrder`) fica intacta —
  religar devolve o bloco na posição em que estava. `dashGrid()` filtra os escondidos e mostra a nota
  "N blocos escondidos · personalizar" abaixo da grade (nada fica escondido sem aviso).
- **Grade em 3 colunas** a partir de 1600px de viewport (`.content` cap 1520px). **SEM `grid-auto-flow:dense`**:
  ele puxava pra cima o bloco de 1 coluna que vinha DEPOIS do bloco largo, desrespeitando a ordem do usuário
  (bug real: "Fora do padrão fica indo pra cima"). O gráfico largo usa `wideChartW()` (largura real do card
  como viewBox, piso 900) e um `resize` com debounce re-renderiza o dashboard.
- **`DASH_BLOCKS`** = foraDoPadrao · potes · categorias · ganhos · receitaDespesa · patrimonio (saiu
    "Últimas transações": degrau Dado puro, e a aba Transações já faz melhor). **`normalizeDashOrder()`**
    limpa chave morta do `dashOrder` salvo em prefs (senão `DASH_BLOCKS[k].render()` estoura) e injeta
    blocos novos preservando a ordem que o usuário já tinha.
- **Categoria "no mês" × "fora do mês"** (`contaNoMes`, coluna `conta_no_mes` em `categories`, migração
  `categories_conta_no_mes`): cada categoria tem uma chave **visível na aba Categorias** (`.cn-flag`, com
  rótulo por extenso — não só ícone) que decide se ela entra no **resultado do mês**. Desligada, a
  categoria sai de `monthTotals` (gasto/ganho do mês, ritmo, médias, reserva, poupança),
  `receitaDespesaSeries`, `byCat`/`bySub` (roscas), `foraDoPadrao` e `potesMedia` — mas **continua** no
  saldo da conta, no extrato e em `netWorthSeries`/`netWorth` (lá todo fluxo conta, senão o patrimônio não
  fecha). É o lugar do movimento de patrimônio: compra de imóvel, **reforma**, aporte, amortização, ajuste
  a mercado — conversão de caixa em bem, não consumo. Peças: `catsFora()` (Set `tipo|cat`, montado uma vez
  por agregação; **vazio = custo zero**, que é o padrão), `foraDoMes(set,t)`, `catContaNoMes`,
  `foraDoMesTotais(ym)` e `toggleCatNoMes` (só muda leitura: nenhum lançamento ou saldo é tocado, e dá pra
  voltar atrás). **Nada fica escondido** (pedido explícito do usuário: "não gosto dessas configurações por
  trás"): a aba Categorias tem uma **faixa de ajuda fixa** explicando a regra, a categoria desligada fica
  esmaecida com a nota do efeito embaixo, o `statementBand` mostra **`.stmt-fora`** ("fora deste número:
  R$ X em Patrimônio", clicável → aba Categorias) e o "?" do gasto lista o que saiu. A mudança aparece no
  **Histórico** (`HIST_FIELDS.conta_no_mes`). Default `true` em todo mundo — ligar a chave é ato do
  usuário, migração nenhuma mexe em número existente. No `store.js` só a **categoria-pai** carrega o flag
  (subs herdam) e `rowsToModel` só grava `contaNoMes` quando é `false`.
- **Total por subcategoria na aba Categorias** (`subTotals(tipo)` → mapa `"cat|sub"`; `.sub-val` DENTRO da
  própria pílula): número miúdo e apagado no fim de cada pílula em `fmtCompact` (850 · 1,2k · 12k), valor
  exato no `title` do botão. Fica dentro da pílula de propósito — pedido do usuário ("de maneira discreta,
  que não dificulte a visualização"); virar linha/tabela à parte foi descartado. Mesma régua do
  `catTotals`: **todo o histórico, líquido** (reembolso abate). Sub sem lançamento não mostra nada (nem
  "—" nem zero). A soma das subs pode ficar **abaixo** do total da categoria quando há lançamento sem
  subcategoria — é diferença real, não erro.
- **Criar categoria/subcategoria sem sair da tela** (`state.inl = {where, level}`; `catCreate`/`inlOpen`/
  `inlCommit`/`inlCancel`/`inlNewHTML`): no **modal de transação** (tile tracejado "＋ Nova" na grade e pílula
  "＋ nova" nas subs), na **edição do card da conciliação** e no **"Dividir"** (opção `__new__` "＋ Nova
  categoria…/subcategoria…" no fim dos selects) abre um campo inline ali mesmo; Enter/Criar cria **e já
  seleciona**, Esc fecha só o campo. `where` = `"modal"` | `"recon:<id>"` (redesenha só o card via
  `reconPatchCards`) | `"sp:<idx>"` (parte do split). `catCreate` é a mesma gravação da aba Categorias
  (`saveCatForm` usa ela): tira `|` do nome (quebraria os ids `c|tipo|nome`), reaproveita nome repetido sem
  diferenciar maiúscula/acento, reembolso cria na árvore de **despesa** (`modalCatTipo`). Teste: `t_inl.js`.
- **Dados reais, sem mock**: dashboard/Extrato/gráficos calculam das transações reais. `refMonthYM()` =
  último mês com receita/despesa (pula meses só-transferência); título/seletor de mês refletem ele.
  `TODAY_ISO` = data real de hoje (era fixa). Totais das categorias vêm de `catTotals()` (as linhas do
  banco têm `total:0`). Sem lançamentos → zero/vazio (não os antigos 15.800/8.900). Os `const` mock
  (`monthly`/`receitasMes`/etc.) só sobrevivem como fallback do modo dev com `OF_DATA`.
- **Gráficos SVG puro (sem lib)**: helpers `fmtCompact` (9,3k · 12k · 1,2M — eixos e rótulos, sem "R$") e
  `niceAxis(lo,hi,ticks)` (passo/piso/topo redondos 1/2/2,5/5×10ⁿ, suporta faixa negativa). **Receitas ×
  Despesas** (`barChartSVG(data, sel, W, H, foco)`, `blkReceitaDespesa`) é um **combo**: barras + **linha de
  Saldo** roxa (`C_SALDO`) + **3 médias móveis de 3 meses** (receita/despesa/saldo, tracejadas na cor de
  cada série) + **anel** nos meses cuja despesa passa de ±1,5σ + **tooltip por mês** em 2 colunas (*no mês*
  × *méd 3m*; a linha de Saldo usa `fmtSigned` porque `fmtShort` aplica `Math.abs` e esconderia o sinal) +
  **3 cards** (`rdStats`: guardado/média/poupança, só **meses fechados**, exclui o corrente).
  ⚠️ **viewBox**: o card é `dash-wide` (ocupa a linha inteira da grade) e passa **900×260** — com 520 de
  largura o `preserveAspectRatio="meet"` centralizaria o desenho e deixaria tarja vazia dos dois lados; a
  largura da barra escala por `k = W/520` pra manter a densidade. **Tooltip fixado no clique
  (`state.rdSel`/`.on`) só vale em `@media (hover:none)`** — no desktop o hover já mostra, e fixar deixava a
  informação de um mês colada na tela. O mês em foco no seletor do topo usa a classe **`.foco`**, que acende
  só a guia vertical: pôr o índice dele em `sel` abria o tooltip permanentemente (bug real).
- **PWA**: `manifest.json` + `sw.js` (shell offline: network-first no HTML, stale-while-revalidate nos
  assets; Supabase passa direto pela rede). Ícones em `icons/` (carteira brass 192/512). **Favicon**: o
  Safari ignorava SVG/PNG externo → usa **SVG inline (data-URI)** no `<link rel=icon>` do `index.html`
  (padrão que funciona, igual ao DIVYVAL) + **`/favicon.ico`** na raiz (16/32/48, gerado com Pillow).
- **Layout mobile (≤760px)**: o desktop fica **intacto** — a camada mobile é só CSS por cima (media
  query) + markup estático, **sem duplicar telas** (a mesma base `VIEWS`/`app.js` serve os dois). Duas
  peças: (1) a **sidebar vira gaveta deslizante** (`position:fixed;translateX(-100%)`, aparece com
  `.fin-root.nav-open`), aberta pelo botão **"Mais"** (`data-nav-toggle`) e fechada pelo **backdrop**
  (`data-nav-close`) ou ao clicar qualquer aba — mantém TODAS as abas + patrimônio + usuário/sair; (2) a
  **barra inferior `.mnav`** (fixa, fundo `var(--sidebar)`, brass no ativo, com `safe-area-inset` pro
  notch): **Início**(dashboard) · **Contas** · **FAB ＋**(`data-action=open-modal`, elevado) ·
  **Categorias** · **Mais**. Esses botões também somem se a aba estiver escondida no menu (`navApply`). Markup estático no `index.html` **dentro de `.fin-root`**. Como a navegação é por
  **delegação `[data-tab]`** (o handler em `app.js` + o toggle `.on` em `renderView`), os botões da barra
  funcionam **sem lógica nova**; o `renderView` só acende `.mnav-more.on` p/ abas fora da barra e espelha o
  badge de conciliação em `#mnav-badge`. Fora da barra, os grids empilham (`.kpi-row` 2 col, `.grid-2/2b`
  1 col) e o topbar-`+` some (redundante com o FAB). Substituiu uma tentativa antiga que só espremia os 8
  ícones numa fila rolável. Testado sem browser (jsdom: gaveta abre/fecha, aba troca+fecha, estados `.on`).

## Supabase (projeto `meucaixa`)
- ref/project_id: **`umvtbondcihigdltspub`** · região sa-east-1 · URL `https://umvtbondcihigdltspub.supabase.co`
- Publishable key (no `store.js`, **pública por design** — o RLS protege): `sb_publishable_Yw6ISMmrN_ovWPbfIEpt-w_hPauW78Y`
- Tabelas: `accounts`, `categories` (hierárquica via `parent_id`), `transactions`, `prefs` (jsonb),
  **`asset_moves`** (ledger de compra/venda/provento de ativos — ver seção Investimentos).
  Todas com `user_id uuid default auth.uid()`, `updated_at` (trigger `set_updated_at`), `deleted`,
  índice `(user_id, updated_at)` e **RLS** `for all using/with check (user_id = auth.uid())`.
- **`audit_log`** (append-only, migração `audit_log`): histórico de alterações. Gatilhos `zaudit_*`
  (`after insert/update/delete`) em accounts/categories/transactions chamam `log_change()`
  (**SECURITY DEFINER**) que grava `action` (insert/update/delete — tombstone `deleted=true` vira
  'delete'), `old_data`/`new_data` (jsonb), `label` e `changed_at`. Ignora update que só mexeu em
  `updated_at`. RLS só-select por usuário. Alimenta a aba **Histórico** (`fetchAudit`→`viewHistorico`,
  diff git-like agrupado por dia). Registra a partir de agora — não reconstrói edições passadas.
  **Paginado por cursor no `id`** (`fetchAudit(limit, beforeId)`, páginas de `HIST_PAGE=500`, botão "Carregar
  dias anteriores"/`loadHistoricoMore`) — NÃO por `changed_at`: uma migração em massa grava milhares de linhas
  com o MESMO timestamp (Kakeibo: 2.756 numa só) e `lt(changed_at)` pularia todas. Sem paginar, o limite
  fixo de 300 fazia o Histórico "mostrar só dois dias". Dia com > `HIST_DAY_MAX=150` linhas mostra 150 e
  o botão "Mostrar todas" (`state.histAll`).
- Administrável pelo MCP do Supabase nesta máquina (`list_tables`/`execute_sql`/`apply_migration`).
- **Login de produção** exige, no painel (Authentication → URL Configuration): Site URL
  `https://meucaixa.pages.dev` e Redirect URL `https://meucaixa.pages.dev/**`.

## Deploy
Cloudflare Pages, projeto `meucaixa` (**direct-upload via wrangler**; o token OAuth local já tem escopo
`pages`). **Publique só arquivos versionados** (o `wrangler pages deploy` NÃO respeita `.gitignore`):
```bash
DIST=$(mktemp -d); git archive HEAD | tar -x -C "$DIST"
npx --yes wrangler@latest pages deploy "$DIST" --project-name=meucaixa --branch=main --commit-dirty=true
git push origin main      # SEMPRE junto com o deploy — ver abaixo
```
**Todo deploy de produção leva `git push origin main` junto** — autorização permanente do usuário
(14/09/2026: *"sempre ao subir qualquer coisa em prod pode subir no github"*), não precisa perguntar.
O repo é **público**; como o deploy já publica exatamente `git archive HEAD`, deixar o GitHub atrás só
cria divergência entre o que está no ar e o que está versionado. Commit que não foi pra produção segue
esperando decisão.
`.assetsignore` enxuga o site. **Deploy é MANUAL por enquanto** (comando acima) — a produção atualiza a
cada mudança. **Auto-deploy no push** via `.github/workflows/deploy.yml` (wrangler-action, accountId
`b7345f757a0fc365da5dcdea7a033db5`) está pronto mas **falta o secret `CLOUDFLARE_API_TOKEN`**; enquanto
não existe, o workflow **pula sem falhar** (checa o token num step e só publica se houver) — assim não
spamma email de erro. Quando o secret entrar (o **usuário** configura — criar/guardar credencial não é
tarefa do assistente; o OAuth local do wrangler não serve pro action), o Actions assume o deploy sozinho.

## Dados reais (seed já feito)
Vieram do `base.bak` (export SQLite do **Orçamento Fácil**). `gerar_dados.py` → `dados.js`
(`window.OF_DATA`). O seed já rodou: o Supabase tem 23 contas, 50 categorias, 2706 transações. O
`index.html` **não carrega mais** `dados.js` (app lê do banco). Para re-semear do zero, re-adicione a
tag e limpe as tabelas.

## Convenções que SEMPRE importam
- **`state.tx` é sempre ordenado por data desc** (`sortTx()`, chamado em `applyModel`/`saveTx`/
  `reconCommit`). As linhas voltam do banco na ordem de `updated_at` (com empates = ordem física da
  tabela), então sem ordenar a aba Transações mostrava 300 lançamentos arbitrários dizendo serem "os
  mais recentes" e "Últimas transações" no dashboard mostrava lançamentos velhos. Se criar outro
  caminho que insere em `state.tx`, chame `sortTx()`.
- **`status` do LANÇAMENTO (`pendente`/`conciliado`) é só PROCEDÊNCIA — não afeta NENHUM número.**
  `saveTx` carimba `pendente` no que o usuário cria à mão; `reconToTx` carimba `conciliado` no que nasce
  da conciliação; **editar preserva** o status original (`orig ? orig.status : "pendente"`) e o
  `rowsToModel` assume `conciliado` quando a coluna vem nula. É lido em exatamente **3 lugares**: a
  etiqueta na lista de transações, a linha "Status" no detalhe do lançamento e o `findReconMatch` (que só
  exclui o valor legado `"importado"`). Saldo da conta, patrimônio, Visão geral, gráficos e relatórios
  **ignoram** o campo — um pendente conta exatamente igual a um conciliado, e não existe UI pra alternar.
  Não confundir com o `status` do **item de conciliação** (`pendente`/`conciliado`/`ignorado`), que é
  outro campo, vive só em `state.recon` e esse sim manda no saldo projetado. Ordem de grandeza real
  (nov/2026, conta principal): 3.250 conciliados × 2 pendentes — pendente é raro e chama atenção, mas
  **não** quer dizer "não pago".
- **Conta "fora do total"** (`a.foraTotal` ⇄ coluna `accounts.fora_total`, migração `accounts_fora_total`;
  chave `.af-flag` com rótulo no card da conta financeira + item no ⋯; `toggleAcctFora`): tira a conta do
  **Total** das contas financeiras (aba Contas, que mostra "fora: R$ X em N contas") e do **caixa disponível/
  reserva** (`contasFinContam()`), e o "?" da reserva avisa. **Não** mexe no patrimônio líquido (`netWorth`)
  nem no saldo/extrato da conta. Caso de uso: dinheiro numa conta sua que não é seu pra gastar (caução,
  terceiro, conta compartilhada). Aparece no Histórico (`HIST_FIELDS.fora_total`).
- **`ordem` da conta é o que persiste** (`rowsToModel` ordena por ele). Mexer só na posição do array
  `accounts` não grava nada — chame `reindexAccounts()` (feito em `moveAcct`/`saveAcctForm`).
- **`fmt`/`fmtNum`/`fmtShort` toleram valor ausente** (`numOr0`): um campo nulo não pode derrubar a
  view inteira (uma conta de patrimônio sem `alocado` deixava a aba Contas em branco).
- **Texto do usuário dentro de atributo HTML passa por `attr()`** (`value="${attr(x)}"`); no corpo do
  Histórico use `_esc`. Descrição/nome com aspas quebrava o input do modal.
- **Reembolso** (`tipo:"reembolso"`) é um **crédito lançado numa categoria de DESPESA** (valor positivo,
  cat/sub de despesa — o modal usa `catTree.despesa` quando `reembolso`). Em **toda** visão de despesa ele
  **abate o total** (net), nunca soma: totais (`byCat`, `catTotals`, `monthFlow`), séries e listas
  (`viewCatDetail`, popup `catTx`) usam `contrib = reembolso ? -abs : +abs` e o filtro de despesa é
  `t.tipo === "despesa" || t.tipo === "reembolso"` (nunca `=== "despesa"` sozinho). Na UI aparece como
  crédito (`+`, cor positiva, tag "reembolso"). Ao criar qualquer lista/total de categoria, replique isso.
- **Nunca** versionar/publicar dado financeiro: `base.bak`, `dados.js`, `gerar_dados.py`, `imagens/`,
  `.wrangler/` são **gitignored**. Ao deployar, use o `git archive` (nunca `deploy .` da pasta suja).
- Commits em **português**, estilo enxuto, prefixo `MeuCaixa:`, **sem trailers automáticos de co-autoria**;
  conta **henriqueSpencer**.
- Mount points de modais (`#modal-root`/`#drill-root`/`#pop-root`/`#auth-gate`) ficam **dentro de
  `.fin-root`** (os tokens de cor são escopados ali; fora disso os pop-ups ficam invisíveis).
- **Testar SEM navegador** (preferência do usuário — automação de browser gasta muito token/é lenta;
  navegador só em último caso). Ordem: (1) `node --check`; (2) **node/jsdom** no scratchpad com
  `fake-indexeddb` + stub do Supabase — dá pra carregar `store.js`/`app.js` e chamar as funções globais
  (`viewConfig()` etc.) ou dirigir o `sync()` injetando a corrida pelo stub; (3) **SQL via MCP do
  Supabase** pra checar o efeito real no banco (ex.: `arquivada` das contas, contagem por usuário).
  Limitação do jsdom: `const state`/`accounts`/`catTree`/`VIEWS` são de escopo léxico e **não** vêm via
  `window.eval` **quando o app.js é injetado com `window.eval(fonte)`**. O jeito que funciona: jsdom com
  `runScripts:"dangerously"`, carregar o `index.html` sem as tags de `vendor/supabase.js`+`store.js`,
  pôr um `window.Store` stub (`init/onAuth/onStale/isAuthed/loadSnapshot/saveSnapshot/sync/
  isRemoteEmpty/seed/fetchAudit/user`) e appendar o `app.js` como `<script>` inline — aí
  `win.eval("state.tx")` e `win.eval("moveAcct('c5','up')")` funcionam e dá pra dirigir a UI de verdade
  (`<input type=file>` com `Object.defineProperty(inp,"files",…)` + `dispatchEvent(new Event("change"))`).
  **Layout mobile sem automação de browser**: jsdom não faz layout, então pra ver corte/overflow em 390px
  use **Chrome headless por linha de comando** (`--headless=new --screenshot`/`--dump-dom`, sem MCP): copie o
  app pro scratchpad trocando `vendor/supabase.js`+`store.js` por um **`stub.js`** (Store falso + modelo
  fictício de 6 meses) e um `scene.js` que lê `?tab=&scene=` (recon/acct/modal/edit) e chama `renderView()`.
  ⚠️ o headless impõe **janela mínima de 500px** — embuta o app num **`<iframe width=390>`** (`frame.html`)
  e recorte a captura; um modo `?debug=1` lista os elementos com `getBoundingClientRect().right > innerWidth`
  (postMessage pro frame pai + `--dump-dom`). Foi assim que se achou o `1fr` (= `minmax(auto,1fr)`) da
  `.dash-grid` alargando a coluna pra 432px — **em grid mobile use `minmax(0,1fr)`**.
- **Pingue-pongue entre abas (13/10/2026) — gravação sem mudança NÃO pode avisar ninguém.** Todo `renderView()`
  termina em `scheduleSave()`, e o `saveSnapshot` gravava + `bcPost` + `scheduleSync` sempre. Com 2 abas (ou PWA
  + aba) abertas: A grava → B recebe o aviso, recarrega, redesenha, grava, avisa → A … ~1 redesenho/s em cada aba
  com o usuário PARADO. Cada redesenho apaga hover/tooltip (gráficos da Visão geral "piscando"), fecha `<select>`
  aberto e destrói `<input type=file>`. Duas travas: `saveSnapshot` compara `JSON.stringify(model)` com
  `_snapJson` (snapshot da versão `_snapVer`, atualizado em `readSnapshot`/save/sync) e sai sem fazer nada se for
  igual; o `onStale` do app não aplica nem redesenha se o snapshot novo == `currentModel()`. Regressão: `t_tabs.js`
  (scratchpad, 2 jsdom + store.js real + fake-indexeddb + BroadcastChannel do node): código antigo 7 renders/6s
  parado por aba, corrigido 0, com edição e exclusão ainda propagando entre abas e ao servidor.
- **Rede de proteção da tela (`renderView` → `renderViewInner`)**: uma exceção em qualquer view deixava o
  usuário PRESO — o `elView.innerHTML` nunca era substituído, a tela "não saía do lugar" e trocar de aba
  não resolvia porque o render quebrava de novo (relato real, 08/10/2026: "bugou tudo e não consigo mais
  ir pra conciliação"). Agora `renderView` é um wrapper com try/catch que desenha `viewCrash()`: explica
  que os dados estão a salvo, oferece **"Recomeçar a conciliação"** (`crashResetRecon` — zera só o estado
  transitório: recon/imported/editing/reconFiles/reconBank/assetRecon) e **"Voltar ao início"**, e mostra o
  stack num `<details>` pra copiar. Guarda em `state._erro`. O flag `_emCrash` impede re-entrada (um erro
  dentro da própria tela de erro congelaria tudo). **`_bootDone` é setado ANTES do primeiro `renderView()`**
  do boot — se ficasse depois, uma exceção de desenho deixaria `saveState()` mudo pra sempre e o usuário
  perderia silenciosamente tudo que fizesse na sessão.
- **O mock de dev NÃO existe em produção** (incidente 23/09/2026 — leia antes de mexer no boot). A conta de
  uma usuária real amanheceu com "Pró-labore", "iFood" e "Carro — Honda City": eram os `const` mock do topo
  do `app.js`, que em produção (`OF` nulo) eram o **modelo inicial em memória**. Como `renderView()` termina
  em `scheduleSave()`, qualquer render ANTES do `applyModel()` gravava o snapshot com o mock e o sync o
  empurrava como lançamentos genuínos. O merge 3-vias salvou o que ela já tinha (remoto vence), mas as
  linhas que ela **não** tinha entraram: 4 contas, 38 categorias, 10 lançamentos (`iso` nulo, ids `1..10` —
  assinatura do mock). Três camadas de correção: (1) `accounts`/`catTree`/`initialTx` começam **vazios**
  sem `OF` e os blocos mock foram **apagados** — sem payload falso o acidente não existe; (2) **`_bootDone`**:
  `saveState()` não grava nada antes do boot adotar um modelo real (fora disso o app é só-leitura);
  (3) **`isRemoteEmpty()` exige PROVA** — `sb.auth.getUser()` valida a sessão no servidor (sem JWT o
  PostgREST devolve 0 linhas por RLS **sem erro**, e conta cheia parecia nova), `count == null` deixou de
  contar como zero, e agora olha **todas** as tabelas. Regressão em `t_seed.js` (scratchpad): store+app
  reais contra um Supabase falso que devolve vazio na "janela ruim" — **falha no código anterior**
  (semeia 4 contas + 50 categorias + 15 lançamentos numa conta com dados) e passa no corrigido.
- **Reset de botão em `:where()` — não volte pra `.fin-root button`** (bug real, set/2026, achado num print de
  celular em tema CLARO: "botões inferiores meio apagados"). `.fin-root button{background:none;color:inherit}`
  tem especificidade **(0,1,1)** e por isso **vence toda regra de UMA classe só (0,1,0)** — silenciosamente
  apagando cor/fundo de **~100 botões** (`.cta`, `.cta-side`, `.auth-btn`, `.recon-save`, `.ghost`, `.mini-btn`,
  `.mnav-i`, `.mnav-fab`, `.chip`, `.imv-btn`…). Regras com 2 classes ou atributo (`.act.accept`,
  `.recon-save[disabled]`, `.mnav-i.on`) escapavam, o que fazia o defeito **parecer proposital**. No tema
  ESCURO passava batido (o `color:inherit` cai em `--ink`, que é claro); no CLARO os itens inativos da barra
  inferior viravam quase-preto sobre a barra escura e o FAB perdia o dourado. Correção: o reset virou
  **`:where(.fin-root button)`** = especificidade **zero**, então qualquer regra de componente ganha (o reset
  segue valendo sobre o estilo do navegador, que é sempre mais fraco que autor). **Auditoria**: script que
  cruza as classes usadas em `<button>` com as regras de uma classe só que declaram color/background.
- **Mobile — regras que já quebraram**: `.recon-sticky` (rodapé fixo da conciliação com Aceitar N/Salvar N,
  só ≤760px, `position:sticky;bottom`), `.recon-arrow` some ≤560, `.section-lead` quebra linha (o aside com
  Total+botão espremia o parágrafo), topbar esconde o subtítulo ≤560, e `wideChartW()` usa a largura real do
  card também no celular (viewBox 900 num card de 322px deixava o gráfico ilegível).

## Investimentos (carteira de ativos) — EM PRODUÇÃO
Contas `tipo:"invest"` (carteiras/corretoras) registram **ativos** — ações/ETF/FII/renda fixa — em vez de
lançar valorização à mão. A parte de ativos vive **dentro da página da própria conta** (`invAtivosSection`
no `viewAcctDetail`), não numa aba separada. Decisões de design do usuário: valorização a mercado **não** é
fluxo de caixa (só patrimônio); adicionar ativo = **lançamento** (data/ticker/qtd/preço) e o **preço médio
é derivado** (custo médio ponderado). Cotação atual via **brapi** `quote/list` (CORS liberado, sem token,
cache em localStorage `mc_quotes`); histórico mensal via a Pages Function `/api/history` (Yahoo).

- **Ledger `asset_moves`** (Supabase, RLS/PK-composta/audit/sync como as outras): cada linha é um movimento
  `{contaId, iso, ticker, nome, classe, tipo, qtd, preco}`. `tipo` ∈ `compra`/`venda`/**`provento`**. Não há
  coluna `valor`: **provento e renda-fixa-lump** são guardados como `qtd:1, preco:<valor>` (sem migração de
  schema — a coluna `tipo` não tem CHECK). No `store.js` roda no diff/merge junto com as demais tabelas.
- **Posição derivada** (`computePositions(contaId)`): custo médio ponderado; venda reduz pelo PM e realiza
  ganho; **provento** só acumula `o.proventos` (não mexe em qtd/custo). Retorna `pm` (PM sem proventos),
  `pmProv` ((custo−proventos)/qtd), `investido` (=custo), `valor`, `ganho`/`ganhoPct` (s/ prov),
  `ganhoProv`/`ganhoProvPct` (c/ prov), `isRF`, `valorManual`. A tabela de ativos mostra Qtd·PM·Investido·
  Cotação·Valor·Proventos·Result. s/ prov·Result. c/ prov (scroll horizontal). **Clicar num ativo expande
  inline** (`state.invExpand["contaId|TICKER"]`, `invPosDetailRow`) as movimentações que o formam +
  Comprar mais/Vender/Lançar provento/Classificar/Excluir ativo. Excluir (ativo inteiro ou 1 movimento)
  **pede confirmação** (`confirmAssetDel`/`confirmMoveDel`).
- **Conta = CAIXA + INVESTIDO** (nada sobrescreve `a.saldo`; tudo derivado ao vivo): `carteiraCaixa` =
  saldo + `invCashDelta` (compra sai −, venda/provento entram +); `invInvestido` = Σ valor de mercado;
  `acctTotal` = caixa + investido → alimenta `netWorth`. O extrato inclui compra/venda/provento como linhas
  de caixa (`acctAssetRow`); o cabeçalho e cada mês mostram **caixa · aplicado (custo) · mercado · total**.
  (Um approach antigo que sobrescrevia o saldo com o valor de mercado — `recomputeInvestBalances` — foi
  REMOVIDO; se reaparecer em cache é código velho.)
- **Renda fixa** (CDB/LCI/Tesouro; classe `rf`/`caixa`, `semCotacaoClasse`): sem cotação de bolsa. Aporte =
  compra, resgate = venda; o **valor atual é manual** (marcação), guardado em `prefs.rfValores["contaId|TICKER"]`
  (`rfValor`/`setRfValor`, pop "Atualizar valor"). Mostra "—" em qtd/PM/cotação. **Nuance:** a "Renda Fixa"
  da B3 (LFTB11 etc.) vem COM quantidade → o import a classifica como **`etf`** (ativo com qtd), não como RF-
  lump; o agrupamento "renda fixa" fica no **objetivo/liquidez** (independente da classe).
- **Classificação por ticker** (`prefs.assetTags[TICKER] = {objetivo,setor,segmento}`; `assetTag`/`setAssetTag`,
  objetivo default pela classe): objetivo/liquidez (Caixa, RF curto/longo, Ações, FIIs, Exterior…) é
  **ortogonal à classe** (um ETF pode ser "Caixa"). Alimenta a **pizza de composição** (`carteiraComposicao(dim)`
  + `pieSVG` donut puro) na Visão patrimonial, dimensões classe/objetivo/setor/segmento (`state.compDim`).
- **Visão patrimonial** (`viewPatrimonial`, aba `patrimonial`): líquido/bruto/passivos, alocação por classe
  (atual vs meta editável), composição (pizza), evolução por snapshots ("Registrar mês"), carteira a mercado
  reconstruída do histórico (`heldAt`/`investedMarketAt` × `PRICE_HIST`), proventos 12m (de `asset_moves`
  provento; fallback: receita marcada dividendo/rendimento), rentabilidade real vs IPCA/CDI. Metas/snapshots/
  premissas/tags/rfValores ficam todos em **`prefs`** (sincronizado via currentModel/applyModel).
- **Evolução do patrimônio** (`blkPatrimonio`, bloco do dashboard) tem **2 modos** (`state.pcMode`, toggle
  Composição/Total; **default Total**): _Total_ = área única do líquido (`netWorthSeries`); _Composição_ =
  **área empilhada por classe** (`PAT_STACK`: imóvel/rf/ações/fii/etf/caixa/outro — só as bandas com valor).
  Já reaproveita header valor+delta, chips de período (`pcRange`), **seleção de trecho arrastando** (`pcSel`,
  `pcDrawBand`) e tooltip (`pcShow`) — no modo comp o tooltip ganha o **breakdown por classe** (`data-parts`
  no `.pc-dot`, `PAT_COR`) + Δ no mês. **Fonte HÍBRIDA** (`patCompAt(ym,L)`): usa o snapshot se ele guardou
  `comp` (real); senão **reconstrói** — ativos por classe via `heldAt`×`histPriceAt`, imóvel/carro **achatados**
  no valor atual, e **caixa = resíduo** que fecha o topo no líquido `L`. `registrarMes` passou a gravar
  `comp: patAlloc().val` no snapshot; o subtítulo mostra "trechos estimados" quando há reconstrução.
- **Pages Function `functions/api/history/[ticker].js`**: 1ª peça de servidor no MeuCaixa (antes era estático
  puro + Supabase). Proxy do histórico mensal de fechamento do Yahoo (CORS liberado, cache no edge 6h) porque
  o navegador não alcança o Yahoo direto e a brapi passou a cobrar token. Deploy leva junto (Cloudflare Pages
  suporta Functions); rodar local exige `wrangler pages dev` (ver "Como rodar local").

### Importar da B3 → tela de conciliação de ativos (com de-para instituição→conta)
Vive na **aba Conciliação** (`viewConciliacao`, card `.b3-zone` "Importar investimentos da B3", botão
`data-b3-import`→`b3ImportPick()`), **não** dentro de uma conta — o arquivo da B3 traz **várias corretoras**
(coluna "Instituição"), então não faz sentido escolher uma conta só. `b3ImportPick` **não recebe contaId**.
(Gotcha: o `<input type=file>` do `b3ImportPick` **tem que ser anexado ao DOM** antes do `click()` — input
solto tem o click/change engolido na 1ª vez no Safari/iOS, o bug "só funciona na 2ª vez". E `state.assetRecon`
entra no `busy` do `onStale`/sync do boot, senão um pull em segundo plano re-renderiza por cima e a tela some.)
(Mesma regra no extrato: **`reconFilePick()`** cria o input no `<body>`, fora da view — um `<input type=file>`
dentro do `elView` é destruído por qualquer redesenho assíncrono (cotações, histórico, sync) enquanto o seletor
do sistema está aberto, e o arquivo escolhido some sem aviso. Bug real, 13/10/2026: "não consigo adicionar o OFX".)
(A seção Ativos da conta tem só um atalho de navegação `data-goto-b3import` que leva pra aba Conciliação —
não é um 2º fluxo.) Lê **PDF** (`.pdf`) **e Excel** (`.xlsx`); `parseB3File(file)` roteia por extensão: `.xlsx`
→ `readXlsx`+`b3ParseMovXlsx`; senão → `parseB3PDF`.
**De-para instituição→conta** (o coração do fluxo): `b3Broker(inst)` canonicaliza o nome da corretora
(agrupa variações: "BANCO BTG PACTUAL S/A." / "S.A." → "BTG Pactual"; "XP INVESTIMENTOS CCTVM" / "CORRETORA
DE CAMBIO" → "XP"; mapa de keywords `B3_BROKERS` + fallback limpando sufixos legais). `openAssetRecon(kind,
fileName, moves)` monta os brokers distintos e o mapa `brokerMap` **pré-preenchido** por semelhança de nome
(`b3AcctForBroker`: conta invest cujo `b3Broker(nome)` bate). No `viewAssetRecon`, o cabeçalho mostra o de-para
(um `<select data-ar-map>` por corretora: contas invest + "(não importar)" + **"+ criar carteira"** = `__new__`,
que chama `createInvestAccount(broker)` na hora). Cada **linha** (`r.broker`, `r.contaId` = `brokerMap[broker]`)
vai pra conta mapeada; sem conta → linha **travada** (Aceitar desabilitado, tag "mapeie a corretora"). Trocar o
mapa re-deduplica só aquele broker (`assetReconDedupAll(broker)` — dedup por-linha contra os `asset_moves` da
**conta destino da linha**). `assetReconCommit` distribui os aceitos em **múltiplas contas** (`contaId: r.contaId`).
A validação "Como as carteiras ficam" (`assetReconProjByConta`) mostra **um bloco por conta** mapeada (4 totais +
posição por ativo) e conta **todos os lançamentos NÃO-IGNORADOS** (pendentes + aceitos) — **aparece por padrão**
ao importar; só o ✕ (ignorar/já existe) tira do cálculo, igual ao saldo projetado da conciliação de extrato.
Quando faltam corretoras no de-para, um **banner** explica quantos lançamentos estão "sem conta" e por que o
"Aceitar N" só oferece os mapeados. A **lista é agrupada por corretora** (`state.arCollapsed`/`state.arPage`): cada grupo colapsa
(`assetReconToggleGroup`), **pagina 30 cards** por vez (`assetReconMoreGroup` — evita renderizar centenas) e tem
**"Aceitar todos desta corretora"** (`assetReconAcceptBroker`). Validado (jsdom, arquivo real): 614 movs → 5
corretoras, prefill casou 3 por nome, XP criou carteira na hora, Rico mapeado numa conta existente, commit
distribuiu 251/196/108/59 em 4 contas, 0 órfãos; agrupar cortou o HTML de 1,23M→315K chars.
**Provento guarda a QUANTIDADE de ativos que o gerou** (`provStore(valor, shares)`): em vez de `qtd:1,
preco:valor`, guarda `qtd:<cotas>, preco:valor/qtd` — assim `qtd×preco` reproduz o valor **líquido** recebido
(no JCP o "preço unitário" da B3 é bruto, antes do IR de 15%, então derivamos do valor líquido) **e** a
quantidade fica visível (card, extrato do ativo, lista de lançamentos mostram "N cotas"). Sem qtd no arquivo
(PDF, ou coluna vazia) → `qtd:1`. Todo o cálculo de valor já usava `qtd×preco`, então a mudança é transparente.
**Renda fixa direta É importada** (`b3Produto` retorna `{ticker, nome, isRF}`): 1) ativo listado (ticker B3);
2) RF codificada — produto `TIPO - CÓDIGO - Emissor` com `TIPO` ∈ `B3_RF_PREFIX` (CDB/RDB/LCI/LCA/CRA/CRI/DEB/
DPGE/…) → ticker = o CÓDIGO, `classe:"rf"`; 3) RF sem código (Tesouro Direto) → ticker = o nome. **Opções**
("Opção de Compra - …") e o resto → ticker "" (ignorado). `b3MovClass` mapeia `Aplicação`→compra,
`Resgate`/`Resgate Antecipado`/`Vencimento`→venda, `Amortização`/`Pagamento de Juros`→provento. RF entra como
compra/venda com qtd×preço (custo) — o **valor atual segue manual** (marcação à mão, `prefs.rfValores`); o card
da conciliação mostra "Aporte/Resgate". `Vencimento` costuma vir com `valor=0` → o guard "trade só com qtd E
preço>0" **pula** (o papel não zera sozinho; ajuste à mão). **Limitação**: resgate cujo aporte ficou fora do
período (ou em outra corretora) gera posição/negativo — o painel "como as carteiras ficam" mostra isso pra
conferência. ETFs de RF com ticker (ex.: LFTB11) seguem entrando como ETF/FII (têm cotação), não como RF-manual.
- **Excel do relatório de Movimentação (`b3ParseMovXlsx`) é a FONTE COMPLETA** e o caminho preferido: traz
  todo o histórico de compra/venda **+** proventos com colunas estruturadas (Entrada/Saída, Data, Movimentação,
  Produto, Quantidade, Preço unitário, Valor). `b3MovClass(mov, es)` classifica o tipo do movimento
  (Dividendo/Rendimento/JCP/"Pagamento de Juros"/Reembolso/"Leilão de Fração" = **provento**, sinal por
  Crédito/Débito, "- Cancelado" reverte, ignora "- Transferido"; Compra/Venda e "COMPRA/VENDA"/"Transferência -
  Liquidação" = **trade**, direção pela coluna **Entrada/Saída** Crédito=compra Débito=venda). `b3Produto`
  extrai `ticker`+`nome` do "CÓDIGO - Nome" (RF/Tesouro sem código de negociação → sem ticker → ignorado; RF é
  marcada à mão no app). Trade só entra com qtd **e** preço (custódia/empréstimo/subscrição/bonificação vêm sem
  preço = `-` → ignorados). Validado no arquivo real: 1392 linhas → **104 compras + 34 vendas + 476 proventos**.
- **`readXlsx` é um leitor .xlsx puro, SEM lib** (`xlsxUnzip` lê o central-directory do zip, `xlsxInflateRaw`
  usa `DecompressionStream('deflate-raw')`, o XML de `sharedStrings`+`sheet1` é lido por regex, não DOMParser —
  roda igual em browser e node). 1ª peça que descompacta zip no app.
- **PDFs** (pdf.js já vendorizado): `b3ParseNegPage` (Extrato de **Negociação** → compra/venda, linha única,
  parse da direita: 2 últimos R$ = preço/valor, qtd, ticker=último código-de-negociação) e `b3ParseMovPage`
  (Extrato de **Movimentação** → proventos + trades com rótulo **explícito** Compra/Venda; multi-linha, âncora
  no valor da coluna direita x≥500 + tipo/ticker/qtd/preço por proximidade em y). ⚠️ **O PDF de Movimentação NÃO
  traz a coluna Entrada/Saída** (a direção é cor, não texto), então "Transferência - Liquidação" (a maioria das
  compras/vendas de ações) fica **sem direção e é ignorada no PDF** — por isso o Excel é o caminho completo.
  `parseB3PDF` detecta o tipo pela pág.1 (`b3Kind`). Depois abre a **tela `viewAssetRecon`** (`state.assetRecon`, take-over da área
de conteúdo) — **espelha a conciliação de extrato**: cards editáveis (`assetReconCard`, campos `data-arf`),
aceitar/ignorar/reativar (`assetReconAccept`/`Ignore`/`Reactivate`/`AcceptAll`), dedup contra os
`asset_moves` da conta (`assetImportDedup` → o que já existe nasce "ignorado"), trocar carteira re-deduplica
(`assetReconSetConta`). **Validação de saldo**: painel "Como a carteira fica" com **caixa · aplicado · mercado
· total projetados** (`assetReconProjTotals` injeta os aceitos no ledger, calcula com a mesma lógica da conta
e desfaz — não vaza) + **posição por ativo** (`assetReconProjected`, atual→projetada). `assetReconCommit`
cria os aceitos como `asset_moves` (com `nome` preenchido a partir do Excel). Validado nos arquivos reais do
usuário: Negociação PDF 34 trades, Movimentação PDF 320 proventos, **Movimentação Excel 138 trades + 476
proventos** (a fonte completa). Formatos de fora: **Negociação em Excel** (colunas diferentes — sem `Produto`;
cai no "não reconheci"), Nota de corretagem e CSV — dá pra somar depois. Os arquivos de exemplo em `arq_exemplo/`
são **gitignored** (têm CPF/dados reais; PDFs e `*.xlsx`). **Testar sem browser:** o Excel roda em node
direto (node 18+ tem `DecompressionStream`/`TextDecoder`) — extraia o bloco de helpers B3 do `app.js` real e
`eval` com stubs de `parseValor`/`numOr0`, aí chame `readXlsx`+`b3ParseMovXlsx` contra o `.xlsx` real; pdf.js
roda em node com `global.self=global` + `GlobalWorkerOptions.workerSrc` no `.min.js` (passe os text-items
`{str,x,y}` pros `b3Parse*`). Ver `xlsx_proto.js`/`classify_test.js` no scratchpad.

## Importar extrato (tela Conciliação)
Lê **OFX/CSV/TXT** (`parseOFX`/`parseCSV`, texto) e **PDF** (`parsePDF`, pdf.js). O PDF é lido por
**coordenadas** via **pdf.js** (vendorizado em `vendor/pdf.min.js` + `vendor/pdf.worker.min.js`, carregado
sob demanda por `import()` dinâmico; `workerSrc` aponta pro `.js`). `parsePDF` **detecta o layout pelo
próprio parser** (roda cada um e vê qual casa): **Mercado Pago** (`mpParsePage`, bandas de x Data `<85` /
Descrição `85–190` / Valor `270–348` / Saldo `≥348`) e **fatura de cartão do BB / Ourocard**
(`bbCardParsePage` — tabela Data(x<80)·Descrição(x 80–440)·País·Valor(x≥490); ≥3 linhas casadas ⇒ é fatura
BB; cabeçalhos de categoria e "Total da Fatura" não têm data e são ignorados; `bbCardIso` infere o ano do
`DD/MM` — mês > mês atual ⇒ ano passado, p/ parcelas antigas). Cada transação é ancorada na coluna "Valor";
data e descrição multilinha casam com a âncora mais próxima em y. Validação: soma dos movimentos bate com
Entradas−Saídas do extrato. **Não há mais "extrato de exemplo"** — sem arquivo lido, o botão fica
desabilitado (removidos `initialRecon` e o fallback no action `import`).
**OFX do BB:** o `<NAME>` é o tipo genérico ("Pix - Recebido") e o **`<MEMO>` traz o pagador**
("01/09 02:03 <docnº> MARIO AUGUS") — `parseOFX` **junta NAME + MEMO** na descrição (no PIX limpa o prefixo
`DD/MM HH:MM <docnº>`) e **ignora as linhas de saldo** (Saldo Anterior/do dia vêm com `TRNAMT 0.00`).
**Fatura de cartão** (conta `tipo:"cartao"`): compras saem positivas e o `buildRecon` inverte o sinal
(card-flip) → despesa; "PGTO DEBITO CONTA" cai no `isPay` → vira transferência (pagamento de fatura). A
**lógica de parcela `1/N` vale também no cartão** (a compra é registrada por inteiro na 1ª: valor ×N, e as
seguintes `n>1` vêm ignoradas) — pedido explícito do usuário (uma tentativa de desativar isso p/ cartão foi
revertida). `parseInstallment` reconhece "PARC 01/03".

**Sugestão que aprende com o histórico** (`learnBuild`/`learnSuggest`, chamados pelo `buildRecon`): a
categoria sugerida sai dos **lançamentos que o próprio usuário já classificou**, não de uma lista fixa.
Cada transação com categoria vira um "documento" de **tokens** da descrição (`learnTokens`: sem acento,
sem ruído de extrato — `LEARN_STOP` tira pix/compra/pagamento/ltda… —, sem número de documento, ≥3
letras). A descrição nova é comparada com cada documento por **cobertura dos dois lados ponderada por
IDF** (`covD`/`covN`, `sim = 0,65·max + 0,35·min`, corte `LEARN_MIN`): assimétrico de propósito, porque o
banco **trunca** nome ("NORDESTAO SUPERMERCADOS"→"NORDESTAO") e às vezes **acrescenta** palavra
("NETFLIX.COM ESTORNO") — Jaccard simétrico rejeitava os dois. Os parecidos **votam** por
tipo|categoria|subcategoria com peso **`sim⁴` × recência × bônus de valor igual**; o expoente 4 é
essencial: com `sim²` o salário "Pix recebido HENRIQUE SPENCER…" perdia pro **monte** de reembolsos que
também trazem o nome dele — um casamento quase exato tem que valer mais que muitos mornos somados.
Regras: (a) o **sinal do extrato manda no tipo** — o histórico só escolhe categoria; (b) **crédito também
consulta as despesas**: se o parecido é lugar onde você só gasta, a sugestão vem como **reembolso**
(estorno), exigindo `sim ≥ 0,6`; (c) etiqueta de **imóvel** herdada só na categoria de imóvel de renda.
`RECON_RULES` continua como **rede de segurança** pro estabelecimento nunca lançado, mas deixou de apontar
pra nomes fixos ("LAZER", "Custo de Vida" — que ninguém migrado pro Kakeibo tem): cada regra aponta pra um
**conceito** (`alvo: ["comer fora","restaurante",…]`) e **`ruleResolve`** acha na árvore DO USUÁRIO a
sub/categoria correspondente (casa por **tokens**, não `includes` — "casa" casaria com "Contas de casa");
sem correspondência, a regra não vale. O card mostra **de onde veio** a sugestão (`r.aprend` →
`.recon-learn`: "como você classificou «…» · N parecidos", ou "pelo tipo de estabelecimento"), e na edição
inline aparece **"e nos N parecidos"** (`reconSimilares`/`reconAcceptSimilar`) que carimba a correção nos
outros itens do MESMO extrato com descrição parecida e aceita todos. Como todo item conciliado vira
lançamento, **corrigir uma sugestão ensina a próxima importação** — não há nada pra treinar à mão nem
tabela nova no banco. Medido nos dados reais do usuário (treino jul/26 → prever ago/26, 74 lançamentos):
**70% de cobertura, 83% de acerto de categoria**; o resto é ambiguidade genuína (o mesmo PIX da Ana paga
salário e lanche) e custa ~100ms pra 300 linhas contra 3000 lançamentos.

**Status dos itens e saldo projetado** (`buildRecon`/`viewConciliacao`): cada item tem `status`
(`pendente`/`conciliado`/`ignorado`). `findReconMatch(p, used)` (restrito à conta selecionada,
`state.reconAccount`) detecta correspondência com um lançamento já existente — item correspondente
**já vem `ignorado` (X) por padrão** (`if (match) status = "ignorado"` no `buildRecon`), aparece com tag
"Ignorado" + botão *reativar*. O `used` é obrigatório: **um lançamento existente só casa com UM item do
extrato** — sem isso, duas compras idênticas no arquivo casavam ambas com o mesmo lançamento e a segunda
(nova de verdade) era engolida. Parcelas `n>1` nascem ignoradas com `pulado:true` (o total já entrou na 1ª).
**Pagamento de fatura** (cartão, `isPay`) vira transferência e **também procura `match`** — antes não
procurava e reimportar o extrato duplicava o pagamento; a origem sugerida é a 1ª conta financeira não-cartão
(antes era a string `"Pagamento"`, uma conta inexistente: o saldo entrava no cartão sem sair de lugar nenhum).
**Reimportar um extrato já lançado tem que funcionar** (pedido explícito do usuário). O ✕ automático é
só a proteção padrão — a decisão é do usuário. Por isso: (a) `reconCommit` cria **todos** os aceitos
(antes filtrava `novos = aceitos.filter(!r.match)`, então aceitar um item correspondente não criava nada
e reimportar era **impossível por qualquer caminho** — era esse o bug); (b) o banner `.recon-dup`
("Este extrato já foi importado") diz quantos já existem e o período deles, com o botão **"Importar mesmo
assim os N já existentes"** (`reconAcceptDup`, que **não** reativa as parcelas `pulado:true` — essas
lançariam o valor em dobro de verdade); (c) o resumo `.recon-sum` mostra "N lidos · X novos · Y já
existiam · Z parcelas puladas"; (d) botão **"Aceitar N pendentes"** (`reconAcceptAll`) evita clicar item
a item. O rótulo do salvar conta **todos** os aceitos (`conc`), não só os sem correspondência. O **saldo projetado** conta **todos os
itens não-ignorados** (`contam = recon.filter(r => r.status !== "ignorado")`, soma `reconEffect`); só o X
tira do cálculo, então **reativar/aceitar** um correspondente faz ele voltar a somar (pedido do usuário).
Consequência: reativar um correspondente soma no projetado por cima do saldo
que já o reflete (o projetado vira "total dos ativos", não previsão exata do saldo pós-save) — comportamento
pedido explicitamente.

**A lista da conciliação PAGINA** (`RECON_PAGE=40`, `state.reconPage`, botão "Mostrar mais N de M restantes";
o item em edição é sempre puxado pra página). Sem isso, importar **dois extratos de uma vez** (set+out = 146
itens; o `buildRecon` aceita até 300) gerava **~350KB de HTML por render** — e cada clique (abrir edição,
trocar categoria, aceitar) redesenha a lista inteira. Medido com os arquivos reais: 300ms e dezenas de MB por
interação, heap 70→235MB em 3 cliques; o **Safari do celular derrubava a aba** ("Esta página web foi
recarregada devido a um problema", 08/10/2026) — sem nenhum erro no console, só pulls repetidos no Network.
Com a paginação: 100KB/render, trocar categoria 301→35ms, heap final 132MB. `reconAcceptAll`, o saldo
projetado e o batimento seguem valendo sobre **todos** os itens, não só os desenhados. Mesmo remédio que a
conciliação da B3 já tinha.
**NUNCA redesenhe a tela DENTRO do handler do evento** (causa raiz do travamento de 08/10/2026, confirmada
pelos logs do usuário). `renderView()` troca `elView.innerHTML` — isso **destrói o próprio `<select>`/botão
que está despachando o evento**, com o menu nativo ainda se desfazendo. Com a lista toda aberta (146 cards,
358KB, 5453 nós) o **Safari mata a aba**: sem erro de JS, sem laço de render, sem crescimento de memória —
o log simplesmente para. Por isso só os campos que redesenham (`cat`, `tipo`, `imovelId`) quebravam, e os
que não redesenham (sub, conta, data, descrição) não. Duas defesas: (1) **`renderViewSoon()`** — tira o
redesenho do despacho (`setTimeout 0` + `blur()`), usado em TODA ação de clique/change que troca a lista
(recon e conciliação da B3); (2) **`reconCardHTML(r)` + `reconPatchCards(ids)`** — abrir/fechar edição e
trocar `cat`/`imovelId` trocam **só o card mexido** (`outerHTML`), não os 146. `tipo` ainda faz render
completo porque muda o sinal → mexe no saldo projetado. Se o card não estiver na página desenhada,
`reconPatchCards` cai no render completo. Validado em jsdom com os extratos reais: um card distante
mantém a MESMA referência de nó depois de editar outro.
**Diagnóstico embutido** (`app.js`, sempre ligado): `mclog()` grava um anel de eventos **em `localStorage`**
(`mc_log`; no arranque o anterior vira `mc_log_prev`) — essencial porque quando o Safari mata a aba por
memória o console é apagado junto e não sobra rastro. Registra: arranque (com `APP_VERSION`, pra flagrar
service worker servindo build velho), cada `renderView` (ms, KB de HTML, nº de nós, cards), ações da
conciliação, erros globais e `pagehide`. **Detector de laço**: ≥8 renders em 3s vira `console.warn`.
**`mcDiag()`** no console imprime estado + sessão anterior + sessão atual e copia pra área de transferência.
**Disjuntor do sync** (`store.js`): um `sync()` que aborta (guarda anti-corrida / `_pendingApply` / trava de
exclusão) se re-agendava a cada 1,5s e, como o cursor só avança no fim, cada rodada **re-baixava o banco
inteiro**. Agora `syncAbortou(motivo)` aplica backoff 1,5→3→6→12→30→60s, avisa no console a partir da 3ª
tentativa e **`Store.diag()`** devolve `{abortosSeguidos, ultimoMotivo, cursor, pendingApply, difGuard}` —
`difGuard` diz QUAL tabela divergiu e se foi só a ordem. `syncOk()` zera nos dois caminhos de sucesso.

**Varredura automática do banco vem DESATIVADA** (`AUTO_IGNORA` no `buildRecon`, pedido do usuário): o
"BB Rende Fácil" aplica e resgata sozinho — o dinheiro sai da conta e volta pra ela, não é receita nem
despesa, e enche o extrato (23 linhas em 2 meses dela). Esses itens nascem `status:"ignorado"` com
`autoIgn:true` e a nota explicando; o `.recon-sum` mostra "N aplicações automáticas desativadas" pra não
parecer que sumiram. **Não** são `pulado` — dá pra reativar item a item se quiser lançar como transferência;
o `reconAcceptDup` não as ressuscita (só mexe nas que têm `match`). Pra somar outro banco, acrescente o
padrão na regex.

**Batimento com o banco** (`.recon-check`, card logo abaixo do `recon-head`): o usuário digita em
**"Saldo no banco"** (`state.reconBank`, texto cru) o saldo que está vendo no app do banco e o MeuCaixa
mostra **`banco − saldo projetado`**; **zero ⇒ "Bate na vírgula"**, senão mostra a diferença assinada + o
lado que falta lançar (diff > 0 = falta entrada; diff < 0 = falta despesa). Peças: `parseSaldo` (aceita
`1.234,56`, `1234,56`, `1234.56`, `R$ …`, negativo com `-` ou parênteses; `null` = vazio/inválido),
`reconTotals()` (extraído da view justamente pra poder recalcular fora dela). O campo também aceita
**continhas** (`100+50`, `1.234,56-30`, `(100+50)*2`, `3x4`) — `parseSaldo` detecta operador e delega a
`evalArith`, um avaliador aritmético **sem `eval`/`Function`** (descida recursiva, `+ − * /` e parênteses,
`null` em expressão malformada); número puro segue no caminho BR de sempre. Também `reconDiff`/`reconDiffHTML`
e `refreshReconDiff`. O listener de `input` **não chama `renderView()`** — patcha só o `[data-recon-diff]`,
senão o input é recriado a cada tecla e perde foco/cursor. O valor sobrevive aos re-renders porque a view
lê de `state.reconBank`; zera no `import`/`reimport`/`reconCommit`. No commit, `reconCommit` guarda o
batimento **pós-save** em `state.reconDone.bat` (saldo real da conta já com os lançamentos criados vs.
banco) e o banner verde diz se bateu ou quanto ainda falta.

**Lançar a diferença (plug)** (`reconPlug`, botão `.rc-plug` dentro de `[data-recon-diff]`): quando há
diferença, aparece um botão que cria um **lançamento de ajuste do valor exato da diferença** como item
**pendente** (aceitar/editar/ignorar, igual aos do extrato). `valor = diff` (positivo ⇒ **receita**,
negativo ⇒ **despesa**), categoria default = a 1ª do tipo (editável antes de aceitar), `raw = "Ajuste de
saldo (conciliação)"`, `manual:true, ajuste:true`. Como o item entra no projetado, a diferença **zera na
hora** e o botão some (self-limiting — não dá pra criar dois). O botão vive dentro do bloco patchado por
`refreshReconDiff`, mas o clique funciona por delegação (`data-recon-plug`).

**Conciliação é estado transitório × sync entre abas** (bug real): a sessão de conciliação (`state.recon`,
`state.imported`, `state.reconBank`, `state.editing`) vive só em `state`, fora do modelo salvo. O handler
`onStale` (app.js `init`) dispara a cada gravação de **outra aba** (via `BroadcastChannel`) e a cada sync;
antes ele **re-renderizava** a tela — o que, durante a conciliação, matava o foco do input de saldo e
redesenhava o item em edição, deixando a aba "impossível de editar" com uma segunda aba aberta. Correção:
o `onStale` **sempre aplica o modelo novo** (`applyModel`, pra absorver o que a outra aba fez e não empurrar
dado velho no `reconCommit` — o "push fantasma"), mas **só re-renderiza quando não há edição em curso**
(`busy = state.modal || state.imported`). Ações do próprio usuário (aceitar/ignorar/editar) seguem
re-renderizando normalmente — o guard é só no callback de stale.

**Sentido da transferência vem do SINAL do extrato** (`reconTf`/`reconTfContra`/`reconTfSetContra`, usados em
`reconEffect`, `reconToTx`, no resumo do card e na edição): numa linha do extrato a conta conciliada é a ORIGEM se
saiu (`valor<0`) e o DESTINO se entrou — a edição mostra esse lado **fixo** (`.tf-fixed`, "saiu desta conta para" /
"entrou nesta conta vindo de") e só a contrapartida é select (`data-recon-field="contra"`); se o par vier invertido,
desinverte. Antes eram 2 selects livres e nada conferia: um "Dinheiro reservado Casa" (−42) gravado como Caixinha →
Mercado Pago deixou o saldo R$ 84 acima do banco (incidente 19/11/2026, achado batendo o PDF linha a linha). Itens
`manual` seguem como o usuário escolheu (o sinal deles já deriva do sentido em `formToRecon`). Teste: `t_tf.js`.

**Trocar a conta depois de importar** (`reconSwitchAccount`, `<select data-recon-acct>` no lugar do nome em
"Conciliando"): antes só dava pelo "Reimportar", que jogava fora os arquivos — e a conta pré-selecionada é a 1ª
da lista, fácil de passar batido. Relê o extrato (`buildRecon`) pra conta nova (card-flip/match/dedup dependem
dela), leva os itens `manual` junto e pede confirmação se já havia itens aceitos.

**Prosseguir sem arquivo** (`recon-empty`): na tela de importação, além do CTA de importar, há o link
**"Prosseguir sem arquivo"** — entra na conciliação com `state.recon = []` (mesmo destino do `import`,
sem extrato lido), pra usar o **batimento de saldo** e/ou **lançar à mão** (`data-recon-add`). Quando
`nLidos === 0` (nenhum extrato lido), a barra troca "N lançamentos lidos"/"0 de 0 conciliados" por
"Conferência de saldo · sem arquivo" + texto próprio, e o botão "Reimportar" vira "Importar arquivo".

**Badge de pendentes só vale em sessão ativa** (bug corrigido): o badge do nav conta
`state.imported ? pendentes : 0` — antes contava `state.recon` cru, então uma conciliação abandonada
(reimportar/sair sem concluir) deixava "N faltando" aceso pra sempre, fora da conciliação. E o
`reimport` passou a **limpar `state.recon` também** (antes só zerava `imported`/conta/arquivos, e a lista
velha segurava o badge). Trocar de aba com import ativo **preserva** a lista (volta pro mesmo ponto); só
concluir (`reconCommit`) ou voltar (`reimport`) zera.

**Etiquetar imóvel na conciliação + no modal** (feature imóveis de renda): quando o módulo Imóveis está
ligado, itens de **receita/despesa na categoria "Imóveis de renda"** ganham um seletor **Imóvel (+Unidade)**
— na edição inline (`imvReconFieldHTML`, `data-recon-field="imovelId"/"unidadeId"`, escreve em `r.sug`, NÃO
usa o `data-field`/`renderModal` do modal) e no modal de transação (`imvTxFieldHTML`, `data-field`). **Só
aparece quando `cat === IMV_CAT`** ("Imóveis de renda"); trocar de categoria **limpa** `imovelId/unidadeId`
(em `reconFieldChange`, `pickCat`/`setTipo`/`toggleReemb`, `reconSplitField`) e há **trava no commit** (só
grava o imóvel se a categoria for a certa — em `saveTx`/`reconToTx`/`formToRecon`/`reconSplitCommit`) — assim
um salário nunca sai etiquetado a um imóvel (pedido explícito, reforçado 2×). **Auto-sugestão**
(`imvGuessFromText`, usada no `buildRecon`): se a descrição traz o nome do imóvel ou do **inquilino** (PIX de
aluguel), pré-preenche imóvel+unidade **e força `cat=Imóveis de renda`/`sub=Aluguel`** (senão cairia na 1ª
categoria/regra genérica); casa nome de inquilino **truncado pelo banco** por PREFIXO (BB corta "GIRLEINE VI"
→ casa com "Girleine Vidal…"; ≥8 chars, conservador — não chuta grafia divergente). Resumo colapsado mostra
a tag `🏠 imóvel · unidade` (`imvReconTag`). **Unidade sempre exibida como "Nome - Inquilino atual"**
(`imvUnitLabel`/`imvCurTenantName`) em todos os dropdowns/listas (aba Imóveis, modal, conciliação, divisão);
`imvUnitNameOf` também retorna esse rótulo.

**Dividir um item em vários lançamentos** (`openReconSplit`→pop `reconSplit`): na edição inline há
**"✂ Dividir em vários lançamentos"** — abre um editor (pop `wide`) com N partes, cada uma com
valor·conta·categoria·subcategoria·imóvel·unidade (`imvSplitFieldHTML`, `data-sp="<idx>|<campo>"`); barra de
soma (`reconSplitSumInfo`) só habilita o botão quando a soma **bate** com o total; ao confirmar
(`reconSplitCommit`) o item vira **N itens independentes** na conciliação (cada um aceita/edita/ignora e
vira uma transação no commit). Caso de uso: um PIX que junta dois aluguéis (kitnet + duplex). **Fecha o pop
com `renderPop()`** no commit (esquecer isso deixava o pop na tela — bug corrigido).

**Vencimento do aluguel aceita 1–31** (bug corrigido): o dia era clampado em **28 na gravação**
(`Math.min(28,…)` no `imvModalUnit`), então quem digitava "vence dia 30" via 28 voltar — "não consigo
salvar o dia 30". Agora o dia CRU (1–31, `imvNormDia`) é guardado e só é aparado **na hora de montar a
data de um mês concreto** (`imvDueDayIn(ym,dia)` = min(dia, último dia do mês) — fev vira 28/29). O input
é `type=number min=1 max=31`.

**Marco de cobrança (`inquilino.cobrarDesde`, "YYYY-MM")** — resolve o caso de quem **está começando a
usar o app**: o contrato começou anos atrás (e a data real vai no cadastro), mas os lançamentos só
começam agora; sem marco, `imvUnpaidMonths` acusava 12 meses de atraso no primeiro uso. Peças:
`imvCobrarDesde(u)` (marco, caindo no início do contrato quando vazio), `imvUnpaidMonths` para no marco,
campo **"Cobrar a partir de"** (`type=month`) no `imvModalUnit`, e **default automático só para inquilino
NOVO** com início em mês passado (= mês corrente; editar inquilino existente nunca mexe no marco
silenciosamente). Duas saídas na UI: (a) **"Acertar"** por unidade (`imvModalAcerto`) lista os meses em
aberto e oferece **lançar os recebimentos** (cria receita de Aluguel em cada mês, na conta escolhida) ou
**marcar como quitado sem lançar** (só avança o marco); (b) **"Zerar o atraso"** (`imvZerarAtrasos`) no
banner de aluguéis — um clique põe todas as unidades atrasadas em `cobrarDesde = mês corrente`, sem criar
lançamento. `imvRegisterPayment` passou a pré-preencher o **mês mais antigo em aberto** (era sempre o
corrente, o que nunca quitava o atraso).

**Navegação dos imóveis**: a **subnav (Portfólio/Rentabilidade/Contratos) fica sempre visível** — antes
sumia ao abrir um imóvel/unidade, e sair de lá pra Rentabilidade exigia voltar antes. O "← Portfólio"
solto virou **breadcrumb** (`imvCrumb`): `Imóveis › Ponta Negra › Kitnet 02`, cada nível clicável.
**Cross-links imóvel ⇄ conta**: no detalhe do imóvel, "Conta do imóvel" (`data-imv-goto-acct` →
`openAcct`); na página da conta-bem, "Abrir imóvel" (`data-goto-imovel`). Detalhe da unidade ganhou
"+ Lançar nesta unidade" (`data-imv-unit-lanc`, pré-seleciona a unidade no modal), a pílula de status e
os botões Registrar pagamento/Acertar.

**Ações na página da conta** (`viewAcctDetail`, `.acct-actions`): **"Conciliar / importar extrato"**
(`data-acct-recon` → `startReconFor(nome)`) só em conta do grupo `fin` — imóvel/alocação não têm extrato
pra bater. `startReconFor` leva pra aba Conciliação **já com a conta selecionada**, guarda
`state.reconFrom` (atalho "← Voltar para <conta>" na tela de import, limpo ao trocar de aba) e **pede
confirmação** se havia outra conciliação em andamento. Também "+ Lançar nesta conta" (`data-acct-newtx`,
pré-preenche `state.form.conta`).

**Lançamento de imóvel visto de DENTRO da conta-bem** (`imvAcctLinkedSection`, chamada pelo
`viewAcctDetail`): o aluguel entra numa conta de banco — é lá que o dinheiro existe. Na conta do imóvel
ele aparece numa seção separada **"Movimentações deste imóvel"** (receitas/despesas/resultado 12m + lista
por mês, cada linha marcada "em &lt;conta&gt;"), com o aviso de que **não soma no saldo desta conta** — se
somasse, o mesmo dinheiro contaria duas vezes no patrimônio. É o modelo dos apps do ramo (Stessa,
Buildium, AppFolio): o imóvel é uma **dimensão sobre o extrato bancário**, não um caixa. A seção filtra
`t.conta !== a.nome` (nada aparece duas vezes na mesma página) e o `acctTxRow` do banco ganhou a tag
`🏠 imóvel · unidade`, pra enxergar o vínculo dos dois lados.

## Relatório de temporada (Airbnb) — `temporada.js`, EM PRODUÇÃO
Módulo **opcional por conta** (chave em Configurações → `prefs.temporada.enabled`; aba `temporada` "Relatório",
botão `#nav-temporada` escondido por padrão). Conta sem a chave não vê nada — é assim que convive com as contas
pessoais. Script clássico carregado ANTES do `app.js` (como o `imoveis.js`), listeners próprios `data-tmp-*`,
**não toca no `store.js`**: tudo que ele guarda vive em `prefs.temporada` — `nome`, `socios [{nome,pct}]`,
`noites {ym:n}` (manual, só usado sem CSV), `reservas` (por código de confirmação) e `repasses` (por código de
referência). `naoRec` é resto da 1ª versão (recorrente × não recorrente), não é mais lido.
- **Duas fontes, um relatório.** O **CSV de ganhos do Airbnb** (Hoje → Menu → Ganhos → Exportar CSV; dois
  arquivos, "Pagos" — tem a coluna `Pago` e linhas Payout/Reserva/Ajuste — e "Programados") é a **receita**:
  `tmpAirbnbParse` (datas `MM/DD/AAAA`, detecta `DD/MM`; decimal com vírgula entre aspas) + `tmpAirbnbMerge`
  (idempotente; "programados" é a foto de tudo que falta pagar, então pendente que sumiu do arquivo sai). O
  Airbnb **não tem API pra anfitrião**. Telefone do hóspede não é guardado. O **extrato do banco** é a despesa.
- **O elo é o repasse** (`tmpCasamento`): o Payout do CSV e o depósito do extrato têm o **mesmo valor** e data
  próxima (−2…+7 dias; no Mercado Pago chega como "Pix recebido BANCO INTER SA" no dia do Payout). Depósito
  casado **não conta como receita avulsa** (somaria em dobro) e a hospedagem ganha "✓ extrato". Na conciliação,
  `buildRecon` chama `tmpRepasseDoExtrato` (só com a chave ligada): o crédito que bate com um repasse já vem
  como a categoria que tem a sub "Airbnb", com o hóspede na nota; "Rendimentos" vai pra sub de rendimentos.
  **Importar o CSV antes do extrato.**
- **Critérios (decididos com o usuário):** valor da hospedagem entra no mês em que foi **paga** (data do
  Payout — bate com o banco e com o PDF de ganhos do Airbnb); **ocupação e diária média são de calendário**
  (`tmpNm` = noites da reserva dentro do mês; cancelada = 0). A tabela lista também a estadia que dormiu no mês
  mas foi paga em outro (`k:"fora"`, sem valor) — por isso a soma da coluna "Noites no mês" **é** a ocupação.
  Ajuste (linha `Ajuste` do CSV) soma no líquido e devolve taxa: `bruto = líquido + taxa` (`tmpResv`).
- **Categoria = resumo, subcategoria = detalhe**, na **ordem da árvore** (não por valor: mesmo desenho todo mês)
  e cor por posição (`tmpCor`). Categoria com "conta no mês" desligada vai pra "Fora do resultado" (aporte,
  mobília, retirada dos sócios). A conta do Airbnb usa 4 categorias de despesa no resultado (Operação das
  estadias · Custos fixos do imóvel · Manutenção e reposição · Taxas e impostos) + "Investimento e sócios" fora.
- **Saídas:** "Copiar resumo" (texto pro WhatsApp), "Imagem" (`tmpCanvas`) e **"Baixar PDF"** — `tmpPdfPaginas`
  desenha **uma página A4** em canvas com cara de documento contábil (tabelas com grade, sem cartão/barra
  colorida — pedido explícito: a 1ª versão "tinha cara de feito por IA" e saía em 2 páginas) e `tmpPdfDeJpegs`
  é um escritor de PDF mínimo (JPEG embrulhado, sem lib; o texto não é selecionável). Caber em uma página é
  regra: o conteúdo vira uma lista de linhas de altura conhecida, o desenho escolhe o maior corpo que cabe e,
  no piso, reduz o detalhe (lançamento → sub → categoria).
- **Testar:** jsdom como o resto (stub do Store + `applyModel`); canvas/PDF só no **Chrome headless** — gerar o
  blob, despejar em base64 num `<pre>` (`--dump-dom`) e conferir com `pdfinfo`/`pdftoppm`.
- **Conta em produção**: login próprio, separado do pessoal (conta dedicada do imóvel; extrato = Mercado Pago de
  terceiro). ⚠️ Os PDFs de extrato do Mercado Pago têm o **mesmo nome de arquivo** pra qualquer conta — importar o
  do Airbnb na conta pessoal faz tudo parecer "não lançado" (aconteceu em 14/12/2026). Confira o titular no
  cabeçalho antes de suspeitar de perda de dados.
- **Pendências conhecidas:** relatório soma a conta inteira (sem filtro por imóvel); PriceLabs (API de cliente,
  US$ 1/anúncio/mês, exige Pages Function pra guardar a chave) não integrado; reserva com ajuste mantém as
  noites originais (o CSV não informa as novas).
- **Bug de categoria criada na hora (corrigido aqui, vale pro app todo):** `catCreate` gravava com debounce;
  se um sync terminasse antes, o app adotava o estado do servidor e a sub nova sumia da árvore. Agora grava na
  hora e `catsNovasRepor()` (no `onStale`) recoloca a recém-criada por até 30s.

## Conector MCP (Claude consulta a conta) — `functions/mcp.js` + `oauth/consent.html`
Servidor **MCP remoto** em `https://meucaixa.pages.dev/mcp` pra adicionar como **conector personalizado** no
Claude (Configurações → Conectores, pelo site; depois vale no celular) e perguntar sobre as contas em qualquer chat.
- **Transporte**: Streamable HTTP **sem estado**, JSON-RPC escrito à mão (sem SDK): `initialize`, `tools/list`,
  `tools/call`, `ping`; notificação → 202; GET/DELETE → 405. Pages Function comum, sem KV nem segredo.
- **Login = OAuth 2.1 do próprio Supabase Auth** (recurso "OAuth Server", beta). Cadeia: `/mcp` sem token → 401 com
  `WWW-Authenticate: Bearer resource_metadata=…` → `functions/.well-known/oauth-protected-resource/[[path]].js`
  aponta o Supabase como servidor de autorização → o Supabase manda o usuário pra **`/oauth/consent`**
  (`oauth/consent.html`, página avulsa fora do SPA) com `?authorization_id=` → a página usa a sessão já aberta no
  navegador (ou pede e-mail+senha), mostra **quem pede** e **qual conta** e chama
  `GET/POST {SB}/auth/v1/oauth/authorizations/{id}[/consent]` por `fetch` (o `vendor/supabase.js` é antigo e não tem
  `auth.oauth.*`). Depende de configuração no painel do Supabase que só o **usuário** faz: Authentication → OAuth
  Server → ligar, Authorization Path `/oauth/consent`, e registrar o cliente do Claude (redirect
  `https://claude.ai/api/mcp/auth_callback`) **ou** ligar o registro dinâmico.
- **Segunda conta = segundo endereço**: `functions/mcp/[conta].js` reexporta o mesmo servidor em `/mcp/<apelido>`
  (ex.: `/mcp/airbnb`), pra cadastrar no Claude um conector por conta. O apelido é só rótulo — a conta enxergada é a
  do login usado ao autorizar. O `resource` do metadata (`functions/.well-known/oauth-protected-resource/[[path]].js`,
  catch-all que também atende a raiz) devolve exatamente o caminho pedido. Supabase configurado em 15/12/2026: Site
  URL `https://meucaixa.pages.dev`, OAuth Server ligado, app "Claude" (cliente público, registro dinâmico desligado).
- **Sem chave de serviço**: a Function só **repassa o token do usuário** ao PostgREST; quem isola os dados é o RLS de
  sempre. O conector enxerga **uma conta por login** (a pessoal e a do Airbnb são conexões separadas).
- **Só leitura** — `visao_geral`, `buscar_lancamentos`, `resumo_mes`, `listar_categorias`, `relatorio_temporada`.
  ⚠️ As regras de cálculo estão **duplicadas** do `app.js`/`temporada.js` (transferência não conta, reembolso abate,
  categoria "fora do mês", caixa da carteira = saldo + compras/vendas, noites por mês): mudou lá, mude aqui.
  Carteira de ativos sai **a custo**, não a mercado (não há cotação no servidor) — a resposta avisa.
- **Estado (15/12/2026)**: a conta pessoal do dono está conectada ao Claude e funcionando (consentimento + sessão
  OAuth conferidos em `auth.oauth_consents` / `auth.sessions.oauth_client_id`); a do Airbnb ainda não (`/mcp/airbnb`).
- **Eficiência — pendente**: `buscar_lancamentos` sem período e `visao_geral` baixam **todos** os lançamentos da conta
  (3,4 mil linhas = 4 requisições, ~800 KB e ~290 KB) e filtram na Function; `resumo_mes`/`relatorio_temporada` já
  pedem só o período. Não custa nada no plano gratuito, mas fica perto do limite de CPU do Cloudflare free e cresce com
  o histórico. Caminho: função SQL `security invoker` (o RLS segue valendo) que filtra, conta e soma no banco, e uma
  consulta de "última data por conta". `rest()` tem teto de 20 mil linhas por tabela.
- **`sw.js` ignora `/oauth`, `/mcp`, `/api`, `/.well-known`**: toda navegação era gravada como `index.html` do cache
  offline, então abrir a tela de autorização substituiria o shell do app.
- **Testar**: `wrangler pages dev` numa cópia + token de verdade de um usuário de teste
  (`POST {SB}/auth/v1/token?grant_type=password`) → `curl -X POST /mcp -H "authorization: Bearer …"`. Um token de
  sessão comum vale igual ao do OAuth pro PostgREST.
- **Próximo passo combinado com o usuário (não feito)**: escrever pelo conector **sem lançar** — mandar um extrato
  pro Claude e ele deixar os itens numa **fila "a conciliar"** que o app abre depois (com conta detectada e sugestões
  melhores, principalmente **transferência entre contas**, que o app quase nunca sugere). Exige uma tabela própria
  pra fila (o estado da conciliação hoje vive só em memória) — não gravar direto em `transactions`.

## Mapa de arquivos
`index.html` (shell + scripts) · `app.js` (toda a lógica/telas) · `temporada.js` (relatório de temporada/Airbnb, opcional por conta) · `imoveis.js` (módulo Imóveis de renda —
script clássico carregado ANTES do `app.js`, escopo global compartilhado; `viewImoveis`, helpers `imv*`) ·
`store.js` (persistência+sync) · `styles.css` · `vendor/supabase.js` (UMD vendorizado) ·
`vendor/pdf.min.js` + `vendor/pdf.worker.min.js` (pdf.js, leitura de PDF na importação — extrato Mercado
Pago, **fatura de cartão do BB** e B3) ·
`functions/api/history/[ticker].js` (Pages Function serverless: histórico de cotação p/ a Visão
patrimonial) · `functions/mcp.js` + `functions/.well-known/` + `oauth/consent.html` (conector MCP do Claude) · `manifest.json` + `sw.js` + `icons/` (PWA) · `gerar_dados.py`→`dados.js` (seed local,
gitignored) · `arq_exemplo/` + `*.xlsx` (PDFs/planilhas de extrato com dados reais — **gitignored**).
