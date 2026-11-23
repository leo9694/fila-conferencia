const { criarFreteRastreamentoStore } = require('./freteRastreamentoStore');
const { criarRastreamentoFrete } = require('./freteRastreamento');
const { criarProvedorSsw, converterDataSsw } = require('./freteRastreamentoSsw');
const { transporteSswDireto } = require('./freteRastreamentoHttp');
const { executeQuery } = require('./sankhyaApi');

const store = criarFreteRastreamentoStore();
function criarProvedorRuntime({ ambiente = process.env, transporte = transporteSswDireto } = {}) {
  // Consulta individual autorizada em produção. Sem agendamento ou consulta em lote.
  const habilitado = !['false', '0', 'off'].includes(String(ambiente.SSW_RASTREAMENTO_ATIVO ?? '').trim().toLowerCase());
  return criarProvedorSsw({ homologado: habilitado, campoChave: 'danfe', converterData: converterDataSsw, transporte });
}
const provedor = criarProvedorRuntime();
const rastreamentoFrete = criarRastreamentoFrete({ store, provedor });
async function consultarRastreamentoNota(nunota, opcoes) {
  return rastreamentoFrete.consultarNota(nunota, executeQuery, opcoes);
}
module.exports = { rastreamentoFrete, consultarRastreamentoNota, criarProvedorRuntime, migrarRastreamento: () => store.migrar() };
