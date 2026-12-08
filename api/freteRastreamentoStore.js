const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

function namespaceRastreamento() {
  const ambiente = [process.env.SANKHYA_API_BASE_URL, process.env.SANKHYA_OM_BASE_URL, process.env.SANKHYA_CLIENT_ID];
  return crypto.createHash('sha256').update(JSON.stringify(ambiente)).digest('hex').slice(0, 16);
}

function arquivoPadrao() {
  return path.join(process.cwd(), 'data', `frete-rastreamento-${namespaceRastreamento()}.json`);
}

function pendente() {
  return { status: 'PENDENTE', confirmadoEm: null, ultimaConsultaEm: null, resultadoUltimaConsulta: null,
    previsaoEntrega: null, provedor: null };
}

function migrarEstado(estado) {
  if (estado == null) return { versao: 1, fretes: {} };
  if (estado.versao !== 1 || !estado.fretes || typeof estado.fretes !== 'object' || Array.isArray(estado.fretes)) {
    throw new Error('RASTREAMENTO_SCHEMA_INVALIDO');
  }
  for (const registro of Object.values(estado.fretes)) {
    if (!['PENDENTE', 'ENTREGUE'].includes(registro.status)) throw new Error('RASTREAMENTO_STATUS_INVALIDO');
    if (registro.status === 'ENTREGUE' && (!registro.confirmadoEm || !registro.evidencia)) {
      throw new Error('RASTREAMENTO_ENTREGA_SEM_EVIDENCIA');
    }
  }
  return estado;
}

function criarFreteRastreamentoStore({ arquivo = arquivoPadrao() } = {}) {
  let fila = Promise.resolve();
  async function ler() {
    try { return migrarEstado(JSON.parse(await fs.readFile(arquivo, 'utf8'))); }
    catch (erro) { if (erro.code === 'ENOENT') return migrarEstado(null); throw erro; }
  }
  function transacao(atualizar) {
    const tarefa = fila.then(async () => {
      await fs.mkdir(path.dirname(arquivo), { recursive: true });
      // O lock também protege processos distintos. Nunca remover automaticamente um lock alheio.
      const lock = await fs.open(`${arquivo}.lock`, 'wx', 0o600).catch((e) => {
        if (e.code === 'EEXIST') throw new Error('RASTREAMENTO_OCUPADO');
        throw e;
      });
      const temporario = `${arquivo}.${crypto.randomUUID()}.tmp`;
      try {
        const estado = await ler();
        const resultado = await atualizar(estado);
        migrarEstado(estado);
        await fs.writeFile(temporario, JSON.stringify(estado), { mode: 0o600 });
        await fs.rename(temporario, arquivo);
        return resultado;
      } finally {
        await fs.rm(temporario, { force: true });
        await lock.close();
        await fs.unlink(`${arquivo}.lock`);
      }
    });
    fila = tarefa.catch(() => {});
    return tarefa;
  }
  return {
    ler, transacao, migrar: () => transacao(() => ({ versao: 1 })),
    lerRegistros: async (chaves) => {
      const { fretes } = await ler();
      return new Map(chaves.map((chave) => [chave, fretes[chave]]));
    },
    lerRegistro: async (chave) => (await ler()).fretes[chave],
    alterarRegistro: (chave, atualizar) => transacao((estado) => {
      const novo = atualizar(estado.fretes[chave]);
      if (novo !== undefined) estado.fretes[chave] = novo;
      return novo;
    })
  };
}

module.exports = { arquivoPadrao, namespaceRastreamento, pendente, migrarEstado, criarFreteRastreamentoStore };
