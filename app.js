/* Caixa CP Fix — app de fluxo de caixa (celular e computador).
   Lê e grava na planilha "Fluxo de Caixa CP Fix" pelo Apps Script (API_URL em config.js).
   Sem internet: só consulta (os dados da última atualização ficam guardados no aparelho). */
'use strict';

const K_CHAVE = 'caixa-chave', K_DADOS = 'caixa-dados';
const $ = s => document.querySelector(s);
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const brl = v => (v < 0 ? '−' : '') + 'R$ ' + Math.abs(v).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const hoje = () => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); };
const dmy = iso => iso ? iso.slice(8, 10) + '/' + iso.slice(5, 7) + '/' + iso.slice(0, 4) : '';
const dm = iso => iso ? iso.slice(8, 10) + '/' + iso.slice(5, 7) : '';
const MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const nomeMes = ym => MESES[+ym.slice(5, 7) - 1] + ' de ' + ym.slice(0, 4);
const nomeMesCurto = ym => MESES[+ym.slice(5, 7) - 1].slice(0, 3) + '/' + ym.slice(2, 4);
const diasEntre = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);
function lerValor(s) {
  s = String(s || '').trim().replace(/[R$\s]/g, '');
  if (!s) return NaN;
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  return Math.round(parseFloat(s) * 100) / 100;
}
const fmtValorInput = v => v ? v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '';

// ---------------------------------------------------------------- estado
let chave = localStorage.getItem(K_CHAVE) || '';
let D = null;           // dados da planilha
let aba = 'inicio';
let enviando = false;
let form = null;        // estado do formulário de lançamento
let filtroPagar = 'aberto';
const filtro = { mes: hoje().slice(0, 7), conta: '', cat: '', sub: '', q: '' };
const filtroP = { forma: '', cat: '', sub: '', q: '', de: '', ate: '' }; // filtros da tela A pagar (de/até = vencimento)
let filtroCli = '';      // filtro de cliente na tela Cheques
const filtroChData = { de: '', ate: '' }; // intervalo do "bom para" na tela Cheques
const noIntervalo = (iso, f) => (!f.de || (iso || '') >= f.de) && (!f.ate || (iso || '') <= f.ate);
function camposData(pre, rotulo, f) {
  return '<div class="field"><label class="label" for="' + pre + 'De">' + rotulo + ' de</label><input class="input" type="date" id="' + pre + 'De" value="' + esc(f.de) + '"></div>' +
    '<div class="field"><label class="label" for="' + pre + 'Ate">até</label><input class="input" type="date" id="' + pre + 'Ate" value="' + esc(f.ate) + '"></div>';
}
function ligarDatas(v, pre, f, redesenhar) {
  const de = v.querySelector('#' + pre + 'De'), ate = v.querySelector('#' + pre + 'Ate');
  de.addEventListener('change', () => { f.de = de.value; if (f.de && (!f.ate || f.ate < f.de)) f.ate = f.ate && f.ate >= f.de ? f.ate : f.de; redesenhar(); });
  ate.addEventListener('change', () => { f.ate = ate.value; if (f.ate && f.de && f.de > f.ate) f.de = f.ate; redesenhar(); });
}
let filtroCheque = 'caixa';
let mesResumo = hoje().slice(0, 7);

try { D = JSON.parse(localStorage.getItem(K_DADOS) || 'null'); } catch (e) { D = null; }

// lançamento compacto -> objeto
const L = r => ({ id: r[0], data: r[1], tipo: r[2], conta: r[3], destino: r[4], valor: r[5], cat: r[6], sub: r[7], desc: r[8], bomPara: r[9], sit: r[10], origem: r[11], por: r[12] });
const lancs = () => (D ? D.lanc.map(L) : []);
const contas = (tipo, soAtivas = true) => (D ? D.contas.filter(c => (!tipo || c.tipo === tipo) && (!soAtivas || c.ativa)) : []);
const conta = nome => D && D.contas.find(c => c.nome === nome);
const cats = tipo => (D ? D.cats.filter(c => c.tipo === tipo) : []);
const T = r => ({ id: r[0], venc: r[1], valor: r[2], cat: r[3], sub: r[4], desc: r[5], forma: r[6], doc: r[7], sit: r[8], pagoEm: r[9], conta: r[10], valorPago: r[11], gerado: r[12], por: r[13] });
const titulos = () => (D && D.pagar ? D.pagar.map(T) : []);
const FORMAS = ['Boleto', 'Cheque emitido', 'Pix/transferência', 'Débito automático', 'Outro'];
const isAdmin = () => D && D.usuario && D.usuario.perfil === 'Admin';
const soConsulta = () => !!(D && D.usuario && D.usuario.perfil === 'Consulta'); // perfil só de leitura
const online = () => navigator.onLine !== false;
const ehChequeRecebido = l => l.tipo === 'Entrada' && conta(l.conta) && conta(l.conta).tipo === 'Cheques';

// ---------------------------------------------------------------- saldos
function saldoConta(c, ls) {
  ls = ls || lancs();
  if (c.tipo === 'Cheques') {
    return ls.filter(l => l.conta === c.nome && ehChequeRecebido(l) && (l.sit === 'Em caixa' || l.sit === 'Depositado' || !l.sit))
      .reduce((s, l) => s + l.valor, 0);
  }
  const ini = c.dataIni || '0000';
  let s = c.saldoIni || 0;
  ls.forEach(l => {
    if (l.data < ini) return;
    if (c.tipo === 'Banco') {
      if (l.conta === c.nome) s += l.tipo === 'Entrada' ? l.valor : -l.valor;
      if (l.tipo === 'Transferência' && l.destino === c.nome) s += l.valor;
    } else if (c.tipo === 'Cartão') { // quanto se deve no cartão
      if (l.conta === c.nome && l.tipo === 'Saída') s += l.valor;
      if (l.tipo === 'Transferência' && l.destino === c.nome) s -= l.valor;
      if (l.tipo === 'Transferência' && l.conta === c.nome) s += l.valor;
    }
  });
  return Math.round(s * 100) / 100;
}

/** Mês (aaaa-mm) da fatura em que cai uma compra feita na data iso. */
function mesFatura(iso, fecha, vence) {
  if (!fecha || !vence) return iso.slice(0, 7);
  let y = +iso.slice(0, 4), m = +iso.slice(5, 7), d = +iso.slice(8, 10);
  if (d > fecha) { m++; if (m > 12) { m = 1; y++; } }     // fechamento que pega essa compra
  if (vence <= fecha) { m++; if (m > 12) { m = 1; y++; } } // vencimento cai no mês seguinte ao fechamento
  return y + '-' + String(m).padStart(2, '0');
}

// ---------------------------------------------------------------- rede
async function carregar(silencioso) {
  if (!window.API_URL || /COLE_AQUI/.test(API_URL)) { setSync('Falta colar o endereço do servidor no config.js', true); render(); return; }
  if (!chave) { mostrar('setup'); return; }
  if (!online()) { setSync(D ? 'Sem internet — mostrando dados de ' + D.geradoEm : 'Sem internet e sem dados guardados', true); render(); return; }
  if (!silencioso) setSync('Atualizando…');
  try {
    const r = await fetch(API_URL + '?chave=' + encodeURIComponent(chave) + '&t=' + Date.now());
    const j = await r.json();
    if (!j.ok) {
      if (j.erro === 'chave') { setSync('Chave inválida ou desativada', true); localStorage.removeItem(K_CHAVE); chave = ''; mostrar('setup'); $('#keyErr').textContent = 'Essa chave não vale mais. Peça um link novo ao Du.'; return; }
      throw new Error(j.erro);
    }
    guardar(j.dados);
    setSync('Atualizado em ' + D.geradoEm);
    if (silencioso && aba === 'lancar') { atualizarRede(); return; } // não apaga o que está sendo digitado
  } catch (e) {
    setSync((D ? 'Não consegui atualizar — mostrando dados de ' + D.geradoEm : 'Não consegui carregar os dados') + ' (' + (e.message || e) + ')', true);
  }
  render();
}

function guardar(dados) {
  D = dados;
  try { localStorage.setItem(K_DADOS, JSON.stringify(D)); } catch (e) { /* cheio: segue só em memória */ }
}

/** Grava na planilha. Só com internet. Volta true se deu certo. */
async function enviar(acao, corpo) {
  if (soConsulta()) { toast('Seu acesso é só de consulta'); return false; }
  if (!online()) { toast('Sem internet — sem lançamentos agora, só consulta'); return false; }
  if (enviando) return false;
  enviando = true;
  document.body.style.cursor = 'progress';
  const pedido = (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random());
  const body = JSON.stringify(Object.assign({ chave: chave, acao: acao, pedido: pedido }, corpo));
  try {
    let j = null;
    for (let t = 0; t < 2 && !j; t++) { // uma nova tentativa com o mesmo pedido (o servidor não repete)
      try { j = await (await fetch(API_URL, { method: 'POST', body: body })).json(); } catch (e) { if (t === 1) throw e; }
    }
    if (!j.ok) { toast(j.erro === 'chave' ? 'Chave inválida' : 'Não gravou: ' + j.erro, 5000); return false; }
    guardar(j.dados);
    setSync('Atualizado em ' + D.geradoEm);
    toast(j.msg || 'Feito');
    return true;
  } catch (e) {
    toast('Falha na conexão — confira no Extrato se gravou antes de repetir', 6000);
    return false;
  } finally {
    enviando = false;
    document.body.style.cursor = '';
  }
}

