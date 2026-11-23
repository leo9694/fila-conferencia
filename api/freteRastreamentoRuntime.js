const { criarFreteRastreamentoStore } = require('./freteRastreamentoStore');
const { criarRastreamentoFrete } = require('./freteRastreamento');
const { criarProvedorSsw, converterDataSsw } = require('./freteRastreamentoSsw');
const { transporteSswDireto } = require('./freteRastreamentoHttp');
const { executeQuery } = require('./sankhyaApi');

const store = criarFreteRastreamentoStore();
function criarProvedorLocal({ ambiente = process.env, transporte = transporteSswDireto } = {}) {
  // Autorizado somente no desenvolvimento local. Nenhuma ativação de produção ou consulta em lote.
  const local = ambiente.CALL_CLIENT_ENV === 'local' && ambiente.NODE_ENV !== 'production';
  return criarProvedorSsw({ homologado: local, campoChave: 'danfe', converterData: converterDataSsw, transporte });
}
const provedor = criarProvedorLocal();
const rastreamentoFrete = criarRastreamentoFrete({ store, provedor });
async function consultarRastreamentoNota(nunota, opcoes) {
  return rastreamentoFrete.consultarNota(nunota, executeQuery, opcoes);
}
module.exports = { rastreamentoFrete, consultarRastreamentoNota, criarProvedorLocal, migrarRastreamento: () => store.migrar() };
