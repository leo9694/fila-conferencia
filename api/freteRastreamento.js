const { pendente } = require('./freteRastreamentoStore');

function chaveValida(chave) {
  if (typeof chave !== 'string' || !/^\d{44}$/.test(chave) || /^(\d)\1+$/.test(chave)) return false;
  let soma = 0;
  for (let i = 42, peso = 2; i >= 0; i--, peso = peso === 9 ? 2 : peso + 1) soma += Number(chave[i]) * peso;
  const digito = 11 - soma % 11;
  return Number(chave[43]) === (digito >= 10 ? 0 : digito);
}
function dataValida(valor) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(valor || '')) return false;
  const instante = new Date(`${valor}T00:00:00Z`);
  return Number.isFinite(instante.getTime()) && instante.toISOString().slice(0, 10) === valor;
}
const instanteValido = (valor) => typeof valor === 'string' && /^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(valor)
  && dataValida(valor.slice(0, 10)) && Number.isFinite(Date.parse(valor));
const tiposEntrega = new Set(['ENTREGA_CONFIRMADA']);

function aplicarResultado(anterior, resultado, consultadoEm) {
  const novo = { ...pendente(), ...anterior, ultimaConsultaEm: consultadoEm,
    resultadoUltimaConsulta: resultado.resultado, provedor: resultado.provedor || anterior?.provedor || null };
  if (dataValida(resultado.previsaoEntrega)) novo.previsaoEntrega = resultado.previsaoEntrega;
  if (resultado.resultado === 'OK') {
    const ocorrenciasValidas = (resultado.ocorrencias || []).filter(o => instanteValido(o.dataHora)
      && Date.parse(o.dataHora) <= Date.parse(consultadoEm));
    const ultima = [...ocorrenciasValidas].sort((a, b) => Date.parse(b.dataHora) - Date.parse(a.dataHora))[0];
    if (resultado.ocorrencias?.length) {
      novo.ocorrencias = resultado.ocorrencias.map(o => ({ dataHora: instanteValido(o.dataHora) ? o.dataHora : null,
        dataHoraTexto: String(o.dataHoraTexto || '').slice(0, 60),
        local: String(o.local || '').slice(0, 180), titulo: String(o.titulo || o.tipo).slice(0, 180),
        descricao: String(o.descricao || '').slice(0, 4000), confirmada: o.confirmada === true && o.tipo === 'ENTREGA_CONFIRMADA'
          && instanteValido(o.dataHora) && Date.parse(o.dataHora) <= Date.parse(consultadoEm) }))
        .sort((a, b) => a.dataHora && b.dataHora ? Date.parse(a.dataHora) - Date.parse(b.dataHora) : 0);
    }
    if (ultima) novo.ultimaOcorrencia = { dataHora: ultima.dataHora, descricao: String(ultima.titulo || ultima.tipo).slice(0, 180) };
    const prova = resultado.ocorrencias?.find((o) => tiposEntrega.has(o.tipo) && o.confirmada === true && instanteValido(o.dataHora));
    if (prova && Date.parse(prova.dataHora) <= Date.parse(consultadoEm) && novo.status !== 'ENTREGUE') {
      novo.status = 'ENTREGUE';
      novo.confirmadoEm = new Date(prova.dataHora).toISOString();
      novo.evidencia = { tipo: prova.tipo, dataHora: novo.confirmadoEm, provedor: resultado.provedor };
    }
  }
  return novo;
}

