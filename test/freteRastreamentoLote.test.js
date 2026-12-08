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

test('agenda às 05h e às 12h de Cuiabá e inclui cinco dias contando o atual', () => {
  assert.equal(janelaAutomatica(new Date('2026-12-08T08:59:59Z')), null);
  assert.deepEqual(janelaAutomatica(new Date('2026-12-08T09:00:00Z')), {
    horario: '2026-12-08 05', filtros: { inicio: '2026-12-04', fim: '2026-12-08', empresa: 0, cliente: '' }
  });
  assert.equal(janelaAutomatica(new Date('2026-12-08T16:00:00Z')).horario, '2026-12-08 12');
  assert.equal(janelaAutomatica(new Date('2026-12-08T17:00:00Z')), null);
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
  assert.match(sqls[1], /CAB\.NUNOTA>500/);
});

test('lote ignora entregues e expirados, processa chave uma vez e para ao receber limite da SSW', async () => {
  const [entregue, expirado, emTransito, bloqueado, posterior] = [1, 2, 3, 4, 5].map(chave);
  const notas = [entregue, expirado, emTransito, emTransito, bloqueado, posterior]
    .map((CHAVE_RASTREIO) => ({ CHAVE_RASTREIO, DATA_RASTREIO: '2026-12-07' }));
  const consultas = [];
  const lote = criarRastreamentoLote({
    store: { comLote: (fn) => fn(), lerRegistros: async () => new Map([
      [entregue, { status: 'ENTREGUE' }], [expirado, { expiradoEm: '2026-12-04' }]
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
