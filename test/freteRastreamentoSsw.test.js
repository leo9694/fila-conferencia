const test = require('node:test');
const assert = require('node:assert/strict');
const { criarProvedorSsw, extrairDetalhe, extrairDocumentId, extrairOcorrencias, converterDataSsw } = require('../api/freteRastreamentoSsw');

const html = (situacao) => `<table><tr class="background1"><td><p>23/11/26 10:00</p></td><td><p>Jaciara</p></td><td><p>${situacao}</p></td></tr></table>`;
const converterData = () => '2026-11-23T10:00:00-04:00';
const baseChave = '5126111234567800019555001000000001112345678';
let somaDv = 0;
for (let i = 42, peso = 2; i >= 0; i--, peso = peso === 9 ? 2 : peso + 1) somaDv += Number(baseChave[i]) * peso;
const chaveDv = 11 - somaDv % 11;
const chaveNfe = baseChave + (chaveDv >= 10 ? 0 : chaveDv);

test('extrai id e md de onclick sem executar JavaScript e recusa destino externo ou ambíguo', () => {
  const dado = `<a onclick="abrir('/2/rastreamento?id=abc123&amp;md=xyz');">Ver</a>`;
  assert.equal(extrairDetalhe(dado), 'https://ssw.inf.br/2/rastreamento?id=abc123&md=xyz');
  assert.equal(extrairDetalhe(`<a href="https://outro.test/2/rastreamento?id=abc&md=def">Ver</a>`), null);
  assert.equal(extrairDetalhe(dado + `<a href="/2/rastreamento?id=outro&md=xyz">Outra</a>`), null);
  assert.equal(extrairDetalhe(`<a href="javascript:alert(1)">Ver</a>`), null);
});

test('reconhece entrega inequívoca e mantém previsão separada', () => {
  const r = extrairOcorrencias(html('ENTREGA REALIZADA ao destinatário') + '<p>Previsão de entrega: 25/11/2026</p>', converterData);
  assert.equal(r.resultado, 'OK'); assert.equal(r.ocorrencias[0].tipo, 'ENTREGA_CONFIRMADA');
  assert.equal(r.previsaoEntrega, '2026-11-25');
  for (const situacao of ['EM ROTA DE ENTREGA', 'TRANSBORDO', 'PREVISÃO DE ENTREGA', 'ENTREGA NÃO REALIZADA',
    'ENTREGA REALIZADA PARCIALMENTE', 'TENTATIVA DE ENTREGA', 'ENTREGA REALIZADA CANCELADA',
    'ENTREGA REALIZADA SEM CONFIRMACAO', 'ENTREGA REALIZADA AO REMETENTE', 'ENTREGA REALIZADA EM PARTE']) {
    assert.equal(extrairOcorrencias(html(situacao), converterData).ocorrencias[0].confirmada, false);
  }
  assert(extrairOcorrencias(html('ENTREGA REALIZADA') + html('CANCELAMENTO DA ENTREGA'), converterData).ocorrencias.every(o => !o.confirmada));
});

test('HTML alterado e ausência de rastreio retornam diagnóstico sem entrega', () => {
  assert.equal(extrairOcorrencias('<div>layout novo</div>').resultado, 'FORMATO_ALTERADO');
  assert.equal(extrairOcorrencias('<div>Nenhum rastreamento encontrado</div>').resultado, 'SEM_RASTREIO');
  assert.equal(extrairOcorrencias('<div>N&atilde;o h&aacute; mais informa&ccedil;&otilde;es de rastreamento.</div>').resultado, 'SEM_RASTREIO');
  assert.equal(extrairOcorrencias('<div>Usuário não encontrado</div>').resultado, 'FORMATO_ALTERADO');
  assert.equal(extrairOcorrencias('<div>Nenhum servidor disponível</div>').resultado, 'FORMATO_ALTERADO');
});

test('POST DANFE reconhece o aviso Documento não localizado da SSW como ausência de rastreio', async () => {
  const provedor = criarProvedorSsw({ homologado: true, campoChave: 'danfe', converterData,
    transporte: async (requisicao) => {
      assert.equal(requisicao.method, 'POST');
      return { status: 200, data: '<form><input name="danfe"><div id="erro">Documento n&atilde;o localizado.</div></form>' };
    }
  });
  assert.deepEqual(await provedor.consultar(chaveNfe), { resultado: 'SEM_RASTREIO' });
});

