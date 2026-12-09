const test = require('node:test');
const assert = require('node:assert/strict');
const { criarProvedorRuntime } = require('../api/freteRastreamentoRuntime');
const { transporteSswDireto } = require('../api/freteRastreamentoHttp');

test('consulta individual é habilitada em produção e local sem consultar ao inicializar', () => {
  const transporte = () => assert.fail('Nenhuma consulta ao criar provedor');
  for (const ambiente of [{}, { CALL_CLIENT_ENV: 'local' }, { CALL_CLIENT_ENV: 'production', NODE_ENV: 'production' }]) {
    assert.equal(criarProvedorRuntime({ ambiente, transporte }).homologado, true);
  }
});

test('chave de desativação bloqueia o provedor inclusive em produção', () => {
  for (const valor of ['false', '0', 'off', ' FALSE ']) {
    const provedor = criarProvedorRuntime({ ambiente: { NODE_ENV: 'production', SSW_RASTREAMENTO_ATIVO: valor },
      transporte: () => assert.fail('Consulta externa desativada') });
    assert.equal(provedor.homologado, false);
  }
});

test('transporte real recusa host, protocolo, método e caminho fora do contrato sem rede', async () => {
  for (const dados of [
    { method: 'POST', url: 'https://outro.test/api/trackingdanfe' },
    { method: 'POST', url: 'http://ssw.inf.br/api/trackingdanfe' },
    { method: 'POST', url: 'https://ssw.inf.br/2/rastreamento_danfe' },
    { method: 'GET', url: 'https://ssw.inf.br/api/trackingdanfe' }
  ]) await assert.rejects(transporteSswDireto(dados), /DESTINO_INVALIDO/);
});
