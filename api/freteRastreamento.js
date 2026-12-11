const { randomUUID } = require('node:crypto');
const { pendente } = require('./freteRastreamentoStore');
const textosRastreio = Object.freeze({
  EXPIRADO: 'Expirado', NAO_GERADO: 'Não gerado', EM_ANDAMENTO: 'Em andamento', ENTREGUE: 'Entregue',
  EM_DEVOLUCAO: 'Em devolução', DEVOLVIDO: 'Devolvido',
  AVARIA: 'Avaria registrada', FINALIZADO_AVARIA: 'Finalizado por avaria',
  ENCERRADO_SEM_ENTREGA: 'Encerrado sem entrega', ENTREGUE_COM_RESSALVA: 'Entregue com ressalva',
  INDENIZADO: 'Indenizado', EM_CONFERENCIA: 'Em conferência no cliente',
  ENTREGA_NAO_RECEBIDA: 'Entrega não recebida', FALTA_VOLUME: 'Falta de volume',
  AGUARDANDO_RASTREIO: 'Aguardando rastreio', SEM_CHAVE_NFE: 'Sem chave de NF-e'
});

function sqlCargaRastreio(nota = 'CAB') {
  return `LEFT JOIN TGFORD ORD ON ORD.CODEMP=${nota}.CODEMP AND ORD.ORDEMCARGA=${nota}.ORDEMCARGA AND ${nota}.ORDEMCARGA>0`;
}

function sqlEntregaPropria(nota = 'CAB') {
  return `CASE WHEN EXISTS (SELECT 1 FROM TSIEMP EP WHERE EP.CODPARC>0
    AND EP.CODPARC=COALESCE(NULLIF(ORD.CODPARCTRANSP,0),${nota}.CODPARCTRANSP)) THEN 1 ELSE 0 END`;
}

const entregaPropria = (nota) => Number(nota.ENTREGA_PROPRIA) === 1;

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
const consultaEmAndamento = (registro, agora) => Date.parse(registro?.consultaAte) > agora.getTime();
const resultadosPermitidos = new Set(['OK', 'HTTP_403', 'HTTP_429', 'INDISPONIVEL', 'SEM_RASTREIO', 'FORMATO_ALTERADO', 'NAO_CORRELACIONADO']);
const diaCuiaba = (instante) => instante.toLocaleDateString('sv-SE', { timeZone: 'America/Cuiaba' });

function inicioJanelaRastreio(dia) {
  const [ano, mes, data] = dia.split('-').map(Number);
  const mesAlvo = mes - 3;
  const ultimoDia = new Date(Date.UTC(ano, mesAlvo + 1, 0)).getUTCDate();
  return new Date(Date.UTC(ano, mesAlvo, Math.min(data, ultimoDia))).toISOString().slice(0, 10);
}

function expirado(registro, dataNota) {
  if (!instanteValido(registro?.expiradoEm) || !dataValida(dataNota)) return false;
  // Reavalia as expirações salvas antes da mudança do prazo, na data em que foram registradas.
  const dia = dataValida(registro.diaReferenciaExpiracao)
    ? registro.diaReferenciaExpiracao : diaCuiaba(new Date(registro.expiradoEm));
  return dataNota < inicioJanelaRastreio(dia);
}

const encerrado = (registro, dataNota) => registro?.status === 'ENTREGUE' || expirado(registro, dataNota);
const desfechos = new Set(['DEVOLVIDO', 'FINALIZADO_AVARIA', 'ENCERRADO_SEM_ENTREGA',
  'ENTREGUE_COM_RESSALVA', 'INDENIZADO']);
