const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { resumirCtes } = require('../api/analiseFreteGraficos');
const fonte = fs.readFileSync(require('node:path').join(__dirname, '../frontend/analise-frete-graficos.js'), 'utf8');
function elemento(tag) {
  const eventos = {};
  return { tag, children: [], style: {}, atributos: {},
    append(...nos) { this.children.push(...nos); }, replaceChildren(...nos) { this.children = nos; },
    setAttribute(nome, valor) { this.atributos[nome] = valor; },
    addEventListener(nome, fn) { eventos[nome] = fn; }, click() { eventos.click?.(); },
    showModal() { this.open = true; }, close() { this.open = false; eventos.close?.(); },
    set textContent(v) { this.children = [String(v)]; },
    get textContent() { return this.children.map(n => typeof n === 'string' ? n : n.textContent).join(''); } };
}
function ambiente(fetch) {
  const window = {};
  const document = { body: elemento('body'), createElement: elemento };
  vm.runInNewContext(fonte, { document, window, fetch, AbortController });
  return { api: window.AnaliseFreteGraficos, dialogo: () => document.body.children[0] };
}
test('painel carrega a seleção, apresenta os gráficos e permite alternar quantidade', async () => {
  const resumo = resumirCtes([{ cte: { CHAVEACESSO: 'x', FRETE_CTE_TOTAL: 100, TRANSPORTADORA_CTE: '<Emissor>' },
    notas: [{ NUNOTA: 1, CODTIPOPER: 35, VLRNOTA: 500 }] }],
    () => ({ tde: 20, tda: 10, tdeDisponivel: true, tdaDisponivel: true }));
  const parametros = { consultaId: 'consulta', empresa: 1, filtrosColunas: { tda: ['R$ 10,00'] } };
  const { api, dialogo } = ambiente(async (url, opcoes) => {
    assert.equal(url, '/api/transporte/analise-frete/graficos');
    assert.equal(opcoes.method, 'POST');
    assert.deepEqual(JSON.parse(opcoes.body), parametros);
    return { ok: true, json: async () => ({ graficos: resumo }) };
  });
  await api.abrir(parametros);
  assert(dialogo().open);
  assert.match(dialogo().textContent, /Total TDE.*20,00/);
  assert.match(dialogo().textContent, /Total TDA.*10,00/);
  assert.match(dialogo().textContent, /<Emissor>/);
  const corpo = dialogo().children[1];
  assert.match(corpo.children[0].children[0].textContent, /Total faturado.*500,00/);
  assert.match(corpo.children[0].textContent, /20,00% do faturamento/);
  const custos = corpo.children.find(secao => secao.textContent.startsWith('Frete sobre o faturamento'));
  assert.match(custos.textContent, /<Emissor>20,00%/);
  const ranking = corpo.children.find(secao => secao.textContent.startsWith('Taxas por transportadora'));
  const botoes = ranking.children[0].children[1];
  botoes.children[1].click();
  assert.equal(botoes.children[1].atributos['aria-pressed'], 'true');
  assert.match(ranking.children[1].textContent, /TDE1TDA1/);
  const tabela = corpo.children.find(secao => secao.textContent.startsWith('Resumo por transportadora'));
  assert.match(tabela.textContent, /20,001\/1 · 100%/);
  assert.match(tabela.textContent, /TransportadoraValor faturadoCT-es/);
  assert.match(tabela.textContent, /<Emissor>R\$\s500,00/);
  assert.match(tabela.textContent, /Frete \/ faturamento.*20,00%/);
});
test('não apresenta percentual geral como completo quando há CT-e sem valor de frete', async () => {
  const resumo = resumirCtes([
    { cte: { CHAVEACESSO: 'a', FRETE_CTE_TOTAL: 4322.40, TRANSPORTADORA_CTE: 'Emissor A' },
      notas: [{ NUNOTA: 1, CODTIPOPER: 35, VLRNOTA: 57525.88 }] },
    { cte: { CHAVEACESSO: 'b', FRETE_CTE_TOTAL: null, TRANSPORTADORA_CTE: 'Emissor B' },
      notas: [{ NUNOTA: 2, CODTIPOPER: 35, VLRNOTA: 200 }] }
  ], () => ({}));
  const { api, dialogo } = ambiente(async () => ({ ok: true, json: async () => ({ graficos: resumo }) }));
  await api.abrir({ consultaId: 'x' });
  assert.match(dialogo().textContent, /Percentual geral indisponível/);
  assert.match(dialogo().textContent, /Emissor A7,51%/);
  assert.doesNotMatch(dialogo().textContent, /Emissor B\d+,\d+%/);
});

test('compara total e transportadoras na mesma escala mostrando as bases de faturamento', async () => {
  const resumo = resumirCtes([
    { cte: { CHAVEACESSO: 'a', FRETE_CTE_TOTAL: 76.60, TRANSPORTADORA_CTE: 'Carvalima' },
      notas: [{ NUNOTA: 1, CODTIPOPER: 35, VLRNOTA: 1000 }] },
    { cte: { CHAVEACESSO: 'b', FRETE_CTE_TOTAL: 25.20, TRANSPORTADORA_CTE: 'Outra' },
      notas: [{ NUNOTA: 2, CODTIPOPER: 35, VLRNOTA: 1000 }] }
  ], () => ({}));
  const { api, dialogo } = ambiente(async () => ({ ok: true, json: async () => ({ graficos: resumo }) }));
  await api.abrir({ consultaId: 'x' });
  const secao = dialogo().children[1].children.find(el => el.textContent.startsWith('Frete sobre o faturamento'));
  const [total, carvalima] = secao.children.find(el => el.className === 'frete-graficos-custos').children;
  assert.match(total.textContent, /Total da seleção5,09%.*101,80 de frete sobre R\$\s2\.000,00 faturados/);
  assert.match(carvalima.textContent, /Carvalima7,66%.*76,60 de frete sobre R\$\s1\.000,00 faturados/);
  const largura = linha => parseFloat(linha.children[1].children[0].style.width);
  assert.equal(largura(carvalima), 100);
  assert.equal(Math.round(largura(total)), 66);
});

test('fechar o painel cancela a consulta e ignora resposta tardia', async () => {
  let resolver; let sinal;
  const { api, dialogo } = ambiente(async (_, opcoes) => { sinal = opcoes.signal; return new Promise(r => { resolver = r; }); });
  const pedido = api.abrir({ consultaId: 'x' });
  api.fechar(); assert(sinal.aborted);
  resolver({ ok: true, json: async () => ({ graficos: { totalCtes: 0 } }) });
  await pedido;
  assert.equal(dialogo().open, false);
  assert(!dialogo().textContent.includes('Nenhum CT-e'));
});
