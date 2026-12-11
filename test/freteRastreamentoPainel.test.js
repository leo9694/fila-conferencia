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
    'return { render, abrirDetalhesNota, abrirHistoricoEntrega }; }());', { document, fetch, AbortController });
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
  await api.abrirHistoricoEntrega(nota, { permitirAtualizar: true, aoAtualizar: (r) => status.push(r.statusRastreio) });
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

test('exibe status por nota agrupada e lê somente o histórico salvo ao clicar em Rastreio', async () => {
  const chamadas = [];
  const { api, faixa, historico, elementos } = ambiente(async (url, { method }) => {
    chamadas.push([url, method]);
    return { ok: true, json: async () => ({ statusRastreio: 'ENTREGUE', disponibilidade: 'CONFIRMADO',
      previsaoEntrega: '2026-11-25', ocorrencias: [{ titulo: 'Entrega confirmada', local: 'Cuiabá' }] }) };
  });
  const outraNota = { ...nota, NUNOTA: 789, rastreamento: 'EXPIRADO' };
  api.render([{ ...grupo, notasDetalhes: [{ ...nota, rastreamento: 'ENTREGUE' }, outraNota] }]);
  const linhas = elementos.get('analise-frete-linhas').children;
  assert.deepEqual(linhas.map((linha) => linha.children[1].textContent), ['Entregue', 'Expirado']);
  api.abrirDetalhesNota(nota, grupo);
  assert.equal(faixa().firstElementChild.textContent, 'Rastreio');
  assert.equal(chamadas.length, 0);
  await faixa().firstElementChild.click();
  assert.deepEqual(chamadas, [['/api/transporte/analise-frete/notas/456/rastreamento', 'GET']]);
  assert.equal(historico().firstElementChild.children[1].children[0].hidden, true);
  assert.match(historico().textContent, /Entregue.*25\/11\/2026.*Cuiabá.*Entrega confirmada/);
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

test('documentos fiscais abrem em nova aba usando a nota clicada e bonificação oferece DANFE e XML', async () => {
  const { api, elementos } = ambiente(async () => ({ ok: true, json: async () => ({ status: 'PENDENTE' }) }));
  const lerLinks = () => elementos.get('analise-frete-detalhes-corpo').firstElementChild.children[1].children
    .map(({ href, target }) => [href, target]);
  api.abrirDetalhesNota(nota, { ...grupo, NUNOTA: '456 · 789' });
  assert.deepEqual(lerLinks(), [
    ['/api/fila-conferencia/notas/456/documentos/danfe', '_blank'],
    ['/api/fila-conferencia/notas/456/documentos/xml', '_blank'],
    ['/api/fila-conferencia/notas/456/documentos/boleto', '_blank']
  ]);
  api.abrirDetalhesNota({ ...nota, NUNOTA: 789, CODTIPOPER: 10 }, grupo);
  assert.deepEqual(lerLinks(), [
    ['/api/fila-conferencia/notas/789/documentos/danfe', '_blank'],
    ['/api/fila-conferencia/notas/789/documentos/xml', '_blank']
  ]);
  await aguardar();
});

test('falha na leitura do histórico mantém o status de entrega exibido na grade', async () => {
  const { api, faixa, historico } = ambiente(async () => { throw new Error('offline'); });
  api.abrirDetalhesNota({ ...nota, rastreamento: 'ENTREGUE' }, grupo);
  await faixa().firstElementChild.click();
  assert.match(historico().textContent, /Entregue/);
  assert.match(historico().textContent, /Não foi possível carregar o histórico salvo/);
});

test('resposta atrasada do histórico não substitui detalhes de outra nota', async () => {
  let responder;
  const { api, historico } = ambiente(async (url) => url.includes('/456/') ? new Promise(r => { responder = r; })
    : { ok: true, json: async () => ({ statusRastreio: 'NAO_GERADO', ocorrencias: [] }) });
  const anterior = api.abrirHistoricoEntrega(nota);
  await api.abrirHistoricoEntrega({ ...nota, NUNOTA: 999, NUMNOTA: 999 });
  responder({ ok: true, json: async () => ({ status: 'ENTREGUE', ocorrencias: [{ titulo: 'Antiga' }] }) });
  await anterior;
  assert.match(historico().textContent, /Entrega da nota 999/);
  assert(!historico().textContent.includes('Antiga'));
});
