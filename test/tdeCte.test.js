const test = require('node:test');
const assert = require('node:assert/strict');
const { consultarTaxasPorCte, consultarTdePorCte, classificarObservacaoCte } = require('../api/tdeCte');

const chave = '1'.repeat(44);
test('consulta TDE e TDA juntas e mantém o contrato da TDE usada no histórico', async () => {
  const executar = async (sql) => {
    assert.match(sql, /VALOR_TDE/);
    assert.match(sql, /VALOR_TDA/);
    assert.match(sql, /C.RN=1/);
    return [{ CHAVEACESSO: chave, VALOR_TDE: '15.25', VALOR_TDA: '80.50' }];
  };
  assert.deepEqual((await consultarTaxasPorCte([{ CHAVEACESSO: chave }], executar)).get(chave), { tde: 1525, tda: 8050 });
  assert.equal((await consultarTdePorCte([{ CHAVEACESSO: chave }], executar)).get(chave), 1525);
});

test('taxas ausentes, zeradas ou inválidas não se tornam cobranças positivas', async () => {
  for (const valor of [null, 0, 'invalido']) {
    const taxas = await consultarTaxasPorCte([{ CHAVEACESSO: chave }], async () =>
      [{ CHAVEACESSO: chave, VALOR_TDA: valor }]);
    assert.equal(taxas.get(chave).tda > 0, false);
  }
  const taxas = await consultarTaxasPorCte([{ CHAVEACESSO: 'invalida' }], () => assert.fail('Sem SQL para chave inválida'));
  assert.equal(taxas.size, 0);
});

test('classifica devolução e cobrança adicional pela observação fiscal', () => {
  assert.equal(classificarObservacaoCte('CTRC GERADO COMO DEVOLUÇÃO DO CTRC: JAC000000').devolucao, true);
  assert.equal(classificarObservacaoCte('REFERENTE A  COBRANÇA DE TDA - MOTIVO: complementar').tda, true);
  assert.equal(classificarObservacaoCte('Taxa de dificuldade de entrega').tde, true);
  assert.deepEqual(classificarObservacaoCte('Agendar entrega. Sem devolução e isento de TDA.'), {
    devolucao: false, tde: false, tda: false
  });
});
