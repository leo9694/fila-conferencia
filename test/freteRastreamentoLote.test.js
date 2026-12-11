const test = require('node:test');
const assert = require('node:assert/strict');
const { setImmediate: aguardar } = require('node:timers/promises');
const { criarRastreamentoLote, janelaAutomatica } = require('../api/freteRastreamentoLote');
const { listarNotasRastreamento } = require('../api/definicaoFrete');

function chave(numero) {
  const base = `512611123456780001955500100000000111234567${numero}`;
  let soma = 0;
  for (let i = 42, peso = 2; i >= 0; i--, peso = peso === 9 ? 2 : peso + 1) soma += Number(base[i]) * peso;
  const dv = 11 - soma % 11;
  return base + (dv >= 10 ? 0 : dv);
}

test('agenda às 05h e às 12h de Cuiabá com janela móvel de dois meses', () => {
  assert.equal(janelaAutomatica(new Date('2026-12-08T08:59:59Z')), null);
  assert.deepEqual(janelaAutomatica(new Date('2026-12-08T09:00:00Z')), {
    horario: '2026-12-08 05', filtros: { inicio: '2026-10-08', fim: '2026-12-08', empresa: 0, cliente: '' }
  });
  assert.equal(janelaAutomatica(new Date('2026-12-08T16:00:00Z')).horario, '2026-12-08 12');
  assert.equal(janelaAutomatica(new Date('2026-12-08T17:00:00Z')), null);
  assert.equal(janelaAutomatica(new Date('2026-04-30T09:00:00Z')).filtros.inicio, '2026-02-28');
});

test('lista todas as notas do filtro além da primeira página da grade', async () => {
  const sqls = [];
  const r = await listarNotasRastreamento({ inicio: '2026-12-01', fim: '2026-12-08', empresa: 6, cliente: '123' }, async (sql) => {
    sqls.push(sql);
    return sqls.length === 1 ? Array.from({ length: 500 }, (_, i) => ({ NUNOTA: i + 1 })) : [{ NUNOTA: 501 }];
  });
  assert.equal(r.length, 501);
  assert.match(sqls[0], /CAB\.CODEMP=6/);
  assert.match(sqls[0], /CAB\.CODPARC = 123/);
  assert.match(sqls[0], /COALESCE\(NULLIF\(ORD.CODPARCTRANSP,0\),CAB.CODPARCTRANSP\)/);
  assert.match(sqls[1], /CAB\.NUNOTA>500/);
});

test('agenda prioriza notas que ainda não foram consultadas em um lote', async () => {
  const antiga = chave(1), nova = chave(2);
  const consultas = [];
  const lote = criarRastreamentoLote({
    store: { comLote: (fn) => fn(), marcarHorario: async () => true,
      lerRegistros: async () => new Map([[antiga, { ultimaConsultaEm: '2026-12-07T09:00:00Z' }]]),
      finalizarHorario: async () => {} },
    listar: async () => [antiga, nova].map((CHAVE_RASTREIO) => ({ CHAVE_RASTREIO, DATA_RASTREIO: '2026-12-01' })),
    habilitado: true, pausa: async () => {}, agora: () => new Date('2026-12-08T09:00:00Z'),
    consultar: async (nf) => { consultas.push(nf); return { resultadoUltimaConsulta: 'OK' }; }
  });
  lote.verificarHorario();
  await aguardar();
  assert.deepEqual(consultas, [nova, antiga]);
});

test('registra somente execuções automáticas e salva a interrupção por limite da SSW', async () => {
  const registros = [];
  const lote = criarRastreamentoLote({
    store: {
      comLote: (fn) => fn(), lerRegistros: async () => new Map(),
      marcarHorario: async (horario, filtros) => { registros.push([horario, filtros.inicio, filtros.fim]); return true; },
      finalizarHorario: async (horario, lote) => { registros.push([horario, lote.estado, lote.falhas, lote.resumo]); }
    },
    agora: () => new Date('2026-12-08T09:00:00Z'),
    listar: async () => [{ CHAVE_RASTREIO: chave(1), DATA_RASTREIO: '2026-12-01' }], habilitado: true,
    consultar: async (_chave, _nota, dia) => ({ resultadoUltimaConsulta: dia ? 'HTTP_429' : 'OK' })
  });
  // O gatilho manual não abre o log da agenda.
  const manual = criarRastreamentoLote({
    store: { comLote: (fn) => fn(), lerRegistros: async () => new Map(),
      marcarHorario: () => assert.fail('Lote manual não cria registro automático.'),
      finalizarHorario: () => assert.fail('Lote manual não grava o log automático.') },
    listar: async () => [], habilitado: true
  });
  const trabalho = manual.iniciar({});
  await aguardar();
  assert.equal(manual.consultarTrabalho(trabalho.id).estado, 'CONCLUIDO');
  lote.verificarHorario();
  await aguardar();
  assert.deepEqual(registros, [
    ['2026-12-08 05', '2026-10-08', '2026-12-08'],
    ['2026-12-08 05', 'BLOQUEADO', 1, {
      contagens: { entregues: 0, ignorados: 0, expirados: 0, naoGerados: 0, aguardando: 1 },
      erros: { HTTP_429: 1 }
    }]
  ]);
});

