const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { criarFreteRastreamentoStore, migrarEstado } = require('../api/freteRastreamentoStore');
const { chaveValida, aplicarResultado, criarRastreamentoFrete, statusGrade, statusRastreioNota } = require('../api/freteRastreamento');

const baseChave = '5126111234567800019555001000000001112345678';
let soma = 0;
for (let i = 42, peso = 2; i >= 0; i--, peso = peso === 9 ? 2 : peso + 1) soma += Number(baseChave[i]) * peso;
const dv = 11 - soma % 11;
const chave = baseChave + (dv >= 10 ? 0 : dv);
const agora = () => new Date('2026-11-23T16:00:00Z');
const entrega = { resultado: 'OK', provedor: 'ssw', previsaoEntrega: '2026-11-25',
  ocorrencias: [{ tipo: 'ENTREGA_CONFIRMADA', confirmada: true, dataHora: '2026-11-23T10:00:00-04:00' }] };

test('separa entrega própria, espera por rastreio e ausência de chave da NF-e', () => {
  const nota = { CHAVE_RASTREIO: chave, DATA_RASTREIO: '2026-11-22' };
  assert.equal(statusRastreioNota(nota, { resultadoUltimaConsulta: 'SEM_RASTREIO' }), 'AGUARDANDO_RASTREIO');
  assert.equal(statusRastreioNota({ ...nota, CHAVE_RASTREIO: null }), 'SEM_CHAVE_NFE');
  assert.equal(statusRastreioNota({ ...nota, ENTREGA_PROPRIA: '1', CHAVE_RASTREIO: null }), 'NAO_GERADO');
  assert.equal(statusRastreioNota({ ...nota, ENTREGA_PROPRIA: 1 }, { status: 'ENTREGUE' }), 'ENTREGUE');
});

async function ambiente(t, provedor) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'rastreio-frete-test-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const arquivo = path.join(dir, 'estado.json');
  const store = criarFreteRastreamentoStore({ arquivo });
  return { arquivo, store, servico: criarRastreamentoFrete({ store, provedor, agora }) };
}

test('consulta individual de entrega própria preserva o banco e evita chamar a SSW', async (t) => {
  const { store, servico } = await ambiente(t, {
    homologado: true, consultar() { assert.fail('Entrega própria não deve chamar a SSW'); }
  });
  const executar = async (sql) => {
    assert.match(sql, /COALESCE\(NULLIF\(ORD.CODPARCTRANSP,0\),C.CODPARCTRANSP\)/);
    return [{ CHAVENFE: chave, DATA_RASTREIO: '2026-11-22', ENTREGA_PROPRIA: 1 }];
  };
  const semHistorico = await servico.consultarNota(123, executar);
  assert.equal(semHistorico.statusRastreio, 'NAO_GERADO');
  assert.equal(semHistorico.disponibilidade, 'ENTREGA_PROPRIA');
  assert.equal(await store.lerRegistro(chave), undefined);
  await store.alterarRegistro(chave, () => aplicarResultado(null, entrega, agora().toISOString(), '2026-11-22'));
  assert.equal((await servico.consultarNota(123, executar)).statusRastreio, 'ENTREGUE');
});

test('distingue ocorrências em aberto de desfechos confirmados no histórico salvo', () => {
  const dataNota = '2026-11-15';
  for (const [descricao, esperado] of [
    ['MERCADORIA AVARIADA', 'AVARIA'],
    ['AVARIA TOTAL', 'AVARIA'],
    ['Mercadoria em rota de devolução', 'EM_DEVOLUCAO'],
    ['MERCADORIA DEVOLVIDA AO REMETENTE', 'DEVOLVIDO'],
    ['Transporte encerrado por avaria', 'FINALIZADO_AVARIA'],
    ['Transporte finalizado sem entrega', 'ENCERRADO_SEM_ENTREGA'],
    ['Devolução autorizada', 'EM_DEVOLUCAO'],
    ['MERCAD EM DEVOLUCAO EM OUTRA OPERACAO', 'EM_DEVOLUCAO'],
    ['MERCADORIA INDENIZADA', 'INDENIZADO'],
    ['MERCADORIA EM CONFERENCIA NO CLIENTE', 'EM_CONFERENCIA'],
    ['RECEBEDOR RECUSA/NAO PODE RECEBER MERCADORIA', 'ENTREGA_NAO_RECEBIDA'],
    ['Devolução concluída parcialmente', 'EM_ANDAMENTO'],
    ['Mercadoria devolvida ao remetente — não confirmada', 'EM_ANDAMENTO'],
    ['Não constatada avaria', 'EM_ANDAMENTO']
  ]) {
    assert.equal(statusGrade({ status: 'PENDENTE', ultimaOcorrencia: { descricao } }, dataNota), esperado, descricao);
  }
  const salvo = aplicarResultado(null, { resultado: 'OK', ocorrencias: [{
    tipo: 'MOVIMENTACAO', titulo: 'Ocorrência registrada', descricao: 'Devolução entregue ao remetente',
    dataHora: '2026-11-23T10:00:00-04:00'
  }] }, agora().toISOString(), dataNota);
  assert.equal(statusGrade(salvo, dataNota), 'DEVOLVIDO');
  assert.equal(salvo.confirmadoEm, null);
  assert.equal(statusGrade({ ...salvo, status: 'ENTREGUE' }, dataNota), 'ENTREGUE');
});

