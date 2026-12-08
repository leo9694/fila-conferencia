const { criarFreteRastreamentoStore, namespaceRastreamento } = require('./freteRastreamentoStore');
const { criarFreteRastreamentoPostgres } = require('./freteRastreamentoPostgres');
const { criarRastreamentoFrete, chaveValida, statusGrade } = require('./freteRastreamento');
const { criarProvedorSsw, converterDataSsw } = require('./freteRastreamentoSsw');
const { transporteSswDireto } = require('./freteRastreamentoHttp');
const { executeQuery } = require('./sankhyaApi');
const { listarNotasRastreamento } = require('./definicaoFrete');
const { criarRastreamentoLote } = require('./freteRastreamentoLote');

const legado = criarFreteRastreamentoStore();
const connectionString = process.env.FRETE_RASTREAMENTO_DATABASE_URL?.trim();
const pool = connectionString ? new (require('pg').Pool)({
  connectionString, max: 4, connectionTimeoutMillis: 5000, statement_timeout: 5000
}) : null;
pool?.on('error', () => console.error('Conexão ociosa do PostgreSQL de rastreamento encerrada.'));
const store = pool ? criarFreteRastreamentoPostgres({ pool, ambiente: namespaceRastreamento(), legado }) : legado;
function criarProvedorRuntime({ ambiente = process.env, transporte = transporteSswDireto } = {}) {
  const habilitado = !['false', '0', 'off'].includes(String(ambiente.SSW_RASTREAMENTO_ATIVO ?? '').trim().toLowerCase());
  return criarProvedorSsw({ homologado: habilitado, campoChave: 'danfe', converterData: converterDataSsw, transporte });
}
const provedor = criarProvedorRuntime();
const rastreamentoFrete = criarRastreamentoFrete({ store, provedor });
const loteRastreamento = criarRastreamentoLote({ store, consultar: rastreamentoFrete.consultar,
  listar: (filtros) => listarNotasRastreamento(filtros, executeQuery), habilitado: Boolean(pool && provedor.homologado) });

async function consultarStatusGrade(chaves) {
  const validas = [...new Set(chaves.filter(chaveValida))];
  if (!validas.length) return new Map();
  const salvos = await store.lerRegistros(validas);
  return new Map(validas.map((chave) => [chave, statusGrade(salvos.get(chave))]));
}
async function consultarRastreamentoNota(nunota, opcoes) {
  return rastreamentoFrete.consultarNota(nunota, executeQuery, opcoes);
}
module.exports = { rastreamentoFrete, consultarRastreamentoNota, criarProvedorRuntime, loteRastreamento, consultarStatusGrade,
  migrarRastreamento: () => store.migrar(), fecharArmazenamento: () => store.fechar?.() };
