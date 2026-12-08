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
    get firstElementChild() { return this.children[0]; },
    set textContent(v) { this.children = [String(v)]; },
    get textContent() { return this.children.map(n => typeof n === 'string' ? n : n.textContent).join(''); } };
}
function ambiente(fetch) {
  const elementos = new Map();
  const document = { getElementById(id) { if (!elementos.has(id)) elementos.set(id, elemento('div')); return elementos.get(id); },
    createElement: elemento, createTextNode: String, body: elemento('body') };
  const api = vm.runInNewContext(fonte.slice(0, fonte.indexOf('  function atualizarTextoTransportadoras()')) +
    'return { render, abrirDetalhesNota, consultarEntregaNota, abrirHistoricoEntrega }; }());', { document, fetch, AbortController });
  return { api, elementos, historico: () => document.body.children[0], faixa: () => document.getElementById('analise-frete-detalhes-entrega') };
}
const nota = { NUMNOTA: 123, NUNOTA: 456, CODTIPOPER: 35, DATA_PEDIDO: '2026-11-23', CODPARC: 1, CLIENTE: 'Cliente', VLRNOTA: 100, PESO: 1, QTDVOL: 1 };

test('painel da definição carrega o histórico salvo e só atualiza após o clique', async () => {
  const chamadas = [];
  const ultimaConsultaEm = '2026-12-08T16:00:00Z';
  const { api, historico } = ambiente(async (url, opcoes) => {
    chamadas.push([url, opcoes.method]);
    return { ok: true, json: async () => opcoes.method === 'GET'
      ? { statusRastreio: 'EM_ANDAMENTO', ultimaConsultaEm, ocorrencias: [{ titulo: 'Em rota' }] }
      : { statusRastreio: 'ENTREGUE', ultimaConsultaEm, disponibilidade: 'CONFIRMADO', ocorrencias: [{ titulo: 'Entrega confirmada' }] } };
  });
  const status = [];
  await api.abrirHistoricoEntrega(nota, null, { somenteSalvo: true, aoAtualizar: (r) => status.push(r.statusRastreio) });
  const [atualizar, fechar] = historico().firstElementChild.children[1].children;
  assert.equal(fechar.textContent, 'Fechar');
  assert.equal(atualizar.textContent, 'Atualizar rastreio');
  assert.equal(atualizar.hidden, false);
  assert.deepEqual(chamadas.map(([, metodo]) => metodo), ['GET']);
  assert.match(historico().textContent, /Em andamento.*Em rota/);
  const titulo = historico().firstElementChild.firstElementChild;
  const consulta = titulo.children[1];
  assert.equal(consulta.dateTime, ultimaConsultaEm);
  assert.equal(consulta.className, 'frete-entrega-ultima-consulta');
  assert.match(consulta.textContent, /Última consulta 08\/12\/2026/);
  await atualizar.click();
  assert.deepEqual(chamadas.map(([, metodo]) => metodo), ['GET', 'POST']);
  assert.ok(chamadas.every(([url]) => url.endsWith('/456/rastreamento')));
  assert.deepEqual(status, ['EM_ANDAMENTO', 'ENTREGUE']);
  assert.equal(atualizar.disabled, true);
  assert.equal(titulo.textContent, 'Entrega da nota 123');
  assert.match(historico().textContent, /Entregue.*Entrega confirmada/);
});
const grupo = { ...nota, ctes: [], simulacoes: [] };
const aguardar = () => new Promise(r => setImmediate(r));

test('faixa mostra somente status e clique abre todas as ocorrências sem nova consulta', async () => {
  let chamadas = 0;
  const { api, faixa, historico } = ambiente(async () => {
    chamadas++;
    return { ok: true, json: async () => ({ status: 'ENTREGUE', disponibilidade: 'CONFIRMADO',
      confirmadoEm: '2026-11-23T14:00:00Z', previsaoEntrega: '2026-11-25', ocorrencias: [
        { titulo: 'EM TRANSITO', local: 'Cuiabá', dataHora: '2026-11-22T14:00:00Z', descricao: 'Transferência para destino' },
        { titulo: 'ENTREGA REALIZADA', local: 'Destino', dataHora: '2026-11-23T14:00:00Z', descricao: 'Recebida pelo cliente', confirmada: true }
      ] }) };
  });
  await api.consultarEntregaNota(nota);
  assert.equal(faixa().children[0].textContent, 'ENTREGUE');
  await faixa().children[0].children[0].click();
  assert(historico().open);
  assert.match(historico().textContent, /25\/11\/2026/);
  assert.match(historico().textContent, /EM TRANSITOCuiabá|CuiabáEM TRANSITO/);
  assert.match(historico().textContent, /Transferência para destino/);
  assert.match(historico().textContent, /Recebida pelo cliente/);
  assert.equal(chamadas, 1);
});

test('a grade não consulta rastreamento e abrir o painel consulta somente a nota clicada', async () => {
  const chamadas = [];
  const { api, faixa, elementos } = ambiente(async (url, opcoes) => {
    chamadas.push({ url, opcoes });
    return { ok: true, json: async () => ({ status: 'PENDENTE', disponibilidade: 'DESATIVADO' }) };
  });
  api.render([grupo]); assert.equal(chamadas.length, 0);
  api.abrirDetalhesNota(nota, grupo); await aguardar();
  assert.equal(chamadas.length, 1); assert.equal(chamadas[0].url, '/api/transporte/analise-frete/notas/456/rastreamento');
  assert.equal(chamadas[0].opcoes.method, 'POST');
  assert(elementos.get('analise-frete-detalhes-dialogo').open);
  assert.equal(faixa().children[0].textContent, 'PENDENTE');
});