test('o resumo conta cada nota processada uma vez pelo resultado da execução', async () => {
  const [entregue, ignorado, expirado, naoGerado, aguardando] = [1, 2, 3, 4, 5].map(chave);
  const respostas = new Map([
    [entregue, { status: 'ENTREGUE', resultadoUltimaConsulta: 'OK' }],
    [expirado, { expiradoEm: '2026-12-08T09:00:00Z', resultadoUltimaConsulta: 'SEM_RASTREIO' }],
    [naoGerado, { resultadoUltimaConsulta: 'SEM_RASTREIO' }],
    [aguardando, { resultadoUltimaConsulta: 'OK', ocorrencias: [{ titulo: 'Em trânsito' }] }]
  ]);
  const notas = [entregue, ignorado, expirado, naoGerado, aguardando, aguardando, null].map((CHAVE_RASTREIO) => ({
    CHAVE_RASTREIO, DATA_RASTREIO: CHAVE_RASTREIO === expirado ? '2026-10-01' : '2026-12-01'
  }));
  notas.push({ CHAVE_RASTREIO: chave(6), DATA_RASTREIO: '2026-12-01', ENTREGA_PROPRIA: 1 });
  let salvo;
  const lote = criarRastreamentoLote({
    store: {
      comLote: (fn) => fn(), marcarHorario: async () => true,
      lerRegistros: async () => new Map([[ignorado, { status: 'ENTREGUE' }]]),
      finalizarHorario: async (_, trabalho) => { salvo = trabalho; }
    },
    listar: async () => notas, consultar: async (nf) => {
      assert.notEqual(nf, chave(6));
      return respostas.get(nf);
    },
    agora: () => new Date('2026-12-08T09:00:00Z'), habilitado: true, pausa: async () => {}
  });
  lote.verificarHorario();
  await aguardar();
  assert.equal(salvo.processadas, notas.length);
  assert.deepEqual(salvo.resumo.contagens, {
    entregues: 1, ignorados: 1, expirados: 1, naoGerados: 1, aguardando: 2, semChave: 1, aguardandoRastreio: 1
  });
  assert.deepEqual(salvo.resumo.erros, {});
});

test('lote ignora entregues e expirados, processa chave uma vez e para ao receber limite da SSW', async () => {
  const [entregue, expirado, emTransito, bloqueado, posterior] = [1, 2, 3, 4, 5].map(chave);
  const notas = [entregue, expirado, emTransito, emTransito, bloqueado, posterior]
    .map((CHAVE_RASTREIO) => ({ CHAVE_RASTREIO, DATA_RASTREIO: CHAVE_RASTREIO === expirado ? '2026-09-30' : '2026-12-07' }));
  const consultas = [];
  const lote = criarRastreamentoLote({
    store: { comLote: (fn) => fn(), lerRegistros: async () => new Map([
      [entregue, { status: 'ENTREGUE' }], [expirado, { expiradoEm: '2026-12-04T16:00:00Z' }]
    ]) },
    listar: async () => notas, habilitado: true, pausa: async () => {},
    agora: () => new Date('2026-12-08T14:00:00Z'),
    consultar: async (nf, dataNota, diaReferencia) => {
      assert.equal(dataNota, '2026-12-07');
      assert.equal(diaReferencia, '2026-12-08');
      consultas.push(nf);
      return { resultadoUltimaConsulta: nf === bloqueado ? 'HTTP_429' : 'OK' };
    }
  });
  const inicial = lote.iniciar({});
  assert.throws(() => lote.iniciar({}), /em andamento/);
  await aguardar();
  const r = lote.consultarTrabalho(inicial.id);
  assert.deepEqual(consultas, [emTransito, bloqueado]);
  assert.deepEqual([r.estado, r.total, r.processadas, r.consultadas, r.falhas], ['BLOQUEADO', 6, 5, 2, 1]);
  assert.throws(() => lote.iniciar({}), /A SSW limitou/);
});
