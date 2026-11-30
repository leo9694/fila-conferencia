const test = require('node:test');
const assert = require('node:assert/strict');
const { resumirCtes } = require('../api/analiseFreteGraficos');
const { carregarAnaliseFrete } = require('../api/analiseFrete');
const grupo = (chave, frete, transportadora = 'Emissor CT-e') => ({ cte: { CHAVEACESSO: chave,
  FRETE_CTE_TOTAL: frete, TRANSPORTADORA_CTE: transportadora }, notas: [{ NUNOTA: 1 }, { NUNOTA: 2 }] });
const conhecidas = (tde, tda) => ({ tde, tda, tdeDisponivel: true, tdaDisponivel: true });

test('gráficos contam CT-e uma vez e não multiplicam taxas pelas notas vinculadas', () => {
  const g = grupo('a', 100);
  const r = resumirCtes([g, g, { notas: [{ NUNOTA: 3 }], cte: null }], () => conhecidas(15.25, 20.10));
  assert.equal(r.totalCtes, 1);
  assert.equal(r.notasSemCte, 1);
  assert.equal(r.frete, 100);
  assert.deepEqual(r.tde, { valor: 15.25, quantidade: 1, conhecidos: 1 });
  assert.equal(r.tda.valor, 20.10);
  assert.equal(r.composicao.outros, 64.65);
  assert.equal(r.incidencia.ambas, 1);
  assert.equal(r.transportadoras[0].nome, 'Emissor CT-e');
});

test('XML indisponível não é classificado como isento e composição exclui valores incompatíveis', () => {
  const taxas = new Map([
    ['a', conhecidas(null, null)], ['b', { tde: 5, tdeDisponivel: true, tdaDisponivel: false }],
    ['c', conhecidas(60, 50)], ['d', conhecidas(20, null)], ['e', conhecidas(null, 10)]
  ]);
  const r = resumirCtes(['a', 'b', 'c', 'd', 'e'].map(chave => grupo(chave, 100)), g => taxas.get(g.cte.CHAVEACESSO));
  assert.deepEqual(r.incidencia, { ambas: 1, somenteTde: 1, somenteTda: 1, semTaxas: 1, indisponivel: 1 });
  assert.equal(r.tda.conhecidos, 4);
  assert.equal(r.composicao.ctes, 3);
  assert.equal(r.composicao.frete, 300);
  assert.equal(r.composicao.outros, 270);
  assert.equal(resumirCtes([grupo('f', null)], () => ({})).fretesSemValor, 1);
});

test('faturamento considera vendas com CT-e uma vez no total e uma vez por transportadora', () => {
  const venda = { NUNOTA: 1, CODTIPOPER: 35, VLRNOTA: '125.35' };
  const outraVenda = { NUNOTA: 2, CODTIPOPER: '35', VLRNOTA: 200.29 };
  const bonificacao = { NUNOTA: 3, CODTIPOPER: 10, VLRNOTA: 90 };
  const semCte = { NUNOTA: 4, CODTIPOPER: 35, VLRNOTA: 400 };
  const r = resumirCtes([
    { ...grupo('a', 100, 'Transportadora A'), notas: [venda, bonificacao] },
    { ...grupo('b', 100, 'Transportadora A'), notas: [venda, outraVenda] },
    { ...grupo('c', 100, 'Transportadora B'), notas: [venda] },
    { cte: null, notas: [semCte] }
  ], () => conhecidas(null, null));
  assert.equal(r.faturado, 325.64);
  assert.deepEqual(r.transportadoras.map(({ faturado }) => faturado), [325.64, 125.35]);
});

test('gráficos usam filtros em todas as páginas e carregam taxas em lote sem simular fretes desnecessariamente', async () => {
  const chaves = Array.from({ length: 35 }, (_, i) => String(i + 1).padStart(44, '0'));
  const notas = chaves.map((CHAVEACESSO, i) => ({ NUNOTA: i + 1, NUMNOTA: i + 1, CODEMP: 1,
    CHAVEACESSO, CODTIPOPER: 35, VLRNOTA: 500, TRANSPORTADORA_CTE: 'Emissor', FRETE_CTE_TOTAL: 100, CLIENTE: 'Cliente' }));
  let xml = 0; let simulacoes = 0; let bases = 0;
  const executar = async (sql) => {
    if (sql.startsWith('WITH NOTAS')) { bases++; return notas; }
    if (sql.startsWith('WITH XML_CTE')) {
      xml++;
      return chaves.filter(chave => sql.includes(chave)).map(chave => ({ CHAVEACESSO: chave, VALOR_TDE: 0, VALOR_TDA: 10 }));
    }
    simulacoes++; return [];
  };
  const filtros = { dataInicial: '2026-11-01', dataFinal: '2026-11-27' };
  const primeira = await carregarAnaliseFrete(filtros, executar);
  const antes = simulacoes;
  const completa = await carregarAnaliseFrete({ ...filtros, consultaId: primeira.consultaId, graficos: true }, executar);
  assert.equal(completa.graficos.totalCtes, 35);
  assert.equal(completa.graficos.faturado, 17500);
  assert.equal(completa.graficos.tda.valor, 350);
  assert.equal(completa.graficos.tde.conhecidos, 35);
  assert.equal(completa.graficos.incidencia.somenteTda, 35);
  const filtrada = await carregarAnaliseFrete({ ...filtros, consultaId: primeira.consultaId,
    graficos: true, filtrosColunas: { nota: ['35'] } }, executar);
  assert.equal(filtrada.graficos.totalCtes, 1);
  assert.equal(filtrada.graficos.faturado, 500);
  assert.equal(filtrada.graficos.tda.valor, 10);
  assert.equal(bases, 1);
  assert.equal(xml, 2);
  assert.equal(simulacoes, antes);
  assert(!JSON.stringify(completa).includes(chaves[0]));
});
