const test = require('node:test');
const assert = require('node:assert/strict');
const { criarProvedorSsw } = require('../api/freteRastreamentoSsw');

// Sem emissor real. Apenas o numero sintetico da nota e o digito verificador importam.
const chave = '0'.repeat(25) + '000000123' + '0'.repeat(10);
const evento = (ocorrencia, dados = {}) => ({ ocorrencia, data_hora: '2026-12-08T17:29:13',
  cidade: 'PORTO VELHO / RO', dominio: 'RDT', filial: 'PVO', ...dados });
const resposta = (tracking, nota = '123') => JSON.stringify({ success: true, documento: {
  header: { nro_nf: nota }, tracking
} });
const consultar = (data, status = 200) => criarProvedorSsw({ homologado: true,
  transporte: async () => ({ status, data })
}).consultar(chave);

test('faz um único POST JSON para o endpoint oficial e lê o histórico em trânsito', async () => {
  const chamadas = [];
  const provedor = criarProvedorSsw({ homologado: true, transporte: async (req) => {
    chamadas.push(req);
    return { status: 200, data: resposta([
      evento('DOCUMENTO DE TRANSPORTE EMITIDO (71)', { descricao: 'Previsao de entrega: 14/12/26.' }),
      evento('SAIDA DE UNIDADE (05)')
    ]) };
  } });
  const r = await provedor.consultar(chave);
  assert.equal(chamadas.length, 1);
  const [req] = chamadas;
  assert.equal(req.url, 'https://ssw.inf.br/api/trackingdanfe');
  assert.equal(req.method, 'POST');
  assert.equal(req.headers['Content-Type'], 'application/json');
  assert.deepEqual(JSON.parse(req.body), { chave_nfe: chave });
  assert.equal(r.resultado, 'OK');
  assert.equal(r.previsaoEntrega, '2026-12-14');
  assert.deepEqual(r.ocorrencias.map((o) => [o.titulo, o.tipo, o.confirmada]), [
    ['DOCUMENTO DE TRANSPORTE EMITIDO', 'MOVIMENTACAO', false], ['SAIDA DE UNIDADE', 'MOVIMENTACAO', false]
  ]);
  assert.equal(r.ocorrencias[0].local, 'PORTO VELHO / RO · RDT PVO');
  assert.equal(r.ocorrencias[0].dataHora, '2026-12-08T17:29:13-04:00');
});

test('reconhece a entrega e prioriza sua data efetiva', async () => {
  const r = await consultar(resposta([evento('MERCADORIA ENTREGUE (01)', { data_hora_efetiva: '2026-12-08T15:33:11',
    descricao: 'Entrega realizada normalmente.', nome_recebedor: 'Dado que não vai para o histórico' })]));
  assert.equal(r.ocorrencias[0].confirmada, true);
  assert.equal(r.ocorrencias[0].tipo, 'ENTREGA_CONFIRMADA');
  assert.equal(r.ocorrencias[0].dataHora, '2026-12-08T15:33:11-04:00');
  assert.equal(r.ocorrencias[0].nome_recebedor, undefined);
});

test('evita confirmar previsão, entrega parcial, devolução ou comprovação cancelada', async () => {
  const r = await consultar(resposta([
    evento('ENTREGA REALIZADA PARCIALMENTE'), evento('EM ROTA DE ENTREGA'), evento('PREVISÃO DE ENTREGA'),
    evento('ENTREGA REALIZADA', { descricao: 'Devolvida ao remetente.' }), evento('TENTATIVA DE ENTREGA')
  ]));
  assert.ok(r.ocorrencias.every((o) => !o.confirmada));
  const anulada = await consultar(resposta([evento('MERCADORIA ENTREGUE (01)'), evento('CANCELAMENTO DA ENTREGA')]));
  assert.ok(anulada.ocorrencias.every((o) => !o.confirmada));
});

test('correlaciona o número da nota e rejeita respostas incompletas ou inválidas', async () => {
  assert.deepEqual(await consultar(resposta([evento('MERCADORIA ENTREGUE (01)')], 456)), { resultado: 'NAO_CORRELACIONADO' });
  assert.deepEqual(await consultar(resposta([null])), { resultado: 'FORMATO_ALTERADO' });
  assert.deepEqual(await consultar('<html>Resposta inválida</html>'), { resultado: 'FORMATO_ALTERADO' });
  const r = await consultar(resposta([evento('PREVISÃO DE ENTREGA', {
    data_hora: '2026-02-31T10:00:00', descricao: 'Previsão de entrega: 31/02/26.'
  })]));
  assert.equal(r.previsaoEntrega, null);
  assert.equal(r.ocorrencias[0].dataHora, null);
});

test('somente a ausência explícita na API gera estado sem rastreio', async () => {
  for (const message of ['Nenhum documento localizado', 'Documento não localizado.']) {
    assert.deepEqual(await consultar(JSON.stringify({ success: false, message })), { resultado: 'SEM_RASTREIO' });
  }
  assert.deepEqual(await consultar(JSON.stringify({ success: false, message: 'Usuário não encontrado' })), { resultado: 'FORMATO_ALTERADO' });
  assert.equal((await consultar(resposta([]))).resultado, 'OK');
});

test('respeita 403 e 429 e trata falhas temporárias sem repetir a chamada', async () => {
  for (const status of [403, 429, 503, 302]) {
    let chamadas = 0;
    const provedor = criarProvedorSsw({ homologado: true, transporte: async () => {
      chamadas++; return { status, data: '{"success": false, "message": "Nenhum documento localizado"}' };
    } });
    assert.equal((await provedor.consultar(chave)).resultado, [403, 429].includes(status) ? `HTTP_${status}` : 'INDISPONIVEL');
    assert.equal(chamadas, 1);
  }
  const provedor = criarProvedorSsw({ homologado: true, transporte: async () => { throw new Error('Falha na conexão'); } });
  assert.deepEqual(await provedor.consultar(chave), { resultado: 'INDISPONIVEL' });
});

test('provedor desligado e chave inválida não acessam o transporte', async () => {
  const transporte = () => assert.fail('Consulta não deveria chegar ao transporte');
  const desligado = criarProvedorSsw({ transporte });
  assert.equal(desligado.homologado, false);
  assert.deepEqual(await desligado.consultar(chave), { resultado: 'DESATIVADO' });
  await assert.rejects(criarProvedorSsw({ homologado: true, transporte }).consultar('invalida'), /CHAVE_INVALIDA/);
});
