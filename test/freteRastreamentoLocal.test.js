const test = require('node:test');
const assert = require('node:assert/strict');
const { criarProvedorLocal } = require('../api/freteRastreamentoRuntime');
const { transporteSswDireto } = require('../api/freteRastreamentoHttp');

test('somente o processo local habilita o provedor; produção continua bloqueada', () => {
  const transporte = () => assert.fail('Nenhuma consulta ao criar provedor');
  assert.equal(criarProvedorLocal({ ambiente: { CALL_CLIENT_ENV: 'local' }, transporte }).homologado, true);
  for (const ambiente of [{}, { CALL_CLIENT_ENV: 'production' }, { CALL_CLIENT_ENV: 'local', NODE_ENV: 'production' }]) {
    assert.equal(criarProvedorLocal({ ambiente, transporte }).homologado, false);
  }
});

test('transporte real recusa host, protocolo, método e caminho fora do contrato sem rede', async () => {
  for (const dados of [
    { method: 'POST', url: 'https://outro.test/2/rastreamento_danfe' },
    { method: 'GET', url: 'http://ssw.inf.br/2/SSWDetalhado?id=1&md=2' },
    { method: 'GET', url: 'https://ssw.inf.br/admin' },
    { method: 'PUT', url: 'https://ssw.inf.br/2/rastreamento_danfe' }
  ]) await assert.rejects(transporteSswDireto(dados), /DESTINO_INVALIDO/);
});