test('recupera entrega com ressalva de históricos antigos, respeita cancelamento e não confirma entrega parcial genérica', async (t) => {
  const { store, servico } = await ambiente(t, { homologado: true, consultar() { assert.fail('A leitura não deve chamar a SSW'); } });
  const dataNota = '2026-11-12';
  const baixa = { titulo: 'ENTREGA REALIZADA COM RESSALVA', descricao: 'ENTREGA EFETUADA PARCIAL/RESSALVA EM 21/11/26.',
    dataHora: '2026-11-21T14:38:51-04:00', confirmada: false };
  const posterior = { titulo: 'PENDENCIA SOLUCIONADA', dataHora: '2026-11-22T10:00:00-04:00' };
  const registro = { status: 'PENDENTE', ultimaConsultaEm: agora().toISOString(), ocorrencias: [baixa, posterior] };
  await store.alterarRegistro(chave, () => registro);
  const r = await servico.consultarNota(123, async () => [{ CHAVENFE: chave, DATA_RASTREIO: dataNota }], { somenteSalvo: true });
  assert.equal(r.statusRastreio, 'ENTREGUE');
  assert.equal(r.confirmadoEm, baixa.dataHora);
  assert.equal(r.desfechoEm, baixa.dataHora);
  assert.equal(r.ocorrencias[0].titulo, 'ENTREGA REALIZADA COM RESSALVA');
  assert.equal(statusGrade({ ...registro, ocorrencias: [baixa, { ...posterior, titulo: 'CANCELAMENTO DA ENTREGA' }] }, dataNota), 'EM_ANDAMENTO');
  assert.equal(statusGrade({ ...registro, ocorrencias: [{ ...baixa, titulo: 'ENTREGA REALIZADA PARCIALMENTE' }] }, dataNota), 'EM_ANDAMENTO');
  assert.equal(statusGrade({ ...registro, ocorrencias: [{ ...baixa, descricao: 'ENTREGA NAO CONFIRMADA' }] }, dataNota), 'EM_ANDAMENTO');
});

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