test('sem homologação não executa transporte nem tenta contornar bloqueio', async () => {
  const p = criarProvedorSsw({ transporte() { assert.fail('Não pode consultar'); } });
  assert.equal(p.homologado, false); assert.equal((await p.consultar('qualquer')).resultado, 'DESATIVADO');
});

test('403 para na primeira requisição, sem retry, navegador ou serviço terceiro', async () => {
  let chamadas = 0;
  const p = criarProvedorSsw({ homologado: true, campoChave: 'chave', converterData,
    transporte: async (req) => { chamadas++; assert.equal(req.method, 'POST'); assert.equal(req.maxRedirects, 0); return { status: 403 }; } });
  const chave = '51261112345678000195550010000000011123456780';
  // Chave calculada com DV válido para o teste do contrato HTTP.
  const base = chave.slice(0, 43); let soma = 0;
  for (let i = 42, peso = 2; i >= 0; i--, peso = peso === 9 ? 2 : peso + 1) soma += Number(base[i]) * peso;
  const dv = 11 - soma % 11;
  assert.equal((await p.consultar(base + (dv >= 10 ? 0 : dv))).resultado, 'HTTP_403'); assert.equal(chamadas, 1);
});

test('contrato homologado envia DANFE por POST e extrai o detalhe correlacionado por id e md', async () => {
  const chamadas = [];
  const p = criarProvedorSsw({ homologado: true, campoChave: 'campoHomologado', converterData, transporte: async (req) => {
    chamadas.push(req);
    return chamadas.length === 1 ? { status: 200, data: `<a onclick="abrir('/2/rastreamento?id=123&md=abc')">Ver</a>` }
      : { status: 200, data: `<p>${chaveNfe}</p>` + html('MERCADORIA ENTREGUE ao destinatário') };
  } });
  const r = await p.consultar(chaveNfe);
  assert.equal(r.resultado, 'OK'); assert.equal(r.ocorrencias[0].tipo, 'ENTREGA_CONFIRMADA');
  assert.equal(chamadas.length, 2); assert.equal(chamadas[0].method, 'POST');
  assert.equal(new URLSearchParams(chamadas[0].body).get('campoHomologado'), chaveNfe);
  assert.equal(chamadas[1].method, 'GET'); assert.equal(new URL(chamadas[1].url).searchParams.get('id'), '123');
});

test('não confirma entrega de resposta que não pertence à chave consultada', async () => {
  let chamadas = 0;
  const p = criarProvedorSsw({ homologado: true, campoChave: 'chave', converterData, transporte: async () => ++chamadas === 1
    ? { status: 200, data: '<a href="/2/rastreamento?id=123&md=abc">Ver</a>' }
    : { status: 200, data: html('ENTREGA REALIZADA') } });
  assert.equal((await p.consultar(chaveNfe)).resultado, 'NAO_CORRELACIONADO');
});

test('indisponibilidade HTTP não é interpretada como entrega nem repetida', async () => {
  let chamadas = 0;
  const p = criarProvedorSsw({ homologado: true, campoChave: 'chave', converterData, transporte: async () => {
    chamadas++; return { status: 503, data: html('ENTREGA REALIZADA') };
  } });
  assert.equal((await p.consultar(chaveNfe)).resultado, 'INDISPONIVEL'); assert.equal(chamadas, 1);
});

const documentId = '<input type=hidden id=DOCUMENTID value="id%3Dabc123%26md%3Dxyz456">';
const atual = (situacao) => `<tr class="mb-4 background-white"><td>23/11/26 10:31</td><td>UNIDADE</td>
  <td><p class=titulo><b>${situacao}</b></p><p>Detalhamento da ocorrência.</p></td></tr>
  <tr class="height-8px background-white"><td></td><td></td><td></td></tr>`;

