const { chaveValida, instanteValido, entregaComRessalva } = require('./freteRastreamento');
const { endpointSsw } = require('./freteRastreamentoHttp');

const texto = (valor) => typeof valor === 'string' ? valor.trim() : '';
const normalizar = (valor) => texto(valor).normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .toUpperCase().replace(/\s+/g, ' ');
const inicioEntrega = /^(ENTREGA REALIZADA|ENTREGA EFETUADA|MERCADORIA ENTREGUE|ENTREGUE AO DESTINATARIO)\b/;
const entregaInvalida = /\b(NAO|PARCIAL|PARCIALMENTE|TENTATIVA|PREVISTA|PREVISAO|DEVOLUCAO|DEVOLVIDA|DEVOLVIDO|REMETENTE|CANCELADA|CANCELAMENTO|AGUARDANDO|EM PARTE|SEM CONFIRMACAO|SEM COMPROVANTE)\b/;
const cancelamentoEntrega = /ENTREGA CANCELADA|CANCELAMENTO DA ENTREGA|COMPROVANTE CANCELADO/;

function converterDataSsw(valor) {
  const data = texto(valor);
  if (!/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?$/.test(data)) return null;
  // As datas locais do rastreamento seguem a mesma convenção usada pelo app.
  const comFuso = /(?:Z|[+-]\d{2}:\d{2})$/.test(data) ? data : `${data}-04:00`;
  return instanteValido(comFuso) ? comFuso : null;
}

function previsaoSsw(descricao) {
  const partes = descricao.match(/Previs[aã]o de entrega\s*:\s*(\d{2})\/(\d{2})\/(\d{4}|\d{2})(?!\d)/i);
  if (!partes) return null;
  const [, dia, mes, ano] = partes;
  return converterDataSsw(`${ano.length === 2 ? `20${ano}` : ano}-${mes}-${dia}T00:00:00`)?.slice(0, 10) || null;
}

function interpretarResposta(dados, chave) {
  if (dados?.success === false && /^(?:NENHUM DOCUMENTO LOCALIZADO|DOCUMENTO NAO LOCALIZADO)\.?$/.test(normalizar(dados.message))) {
    return { resultado: 'SEM_RASTREIO' };
  }
  const documento = dados?.documento;
  const numero = String(documento?.header?.nro_nf ?? '').trim();
  if (dados?.success !== true || !/^\d{1,9}$/.test(numero) || !Array.isArray(documento.tracking) ||
      documento.tracking.some((evento) => !texto(evento?.ocorrencia))) return { resultado: 'FORMATO_ALTERADO' };
  if (Number(numero) !== Number(chave.slice(25, 34))) return { resultado: 'NAO_CORRELACIONADO' };

  const cancelada = documento.tracking.some((evento) =>
    cancelamentoEntrega.test(normalizar(`${evento.ocorrencia} ${texto(evento.descricao)}`)));
  const ocorrencias = documento.tracking.map((evento) => {
    const titulo = texto(evento.ocorrencia).replace(/\s+\(\d+\)$/, '');
    const descricao = texto(evento.descricao);
    const confirmada = !cancelada && inicioEntrega.test(normalizar(titulo)) &&
      !entregaInvalida.test(normalizar(`${titulo} ${descricao}`));
    const unidade = [texto(evento.dominio), texto(evento.filial)].filter(Boolean).join(' ');
    const dataHora = ((confirmada || entregaComRessalva(titulo, descricao)) && converterDataSsw(evento.data_hora_efetiva))
      || converterDataSsw(evento.data_hora);
    return { tipo: confirmada ? 'ENTREGA_CONFIRMADA' : 'MOVIMENTACAO', confirmada, dataHora,
      dataHoraTexto: texto(evento.data_hora), local: [texto(evento.cidade), unidade].filter(Boolean).join(' · '),
      titulo, descricao };
  });
  const previsaoEntrega = ocorrencias.map(({ descricao }) => previsaoSsw(descricao)).find(Boolean) || null;
  return { resultado: 'OK', ocorrencias, previsaoEntrega };
}

function criarProvedorSsw({ homologado = false, transporte } = {}) {
  const autorizado = homologado === true && typeof transporte === 'function';
  return { id: 'ssw', homologado: autorizado, async consultar(chave) {
    if (!autorizado) return { resultado: 'DESATIVADO' };
    if (!chaveValida(chave)) throw new Error('RASTREAMENTO_CHAVE_INVALIDA');
    let resposta;
    try {
      resposta = await transporte({ method: 'POST', url: endpointSsw, body: JSON.stringify({ chave_nfe: chave }),
        headers: { 'Content-Type': 'application/json' }, timeout: 15000, maxContentLength: 2_000_000 });
    } catch {
      return { resultado: 'INDISPONIVEL' };
    }
    if ([403, 429].includes(resposta.status)) return { resultado: `HTTP_${resposta.status}` };
    if (resposta.status !== 200) return { resultado: 'INDISPONIVEL' };
    try {
      return interpretarResposta(JSON.parse(resposta.data), chave);
    } catch {
      return { resultado: 'FORMATO_ALTERADO' };
    }
  } };
}

module.exports = { criarProvedorSsw };
