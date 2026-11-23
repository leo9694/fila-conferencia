const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const fonte = fs.readFileSync(path.join(__dirname, '../frontend/analise-frete.js'), 'utf8');

function elemento(tag) {
  const eventos = {};
  return { tag, children: [], classList: { add() {}, toggle() {} }, setAttribute() {},
    addEventListener(nome, fn) { eventos[nome] = fn; }, click() { return eventos.click?.(); },
    appendChild(no) { this.children.push(no); }, append(...nos) { this.children.push(...nos); },
    prepend(no) { this.children.unshift(no); }, replaceChildren(...nos) { this.children = nos; },
    showModal() { this.open = true; },
    set textContent(v) { this.children = [String(v)]; },
    get textContent() { return this.children.map(n => typeof n === 'string' ? n : n.textContent).join(''); } };
}
function ambiente(fetch) {
  const elementos = new Map();
  const document = { getElementById(id) { if (!elementos.has(id)) elementos.set(id, elemento('div')); return elementos.get(id); },
    createElement: elemento, createTextNode: String, body: elemento('body') };
  const api = vm.runInNewContext(fonte.slice(0, fonte.indexOf('  function atualizarTextoTransportadoras()')) +
    'return { render, abrirDetalhesNota, consultarEntregaNota, abrirHistoricoEntrega }; }());', { document, fetch, AbortController });
  return { api, elementos, historico: () => document.body.children[0], corpo: () => document.getElementById('analise-frete-detalhes-corpo') };
}
const nota = { NUMNOTA: 123, NUNOTA: 456, CODTIPOPER: 35, DATA_PEDIDO: '2026-11-23', CODPARC: 1, CLIENTE: 'Cliente', VLRNOTA: 100, PESO: 1, QTDVOL: 1 };
const grupo = { ...nota, ctes: [], simulacoes: [] };
const aguardar = () => new Promise(r => setImmediate(r));

test('faixa mostra somente status e clique abre todas as ocorrências sem nova consulta', async () => {
  let chamadas = 0;
  const { api, corpo, historico } = ambiente(async () => {
    chamadas++;
    return { ok: true, json: async () => ({ status: 'ENTREGUE', disponibilidade: 'CONFIRMADO',
      confirmadoEm: '2026-11-23T14:00:00Z', previsaoEntrega: '2026-11-25', ocorrencias: [
        { titulo: 'EM TRANSITO', local: 'Cuiabá', dataHora: '2026-11-22T14:00:00Z', descricao: 'Transferência para destino' },
        { titulo: 'ENTREGA REALIZADA', local: 'Destino', dataHora: '2026-11-23T14:00:00Z', descricao: 'Recebida pelo cliente', confirmada: true }
      ] }) };
  });
  await api.consultarEntregaNota(nota);
  assert.equal(corpo().children[0].textContent, 'ENTREGUE');
  await corpo().children[0].children[0].click();
  assert(historico().open);
  assert.match(historico().textContent, /25\/11\/2026/);
  assert.match(historico().textContent, /EM TRANSITOCuiabá|CuiabáEM TRANSITO/);
  assert.match(historico().textContent, /Transferência para destino/);
  assert.match(historico().textContent, /Recebida pelo cliente/);
  assert.equal(chamadas, 1);
});

test('a grade não consulta rastreamento e abrir o painel consulta somente a nota clicada', async () => {
  const chamadas = [];
  const { api, corpo, elementos } = ambiente(async (url, opcoes) => {
    chamadas.push({ url, opcoes });
    return { ok: true, json: async () => ({ status: 'PENDENTE', disponibilidade: 'DESATIVADO' }) };
  });
  api.render([grupo]); assert.equal(chamadas.length, 0);
  api.abrirDetalhesNota(nota, grupo); await aguardar();
  assert.equal(chamadas.length, 1); assert.equal(chamadas[0].url, '/api/transporte/analise-frete/notas/456/rastreamento');
  assert.equal(chamadas[0].opcoes.method, 'POST');
  assert(elementos.get('analise-frete-detalhes-dialogo').open);
  assert.equal(corpo().children[0].textContent, 'PENDENTE');
});

test('mostra confirmação verde e conserva estado conhecido numa falha posterior', async () => {
  let falhar = false;
  const { api, corpo } = ambiente(async () => {
    if (falhar) throw new Error('offline');
    return { ok: true, json: async () => ({ status: 'ENTREGUE', confirmadoEm: '2026-11-23T14:00:00Z' }) };
  });
  await api.consultarEntregaNota(nota);
  assert.match(corpo().children[0].children[0].className, /is-entregue/);
  falhar = true; await api.consultarEntregaNota(nota);
  assert.equal(corpo().children[0].children[0].textContent, 'ENTREGUE');
});

test('a resposta de uma nota anterior não contamina o painel da próxima nota', async () => {
  let responder;
  const { api, corpo } = ambiente(async (url) => {
    if (url.includes('/456/')) return new Promise(r => { responder = r; });
    return { ok: true, json: async () => ({ status: 'PENDENTE', disponibilidade: 'SEM_CHAVE' }) };
  });
  const anterior = api.consultarEntregaNota(nota);
  await api.consultarEntregaNota({ ...nota, NUNOTA: 789 });
  responder({ ok: true, json: async () => ({ status: 'ENTREGUE', confirmadoEm: '2026-11-23T14:00:00Z' }) });
  await anterior;
  assert.equal(corpo().children[0].textContent, 'PENDENTE');
  assert(!corpo().children[0].textContent.includes('ENTREGUE'));
});

test('clique em confirmação antiga busca detalhes e mantém entrega numa falha', async () => {
  const chamadas = [];
  const { api, corpo, historico } = ambiente(async (url) => {
    chamadas.push(url);
    if (url.endsWith('/detalhes')) throw new Error('offline');
    return { ok: true, json: async () => ({ status: 'ENTREGUE', confirmadoEm: '2026-11-23T14:00:00Z', ocorrencias: null }) };
  });
  await api.consultarEntregaNota(nota);
  await corpo().children[0].children[0].click();
  assert.equal(chamadas[1], '/api/transporte/analise-frete/notas/456/rastreamento/detalhes');
  assert.match(historico().textContent, /ENTREGUE/);
  assert.match(historico().textContent, /informações salvas foram mantidas/);
});

test('resposta atrasada do histórico não substitui detalhes de outra nota', async () => {
  let responder;
  const { api, historico } = ambiente(async () => new Promise(r => { responder = r; }));
  const anterior = api.abrirHistoricoEntrega(nota, { status: 'ENTREGUE' });
  await api.abrirHistoricoEntrega({ ...nota, NUMNOTA: 999 }, { status: 'PENDENTE', ocorrencias: [] });
  responder({ ok: true, json: async () => ({ status: 'ENTREGUE', ocorrencias: [{ titulo: 'Antiga' }] }) });
  await anterior;
  assert.match(historico().textContent, /Entrega da nota 999/);
  assert(!historico().textContent.includes('Antiga'));
});
