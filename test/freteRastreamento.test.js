const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { criarFreteRastreamentoStore, migrarEstado } = require('../api/freteRastreamentoStore');
const { chaveValida, aplicarResultado, criarRastreamentoFrete } = require('../api/freteRastreamento');

const baseChave = '5126111234567800019555001000000001112345678';
let soma = 0;
for (let i = 42, peso = 2; i >= 0; i--, peso = peso === 9 ? 2 : peso + 1) soma += Number(baseChave[i]) * peso;
const dv = 11 - soma % 11;
const chave = baseChave + (dv >= 10 ? 0 : dv);
const agora = () => new Date('2026-11-23T16:00:00Z');
const entrega = { resultado: 'OK', provedor: 'ssw', previsaoEntrega: '2026-11-25',
  ocorrencias: [{ tipo: 'ENTREGA_CONFIRMADA', confirmada: true, dataHora: '2026-11-23T10:00:00-04:00' }] };

async function ambiente(t, provedor) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'rastreio-frete-test-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const arquivo = path.join(dir, 'estado.json');
  const store = criarFreteRastreamentoStore({ arquivo });
  return { arquivo, store, servico: criarRastreamentoFrete({ store, provedor, agora }) };
}

test('migração local é idempotente e não cria confirmação para registros ausentes', async (t) => {
  const { store, arquivo } = await ambiente(t);
  await store.migrar(); await store.migrar();
  assert.deepEqual(JSON.parse(await fs.readFile(arquivo)), { versao: 1, fretes: {} });
  assert.throws(() => migrarEstado({ versao: 2 }), /SCHEMA/);
  assert.throws(() => migrarEstado({ versao: 1, fretes: { x: { status: 'ENTREGUE' } }, agendamentos: {} }), /EVIDENCIA/);
});

test('aceita somente chave NF-e de 44 dígitos com verificador válido', () => {
  assert.equal(chave.length, 44); assert(chaveValida(chave));
  for (const valor of ['1'.repeat(44), 'abc', chave.slice(0, 43), chave.slice(0, 43) + ((Number(chave[43]) + 1) % 10)]) assert(!chaveValida(valor));
});

test('previsão, trânsito, entrega parcial e dados inválidos não confirmam entrega', () => {
  for (const resultado of [
    { resultado: 'OK', previsaoEntrega: '2026-11-25', ocorrencias: [{ tipo: 'MOVIMENTACAO', descricao: 'Em rota de entrega' }] },
    { ...entrega, ocorrencias: [{ ...entrega.ocorrencias[0], confirmada: false }] },
    { ...entrega, ocorrencias: [{ ...entrega.ocorrencias[0], dataHora: '2027-01-01T10:00:00Z' }] },
    { ...entrega, ocorrencias: [{ ...entrega.ocorrencias[0], dataHora: '2026-02-31T10:00:00Z' }] },
    { ...entrega, resultado: 'HTTP_403' }
  ]) assert.equal(aplicarResultado(null, resultado, agora().toISOString()).status, 'PENDENTE');
});

test('entrega exige ocorrência inequívoca datada e nunca regride após falha', () => {
  const confirmado = aplicarResultado(null, entrega, agora().toISOString());
  assert.equal(confirmado.status, 'ENTREGUE');
  assert.equal(confirmado.confirmadoEm, '2026-11-23T14:00:00.000Z');
  const falhou = aplicarResultado(confirmado, { resultado: 'HTTP_403' }, agora().toISOString());
  assert.equal(falhou.status, 'ENTREGUE'); assert.equal(falhou.confirmadoEm, confirmado.confirmadoEm);
});

test('provedor desativado não é chamado e consulta apenas a nota solicitada', async (t) => {
  const { servico, store } = await ambiente(t, { id: 'ssw', homologado: false, consultar() { assert.fail('Acesso externo proibido'); } });
  const queries = [];
  const resultado = await servico.consultarNota(123, async (sql) => { queries.push(sql); return [{ CHAVENFE: chave }]; });
  assert.equal(resultado.status, 'PENDENTE'); assert.equal(resultado.disponibilidade, 'DESATIVADO');
  assert.equal(queries.length, 1); assert.match(queries[0], /C.NUNOTA=123/);
  assert.deepEqual((await store.ler()).fretes, {});
  assert(!JSON.stringify(resultado).includes(chave));
  await assert.rejects(servico.consultarNota('1 OR 1=1', () => assert.fail()), /inválida/);
});

test('nota sem NF-e válida fica pendente e nota inexistente retorna 404', async (t) => {
  const { servico } = await ambiente(t);
  assert.equal((await servico.consultarNota(1, async () => [{ CHAVENFE: null }])).disponibilidade, 'SEM_CHAVE');
  await assert.rejects(servico.consultarNota(1, async () => []), { statusCode: 404 });
});