test('DOCUMENTID atual gera o GET detalhado sem executar JavaScript nem aceitar parâmetros inesperados', () => {
  assert.equal(extrairDocumentId(documentId), 'https://ssw.inf.br/2/SSWDetalhado?id=abc123&md=xyz456');
  assert.equal(extrairDetalhe(documentId), extrairDocumentId(documentId));
  const base64 = '<input id=DOCUMENTID value="id%3Dabc123%26md%3Dab%2Bcd%2Fef%3D%3D">';
  assert.equal(new URL(extrairDocumentId(base64)).searchParams.get('md'), 'ab+cd/ef==');
  for (const valor of ['id=x&md=y&url=https://outro.test', 'id=x&id=z&md=y', 'id=x', '%ZZ', 'id=x&md=javascript:alert(1)']) {
    assert.equal(extrairDocumentId(`<input id=DOCUMENTID value="${valor}">`), null);
  }
});

test('HTML atual aceita lista de classes e ignora espaçadores, com previsão em ano curto', () => {
  const r = extrairOcorrencias(atual('MERCADORIA EM CONFERENCIA NO CLIENTE') +
    '<tr class="height-10px background-color-gray94"><td></td><td>Rodapé</td></tr>' +
    '<div>Previsão de entrega:<span>25/11/26</span></div>', converterDataSsw);
  assert.equal(r.resultado, 'OK'); assert.equal(r.ocorrencias.length, 1);
  assert.equal(r.ocorrencias[0].confirmada, false);
  assert.equal(r.ocorrencias[0].titulo, 'MERCADORIA EM CONFERENCIA NO CLIENTE');
  assert.equal(r.ocorrencias[0].dataHora, '2026-11-23T10:31:00-04:00');
  assert.equal(r.previsaoEntrega, '2026-11-25');
  assert.equal(converterDataSsw('31/02/26 25:00'), null);
});

test('fluxo DANFE preserva hs da SSW e rejeita valores inválidos ou duplicados', async () => {
  const hs = 'a1'.repeat(32);
  const documentIdComHs = `<input id=DOCUMENTID value="id%3Dabc123%26md%3Dxyz456%26hs%3D${hs}">`;
  const chamadas = [];
  const p = criarProvedorSsw({ homologado: true, campoChave: 'danfe', converterData: converterDataSsw, transporte: async req => {
    chamadas.push(req);
    return req.method === 'POST' ? { status: 200, data: documentIdComHs }
      : { status: 200, data: '<span>N Fiscal:</span><span>1</span>' + atual('MERCADORIA ENTREGUE') };
  } });
  const resultado = await p.consultar(chaveNfe);
  assert.equal(resultado.resultado, 'OK');
  assert.equal(resultado.ocorrencias[0].confirmada, true);
  assert.equal(chamadas[1].url, `https://ssw.inf.br/2/SSWDetalhado?id=abc123&md=xyz456&hs=${hs}`);
  assert.equal(extrairDocumentId(`<input id=DOCUMENTID value="id=x&md=y&hs=${hs}&hs=${hs}">`), null);
  assert.equal(extrairDocumentId('<input id=DOCUMENTID value="id=x&md=y&hs=abc">'), null);
});

test('fluxo DANFE correlaciona DOCUMENTID com número fiscal sem exigir chave completa no detalhe', async () => {
  const chamadas = [];
  const p = criarProvedorSsw({ homologado: true, campoChave: 'danfe', converterData: converterDataSsw, transporte: async req => {
    chamadas.push(req);
    return chamadas.length === 1 ? { status: 200, data: documentId }
      : { status: 200, data: '<span>N Fiscal:</span><span>1</span>' + atual('ENTREGA REALIZADA') };
  } });
  const r = await p.consultar(chaveNfe);
  assert.equal(r.resultado, 'OK'); assert.equal(r.ocorrencias[0].confirmada, true);
  assert.equal(new URLSearchParams(chamadas[0].body).get('danfe'), chaveNfe);
  assert.equal(chamadas[1].url, extrairDocumentId(documentId));
});

test('DOCUMENTID não permite confirmar entrega se número fiscal do detalhe divergir', async () => {
  let chamadas = 0;
  const p = criarProvedorSsw({ homologado: true, campoChave: 'danfe', converterData: converterDataSsw,
    transporte: async () => ++chamadas === 1 ? { status: 200, data: documentId }
      : { status: 200, data: '<span>N Fiscal: 2</span>' + atual('ENTREGA REALIZADA') } });
  assert.equal((await p.consultar(chaveNfe)).resultado, 'NAO_CORRELACIONADO');
});