function criarRastreamentoFrete({ store, provedor, agora = () => new Date() }) {
  const consultando = new Set();
  async function consultar(chave, { historico = false } = {}) {
    if (!chaveValida(chave)) throw new Error('RASTREAMENTO_CHAVE_INVALIDA');
    // A desativação também vale para chamadas manuais e não faz requisição externa.
    const salvo = (await store.ler()).fretes[chave];
    const faltaHistorico = (r) => historico && !Array.isArray(r?.ocorrencias);
    if (salvo?.status === 'ENTREGUE' && !faltaHistorico(salvo)) return salvo;
    if (!provedor?.homologado) return { ...pendente(), ...salvo, disponibilidade: 'DESATIVADO' };
    if (consultando.has(chave)) return { resultado: 'OCUPADO' };
    consultando.add(chave);
    let adquirido = false;
    try {
      const liberar = await store.transacao((estado) => {
        const atual = estado.fretes[chave];
        if ((atual?.status === 'ENTREGUE' && !faltaHistorico(atual)) || atual?.consultando ||
            (!(faltaHistorico(atual) && !atual?.historicoConsultadoEm) && atual?.ultimaConsultaEm &&
              agora().getTime() - Date.parse(atual.ultimaConsultaEm) < 300_000)) return false;
        estado.fretes[chave] = { ...pendente(), ...atual, consultando: true,
          ...(historico && { historicoConsultadoEm: agora().toISOString() }) };
        return true;
      });
      if (!liberar) return { resultado: 'IGNORADO' };
      adquirido = true;
      let resultado;
      try { resultado = await provedor.consultar(chave); }
      catch { resultado = { resultado: 'INDISPONIVEL' }; }
      const permitidos = new Set(['OK', 'HTTP_403', 'INDISPONIVEL', 'SEM_RASTREIO', 'FORMATO_ALTERADO', 'NAO_CORRELACIONADO']);
      if (!permitidos.has(resultado?.resultado)) resultado = { resultado: 'FORMATO_ALTERADO' };
      return await store.transacao((estado) => {
        const atual = estado.fretes[chave];
        const novo = aplicarResultado(atual, { ...resultado, provedor: provedor.id }, agora().toISOString());
        delete novo.consultando;
        estado.fretes[chave] = novo;
        return novo;
      });
    } finally {
      if (adquirido) await store.transacao((estado) => {
        if (estado.fretes[chave]) delete estado.fretes[chave].consultando;
      });
      consultando.delete(chave);
    }
  }
  async function consultarNota(id, executeQuery, opcoes = {}) {
    const nunota = Number(id);
    if (!Number.isSafeInteger(nunota) || nunota <= 0) throw Object.assign(new Error('Nota inválida.'), { statusCode: 400 });
    const rows = await executeQuery(`SELECT N.CHAVENFE FROM TGFCAB C LEFT JOIN TGFNFE N ON N.NUNOTA=C.NUNOTA
      WHERE C.NUNOTA=${nunota} AND C.TIPMOV='V' AND C.CODTIPOPER IN (10,35)`);
    if (!rows.length) throw Object.assign(new Error('Nota não encontrada.'), { statusCode: 404 });
    const chave = rows[0].CHAVENFE;
    if (!chaveValida(chave)) return { ...pendente(), disponibilidade: 'SEM_CHAVE' };
    await consultar(chave, opcoes);
    const r = (await store.ler()).fretes[chave] || pendente();
    return { status: r.status, confirmadoEm: r.confirmadoEm, ultimaConsultaEm: r.ultimaConsultaEm,
      resultadoUltimaConsulta: r.resultadoUltimaConsulta, previsaoEntrega: r.previsaoEntrega,
      ultimaOcorrencia: r.ultimaOcorrencia || null,
      ocorrencias: r.ocorrencias || null,
      disponibilidade: r.status === 'ENTREGUE' ? 'CONFIRMADO' : !provedor?.homologado ? 'DESATIVADO' : r.consultando ? 'CONSULTANDO' : 'ATIVO' };
  }
  return { consultar, consultarNota, situacao: () => ({ habilitado: Boolean(provedor?.homologado),
    provedor: provedor?.id || null, modo: 'AO_ABRIR_NOTA', consultaEmLote: false }) };
}

module.exports = { chaveValida, instanteValido, aplicarResultado, criarRastreamentoFrete };