test('deduplica consultas entre instâncias e reutiliza resultado por cinco minutos', async (t) => {
  let concluir; let chamadas = 0;
  const provedor = { id: 'ssw', homologado: true, consultar() { chamadas++; return new Promise(r => { concluir = r; }); } };
  const { store, servico, arquivo } = await ambiente(t, provedor);
  const segunda = criarRastreamentoFrete({ store: criarFreteRastreamentoStore({ arquivo }), provedor, agora });
  const primeira = servico.consultar(chave);
  while (!concluir) await new Promise(r => setTimeout(r, 5));
  await segunda.consultar(chave);
  concluir({ resultado: 'OK', ocorrencias: [] }); await primeira;
  await segunda.consultar(chave);
  assert.equal(chamadas, 1); assert.equal((await store.ler()).fretes[chave].status, 'PENDENTE');
});

test('consulta entregue persiste e não consulta novamente nem se a integração estiver desativada', async (t) => {
  let chamadas = 0;
  const { servico, store } = await ambiente(t, { id: 'ssw', homologado: true, consultar: async () => { chamadas++; return entrega; } });
  await servico.consultar(chave); await servico.consultar(chave);
  assert.equal(chamadas, 1);
  const desligado = criarRastreamentoFrete({ store, provedor: { homologado: false }, agora });
  const resultado = await desligado.consultarNota(1, async () => [{ CHAVENFE: chave }]);
  assert.equal(resultado.status, 'ENTREGUE'); assert.equal(resultado.disponibilidade, 'CONFIRMADO');
});

test('falhas são persistidas por código seguro sem vazar HTML ou segredo', async (t) => {
  const { servico, store } = await ambiente(t, { id: 'ssw', homologado: true, consultar: async () => { throw new Error('cookie=segredo'); } });
  await servico.consultar(chave);
  const salvo = (await store.ler()).fretes[chave];
  assert.equal(salvo.status, 'PENDENTE'); assert.equal(salvo.resultadoUltimaConsulta, 'INDISPONIVEL');
  assert(!JSON.stringify(salvo).includes('segredo')); assert.equal(salvo.consultando, undefined);
});

test('persiste cada atualização ordenada com unidade, descrição e data original', () => {
  const resultado = aplicarResultado(null, { ...entrega, ocorrencias: [
    { ...entrega.ocorrencias[0], titulo: 'ENTREGA REALIZADA', local: 'Destino', descricao: 'Recebido pelo cliente' },
    { tipo: 'MOVIMENTACAO', titulo: 'EM TRANSITO', local: 'Origem', descricao: 'Transferência', dataHora: '2026-11-22T10:00:00-04:00' },
    { tipo: 'MOVIMENTACAO', titulo: 'REGISTRO', dataHoraTexto: 'Data não informada' }
  ] }, agora().toISOString());
  assert.equal(resultado.ocorrencias.length, 3);
  assert.equal(resultado.ocorrencias[0].local, 'Origem');
  assert.equal(resultado.ocorrencias[1].descricao, 'Recebido pelo cliente');
  assert.equal(resultado.ocorrencias[2].dataHoraTexto, 'Data não informada');
  const falha = aplicarResultado(resultado, { resultado: 'HTTP_403' }, agora().toISOString());
  assert.deepEqual(falha.ocorrencias, resultado.ocorrencias);
});

test('confirmação antiga só recupera histórico no clique explícito e não repete consulta', async (t) => {
  let chamadas = 0;
  const { servico, store } = await ambiente(t, { id: 'ssw', homologado: true, consultar: async () => { chamadas++; return entrega; } });
  const antigo = aplicarResultado(null, entrega, agora().toISOString());
  delete antigo.ocorrencias;
  await store.transacao(estado => { estado.fretes[chave] = antigo; });
  const query = async () => [{ CHAVENFE: chave }];
  await servico.consultarNota(1, query);
  assert.equal(chamadas, 0);
  const r = await servico.consultarNota(1, query, { historico: true });
  assert.equal(r.ocorrencias.length, 1);
  assert.equal(r.confirmadoEm, antigo.confirmadoEm);
  assert(!JSON.stringify(r).includes(chave));
  await servico.consultarNota(1, query, { historico: true });
  assert.equal(chamadas, 1);
});

test('falha ao recuperar histórico antigo mantém confirmação e limita novas tentativas', async (t) => {
  let chamadas = 0;
  const { servico, store } = await ambiente(t, { id: 'ssw', homologado: true, consultar: async () => { chamadas++; return { resultado: 'HTTP_403' }; } });
  const antigo = aplicarResultado(null, entrega, agora().toISOString());
  delete antigo.ocorrencias;
  await store.transacao(estado => { estado.fretes[chave] = antigo; });
  await servico.consultar(chave, { historico: true });
  await servico.consultar(chave, { historico: true });
  assert.equal(chamadas, 1);
  const salvo = (await store.ler()).fretes[chave];
  assert.equal(salvo.status, 'ENTREGUE');
  assert.equal(salvo.confirmadoEm, antigo.confirmadoEm);
});