// ---------------------------------------------------------------- utilidades de tela
function setSync(t, erro) { const el = $('#sync'); el.textContent = t; el.classList.toggle('erro', !!erro); }
let toastT;
function toast(t, ms) { const el = $('#toast'); el.textContent = t; el.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => { el.hidden = true; }, ms || 2800); }
function atualizarRede() {
  const on = online();
  $('#net').classList.toggle('off', !on);
  $('#netTxt').textContent = on ? 'Online' : 'Sem internet';
}
function mostrar(v) {
  document.querySelectorAll('main > .view').forEach(s => { s.hidden = s.id !== 'v-' + v; });
  document.querySelectorAll('nav.tabs button').forEach(b => { if (b.dataset.tab === v) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
  $('nav.tabs').hidden = v === 'setup';
}
function irPara(v) { aba = v; render(); window.scrollTo(0, 0); }
function opts(lista, sel, vazio) {
  return (vazio != null ? '<option value="">' + esc(vazio) + '</option>' : '') +
    lista.map(o => { const v = typeof o === 'string' ? o : o.v, t = typeof o === 'string' ? o : o.t; return '<option value="' + esc(v) + '"' + (v === sel ? ' selected' : '') + '>' + esc(t) + '</option>'; }).join('');
}
function abrirPainel(html, ligar) {
  const host = $('#sheetHost');
  host.innerHTML = '<div class="sheet-bg"><div class="sheet" role="dialog" aria-modal="true">' + html + '</div></div>';
  const bg = host.firstChild;
  bg.addEventListener('click', e => { if (e.target === bg) fecharPainel(); });
  host.querySelectorAll('[data-fechar]').forEach(b => b.addEventListener('click', fecharPainel));
  if (ligar) ligar(host.querySelector('.sheet'));
}
function fecharPainel() { $('#sheetHost').innerHTML = ''; }
document.addEventListener('keydown', e => { if (e.key === 'Escape') fecharPainel(); });

function descricaoLinha(l) {
  if (l.tipo === 'Transferência') return l.desc || (l.conta + ' → ' + l.destino);
  if (ehChequeRecebido(l)) return 'Cheque' + (l.desc ? ' — ' + l.desc : '');
  return l.desc || [l.cat, l.sub].filter(Boolean).join(' › ') || l.tipo;
}
function metaLinha(l) {
  const p = [];
  if (l.tipo === 'Transferência') p.push(l.conta + ' → ' + l.destino);
  else { p.push(l.conta); if (l.desc && l.cat) p.push([l.cat, l.sub].filter(Boolean).join(' › ')); }
  if (l.bomPara) p.push('bom para ' + dm(l.bomPara));
  if (l.sit && l.sit !== 'Em caixa') p.push(l.sit.toLowerCase());
  if (l.por) p.push(l.por);
  return p.join(' · ');
}
function linhaHtml(l, mostrarData) {
  const sinal = l.tipo === 'Saída' ? '−' : l.tipo === 'Entrada' ? '+' : '';
  return '<button class="ln" type="button" data-id="' + esc(l.id) + '">' +
    '<span class="t">' + esc(descricaoLinha(l)) + '</span>' +
    '<span class="a num ' + esc(l.tipo) + '">' + sinal + brl(l.valor) + '</span>' +
    '<span class="m">' + esc(metaLinha(l)) + '</span>' +
    '<span class="r">' + (mostrarData ? dm(l.data) : esc(l.tipo === 'Transferência' ? 'transf.' : '')) + '</span></button>';
}
function ligarBusca(v, sel, aplicar, redesenhar) {
  let t;
  v.querySelector(sel).addEventListener('input', e => { clearTimeout(t); t = setTimeout(() => { aplicar(e.target.value); redesenhar(); const i = $(sel); i.focus(); i.setSelectionRange(i.value.length, i.value.length); }, 250); });
}
function ligarLinhas(root) { root.querySelectorAll('.ln[data-id]').forEach(b => b.addEventListener('click', () => detalhe(b.dataset.id))); }

// ---------------------------------------------------------------- telas
function render() {
  atualizarRede();
  if (!chave) { mostrar('setup'); return; }
  $('#who').textContent = D && D.usuario ? D.usuario.nome : '';
  $('#btnCats').hidden = !isAdmin();
  const tabL = document.querySelector('nav.tabs button[data-tab=lancar]'); if (tabL) tabL.hidden = soConsulta();
  document.querySelector('nav.tabs').style.gridTemplateColumns = soConsulta() ? 'repeat(5,1fr)' : '';
  if (soConsulta() && aba === 'lancar') aba = 'inicio';
  if (!D) { mostrar('inicio'); $('#v-inicio').innerHTML = '<div class="emptybox">Sem dados ainda. Conecte na internet e toque em atualizar.</div>'; return; }
  mostrar(aba);
  if (aba === 'categorias' && !isAdmin()) { aba = 'inicio'; mostrar(aba); }
  ({ inicio: telaInicio, lancar: telaLancar, extrato: telaExtrato, cheques: telaCheques, resumo: telaResumo, categorias: telaCategorias, pagar: telaPagar })[aba]();
}

// ---- Início
function telaInicio() {
  const ls = lancs();
  const h = hoje();
  let html = '<h2>Saldos</h2><div class="cards">';
  contas('Banco').forEach(c => {
    const s = saldoConta(c, ls);
    html += '<button class="card" type="button" data-conta="' + esc(c.nome) + '"><span class="k">' + esc(c.nome) + '<span class="tagtipo" style="background:var(--accent-soft);color:var(--accent)">banco</span></span>' +
      '<span class="v num' + (s < 0 ? ' neg' : '') + '">' + brl(s) + '</span><span class="s">Saldo pelos lançamentos do app</span></button>';
  });
  contas('Cheques').forEach(c => {
    const ch = ls.filter(l => l.conta === c.nome && ehChequeRecebido(l) && (l.sit === 'Em caixa' || l.sit === 'Depositado'));
    const vencidos = ch.filter(l => l.sit === 'Em caixa' && l.bomPara <= h).length; // depositado já foi pro banco
    html += '<button class="card" type="button" data-ir="cheques"><span class="k">' + esc(c.nome) + '<span class="tagtipo" style="background:var(--entra-soft);color:var(--entra)">cheques</span></span>' +
      '<span class="v num">' + brl(saldoConta(c, ls)) + '</span><span class="s">' + ch.length + ' cheque' + (ch.length === 1 ? '' : 's') +
      (vencidos ? ' · <b style="color:var(--warn)">' + vencidos + ' já pode' + (vencidos === 1 ? '' : 'm') + ' depositar</b>' : '') + '</span></button>';
  });
  contas('Cartão').forEach(c => {
    const s = saldoConta(c, ls);
    const fat = {};
    ls.filter(l => l.conta === c.nome && l.tipo === 'Saída').forEach(l => { const m = mesFatura(l.data, c.fecha, c.vence); fat[m] = (fat[m] || 0) + l.valor; });
    const mesAtual = mesFatura(h, c.fecha, c.vence);
    const prox = Object.keys(fat).filter(m => m >= mesAtual).sort().slice(0, 3);
    html += '<button class="card cartao" type="button" data-conta="' + esc(c.nome) + '"><span class="k">' + esc(c.nome) + '<span class="tagtipo" style="background:var(--saida-soft);color:var(--saida)">cartão</span></span>' +
      '<span class="v num">' + brl(s) + '</span><span class="s">Em aberto no cartão (compras − pagamentos)</span>' +
      (c.fecha && c.vence ? prox.map(m => '<span class="fat"><span>Fatura ' + nomeMesCurto(m) + ' (vence ' + String(c.vence).padStart(2, '0') + ')</span><b class="num">' + brl(fat[m]) + '</b></span>').join('')
        : '<span class="s" style="color:var(--warn)">Preencha fecha/vence na aba Contas pra ver as faturas</span>') + '</button>';
  });
  const abertas = titulos().filter(t => t.sit === 'Aberto');
  {
    const venc = abertas.filter(t => t.venc < h), sem = abertas.filter(t => t.venc >= h && diasEntre(h, t.venc) <= 7);
    const soma = a => a.reduce((x, t) => x + t.valor, 0);
    html += '<button class="card" type="button" data-ir="pagar"><span class="k">Contas a pagar<span class="tagtipo" style="background:var(--warn-soft);color:var(--warn)">a pagar</span></span>' +
      '<span class="v num">' + brl(soma(abertas)) + '</span><span class="s">' + abertas.length + ' em aberto</span>' +
      (venc.length ? '<span class="fat"><span style="color:var(--danger);font-weight:600">Vencidas (' + venc.length + ')</span><b class="num" style="color:var(--danger)">' + brl(soma(venc)) + '</b></span>' : '') +
      '<span class="fat"><span>Próximos 7 dias (' + sem.length + ')</span><b class="num">' + brl(soma(sem)) + '</b></span></button>';
  }
  html += '</div>';

  const ult = ls.filter(l => l.data <= h).sort((a, b) => (b.data + b.id).localeCompare(a.data + a.id)).slice(0, 8); // parcelas futuras ficam de fora
  if (!soConsulta()) html += '<div class="btns"><button class="btn" type="button" data-ir="lancar" style="flex:1">+ Novo lançamento</button></div>';
  html += '<h3>Últimos lançamentos</h3>' + (ult.length ? '<div class="list">' + ult.map(l => linhaHtml(l, true)).join('') + '</div>' : '<div class="emptybox">Nenhum lançamento ainda.</div>');
  const v = $('#v-inicio');
  v.innerHTML = html;
  v.querySelectorAll('[data-ir]').forEach(b => b.addEventListener('click', () => irPara(b.dataset.ir)));
  v.querySelectorAll('[data-conta]').forEach(b => b.addEventListener('click', () => { filtro.conta = b.dataset.conta; irPara('extrato'); }));
  ligarLinhas(v);
}

// ---- Lançar
function novoForm(tipo) {
  const banco = contas('Banco')[0];
  return { tipo: tipo || 'Saída', conta: banco ? banco.nome : '', destino: '', data: hoje(), valor: '', cat: '', sub: '', desc: '', bomPara: '', parcelas: 1, editando: null };
}
function telaLancar() {
  if (!form) form = novoForm();
  const f = form;
  const v = $('#v-lancar');
  const seg = f.editando ? '' : '<div class="seg" role="group" aria-label="Tipo">' +
    ['Saída', 'Entrada', 'Transferência', 'Cheque'].map(t => '<button type="button" data-t="' + t + '" aria-pressed="' + (f.tipo === t) + '">' + (t === 'Transferência' ? 'Transf.' : t) + '</button>').join('') + '</div>';

  let contasOrig = [];
  if (f.tipo === 'Saída') contasOrig = contas('Banco').concat(contas('Cartão'));
  else if (f.tipo === 'Entrada') contasOrig = contas('Banco');
  else if (f.tipo === 'Transferência') contasOrig = contas('Banco').concat(contas('Cartão'));
  else contasOrig = contas('Cheques');
  if (!contasOrig.some(c => c.nome === f.conta)) f.conta = contasOrig[0] ? contasOrig[0].nome : '';
  const contaObj = conta(f.conta);
  const ehCartao = contaObj && contaObj.tipo === 'Cartão';

  const tipoCat = f.tipo === 'Saída' ? 'Saída' : 'Entrada';
  const lc = cats(tipoCat);
  const catSel = lc.find(c => c.cat === f.cat);
  if (f.cat && !catSel) { f.cat = ''; f.sub = ''; }
  if (catSel && f.sub && catSel.subs.indexOf(f.sub) < 0) f.sub = '';

  let html = '<h2>' + (f.editando ? 'Editar lançamento' : 'Novo lançamento') + '</h2>' + seg;

  if (f.tipo === 'Transferência') {
    const dest = contas('Banco').concat(contas('Cartão')).filter(c => c.nome !== f.conta);
    if (!dest.some(c => c.nome === f.destino)) f.destino = dest[0] ? dest[0].nome : '';
    html += '<div class="row2"><div class="field"><label class="label" for="fConta">De</label><select class="input" id="fConta">' + opts(contasOrig.map(c => c.nome), f.conta) + '</select></div>' +
      '<div class="field"><label class="label" for="fDest">Para</label><select class="input" id="fDest">' + opts(dest.map(c => c.nome), f.destino) + '</select></div></div>' +
      '<div class="hint" style="margin-top:-8px">Pagamento de fatura: do banco para o cartão. Não conta como gasto (os gastos são as compras do cartão).</div>';
  } else if (contasOrig.length > 1) {
    html += '<div class="field"><label class="label" for="fConta">' + (f.tipo === 'Saída' ? 'Saiu de' : 'Entrou em') + '</label><select class="input" id="fConta">' + opts(contasOrig.map(c => c.nome), f.conta) + '</select></div>';
  } else if (!contasOrig.length) {
    html += '<div class="emptybox">Nenhuma conta ' + (f.tipo === 'Cheque' ? 'de cheques' : '') + ' ativa. Cadastre na aba Contas da planilha.</div>';
  }

  html += '<div class="field"><label class="label" for="fValor">Valor' + (ehCartao && f.parcelas > 1 ? ' total da compra' : '') + '</label><div class="money"><span>R$</span><input class="input num" id="fValor" inputmode="decimal" placeholder="0,00" autocomplete="off" value="' + esc(f.valor) + '"></div></div>';

  if (f.tipo === 'Cheque') {
    html += '<div class="row2"><div class="field"><label class="label" for="fData">Recebido em</label><input class="input" type="date" id="fData" value="' + esc(f.data) + '"></div>' +
      '<div class="field"><label class="label" for="fBom">Bom para</label><input class="input" type="date" id="fBom" value="' + esc(f.bomPara) + '"></div></div>' +
      '<div class="hint" style="margin-top:-8px">Fica em "Cheques em caixa". Quando você marcar Compensou, entra no banco como Recebimentos › Cheque cliente.</div>';
  } else {
    html += '<div class="row2"><div class="field"><label class="label" for="fData">' + (ehCartao ? 'Data da compra' : 'Data') + '</label><input class="input" type="date" id="fData" value="' + esc(f.data) + '"></div>' +
      (ehCartao && f.tipo === 'Saída' && !f.editando ? '<div class="field"><label class="label" for="fParc">Parcelas</label><select class="input" id="fParc">' + opts(Array.from({ length: 24 }, (_, i) => ({ v: String(i + 1), t: i ? (i + 1) + 'x' : 'À vista' })), String(f.parcelas)) + '</select></div>' : '<div></div>') + '</div>';
  }

  if (f.tipo !== 'Transferência' && f.tipo !== 'Cheque') {
    const obrig = f.tipo === 'Saída';
    html += '<div class="row2"><div class="field"><label class="label" for="fCat">Categoria' + (obrig ? '' : ' (opcional)') + '</label><select class="input" id="fCat">' + opts(lc.map(c => c.cat), f.cat, obrig ? 'Escolha…' : '—') + '</select></div>' +
      (catSel && catSel.subs.length ? '<div class="field"><label class="label" for="fSub">Subcategoria</label><select class="input" id="fSub">' + opts(catSel.subs, f.sub, 'Escolha…') + '</select></div>' : '<div></div>') + '</div>';
    if (!lc.length) html += '<div class="hint">Nenhuma categoria de ' + tipoCat.toLowerCase() + ' cadastrada ainda (aba Categorias da planilha).</div>';
  }

  const ph = f.tipo === 'Cheque' ? 'Ex.: cliente, banco e nº do cheque' : f.tipo === 'Saída' ? 'Ex.: boleto NF 1234' : 'Opcional';
  html += '<div class="field"><label class="label" for="fDesc">Descrição</label><input class="input" id="fDesc" autocomplete="off" placeholder="' + esc(ph) + '" value="' + esc(f.desc) + '"></div>';

  if (ehCartao && f.tipo === 'Saída' && f.parcelas > 1) {
    const vt = lerValor(f.valor);
    html += '<div class="hint">' + f.parcelas + ' parcelas' + (vt > 0 ? ' de ' + brl(Math.round(vt / f.parcelas * 100) / 100) : '') + ', uma por mês a partir da data da compra.</div>';
  }
  html += '<div class="err" id="fErr" role="alert"></div>';
  html += '<button class="btn" id="fSalvar" type="button"' + (online() ? '' : ' disabled') + '>' + (f.editando ? 'Salvar alteração' : 'Salvar lançamento') + '</button>';
  if (!online()) html += '<div class="hint">Sem internet: lançamentos só com conexão.</div>';
  if (f.editando) html += '<button class="btn ghost" id="fCancel" type="button">Cancelar</button>';
  v.innerHTML = html;

  const ler = () => {
    const g = id => { const el = v.querySelector(id); return el ? el.value : undefined; };
    if (g('#fConta') !== undefined) f.conta = g('#fConta');
    if (g('#fDest') !== undefined) f.destino = g('#fDest');
    f.valor = g('#fValor') || '';
    f.data = g('#fData') || '';
    if (g('#fBom') !== undefined) f.bomPara = g('#fBom');
    if (g('#fParc') !== undefined) f.parcelas = +g('#fParc');
    if (g('#fCat') !== undefined) f.cat = g('#fCat');
    if (g('#fSub') !== undefined) f.sub = g('#fSub');
    f.desc = g('#fDesc') || '';
  };
  v.querySelectorAll('.seg button').forEach(b => b.addEventListener('click', () => { ler(); f.tipo = b.dataset.t; f.cat = ''; f.sub = ''; f.parcelas = 1; telaLancar(); }));
  ['#fConta', '#fDest', '#fCat', '#fParc'].forEach(id => { const el = v.querySelector(id); if (el) el.addEventListener('change', () => { ler(); if (id === '#fCat') f.sub = ''; telaLancar(); }); });
  const fv = v.querySelector('#fValor');
  if (fv) fv.addEventListener('blur', () => { const n = lerValor(fv.value); if (n > 0) fv.value = fmtValorInput(n); });
  v.querySelector('#fSalvar').addEventListener('click', async () => {
    ler();
    const err = v.querySelector('#fErr');
    const valor = lerValor(f.valor);
    err.textContent =
      !f.conta ? 'Escolha a conta.' :
      !(valor > 0) ? 'Digite o valor.' :
      !f.data ? 'Escolha a data.' :
      f.tipo === 'Cheque' && !f.bomPara ? 'Falta a data "bom para".' :
      f.tipo === 'Saída' && !f.cat ? 'Escolha a categoria.' :
      catSel && catSel.subs.length && !f.sub && f.cat ? 'Escolha a subcategoria.' :
      f.tipo === 'Transferência' && !f.destino ? 'Escolha a conta de destino.' : '';
    if (err.textContent) return;
    const l = {
      tipo: f.tipo === 'Cheque' ? 'Entrada' : f.tipo, conta: f.conta, destino: f.tipo === 'Transferência' ? f.destino : '',
      data: f.data, valor: valor, cat: f.tipo === 'Transferência' || f.tipo === 'Cheque' ? '' : f.cat, sub: f.tipo === 'Transferência' || f.tipo === 'Cheque' ? '' : f.sub,
      desc: f.desc, bomPara: f.tipo === 'Cheque' ? f.bomPara : '', parcelas: f.parcelas
    };
    const btn = v.querySelector('#fSalvar');
    btn.disabled = true; btn.textContent = 'Gravando…';
    const ok = f.editando ? await enviar('editar', { id: f.editando, l: l }) : await enviar('lancar', { l: l });
    if (ok) {
      const tipo = f.tipo, contaUsada = f.conta, eraEdicao = f.editando;
      form = novoForm(tipo);
      if (!eraEdicao && contas().some(c => c.nome === contaUsada)) form.conta = contaUsada; // repete tipo e conta pro próximo
      if (eraEdicao) { form = null; irPara('extrato'); return; }
      telaLancar();
      const nv = $('#fValor'); if (nv && window.matchMedia('(min-width:900px)').matches) nv.focus();
    } else { btn.disabled = false; btn.textContent = f.editando ? 'Salvar alteração' : 'Salvar lançamento'; }
  });
  const cancel = v.querySelector('#fCancel');
  if (cancel) cancel.addEventListener('click', () => { form = null; irPara('extrato'); });
}

// ---- Extrato
function telaExtrato() {
  const ls = lancs();
  const meses = Array.from(new Set(ls.map(l => l.data.slice(0, 7)).concat([hoje().slice(0, 7)]))).sort().reverse();
  const todasCats = Array.from(new Set(ls.filter(l => l.cat).map(l => l.cat))).sort();
  if (filtro.cat && todasCats.indexOf(filtro.cat) < 0) { filtro.cat = ''; filtro.sub = ''; }
  const subsCat = filtro.cat ? Array.from(new Set(ls.filter(l => l.cat === filtro.cat && l.sub).map(l => l.sub))).sort() : [];
  if (filtro.sub && subsCat.indexOf(filtro.sub) < 0) filtro.sub = '';
  const q = filtro.q.trim().toLowerCase();
  const sel = ls.filter(l =>
    (!filtro.mes || l.data.slice(0, 7) === filtro.mes) &&
    (!filtro.conta || l.conta === filtro.conta || l.destino === filtro.conta) &&
    (!filtro.cat || l.cat === filtro.cat) &&
    (!filtro.sub || l.sub === filtro.sub) &&
    (!q || [l.desc, l.cat, l.sub, l.conta, l.destino, l.por, String(l.valor).replace('.', ',')].join(' ').toLowerCase().includes(q))
  ).sort((a, b) => (b.data + b.id).localeCompare(a.data + a.id));

  let ent = 0, sai = 0;
  sel.forEach(l => {
    if (ehChequeRecebido(l) && filtro.conta !== l.conta) return; // conta quando compensa (entrada no banco)
    if (l.tipo === 'Entrada') ent += l.valor;
    else if (l.tipo === 'Saída') sai += l.valor;
    else if (filtro.conta) { if (l.destino === filtro.conta) ent += l.valor; else sai += l.valor; }
  });

  let html = '<h2>Extrato</h2><div class="filters">' +
    '<select class="input" id="xMes" aria-label="Mês">' + opts([{ v: '', t: 'Todos os meses' }].concat(meses.map(m => ({ v: m, t: nomeMesCurto(m) }))), filtro.mes) + '</select>' +
    '<select class="input" id="xConta" aria-label="Conta">' + opts(D.contas.map(c => c.nome), filtro.conta, 'Todas as contas') + '</select>' +
    '<select class="input' + (subsCat.length ? '' : ' full') + '" id="xCat" aria-label="Categoria">' + opts(todasCats, filtro.cat, 'Todas as categorias') + '</select>' +
    (subsCat.length ? '<select class="input" id="xSub" aria-label="Subcategoria">' + opts(subsCat, filtro.sub, 'Todas as subcategorias') + '</select>' : '') +
    '<input class="input full" id="xQ" placeholder="Buscar (descrição, valor, quem lançou)" value="' + esc(filtro.q) + '" autocomplete="off"></div>';
  html += '<div class="summary"><div class="e"><div class="k">Entradas</div><div class="v num">' + brl(ent) + '</div></div>' +
    '<div class="s"><div class="k">Saídas</div><div class="v num">' + brl(sai) + '</div></div>' +
    '<div><div class="k">' + sel.length + ' lançamento' + (sel.length === 1 ? '' : 's') + '</div><div class="v num">' + brl(ent - sai) + '</div></div></div>';
  if (!filtro.conta) html += '<div class="hint" style="margin-top:-8px">Transferências e cheques ainda não compensados não entram nos totais (o cheque entra quando compensa). Escolha uma conta pra ver o movimento dela.</div>';

  if (!sel.length) html += '<div class="emptybox">Nada com esses filtros.</div>';
  else {
    html += '<div class="list">';
    let dia = '';
    sel.forEach(l => { if (l.data !== dia) { dia = l.data; html += '<div class="daysep">' + dmy(dia) + '</div>'; } html += linhaHtml(l, false); });
    html += '</div>';
  }
  const v = $('#v-extrato');
  v.innerHTML = html;
  v.querySelector('#xMes').addEventListener('change', e => { filtro.mes = e.target.value; telaExtrato(); });
  v.querySelector('#xConta').addEventListener('change', e => { filtro.conta = e.target.value; telaExtrato(); });
  v.querySelector('#xCat').addEventListener('change', e => { filtro.cat = e.target.value; filtro.sub = ''; telaExtrato(); });
  const xs = v.querySelector('#xSub'); if (xs) xs.addEventListener('change', e => { filtro.sub = e.target.value; telaExtrato(); });
  ligarBusca(v, '#xQ', x => { filtro.q = x; }, telaExtrato);
  ligarLinhas(v);
}

// ---- detalhe de um lançamento
function detalhe(id) {
  const l = lancs().find(x => x.id === id);
  if (!l) return;
  const meu = isAdmin() || l.por === (D.usuario && D.usuario.nome);
  const cheque = ehChequeRecebido(l);
  const doTitulo = l.origem && titulos().some(t => t.id === l.origem);
  const travado = l.origem ? (doTitulo ? 'Gerado pelo pagamento de uma conta a pagar — para desfazer, use "Desfazer pagamento" na tela A pagar.' : 'Gerado pelo cheque — para desfazer, volte o cheque para "Em caixa" na tela Cheques.') :
    cheque && l.sit && l.sit !== 'Em caixa' && l.sit !== 'Devolvido' ? 'Cheque ' + l.sit.toLowerCase() + ' — volte para "Em caixa" antes de editar.' : '';
  let html = '<h3>' + esc(descricaoLinha(l)) + '</h3><dl class="kv">' +
    '<dt>Tipo</dt><dd>' + esc(cheque ? 'Cheque recebido' : l.tipo) + '</dd>' +
    '<dt>Valor</dt><dd class="num">' + brl(l.valor) + '</dd>' +
    '<dt>Data</dt><dd>' + dmy(l.data) + '</dd>' +
    '<dt>' + (l.tipo === 'Transferência' ? 'De → para' : 'Conta') + '</dt><dd>' + esc(l.tipo === 'Transferência' ? l.conta + ' → ' + l.destino : l.conta) + '</dd>' +
    (l.cat ? '<dt>Categoria</dt><dd>' + esc([l.cat, l.sub].filter(Boolean).join(' › ')) + '</dd>' : '') +
    (l.bomPara ? '<dt>Bom para</dt><dd>' + dmy(l.bomPara) + '</dd>' : '') +
    (l.sit ? '<dt>Situação</dt><dd>' + esc(l.sit) + '</dd>' : '') +
    (l.desc ? '<dt>Descrição</dt><dd>' + esc(l.desc) + '</dd>' : '') +
    '<dt>Lançado por</dt><dd>' + esc(l.por) + '</dd></dl>';
  if (travado) html += '<div class="hint">' + esc(travado) + '</div>';
  else if (!meu && !soConsulta()) html += '<div class="hint">Só quem lançou (ou o Du) pode editar ou excluir.</div>';
  const pode = meu && !travado && online() && !soConsulta();
  html += '<div class="btns">' + (pode ? '<button class="btn sm" id="dEdit" type="button">Editar</button><button class="btn sm ghost" id="dDel" type="button" style="color:var(--danger)">Excluir</button>' : '') +
    (cheque ? '<button class="btn sm ghost" id="dCheque" type="button">Ver em Cheques</button>' : '') +
    (doTitulo ? '<button class="btn sm ghost" id="dTit" type="button">Ver em A pagar</button>' : '') +
    '<button class="btn sm ghost" data-fechar type="button" style="margin-left:auto">Fechar</button></div>';
  abrirPainel(html, s => {
    const e = s.querySelector('#dEdit');
    if (e) e.addEventListener('click', () => {
      fecharPainel();
      form = {
        tipo: cheque ? 'Cheque' : l.tipo, conta: l.conta, destino: l.destino, data: l.data, valor: fmtValorInput(l.valor),
        cat: l.cat, sub: l.sub, desc: l.desc, bomPara: l.bomPara, parcelas: 1, editando: l.id
      };
      irPara('lancar');
    });
    const d = s.querySelector('#dDel');
    if (d) d.addEventListener('click', () => {
      if (d.dataset.ok) { enviar('excluir', { id: l.id }).then(ok => { if (ok) { fecharPainel(); render(); } }); return; }
      d.dataset.ok = '1'; d.textContent = 'Confirmar exclusão'; d.classList.remove('ghost'); d.classList.add('danger'); d.style.color = '';
    });
    const tt = s.querySelector('#dTit');
    if (tt) tt.addEventListener('click', () => { fecharPainel(); filtroPagar = 'todas'; irPara('pagar'); setTimeout(() => acoesTitulo(l.origem), 0); });
    const c = s.querySelector('#dCheque');
    if (c) c.addEventListener('click', () => { fecharPainel(); filtroCheque = 'todos'; irPara('cheques'); });
  });
}

// ---- Contas a pagar
function telaPagar() {
  const h = hoje();
  const tudo = titulos();
  // opções dos filtros (de todas as contas, pra não sumir opção ao trocar de aba)
  const formasUsadas = FORMAS.filter(f => tudo.some(t => t.forma === f));
  const catsUsadas = Array.from(new Set(tudo.filter(t => t.cat).map(t => t.cat))).sort();
  if (filtroP.cat && catsUsadas.indexOf(filtroP.cat) < 0) { filtroP.cat = ''; filtroP.sub = ''; }
  const subsUsadas = filtroP.cat ? Array.from(new Set(tudo.filter(t => t.cat === filtroP.cat && t.sub).map(t => t.sub))).sort() : [];
  if (filtroP.sub && subsUsadas.indexOf(filtroP.sub) < 0) filtroP.sub = '';
  if (filtroP.forma && formasUsadas.indexOf(filtroP.forma) < 0) filtroP.forma = '';
  const q = filtroP.q.trim().toLowerCase();
  const filtrando = !!(filtroP.forma || filtroP.cat || q || filtroP.de || filtroP.ate);
  const todas = tudo.filter(t =>
    (!filtroP.forma || t.forma === filtroP.forma) &&
    (!filtroP.cat || t.cat === filtroP.cat) &&
    (!filtroP.sub || t.sub === filtroP.sub) &&
    noIntervalo(t.venc, filtroP) &&
    (!q || [t.desc, t.cat, t.sub, t.forma, t.doc, t.por, String(t.valor).replace('.', ',')].join(' ').toLowerCase().includes(q)));
  const abertas = todas.filter(t => t.sit === 'Aberto');
  const soma = a => a.reduce((x, t) => x + t.valor, 0);
  const venc = abertas.filter(t => t.venc < h), sem = abertas.filter(t => t.venc >= h && diasEntre(h, t.venc) <= 7);
  const grupos = { aberto: 'Em aberto', pagas: 'Pagas', todas: 'Todas' };
  let sel = filtroPagar === 'aberto' ? abertas : filtroPagar === 'pagas' ? todas.filter(t => t.sit === 'Pago') : todas;
  sel = sel.slice().sort((a, b) => filtroPagar === 'pagas' ? (b.pagoEm || '').localeCompare(a.pagoEm || '') : a.venc.localeCompare(b.venc));

  let html = '<h2>Contas a pagar</h2><div class="summary">' +
    '<div class="s"><div class="k">Vencidas</div><div class="v num"' + (venc.length ? ' style="color:var(--danger)"' : '') + '>' + brl(soma(venc)) + '</div></div>' +
    '<div><div class="k">Próx. 7 dias</div><div class="v num">' + brl(soma(sem)) + '</div></div>' +
    '<div><div class="k">Total em aberto</div><div class="v num">' + brl(soma(abertas)) + '</div></div></div>' +
    (soConsulta() ? '' : '<button class="btn" type="button" id="tNova"' + (online() ? '' : ' disabled') + '>+ Nova conta a pagar</button>') +
    '<div class="chips">' + Object.keys(grupos).map(k => '<button class="chip" type="button" data-g="' + k + '" aria-pressed="' + (k === filtroPagar) + '">' + grupos[k] + '</button>').join('') + '</div>' +
    '<div class="filters">' +
    '<select class="input" id="pfForma" aria-label="Forma de pagamento">' + opts(formasUsadas, filtroP.forma, 'Todas as formas') + '</select>' +
    '<select class="input" id="pfCat" aria-label="Categoria">' + opts(catsUsadas, filtroP.cat, 'Todas as categorias') + '</select>' +
    (subsUsadas.length ? '<select class="input full" id="pfSub" aria-label="Subcategoria">' + opts(subsUsadas, filtroP.sub, 'Todas as subcategorias') + '</select>' : '') +
    '<input class="input full" id="pfQ" placeholder="Buscar (fornecedor, nº, valor)" value="' + esc(filtroP.q) + '" autocomplete="off"></div>' +
    '<div class="filters">' + camposData('pf', 'Vence', filtroP) + '</div>';
  if (filtrando) html += '<div class="hint">Filtrado: ' + sel.length + ' conta' + (sel.length === 1 ? '' : 's') + ' · <b class="num">' +
    brl(sel.reduce((x, t) => x + (t.sit === 'Pago' ? t.valorPago : t.valor), 0)) + '</b>. Os totais acima também seguem o filtro.' +
    ' <button class="mini" type="button" id="pfLimpar" style="margin-left:6px">Limpar filtros</button></div>';
  if (!sel.length) html += '<div class="emptybox">' + (filtrando ? 'Nada com esses filtros.' : filtroPagar === 'aberto' ? 'Nenhuma conta em aberto.' : 'Nada aqui.') + '</div>';
  else {
    html += '<div class="list">';
    let mes = '';
    sel.forEach(t => {
      const ref = (filtroPagar === 'pagas' ? t.pagoEm : t.venc).slice(0, 7);
      if (ref !== mes) { mes = ref; html += '<div class="daysep">' + nomeMes(ref) + '</div>'; }
      const dd = diasEntre(h, t.venc);
      const tag = t.sit === 'Pago' ? '<span class="pill ok">pago ' + dm(t.pagoEm) + '</span>' :
        dd < 0 ? '<span class="pill red">venceu há ' + (-dd) + 'd</span>' : dd === 0 ? '<span class="pill warn">vence hoje</span>' : dd <= 7 ? '<span class="pill warn">em ' + dd + 'd</span>' : '';
      const nome = t.desc || [t.cat, t.sub].filter(Boolean).join(' › ');
      const meta = ['vence ' + dm(t.venc), t.desc ? [t.cat, t.sub].filter(Boolean).join(' › ') : '', t.forma, t.doc ? 'nº ' + t.doc : ''].filter(Boolean).join(' · ');
      html += '<button class="ln" type="button" data-t="' + esc(t.id) + '"><span class="t">' + esc(nome) + ' ' + tag + '</span>' +
        '<span class="a num Saída">' + brl(t.sit === 'Pago' ? t.valorPago : t.valor) + '</span><span class="m">' + esc(meta) + '</span><span class="r"></span></button>';
    });
    html += '</div>';
  }
  const v = $('#v-pagar');
  v.innerHTML = html;
  v.querySelectorAll('.chip').forEach(b => b.addEventListener('click', () => { filtroPagar = b.dataset.g; telaPagar(); }));
  v.querySelectorAll('[data-t]').forEach(b => b.addEventListener('click', () => acoesTitulo(b.dataset.t)));
  const tn = v.querySelector('#tNova'); if (tn) tn.addEventListener('click', () => formTitulo(null));
  v.querySelector('#pfForma').addEventListener('change', e => { filtroP.forma = e.target.value; telaPagar(); });
  v.querySelector('#pfCat').addEventListener('change', e => { filtroP.cat = e.target.value; filtroP.sub = ''; telaPagar(); });
  const ps = v.querySelector('#pfSub'); if (ps) ps.addEventListener('change', e => { filtroP.sub = e.target.value; telaPagar(); });
  const pl = v.querySelector('#pfLimpar'); if (pl) pl.addEventListener('click', () => { filtroP.forma = filtroP.cat = filtroP.sub = filtroP.q = filtroP.de = filtroP.ate = ''; telaPagar(); });
  ligarBusca(v, '#pfQ', x => { filtroP.q = x; }, telaPagar);
  ligarDatas(v, 'pf', filtroP, telaPagar);
}

function formTitulo(t) {
  const f = t ? { venc: t.venc, valor: fmtValorInput(t.valor), cat: t.cat, sub: t.sub, desc: t.desc, forma: t.forma || 'Boleto', doc: t.doc, parcelas: 1, intervalo: 30 }
    : { venc: hoje(), valor: '', cat: '', sub: '', desc: '', forma: 'Boleto', doc: '', parcelas: 1, intervalo: 30 };
  const lc = cats('Saída');
  const desenhar = s => {
    const cs = lc.find(c => c.cat === f.cat);
    const vt = lerValor(f.valor);
    s.innerHTML = '<h3>' + (t ? 'Editar conta a pagar' : 'Nova conta a pagar') + '</h3>' +
      '<div class="field"><label class="label" for="tValor">Valor' + (f.parcelas > 1 ? ' total' : '') + '</label><div class="money"><span>R$</span><input class="input num" id="tValor" inputmode="decimal" placeholder="0,00" value="' + esc(f.valor) + '"></div></div>' +
      '<div class="row2"><div class="field"><label class="label" for="tVenc">' + (f.parcelas > 1 ? '1º vencimento' : 'Vencimento') + '</label><input class="input" type="date" id="tVenc" value="' + esc(f.venc) + '"></div>' +
      '<div class="field"><label class="label" for="tForma">Forma</label><select class="input" id="tForma">' + opts(FORMAS, f.forma) + '</select></div></div>' +
      '<div class="row2"><div class="field"><label class="label" for="tCat">Categoria</label><select class="input" id="tCat">' + opts(lc.map(c => c.cat), f.cat, 'Escolha…') + '</select></div>' +
      (cs && cs.subs.length ? '<div class="field"><label class="label" for="tSub">Subcategoria</label><select class="input" id="tSub">' + opts(cs.subs, f.sub, 'Escolha…') + '</select></div>' : '<div></div>') + '</div>' +
      '<div class="row2"><div class="field"><label class="label" for="tDesc">Descrição</label><input class="input" id="tDesc" placeholder="Ex.: NF 1020" value="' + esc(f.desc) + '"></div>' +
      '<div class="field"><label class="label" for="tDoc">Nº boleto/cheque</label><input class="input" id="tDoc" value="' + esc(f.doc) + '"></div></div>' +
      (t ? '' : '<div class="row2"><div class="field"><label class="label" for="tParc">Parcelas</label><select class="input" id="tParc">' + opts(Array.from({ length: 24 }, (_, i) => ({ v: String(i + 1), t: i ? (i + 1) + 'x' : 'Única' })), String(f.parcelas)) + '</select></div>' +
        (f.parcelas > 1 ? '<div class="field"><label class="label" for="tInt">A cada (dias)</label><input class="input" id="tInt" inputmode="numeric" value="' + esc(f.intervalo) + '"></div>' : '<div></div>') + '</div>' +
        (f.parcelas > 1 ? '<div class="hint">' + f.parcelas + ' parcelas' + (vt > 0 ? ' de ' + brl(Math.round(vt / f.parcelas * 100) / 100) : '') + '. Parcela que cair no fim de semana vai pra segunda. Dá pra ajustar cada uma depois.</div>' : '')) +
      '<div class="err" id="tErr" role="alert"></div><div class="btns"><button class="btn sm" type="button" id="tOk">Salvar</button><button class="btn sm ghost" type="button" data-fechar>Cancelar</button></div>';
    s.querySelector('[data-fechar]').addEventListener('click', fecharPainel);
    const ler = () => {
      const g = id => { const el = s.querySelector(id); return el ? el.value : undefined; };
      f.valor = g('#tValor'); f.venc = g('#tVenc'); f.forma = g('#tForma'); f.cat = g('#tCat');
      if (g('#tSub') !== undefined) f.sub = g('#tSub');
      f.desc = g('#tDesc'); f.doc = g('#tDoc');
      if (g('#tParc') !== undefined) f.parcelas = +g('#tParc');
      if (g('#tInt') !== undefined) f.intervalo = g('#tInt');
    };
    s.querySelector('#tCat').addEventListener('change', () => { ler(); f.sub = ''; desenhar(s); });
    const tp = s.querySelector('#tParc'); if (tp) tp.addEventListener('change', () => { ler(); desenhar(s); });
    const tv = s.querySelector('#tValor'); tv.addEventListener('blur', () => { const n = lerValor(tv.value); if (n > 0) tv.value = fmtValorInput(n); });
    s.querySelector('#tOk').addEventListener('click', async e => {
      ler();
      const valor = lerValor(f.valor);
      const err = s.querySelector('#tErr');
      err.textContent = !(valor > 0) ? 'Digite o valor.' : !f.venc ? 'Escolha o vencimento.' : !f.cat ? 'Escolha a categoria.' :
        cs && cs.subs.length && !f.sub ? 'Escolha a subcategoria.' : f.parcelas > 1 && !(+f.intervalo > 0) ? 'Intervalo de dias inválido.' : '';
      if (err.textContent) return;
      e.target.disabled = true;
      const dados = { venc: f.venc, valor: valor, cat: f.cat, sub: f.sub, desc: f.desc, forma: f.forma, doc: f.doc, parcelas: f.parcelas, intervalo: +f.intervalo };
      const ok = await enviar('pagar', t ? { op: 'editar', id: t.id, t: dados } : { op: 'lancar', t: dados });
      if (ok) { fecharPainel(); render(); } else e.target.disabled = false;
    });
  };
  abrirPainel('', s => desenhar(s));
}

function acoesTitulo(id) {
  const t = titulos().find(x => x.id === id);
  if (!t) return;
  const meu = isAdmin() || t.por === (D.usuario && D.usuario.nome);
  const pagadoras = contas('Banco').concat(contas('Cartão'));
  let html = '<h3>' + esc(t.desc || [t.cat, t.sub].filter(Boolean).join(' › ')) + '</h3><dl class="kv">' +
    '<dt>Valor</dt><dd class="num">' + brl(t.valor) + '</dd><dt>Vencimento</dt><dd>' + dmy(t.venc) + '</dd>' +
    '<dt>Categoria</dt><dd>' + esc([t.cat, t.sub].filter(Boolean).join(' › ')) + '</dd>' +
    '<dt>Forma</dt><dd>' + esc(t.forma) + (t.doc ? ' nº ' + esc(t.doc) : '') + '</dd>' +
    (t.sit === 'Pago' ? '<dt>Pago</dt><dd>' + dmy(t.pagoEm) + ' · ' + brl(t.valorPago) + ' · ' + esc(t.conta) + '</dd>' : '') +
    '<dt>Lançado por</dt><dd>' + esc(t.por) + '</dd></dl>';
  if (soConsulta()) { /* só leitura */ }
  else if (!online()) html += '<div class="hint">Sem internet: só consulta.</div>';
  else if (t.sit === 'Aberto') {
    html += '<div class="btns"><button class="btn sm" type="button" id="aPaguei">Paguei</button>' +
      (meu ? '<button class="btn sm ghost" type="button" id="aEdit">Editar</button><button class="btn sm ghost" type="button" id="aDel" style="color:var(--danger)">Excluir</button>' : '') + '</div><div id="aForm"></div>';
    if (!meu) html += '<div class="hint">Só quem lançou (ou o Du) edita ou exclui.</div>';
  } else {
    html += '<div class="hint">A saída já está no caixa. Se foi engano, desfaça: a saída é removida e a conta volta para em aberto.</div><div class="btns"><button class="btn sm ghost" type="button" id="aDesf">Desfazer pagamento</button></div>';
  }
  html += '<div class="err" id="aErr" role="alert"></div><div class="btns"><button class="btn sm ghost" data-fechar type="button" style="margin-left:auto">Fechar</button></div>';
  abrirPainel(html, s => {
    const err = s.querySelector('#aErr');
    const exec = async (corpo, b) => { b.disabled = true; const ok = await enviar('pagar', Object.assign({ id: t.id }, corpo)); if (ok) { fecharPainel(); render(); } else b.disabled = false; };
    const pg = s.querySelector('#aPaguei');
    if (pg) pg.addEventListener('click', () => {
      const af = s.querySelector('#aForm');
      af.innerHTML = '<div class="row2" style="margin-top:4px"><div class="field"><label class="label" for="pData">Pago em</label><input class="input" type="date" id="pData" value="' + hoje() + '"></div>' +
        '<div class="field"><label class="label" for="pConta">Saiu de</label><select class="input" id="pConta">' + opts(pagadoras.map(c => c.nome), pagadoras[0] && pagadoras[0].nome) + '</select></div></div>' +
        '<div class="field" style="margin-top:10px"><label class="label" for="pValor">Valor pago (com juros ou desconto, se teve)</label><div class="money"><span>R$</span><input class="input num" id="pValor" inputmode="decimal" value="' + fmtValorInput(t.valor) + '"></div></div>' +
        '<div class="hint" id="pJuros"></div><button class="btn" type="button" id="pOk" style="margin-top:10px">Confirmar pagamento</button>';
      const pv = af.querySelector('#pValor'), pj = af.querySelector('#pJuros');
      const mostraJuros = () => {
        const d = Math.round((lerValor(pv.value) - t.valor) * 100) / 100;
        pj.innerHTML = d > 0 ? 'Juros de <b>' + brl(d) + '</b> vão para <b>Custo de Capital › JUROS</b>; ' + brl(t.valor) + ' fica em ' + esc([t.cat, t.sub].filter(Boolean).join(' › ')) + '.'
          : d < 0 ? 'Desconto de ' + brl(-d) + ': sai do caixa só o valor pago.' : '';
      };
      pv.addEventListener('input', mostraJuros);
      af.querySelector('#pOk').addEventListener('click', e => {
        const valor = lerValor(af.querySelector('#pValor').value);
        if (!(valor > 0)) { err.textContent = 'Valor pago inválido.'; return; }
        if (!pagadoras.length) { err.textContent = 'Nenhuma conta de banco ou cartão cadastrada.'; return; }
        exec({ op: 'pagar', data: af.querySelector('#pData').value, conta: af.querySelector('#pConta').value, valor: valor }, e.target);
      });
    });
    const ed = s.querySelector('#aEdit'); if (ed) ed.addEventListener('click', () => formTitulo(t));
    const del = s.querySelector('#aDel');
    if (del) del.addEventListener('click', () => {
      if (!del.dataset.ok) { del.dataset.ok = '1'; del.textContent = 'Confirmar exclusão'; del.classList.remove('ghost'); del.classList.add('danger'); del.style.color = ''; return; }
      exec({ op: 'excluir' }, del);
    });
    const df = s.querySelector('#aDesf'); if (df) df.addEventListener('click', () => exec({ op: 'desfazer' }, df));
  });
}

// ---- Cheques
function telaCheques() {
  const h = hoje();
  const todosCh = lancs().filter(ehChequeRecebido).map(l => Object.assign(l, { sit: l.sit || 'Em caixa' }));
  const clientes = Array.from(new Set(todosCh.map(l => (l.desc || '').trim()).filter(Boolean))).sort((a, b) => a.localeCompare(b, 'pt-BR'));
  if (filtroCli && clientes.indexOf(filtroCli) < 0) filtroCli = '';
  const todos = todosCh.filter(l => (!filtroCli || (l.desc || '').trim() === filtroCli) && noIntervalo(l.bomPara, filtroChData));
  const filtrandoCh = !!(filtroCli || filtroChData.de || filtroChData.ate);
  const grupos = {
    caixa: { t: 'Em caixa', f: l => l.sit === 'Em caixa' || l.sit === 'Depositado' },
    compensados: { t: 'Compensados', f: l => l.sit === 'Compensado' },
    repassados: { t: 'Repassados', f: l => l.sit === 'Repassado' },
    devolvidos: { t: 'Devolvidos', f: l => l.sit === 'Devolvido' },
    todos: { t: 'Todos', f: () => true }
  };
  const g = grupos[filtroCheque];
  const sel = todos.filter(g.f).sort((a, b) => filtroCheque === 'caixa' ? (a.bomPara || '').localeCompare(b.bomPara || '') : (b.bomPara || '').localeCompare(a.bomPara || ''));
  const emCaixa = todos.filter(grupos.caixa.f);
  const tot = emCaixa.reduce((s, l) => s + l.valor, 0);
  const sem7 = emCaixa.filter(l => diasEntre(h, l.bomPara) <= 7).reduce((s, l) => s + l.valor, 0);

  let html = '<h2>Cheques recebidos</h2><div class="summary"><div class="e"><div class="k">Em caixa</div><div class="v num">' + brl(tot) + '</div></div>' +
    '<div><div class="k">Até 7 dias</div><div class="v num">' + brl(sem7) + '</div></div>' +
    '<div><div class="k">Quantidade</div><div class="v num">' + emCaixa.length + '</div></div></div>' +
    '<div class="chips">' + Object.keys(grupos).map(k => '<button class="chip" type="button" data-g="' + k + '" aria-pressed="' + (k === filtroCheque) + '">' + grupos[k].t + '</button>').join('') + '</div>' +
    '<div class="filters"><select class="input full" id="chCli" aria-label="Cliente">' + opts(clientes, filtroCli, 'Todos os clientes') + '</select></div>' +
    '<div class="filters">' + camposData('cf', 'Bom para', filtroChData) + '</div>';
  if (filtrandoCh) html += '<div class="hint">Filtrado' + (filtroCli ? ' — <b>' + esc(filtroCli) + '</b>' : '') +
    (filtroChData.de || filtroChData.ate ? ' — bom para ' + (filtroChData.de === filtroChData.ate ? dmy(filtroChData.de) : (filtroChData.de ? 'de ' + dmy(filtroChData.de) + ' ' : '') + (filtroChData.ate ? 'até ' + dmy(filtroChData.ate) : '')) : '') +
    ': ' + sel.length + ' nesta aba · <b class="num">' + brl(sel.reduce((s, l) => s + l.valor, 0)) + '</b>. Os totais acima também.' +
    ' <button class="mini" type="button" id="cfLimpar" style="margin-left:6px">Limpar filtros</button></div>';
  if (!sel.length) html += '<div class="emptybox">Nenhum cheque aqui.</div>';
  else {
    html += '<div class="list">' + sel.map(l => {
      const dd = diasEntre(h, l.bomPara);
      let tag = '';
      if (l.sit === 'Depositado') tag = '<span class="pill ok">depositado</span>';
      else if (l.sit === 'Em caixa') tag = dd < 0 ? '<span class="pill red">venceu há ' + (-dd) + 'd</span>' : dd === 0 ? '<span class="pill warn">hoje</span>' : dd <= 7 ? '<span class="pill warn">em ' + dd + 'd</span>' : '';
      else tag = '<span class="pill gray">' + esc(l.sit.toLowerCase()) + '</span>';
      return '<button class="ln" type="button" data-ch="' + esc(l.id) + '"><span class="t">' + esc(l.desc || 'Cheque') + ' ' + tag + '</span>' +
        '<span class="a num Entrada">' + brl(l.valor) + '</span><span class="m">bom para ' + dmy(l.bomPara) + ' · recebido ' + dm(l.data) + (l.por ? ' · ' + esc(l.por) : '') + '</span><span class="r"></span></button>';
    }).join('') + '</div>';
  }
  if (!soConsulta()) html += '<button class="btn ghost" type="button" id="chNovo">+ Lançar cheque recebido</button>';
  const v = $('#v-cheques');
  v.innerHTML = html;
  v.querySelectorAll('.chip').forEach(b => b.addEventListener('click', () => { filtroCheque = b.dataset.g; telaCheques(); }));
  v.querySelector('#chCli').addEventListener('change', e => { filtroCli = e.target.value; telaCheques(); });
  ligarDatas(v, 'cf', filtroChData, telaCheques);
  const cl = v.querySelector('#cfLimpar'); if (cl) cl.addEventListener('click', () => { filtroCli = filtroChData.de = filtroChData.ate = ''; telaCheques(); });
  v.querySelectorAll('[data-ch]').forEach(b => b.addEventListener('click', () => acoesCheque(b.dataset.ch)));
  const cn = v.querySelector('#chNovo'); if (cn) cn.addEventListener('click', () => { form = novoForm('Cheque'); irPara('lancar'); });
}

function acoesCheque(id) {
  const l = lancs().find(x => x.id === id);
  if (!l) return;
  const sit = l.sit || 'Em caixa';
  const bancos = contas('Banco');
  const lc = cats('Saída');
  let html = '<h3>Cheque de ' + brl(l.valor) + '</h3><dl class="kv"><dt>Bom para</dt><dd>' + dmy(l.bomPara) + '</dd><dt>Recebido</dt><dd>' + dmy(l.data) + '</dd>' +
    (l.desc ? '<dt>Descrição</dt><dd>' + esc(l.desc) + '</dd>' : '') + '<dt>Situação</dt><dd>' + esc(sit) + '</dd></dl>';
  if (soConsulta()) { /* só leitura */ }
  else if (!online()) html += '<div class="hint">Sem internet: só consulta.</div>';
  else if (sit === 'Em caixa' || sit === 'Depositado') {
    html += '<div class="btns">' + (sit === 'Em caixa' ? '<button class="btn sm ghost" type="button" data-a="depositar">Depositei</button>' : '') +
      '<button class="btn sm" type="button" data-a="compensar">Compensou</button>' +
      (sit === 'Em caixa' ? '<button class="btn sm ghost" type="button" data-a="repassar">Repassei</button>' : '') +
      '<button class="btn sm ghost" type="button" data-a="devolver" style="color:var(--danger)">Voltou (devolvido)</button></div>';
    html += '<div id="aForm"></div>';
  } else {
    html += '<div class="hint">' + (sit === 'Compensado' ? 'Já entrou no banco (entrada em Recebimentos › Cheque cliente).' : sit === 'Repassado' ? 'Saiu como pagamento (saída gerada).' : 'Fora do saldo de cheques.') + ' Se foi engano, volte para "Em caixa": o lançamento gerado é desfeito.</div>' +
      '<div class="btns"><button class="btn sm ghost" type="button" data-a="voltar">Voltar para "Em caixa"</button></div>';
  }
  html += '<div class="err" id="aErr" role="alert"></div><div class="btns"><button class="btn sm ghost" data-fechar type="button" style="margin-left:auto">Fechar</button></div>';

  abrirPainel(html, s => {
    const af = s.querySelector('#aForm');
    const err = s.querySelector('#aErr');
    const exec = async (corpo, botao) => {
      if (botao) botao.disabled = true;
      const ok = await enviar('cheque', Object.assign({ id: l.id }, corpo));
      if (ok) { fecharPainel(); render(); } else if (botao) botao.disabled = false;
    };
    s.querySelectorAll('[data-a]').forEach(b => b.addEventListener('click', () => {
      const a = b.dataset.a;
      err.textContent = '';
      if (a === 'depositar' || a === 'voltar') return exec({ para: a }, b);
      if (a === 'devolver') {
        if (!b.dataset.ok) { b.dataset.ok = '1'; b.textContent = 'Confirmar: voltou devolvido'; return; }
        return exec({ para: a }, b);
      }
      if (a === 'compensar') {
        af.innerHTML = '<div class="row2" style="margin-top:4px"><div class="field"><label class="label" for="aData">Compensou em</label><input class="input" type="date" id="aData" value="' + hoje() + '"></div>' +
          (bancos.length > 1 ? '<div class="field"><label class="label" for="aBanco">Conta</label><select class="input" id="aBanco">' + opts(bancos.map(c => c.nome), bancos[0].nome) + '</select></div>' : '<div></div>') +
          '</div><button class="btn" type="button" id="aOk" style="margin-top:10px">Confirmar compensação</button>';
        af.querySelector('#aOk').addEventListener('click', e => {
          const banco = af.querySelector('#aBanco') ? af.querySelector('#aBanco').value : (bancos[0] && bancos[0].nome);
          if (!banco) { err.textContent = 'Nenhuma conta de banco cadastrada.'; return; }
          exec({ para: 'compensar', data: af.querySelector('#aData').value, banco: banco }, e.target);
        });
      }
      if (a === 'repassar') {
        const desenhar = (cat, sub) => {
          const cs = lc.find(c => c.cat === cat);
          af.innerHTML = '<div class="row2" style="margin-top:4px"><div class="field"><label class="label" for="aData">Repassado em</label><input class="input" type="date" id="aData" value="' + (af.querySelector('#aData') ? af.querySelector('#aData').value : hoje()) + '"></div><div></div></div>' +
            '<div class="row2" style="margin-top:10px"><div class="field"><label class="label" for="aCat">Pagou o quê (categoria)</label><select class="input" id="aCat">' + opts(lc.map(c => c.cat), cat, 'Escolha…') + '</select></div>' +
            (cs && cs.subs.length ? '<div class="field"><label class="label" for="aSub">Subcategoria</label><select class="input" id="aSub">' + opts(cs.subs, sub, 'Escolha…') + '</select></div>' : '<div></div>') + '</div>' +
            '<div class="field" style="margin-top:10px"><label class="label" for="aDesc">Descrição</label><input class="input" id="aDesc" placeholder="Ex.: pagamento NF 5521"></div>' +
            '<button class="btn" type="button" id="aOk" style="margin-top:10px">Confirmar repasse</button>';
          af.querySelector('#aCat').addEventListener('change', e => desenhar(e.target.value, ''));
          af.querySelector('#aOk').addEventListener('click', e => {
            const c = af.querySelector('#aCat').value, sb = af.querySelector('#aSub') ? af.querySelector('#aSub').value : '';
            if (!c) { err.textContent = 'Escolha a categoria.'; return; }
            if (cs && cs.subs.length && !sb) { err.textContent = 'Escolha a subcategoria.'; return; }
            exec({ para: 'repassar', data: af.querySelector('#aData').value, cat: c, sub: sb, desc: af.querySelector('#aDesc').value }, e.target);
          });
        };
        desenhar('', '');
      }
    }));
  });
}

// ---- Resumo do mês
function telaResumo() {
  const ls = lancs();
  const meses = Array.from(new Set(ls.map(l => l.data.slice(0, 7)).concat([hoje().slice(0, 7)]))).sort().reverse();
  const doMes = ls.filter(l => l.data.slice(0, 7) === mesResumo && !ehChequeRecebido(l)); // cheque conta quando compensa (entrada no banco)
  const agrupar = tipo => {
    const m = {};
    doMes.filter(l => l.tipo === tipo).forEach(l => {
      const c = l.cat || 'Sem categoria';
      if (!m[c]) m[c] = { total: 0, subs: {} };
      m[c].total += l.valor;
      if (l.sub) m[c].subs[l.sub] = (m[c].subs[l.sub] || 0) + l.valor;
    });
    return Object.keys(m).map(k => ({ cat: k, total: m[k].total, subs: Object.keys(m[k].subs).map(s => ({ s: s, v: m[k].subs[s] })).sort((a, b) => b.v - a.v) })).sort((a, b) => b.total - a.total);
  };
  const sai = agrupar('Saída'), ent = agrupar('Entrada');
  const tS = sai.reduce((s, x) => s + x.total, 0), tE = ent.reduce((s, x) => s + x.total, 0);
  const bloco = (lista, tot, e) => !lista.length ? '<div class="emptybox">Nada no mês.</div>' : '<div class="list">' + lista.map(x =>
    '<div class="catrow"><div class="h"><span>' + esc(x.cat) + '</span><span class="num">' + brl(x.total) + '</span></div>' +
    '<div class="bar' + (e ? ' e' : '') + '"><i style="width:' + (tot ? Math.max(1, x.total / tot * 100) : 0).toFixed(1) + '%"></i></div>' +
    x.subs.map(s => '<div class="subrow"><span>' + esc(s.s) + '</span><span class="num">' + brl(s.v) + '</span></div>').join('') + '</div>').join('') + '</div>';

  let html = '<h2>Resumo</h2><select class="input" id="rMes" aria-label="Mês" style="max-width:280px">' + opts(meses.map(m => ({ v: m, t: nomeMes(m) })), mesResumo) + '</select>' +
    '<div class="summary"><div class="e"><div class="k">Entradas</div><div class="v num">' + brl(tE) + '</div></div>' +
    '<div class="s"><div class="k">Saídas</div><div class="v num">' + brl(tS) + '</div></div>' +
    '<div><div class="k">Resultado</div><div class="v num"' + (tE - tS < 0 ? ' style="color:var(--danger)"' : '') + '>' + brl(tE - tS) + '</div></div></div>' +
    '<div class="hint" style="margin-top:-8px">Gastos no cartão contam na data da compra (parcelado: cada parcela no seu mês). Cheque recebido entra aqui só quando compensa (Recebimentos › Cheque cliente). Pagamento de fatura é transferência e não entra.</div>' +
    '<div class="twocol"><div class="view"><h3>Saídas por categoria</h3>' + bloco(sai, tS, false) + '</div>' +
    '<div class="view"><h3>Entradas por categoria</h3>' + bloco(ent, tE, true) + '</div></div>';
  const v = $('#v-resumo');
  v.innerHTML = html;
  v.querySelector('#rMes').addEventListener('change', e => { mesResumo = e.target.value; telaResumo(); });
}

// ---- Categorias (só Admin)
let tipoCatTela = 'Saída';
function telaCategorias() {
  const todas = (D.catsTodas || []).filter(x => x.tipo === tipoCatTela);
  const grupos = [];
  todas.forEach(x => {
    let g = grupos.find(y => y.cat === x.cat);
    if (!g) { g = { cat: x.cat, subs: [], semSub: null }; grupos.push(g); }
    if (x.sub) g.subs.push(x); else g.semSub = x;
  });
  grupos.forEach(g => { g.inativa = (g.semSub ? [g.semSub] : []).concat(g.subs).every(x => x.inativa); });
  const off = !online();
  let html = '<h2>Categorias</h2>' +
    '<div class="chips">' + ['Saída', 'Entrada'].map(t => '<button class="chip" type="button" data-tc="' + t + '" aria-pressed="' + (t === tipoCatTela) + '">' + (t === 'Saída' ? 'De saída (gastos)' : 'De entrada') + '</button>').join('') + '</div>' +
    '<div class="hint" style="margin-top:-6px">Renomear atualiza também os lançamentos antigos. Desativar tira das opções de lançamento, mas o histórico continua.' + (off ? ' <b>Sem internet: só consulta.</b>' : '') + '</div>' +
    '<button class="btn" type="button" id="cNova"' + (off ? ' disabled' : '') + '>+ Nova categoria</button>';
  if (!grupos.length) html += '<div class="emptybox">Nenhuma categoria de ' + tipoCatTela.toLowerCase() + ' ainda.</div>';
  html += '<div class="grid2">' + grupos.map(g =>
    '<div class="catbox' + (g.inativa ? ' off' : '') + '"><div class="cathead' + (g.inativa ? ' off' : '') + '"><span class="nm">' + esc(g.cat) + (g.inativa ? ' <span class="pill gray">desativada</span>' : '') + '</span>' +
    (off ? '' : '<button class="mini" type="button" data-op="renomear" data-cat="' + esc(g.cat) + '">Renomear</button>' +
      '<button class="mini" type="button" data-op="' + (g.inativa ? 'reativar' : 'inativar') + '" data-cat="' + esc(g.cat) + '">' + (g.inativa ? 'Reativar' : 'Desativar') + '</button>') + '</div>' +
    g.subs.map(x => '<div class="subl' + (x.inativa ? ' off' : '') + '"><span class="nm">' + esc(x.sub) + '</span>' +
      (off ? '' : '<button class="mini" type="button" data-op="renomear" data-cat="' + esc(g.cat) + '" data-sub="' + esc(x.sub) + '">Renomear</button>' +
        '<button class="mini" type="button" data-op="' + (x.inativa ? 'reativar' : 'inativar') + '" data-cat="' + esc(g.cat) + '" data-sub="' + esc(x.sub) + '">' + (x.inativa ? 'Reativar' : 'Desativar') + '</button>') + '</div>').join('') +
    (g.subs.length ? '' : '<div class="subl"><span class="nm" style="color:var(--muted);font-size:13.5px">Sem subcategorias</span></div>') +
    (off ? '' : '<div class="subl"><button class="mini add" type="button" data-op="adicionar" data-cat="' + esc(g.cat) + '">+ Subcategoria</button></div>') +
    '</div>').join('') + '</div>';
  const v = $('#v-categorias');
  v.innerHTML = html;
  v.querySelectorAll('[data-tc]').forEach(b => b.addEventListener('click', () => { tipoCatTela = b.dataset.tc; telaCategorias(); }));
  const pedirNome = (titulo, rotulo, valor, extra, enviarCom) => {
    abrirPainel('<h3>' + esc(titulo) + '</h3><div class="field"><label class="label" for="pNome">' + esc(rotulo) + '</label><input class="input" id="pNome" autocomplete="off" value="' + esc(valor || '') + '"></div>' +
      (extra || '') + '<div class="err" id="pErr" role="alert"></div><div class="btns"><button class="btn sm" type="button" id="pOk">Salvar</button><button class="btn sm ghost" type="button" data-fechar>Cancelar</button></div>', s => {
      const i = s.querySelector('#pNome'); i.focus(); i.select();
      const ok = async () => {
        const nome = i.value.replace(/\s+/g, ' ').trim();
        if (!nome) { s.querySelector('#pErr').textContent = 'Digite o nome.'; return; }
        const b = s.querySelector('#pOk'); b.disabled = true;
        const deu = await enviarCom(nome, s);
        if (deu) { fecharPainel(); telaCategorias(); } else b.disabled = false;
      };
      s.querySelector('#pOk').addEventListener('click', ok);
      i.addEventListener('keydown', e => { if (e.key === 'Enter') ok(); });
    });
  };
  const env = corpo => enviar('categoria', Object.assign({ tipo: tipoCatTela }, corpo));
  v.querySelector('#cNova').addEventListener('click', () => pedirNome('Nova categoria de ' + tipoCatTela.toLowerCase(), 'Nome da categoria', '',
    '<div class="field"><label class="label" for="pSub">Primeira subcategoria (opcional)</label><input class="input" id="pSub" autocomplete="off"></div>',
    (nome, s) => env({ op: 'adicionar', cat: nome, sub: s.querySelector('#pSub').value })));
  v.querySelectorAll('[data-op]').forEach(b => b.addEventListener('click', () => {
    const cat = b.dataset.cat, sub = b.dataset.sub || '', op = b.dataset.op;
    if (op === 'adicionar') return pedirNome('Nova subcategoria em ' + cat, 'Nome da subcategoria', '', '', nome => env({ op: 'adicionar', cat: cat, sub: nome }));
    if (op === 'renomear') return pedirNome('Renomear ' + (sub ? 'subcategoria' : 'categoria'), 'Nome novo', sub || cat,
      '<div class="hint">Os lançamentos antigos com "' + esc(sub || cat) + '" passam a usar o nome novo.</div>',
      nome => env({ op: 'renomear', cat: cat, sub: sub, novo: nome }));
    env({ op: op, cat: cat, sub: sub }).then(ok => { if (ok) telaCategorias(); });
  }));
}

// ---------------------------------------------------------------- acesso
function extrairChave(t) {
  t = String(t || '').trim();
  const m = /[#?&]k=([A-Za-z0-9]+)/.exec(t);
  return m ? m[1] : (/^[A-Za-z0-9]{10,}$/.test(t) ? t : '');
}
$('#keySave').addEventListener('click', () => {
  const k = extrairChave($('#keyIn').value);
  if (!k) { $('#keyErr').textContent = 'Isso não parece um link de acesso ou chave.'; return; }
  chave = k; localStorage.setItem(K_CHAVE, k); $('#keyErr').textContent = '';
  aba = 'inicio'; carregar();
});
(function chaveDoEndereco() {
  const k = extrairChave(location.hash);
  if (k) {
    if (k !== chave) { localStorage.removeItem(K_DADOS); D = null; }
    chave = k; localStorage.setItem(K_CHAVE, k);
    history.replaceState(null, '', location.pathname + location.search);
  }
})();

document.querySelectorAll('nav.tabs button').forEach(b => b.addEventListener('click', () => {
  if (b.dataset.tab === 'lancar' && form && form.editando) form = null;
  irPara(b.dataset.tab);
}));
$('#reload').addEventListener('click', () => carregar());
$('#btnCats').addEventListener('click', () => irPara('categorias'));
window.addEventListener('online', () => carregar(true));
window.addEventListener('offline', () => { atualizarRede(); setSync(D ? 'Sem internet — mostrando dados de ' + D.geradoEm : 'Sem internet', true); render(); });
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && chave) carregar(true); });

if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js');
render();
carregar();
