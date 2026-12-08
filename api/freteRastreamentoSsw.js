const { chaveValida, instanteValido } = require('./freteRastreamento');
const origem = 'https://ssw.inf.br';
const normalizar = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/\s+/g, ' ').trim();
const semRastreio = (html) => {
  const mensagem = normalizar(texto(String(html))
    .replace(/&([aeiou])(?:acute|circ|grave|tilde|uml);/gi, '$1').replace(/&ccedil;/gi, 'c'));
  return /\bDOCUMENTO NAO LOCALIZADO\b/.test(mensagem) ||
    /\b(?:NENHUM(?:A)? (?:RASTREAMENTO|OCORRENCIA|INFORMACAO DE RASTREAMENTO) (?:FOI )?(?:ENCONTRAD[OA]|DISPONIVEL)|NAO (?:HA|EXISTEM) (?:MAIS )?(?:DADOS|INFORMACOES|OCORRENCIAS) (?:DISPONIVEIS )?(?:DE|DO|PARA O) RASTREAMENTO|NAO FORAM ENCONTRAD[OA]S (?:DADOS|INFORMACOES|OCORRENCIAS) (?:DE|DO|PARA O) RASTREAMENTO)\b/.test(mensagem);
};
function texto(html) {
  return html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '').replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<[^>]+>/g, ' ').replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'").replace(/&#(\d+);/g, (_, n) => Number(n) <= 0x10ffff ? String.fromCodePoint(Number(n)) : '')
    .replace(/\s+/g, ' ').trim();
}