test('mostra confirmação verde e conserva estado conhecido numa falha posterior', async () => {
  let falhar = false;
  const { api, faixa } = ambiente(async () => {
    if (falhar) throw new Error('offline');
    return { ok: true, json: async () => ({ status: 'ENTREGUE', confirmadoEm: '2026-11-23T14:00:00Z' }) };
  });
  await api.consultarEntregaNota(nota);
  assert.match(faixa().children[0].children[0].className, /is-entregue/);
  falhar = true; await api.consultarEntregaNota(nota);
  assert.equal(faixa().children[0].children[0].textContent, 'ENTREGUE');
});

test('painel agrupa simulações e mantém ações junto dos documentos correspondentes', async () => {
  const { api, elementos } = ambiente(async () => ({ ok: true, json: async () => ({ status: 'PENDENTE' }) }));
  const chave = '1'.repeat(44);
  api.abrirDetalhesNota({ ...nota, CODEMP: 1, ORDEMCARGA: 123 }, {
    ...grupo, real: 60, ctes: [{ NUM_CTE: 555, CHAVEACESSO: chave, STATUS_IMPORTACAO: 2 }],
    simulacoes: [{ tabela: 'Tabela A', valor: 40 }, { tabela: 'Tabela B', valor: 50 }]
  });
  await aguardar();
  const corpo = elementos.get('analise-frete-detalhes-corpo');
  const [, transporte, simulacao, documento] = corpo.children;
  assert.equal((corpo.textContent.match(/Frete real/g) || []).length, 1);
  assert.equal((corpo.textContent.match(/Simulação de frete/g) || []).length, 1);
  assert.match(simulacao.textContent, /Tabela A.*Tabela B/);
  assert.match(transporte.firstElementChild.children[1].href, /romaneio\/123\/pdf/);
  assert.match(documento.firstElementChild.children[1].children[1].href, /ctes\/1{44}\/visualizar/);
});

test('painel põe os adicionais em colunas com o link do próprio CT-e no topo', async () => {
  const { api, elementos } = ambiente(async () => ({ ok: true, json: async () => ({ status: 'PENDENTE' }) }));
  const adicionais = ['TDE', 'TDA'].map((tipo, i) => ({
    NUM_CTE: 601 + i, CHAVEACESSO: String(2 + i).repeat(44), tipos: [tipo], FRETE_CTE_TOTAL: 200 + i
  }));
  api.abrirDetalhesNota({ ...nota, adicionais }, {
    ...grupo, ctes: [{ NUM_CTE: 600, CHAVEACESSO: '1'.repeat(44) }]
  });
  await aguardar();
  const [, , , principal, colunas] = elementos.get('analise-frete-detalhes-corpo').children;
  assert.match(principal.firstElementChild.textContent, /CT-e 600/);
  assert.equal(colunas.className, 'analise-frete-ctes-adicionais');
  assert.equal(colunas.children.length, 2);
  for (const [i, card] of colunas.children.entries()) {
    const [titulo, acoes] = card.firstElementChild.children;
    assert.equal(titulo.textContent, `CT-e ${adicionais[i].NUM_CTE} · ${adicionais[i].tipos[0]}`);
    assert.equal(acoes.children[0].href, `/api/transporte/analise-frete/ctes/${adicionais[i].CHAVEACESSO}/visualizar`);
    assert.equal(acoes.children[0].target, '_blank');
  }
});

test('documentos fiscais abrem em nova aba usando a nota clicada e bonificação só oferece o DANFE', async () => {
  const { api, elementos } = ambiente(async () => ({ ok: true, json: async () => ({ status: 'PENDENTE' }) }));
  const lerLinks = () => elementos.get('analise-frete-detalhes-corpo').firstElementChild.children[1].children
    .map(({ href, target }) => [href, target]);
  api.abrirDetalhesNota(nota, { ...grupo, NUNOTA: '456 · 789' });
  assert.deepEqual(lerLinks(), [
    ['/api/fila-conferencia/notas/456/documentos/danfe', '_blank'],
    ['/api/fila-conferencia/notas/456/documentos/boleto', '_blank']
  ]);
  api.abrirDetalhesNota({ ...nota, NUNOTA: 789, CODTIPOPER: 10 }, grupo);
  assert.deepEqual(lerLinks(), [['/api/fila-conferencia/notas/789/documentos/danfe', '_blank']]);
  await aguardar();
});

test('a resposta de uma nota anterior não contamina o painel da próxima nota', async () => {
  let responder;
  const { api, faixa } = ambiente(async (url) => {
    if (url.includes('/456/')) return new Promise(r => { responder = r; });
    return { ok: true, json: async () => ({ status: 'PENDENTE', disponibilidade: 'SEM_CHAVE' }) };
  });
  const anterior = api.consultarEntregaNota(nota);
  await api.consultarEntregaNota({ ...nota, NUNOTA: 789 });
  responder({ ok: true, json: async () => ({ status: 'ENTREGUE', confirmadoEm: '2026-11-23T14:00:00Z' }) });
  await anterior;
  assert.equal(faixa().children[0].textContent, 'PENDENTE');
  assert(!faixa().children[0].textContent.includes('ENTREGUE'));
});

test('clique em confirmação antiga busca detalhes e mantém entrega numa falha', async () => {
  const chamadas = [];
  const { api, faixa, historico } = ambiente(async (url) => {
    chamadas.push(url);
    if (url.endsWith('/detalhes')) throw new Error('offline');
    return { ok: true, json: async () => ({ status: 'ENTREGUE', confirmadoEm: '2026-11-23T14:00:00Z', ocorrencias: null }) };
  });
  await api.consultarEntregaNota(nota);
  await faixa().children[0].children[0].click();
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