test('consulta somente o rastreamento salvo ao abrir o painel da definição', async (t) => {
  const { store, servico } = await ambiente(t, {
    homologado: true, consultar() { assert.fail('A leitura do histórico salvo não consulta a SSW'); }
  });
  await store.alterarRegistro(chave, () => ({ status: 'PENDENTE', ocorrencias: [{ titulo: 'Em rota' }] }));
  const resultado = await servico.consultarNota(123, async () => [{ CHAVENFE: chave }], { somenteSalvo: true });
  assert.equal(resultado.statusRastreio, 'EM_ANDAMENTO');
  assert.equal(resultado.ocorrencias[0].titulo, 'Em rota');
  assert.equal(resultado.disponibilidade, 'ATIVO');
  assert(!JSON.stringify(resultado).includes(chave));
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

test('confirmação antiga sem histórico não consulta a SSW nem ao abrir os detalhes', async (t) => {
  let chamadas = 0;
  const { servico, store } = await ambiente(t, { id: 'ssw', homologado: true, consultar: async () => { chamadas++; return entrega; } });
  const antigo = aplicarResultado(null, entrega, agora().toISOString());
  delete antigo.ocorrencias;
  await store.transacao(estado => { estado.fretes[chave] = antigo; });
  const query = async () => [{ CHAVENFE: chave }];
  await servico.consultarNota(1, query);
  assert.equal(chamadas, 0);
  const r = await servico.consultarNota(1, query, { historico: true });
  assert.deepEqual(r.ocorrencias, []);
  assert.equal(r.confirmadoEm, antigo.confirmadoEm);
  assert(!JSON.stringify(r).includes(chave));
  await servico.consultarNota(1, query, { historico: true });
  assert.equal(chamadas, 0);
});

test('ausência explícita em nota com mais de dois meses é persistida como expirada', async (t) => {
  let chamadas = 0;
  const provedor = { id: 'ssw', homologado: true, consultar: async () => { chamadas++; return { resultado: 'SEM_RASTREIO' }; } };
  const { servico, arquivo } = await ambiente(t, provedor);
  const lerNota = async () => [{ CHAVENFE: chave, DATA_RASTREIO: '2026-09-22' }];
  const primeiro = await servico.consultarNota(1, lerNota);
  const reiniciado = criarRastreamentoFrete({ store: criarFreteRastreamentoStore({ arquivo }), provedor,
    agora: () => new Date('2026-12-01T16:00:00Z') });
  const segundo = await reiniciado.consultarNota(1, lerNota);
  assert.deepEqual(segundo, primeiro);
  assert.equal(segundo.disponibilidade, 'EXPIRADO');
  assert.equal(chamadas, 1);
});

test('ausência em nota recente ou com exatamente dois meses permite consultar novamente', async (t) => {
  const sem = { resultado: 'SEM_RASTREIO' };
  let minuto = 0;
  const { store } = await ambiente(t);
  const respostas = [sem, { resultado: 'OK', ocorrencias: [{ tipo: 'MOVIMENTACAO' }] }];
  const servico = criarRastreamentoFrete({ store, provedor: { id: 'ssw', homologado: true, consultar: async () => respostas.shift() },
    agora: () => new Date(Date.parse(agora()) + minuto * 60_000) });
  assert.equal(statusGrade(await servico.consultar(chave, '2026-11-22')), 'NAO_GERADO');
  minuto = 6;
  assert.equal(statusGrade(await servico.consultar(chave, '2026-11-22')), 'EM_ANDAMENTO');
  assert.equal(statusGrade(aplicarResultado(null, sem, '2026-04-30T16:00:00Z', '2026-02-28'), '2026-02-28'), 'NAO_GERADO');
  assert.equal(statusGrade(aplicarResultado(null, sem, '2026-04-30T16:00:00Z', '2026-02-27'), '2026-02-27'), 'EXPIRADO');
  assert.equal(statusGrade(aplicarResultado(null, { resultado: 'HTTP_403' }, agora().toISOString(), '2026-09-01')), 'NAO_GERADO');
});

test('usa o dia de início do lote mesmo quando a resposta chega no dia seguinte em Cuiabá', () => {
  const sem = { resultado: 'SEM_RASTREIO' };
  const depoisDaMeiaNoite = '2026-12-09T04:01:00Z';
  assert.equal(statusGrade(aplicarResultado(null, sem, depoisDaMeiaNoite, '2026-10-08', '2026-12-08'), '2026-10-08'), 'NAO_GERADO');
  assert.equal(statusGrade(aplicarResultado(null, sem, depoisDaMeiaNoite, '2026-10-07', '2026-12-08'), '2026-10-07'), 'EXPIRADO');
});

test('reabre expiração prematura do prazo anterior, preservando a válida', async (t) => {
  let chamadas = 0;
  const { store, servico } = await ambiente(t, { id: 'ssw', homologado: true, consultar: async () => {
    chamadas++;
    return entrega;
  } });
  const expiradoEm = '2026-10-15T16:00:00Z';
  await store.alterarRegistro(chave, () => ({ status: 'PENDENTE', expiradoEm, ultimaConsultaEm: expiradoEm,
    resultadoUltimaConsulta: 'SEM_RASTREIO' }));
  const ler = (DATA_RASTREIO) => servico.consultarNota(1, async () => [{ CHAVENFE: chave, DATA_RASTREIO }], { somenteSalvo: true });
  assert.equal((await ler('2026-08-14')).statusRastreio, 'EXPIRADO');
  assert.equal((await ler('2026-09-10')).statusRastreio, 'AGUARDANDO_RASTREIO');
  assert.equal(chamadas, 0);
  const consultado = await servico.consultar(chave, '2026-09-10');
  assert.equal(chamadas, 1);
  assert.equal(consultado.status, 'ENTREGUE');
  assert.equal(consultado.expiradoEm, undefined);
});

test('falha temporária mantém histórico e pode ser seguida de entrega definitiva', async (t) => {
  const respostas = [
    { resultado: 'OK', ocorrencias: [{ tipo: 'MOVIMENTACAO', titulo: 'EM TRANSITO' }] },
    { resultado: 'HTTP_403' },
    entrega
  ];
  const { store } = await ambiente(t);
  let minuto = 0;
  const provedor = { id: 'ssw', homologado: true, consultar: async () => respostas.shift() };
  const servico = criarRastreamentoFrete({ store, provedor, agora: () => new Date(Date.parse(agora()) + minuto * 60_000) });
  assert.equal((await servico.consultar(chave)).status, 'PENDENTE');
  minuto = 6;
  const falhou = await servico.consultar(chave);
  assert.equal(falhou.resultadoUltimaConsulta, 'HTTP_403');
  assert.equal(falhou.ocorrencias[0].titulo, 'EM TRANSITO');
  minuto = 12;
  assert.equal((await servico.consultar(chave)).status, 'ENTREGUE');
  minuto = 30;
  assert.equal((await servico.consultar(chave)).resultadoUltimaConsulta, 'OK');
});

test('uma reserva interrompida expira e pode ser recuperada', async (t) => {
  const { store, servico } = await ambiente(t, { id: 'ssw', homologado: true, consultar: async () => entrega });
  await store.transacao(estado => {
    estado.fretes[chave] = { status: 'PENDENTE', consultaId: 'reserva-antiga', consultaAte: '2026-11-23T15:59:00Z' };
  });
  const atualizado = await servico.consultar(chave);
  assert.equal(atualizado.status, 'ENTREGUE');
  assert.equal(atualizado.consultaId, undefined);
});