const normalizarOcorrencia = (texto) => String(texto ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .toUpperCase().replace(/\s+/g, ' ').trim();

function entregaComRessalva(titulo, descricao) {
  return /^ENTREGA (?:REALIZADA|EFETUADA) COM RESSALVA\b/.test(normalizarOcorrencia(titulo)) &&
    !/\b(?:NAO|TENTATIVA|CANCELAD[OA]|CANCELAMENTO|AGUARDANDO|DEVOLUCAO|REMETENTE)\b/.test(normalizarOcorrencia(descricao));
}

function situacaoOcorrencia(descricao) {
  const texto = normalizarOcorrencia(descricao);
  if (!/\b(?:PARCIAL(?:MENTE)?|CANCELAD[OA]|NAO CONFIRMAD[OA]|AGUARDANDO)\b/.test(texto)) {
    if (/^(?:(?:MERCADORIA|CARGA) DEVOLVIDA|DEVOLUCAO ENTREGUE) AO REMETENTE\b/.test(texto) ||
        /^DEVOLUCAO (?:CONCLUIDA|FINALIZADA|EFETIVADA)\b/.test(texto)) return 'DEVOLVIDO';
    if (/^(?:(?:TRANSPORTE|ENTREGA|RASTREAMENTO|PROCESSO) )?(?:ENCERRAD[OA]|FINALIZAD[OA]) (?:POR|DEVIDO A) AVARIA\b/.test(texto)) {
      return 'FINALIZADO_AVARIA';
    }
    if (/^(?:(?:TRANSPORTE|ENTREGA|RASTREAMENTO) )?(?:ENCERRAD[OA]|FINALIZAD[OA]) SEM ENTREGA\b/.test(texto)) {
      return 'ENCERRADO_SEM_ENTREGA';
    }
    if (/^(?:MERCADORIA|CARGA) INDENIZADA\b/.test(texto)) return 'INDENIZADO';
  }
  if (/^(?:(?:MERCADORIA|MERCAD\.?|CARGA) )?(?:EM DEVOLUCAO|EM ROTA DE DEVOLUCAO|ENCAMINHADA PARA DEVOLUCAO)\b/.test(texto) ||
      /^DEVOLUCAO (?:INICIADA|EM ANDAMENTO|AUTORIZADA)\b|^RECUSA COM DEVOLUCAO TOTAL\b/.test(texto)) return 'EM_DEVOLUCAO';
  if (/^(?:(?:MERCADORIA|CARGA|VOLUME|EMBALAGEM) AVARIAD[OA]|AVARIA (?:TOTAL|PARCIAL|REGISTRADA|IDENTIFICADA)|AVARIA$)\b/.test(texto)) {
    return 'AVARIA';
  }
  if (/^MERCADORIA EM CONFERENCIA NO CLIENTE\b/.test(texto)) return 'EM_CONFERENCIA';
  if (/^(?:RECEBEDOR RECUSA|CLIENTE RECUSOU MERCADORIA|DESTINATARIO IMPOSSIBILITADO DE RECEBER)\b/.test(texto)) return 'ENTREGA_NAO_RECEBIDA';
  if (/^FALTA (?:PARCIAL )?DE VOLUME\b/.test(texto)) return 'FALTA_VOLUME';
  return null;
}

function desfechoSalvo(registro) {
  let desfecho = null;
  const limite = Date.parse(registro?.ultimaConsultaEm) || Date.now();
  const eventos = (registro?.ocorrencias || []).filter(({ dataHora }) =>
    instanteValido(dataHora) && Date.parse(dataHora) <= limite)
    .sort((a, b) => Date.parse(a.dataHora) - Date.parse(b.dataHora));
  for (const evento of eventos) {
    const titulo = normalizarOcorrencia(evento.titulo);
    const complemento = String(evento.descricao || '').slice(0, 240);
    if (/^(?:ENTREGA CANCELADA|CANCELAMENTO DA ENTREGA|COMPROVANTE CANCELADO|DEVOLUCAO CANCELADA|INDENIZACAO CANCELADA)\b/.test(titulo)) {
      desfecho = null;
      continue;
    }
    const status = entregaComRessalva(titulo, complemento) ? 'ENTREGUE_COM_RESSALVA'
      : [situacaoOcorrencia(titulo), situacaoOcorrencia(complemento)].find((valor) => desfechos.has(valor));
    if (status) desfecho = { status, dataHora: evento.dataHora };
    else if (evento.confirmada === true) desfecho = null;
  }
  return desfecho;
}

function statusGrade(registro, dataNota, desfecho = desfechoSalvo(registro)) {
  if (registro?.status === 'ENTREGUE' && desfecho?.status !== 'ENTREGUE_COM_RESSALVA') return 'ENTREGUE';
  if (desfecho) return desfecho.status;
  const ultima = registro?.ultimaOcorrencia;
  const titulo = situacaoOcorrencia(ultima?.descricao);
  const descricaoSalva = ultima?.complemento || registro?.ocorrencias?.findLast((evento) =>
    evento.dataHora === ultima?.dataHora && evento.titulo === ultima?.descricao)?.descricao;
  const complemento = situacaoOcorrencia(String(descricaoSalva || '').slice(0, 240));
  if (expirado(registro, dataNota)) return 'EXPIRADO';
  if (!registro?.ocorrencias?.length && !registro?.temOcorrencias && desfechos.has(titulo)) return titulo;
  if (desfechos.has(titulo) || desfechos.has(complemento)) return 'EM_ANDAMENTO';
  if (complemento === 'EM_DEVOLUCAO') return complemento;
  if (titulo || complemento) return titulo || complemento;
  return registro?.temOcorrencias || registro?.ocorrencias?.length || registro?.ultimaOcorrencia ? 'EM_ANDAMENTO' : 'NAO_GERADO';
}

function statusRastreioNota(nota, registro, desfecho) {
  const status = statusGrade(registro, nota.DATA_RASTREIO, desfecho);
  if (entregaPropria(nota) && ['NAO_GERADO', 'EXPIRADO'].includes(status)) return 'NAO_GERADO';
  if (status !== 'NAO_GERADO') return status;
  return chaveValida(nota.CHAVE_RASTREIO) ? 'AGUARDANDO_RASTREIO' : 'SEM_CHAVE_NFE';
}

function podeConsultar(registro, agora, dataNota) {
  return !encerrado(registro, dataNota) && !consultaEmAndamento(registro, agora) &&
    !(agora.getTime() - Date.parse(registro?.ultimaConsultaEm) < 300_000);
}

function aplicarResultado(anterior, resultado, consultadoEm, dataNota, diaReferencia = diaCuiaba(new Date(consultadoEm))) {
  const novo = { ...pendente(), ...anterior, ultimaConsultaEm: consultadoEm,
    resultadoUltimaConsulta: resultado.resultado, provedor: resultado.provedor || anterior?.provedor || null };
  if (novo.expiradoEm && !expirado(novo, dataNota)) {
    delete novo.expiradoEm;
    delete novo.diaReferenciaExpiracao;
  }
  if (resultado.resultado === 'SEM_RASTREIO' && novo.status !== 'ENTREGUE' && !novo.expiradoEm &&
      dataValida(dataNota) && dataNota < inicioJanelaRastreio(diaReferencia)) {
    novo.expiradoEm = consultadoEm;
    novo.diaReferenciaExpiracao = diaReferencia;
  }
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
    if (ultima) novo.ultimaOcorrencia = { dataHora: ultima.dataHora,
      descricao: String(ultima.titulo || ultima.tipo).slice(0, 180), complemento: String(ultima.descricao || '').slice(0, 4000) };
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
  async function consultar(chave, dataNota, diaReferencia = diaCuiaba(agora())) {
    if (!chaveValida(chave)) throw new Error('RASTREAMENTO_CHAVE_INVALIDA');
    const salvo = await store.lerRegistro(chave);
    if (encerrado(salvo, dataNota)) return salvo;
    if (!provedor?.homologado) return { ...pendente(), ...salvo, disponibilidade: 'DESATIVADO' };

    const consultaId = randomUUID();
    if (!podeConsultar(salvo, agora(), dataNota)) return salvo;
    const reserva = await store.alterarRegistro(chave, (atual) => {
      const instante = agora();
      if (!podeConsultar(atual, instante, dataNota)) return undefined;
      // A reserva expira se o processo morrer durante a consulta.
      return { ...pendente(), ...atual, consultaId, consultaAte: new Date(instante.getTime() + 90_000).toISOString() };
    });
    if (!reserva) return store.lerRegistro(chave);

    const finalizar = (atual, resultado) => {
      if (atual?.consultaId !== consultaId) return undefined;
      const { consultaId: id, consultaAte, consultando, ...registro } = atual;
      return resultado ? aplicarResultado(registro, { ...resultado, provedor: provedor.id }, agora().toISOString(), dataNota, diaReferencia) : registro;
    };
    try {
      let resultado;
      try { resultado = await provedor.consultar(chave); }
      catch { resultado = { resultado: 'INDISPONIVEL' }; }
      if (!resultadosPermitidos.has(resultado?.resultado)) resultado = { resultado: 'FORMATO_ALTERADO' };
      return await store.alterarRegistro(chave, (atual) => finalizar(atual, resultado)) || store.lerRegistro(chave);
    } catch (erro) {
      await store.alterarRegistro(chave, (atual) => finalizar(atual)).catch(() => {});
      throw erro;
    }
  }
  async function consultarNota(id, executeQuery, { somenteSalvo = false } = {}) {
    const nunota = Number(id);
    if (!Number.isSafeInteger(nunota) || nunota <= 0) throw Object.assign(new Error('Nota inválida.'), { statusCode: 400 });
    const rows = await executeQuery(`SELECT N.CHAVENFE,TO_CHAR(C.DTNEG,'YYYY-MM-DD') DATA_RASTREIO,
      ${sqlEntregaPropria('C')} ENTREGA_PROPRIA
      FROM TGFCAB C LEFT JOIN TGFNFE N ON N.NUNOTA=C.NUNOTA ${sqlCargaRastreio('C')}
      WHERE C.NUNOTA=${nunota} AND C.TIPMOV='V' AND C.CODTIPOPER IN (10,35)`);
    if (!rows.length) throw Object.assign(new Error('Nota não encontrada.'), { statusCode: 404 });
    const { CHAVENFE: chave, DATA_RASTREIO: dataNota } = rows[0];
    const nota = { ...rows[0], CHAVE_RASTREIO: chave };
    const propria = entregaPropria(nota);
    if (!chaveValida(chave)) return { ...pendente(), statusRastreio: statusRastreioNota(nota),
      disponibilidade: propria ? 'ENTREGA_PROPRIA' : 'SEM_CHAVE' };
    const r = ((somenteSalvo || propria) ? await store.lerRegistro(chave) : await consultar(chave, dataNota)) || pendente();
    const desfecho = desfechoSalvo(r);
    const statusRastreio = statusRastreioNota(nota, r, desfecho);
    const comRessalva = statusRastreio === 'ENTREGUE_COM_RESSALVA';
    return { status: r.status, confirmadoEm: comRessalva ? desfecho.dataHora : r.confirmadoEm, ultimaConsultaEm: r.ultimaConsultaEm,
      ...(desfecho?.status === statusRastreio ? { desfechoEm: desfecho.dataHora } : {}),
      statusRastreio,
      resultadoUltimaConsulta: r.resultadoUltimaConsulta, previsaoEntrega: r.previsaoEntrega,
      ultimaOcorrencia: r.ultimaOcorrencia || null,
      ocorrencias: r.ocorrencias || (encerrado(r, dataNota) ? [] : null),
      disponibilidade: propria ? 'ENTREGA_PROPRIA' : r.status === 'ENTREGUE' ? 'CONFIRMADO' : statusRastreio === 'EXPIRADO' ? 'EXPIRADO'
        : !provedor?.homologado ? 'DESATIVADO' : consultaEmAndamento(r, agora()) ? 'CONSULTANDO'
          : r.resultadoUltimaConsulta === 'SEM_RASTREIO' ? 'SEM_RASTREIO' : 'ATIVO' };
  }
  return { consultar, consultarNota, situacao: () => ({ habilitado: Boolean(provedor?.homologado),
    provedor: provedor?.id || null, modo: 'AO_ABRIR_NOTA', consultaEmLote: false }) };
}

module.exports = { chaveValida, instanteValido, aplicarResultado, criarRastreamentoFrete, statusGrade,
  podeConsultar, diaCuiaba, inicioJanelaRastreio, textosRastreio, entregaComRessalva,
  statusRastreioNota, entregaPropria, sqlCargaRastreio, sqlEntregaPropria };