function atributo(tag, nome) {
  const match = tag.match(new RegExp(`(?:^|\\s)${nome}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'));
  return match ? (match[1] ?? match[2] ?? match[3]).replace(/&amp;/gi, '&').replace(/&quot;/gi, '"') : '';
}

function extrairDocumentId(html) {
  const inputs = [...html.matchAll(/<input\b[^>]*>/gi)].map(m => m[0])
    .filter(tag => atributo(tag, 'id').toUpperCase() === 'DOCUMENTID' || atributo(tag, 'name').toUpperCase() === 'DOCUMENTID');
  if (inputs.length !== 1) return null;
  try {
    const parametros = new URLSearchParams(decodeURIComponent(atributo(inputs[0], 'value')).replace(/\+/g, '%2B'));
    if ([...parametros.keys()].some(k => !['id', 'md', 'hs'].includes(k))) return null;
    for (const nome of ['id', 'md']) {
      if (parametros.getAll(nome).length !== 1 || !/^[a-zA-Z0-9_./+=-]{1,256}$/.test(parametros.get(nome) || '')) return null;
    }
    // A SSW pode incluir hs no DOCUMENTID retornado pela consulta DANFE.
    const hs = parametros.getAll('hs');
    if (hs.length > 1 || (hs.length === 1 && !/^[a-f0-9]{64}$/i.test(hs[0]))) return null;
    const url = new URL('/2/SSWDetalhado', origem);
    url.search = parametros.toString();
    return url.href;
  } catch { return null; }
}

function converterDataSsw(valor) {
  if (instanteValido(valor)) return valor;
  const m = String(valor).match(/^(\d{2})\/(\d{2})\/(\d{4}|\d{2})\s+(\d{2}):(\d{2})$/);
  if (!m) return null;
  const ano = m[3].length === 2 ? `20${m[3]}` : m[3];
  // O HTML não informa offset. No teste local, a convenção é America/Cuiaba (UTC-4).
  const iso = `${ano}-${m[2]}-${m[1]}T${m[4]}:${m[5]}:00-04:00`;
  return instanteValido(iso) ? iso : null;
}

function extrairDetalhe(html) {
  if (typeof html !== 'string' || html.length > 2_000_000) return null;
  const documento = extrairDocumentId(html);
  if (documento) return documento;
  const links = [...html.matchAll(/(?:onclick|href)\s*=\s*(["'])([\s\S]*?)\1/gi)].flatMap((m) => {
    const valor = m[2].replace(/&amp;/g, '&');
    return [valor, ...[...valor.matchAll(/['"]([^'"]+)['"]/g)].map((x) => x[1])];
  });
  const validos = new Set();
  for (const link of links) {
    try {
      const url = new URL(link, origem);
      const id = url.searchParams.get('id');
      const md = url.searchParams.get('md');
      if (url.origin !== origem || url.username || url.password || !/^\/2\/[a-zA-Z0-9_]+$/.test(url.pathname)) continue;
      if (!id || !md || !/^[a-zA-Z0-9_./+=-]{1,256}$/.test(id) || !/^[a-zA-Z0-9_./+=-]{1,256}$/.test(md)) continue;
      // Não seguir outros parâmetros, esquemas JS ou destinos fornecidos pelo HTML.
      const seguro = new URL(url.pathname, origem);
      seguro.searchParams.set('id', id); seguro.searchParams.set('md', md);
      validos.add(seguro.href);
    } catch { /* Link não reconhecido; não executar JavaScript. */ }
  }
  return validos.size === 1 ? [...validos][0] : null;
}

function extrairOcorrencias(html, converterData = () => null) {
  if (typeof html !== 'string' || html.length > 2_000_000) return { resultado: 'FORMATO_ALTERADO' };
  const ocorrencias = [];
  for (const tr of html.matchAll(/<tr\b([^>]*)>([\s\S]*?)<\/tr>/gi)) {
    const classes = atributo(tr[1], 'class').split(/\s+/);
    if (!classes.some(c => /^background(?:\d|-)/i.test(c)) || classes.some(c => /^height-\d+px$/.test(c))) continue;
    const td = [...tr[2].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map((m) => texto(m[1]));
    if (!td.some(Boolean)) continue; // A página intercala linhas vazias de espaçamento.
    if (td.length < 3 || !td[0] || !td[2]) return { resultado: 'FORMATO_ALTERADO' };
    const tituloHtml = [...tr[2].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)][2]?.[1];
    const titulo = texto(tituloHtml?.match(/<(?:b|strong)\b[^>]*>([\s\S]*?)<\/(?:b|strong)>/i)?.[1] || td[2]);
    const situacao = normalizar(td[2]);
    const entrega = /^(ENTREGA REALIZADA|ENTREGA EFETUADA|MERCADORIA ENTREGUE|ENTREGUE AO DESTINATARIO)\b/.test(situacao)
      && !/\b(NAO|PARCIAL|PARCIALMENTE|TENTATIVA|PREVISTA|PREVISAO|DEVOLUCAO|DEVOLVIDA|DEVOLVIDO|REMETENTE|CANCELADA|CANCELAMENTO|AGUARDANDO|EM PARTE|SEM CONFIRMACAO|SEM COMPROVANTE)\b/.test(situacao);
    ocorrencias.push({ tipo: entrega ? 'ENTREGA_CONFIRMADA' : 'MOVIMENTACAO', confirmada: entrega,
      dataHora: converterData(td[0]), dataHoraTexto: td[0], local: td[1], descricao: td[2], titulo });
  }
  if (ocorrencias.some((o) => /ENTREGA CANCELADA|CANCELAMENTO DA ENTREGA|COMPROVANTE CANCELADO/.test(normalizar(o.descricao)))) {
    for (const o of ocorrencias) { o.confirmada = false; o.tipo = 'MOVIMENTACAO'; }
  }
  const previsao = texto(html).match(/Previs[aã]o de entrega\s*:\s*(\d{2})\/(\d{2})\/(\d{4}|\d{2})(?!\d)/i);
  const previsaoEntrega = previsao ? `${previsao[3].length === 2 ? `20${previsao[3]}` : previsao[3]}-${previsao[2]}-${previsao[1]}` : null;
  if (!ocorrencias.length) return { resultado: semRastreio(html) ? 'SEM_RASTREIO' : 'FORMATO_ALTERADO' };
  return { resultado: 'OK', ocorrencias, previsaoEntrega };
}

function criarProvedorSsw({ homologado = false, transporte, campoChave, converterData } = {}) {
  const autorizado = homologado === true && typeof transporte === 'function' && typeof converterData === 'function'
    && /^[a-zA-Z][a-zA-Z0-9_]{0,50}$/.test(campoChave || '');
  return { id: 'ssw', homologado: Boolean(autorizado), async consultar(chave) {
    if (!autorizado) return { resultado: 'DESATIVADO' };
    if (!chaveValida(chave)) throw new Error('RASTREAMENTO_CHAVE_INVALIDA');
    try {
      const post = await transporte({ method: 'POST', url: `${origem}/2/rastreamento_danfe`,
        body: new URLSearchParams({ urlori: '', [campoChave]: chave }).toString(),
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, timeout: 15000, maxRedirects: 0,
        maxContentLength: 2_000_000, validateStatus: () => true });
      if ([403, 429].includes(post.status)) return { resultado: `HTTP_${post.status}` };
      if (post.status !== 200) return { resultado: 'INDISPONIVEL' };
      const link = extrairDetalhe(post.data);
      if (!link) return { resultado: semRastreio(post.data) ? 'SEM_RASTREIO' : 'FORMATO_ALTERADO' };
      const detalhe = await transporte({ method: 'GET', url: link, timeout: 15000, maxRedirects: 0,
        maxContentLength: 2_000_000, validateStatus: () => true });
      if ([403, 429].includes(detalhe.status)) return { resultado: `HTTP_${detalhe.status}` };
      if (detalhe.status !== 200) return { resultado: 'INDISPONIVEL' };
      if (typeof detalhe.data !== 'string') return { resultado: 'FORMATO_ALTERADO' };
      const numeroFiscal = texto(detalhe.data).match(/\bN\s*Fiscal\s*:\s*(\d+)/i)?.[1];
      const peloFluxoDanfe = extrairDocumentId(post.data) === link && numeroFiscal
        && Number(numeroFiscal) === Number(chave.slice(25, 34));
      // A resposta atual não repete a chave. O DOCUMENTID vem exclusivamente do POST dessa DANFE.
      if (!texto(detalhe.data).includes(chave) && !peloFluxoDanfe) return { resultado: 'NAO_CORRELACIONADO' };
      return extrairOcorrencias(detalhe.data, converterData);
    } catch { return { resultado: 'INDISPONIVEL' }; }
  } };
}

module.exports = { criarProvedorSsw, extrairDetalhe, extrairDocumentId, extrairOcorrencias, converterDataSsw };
