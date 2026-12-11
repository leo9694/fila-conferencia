const moeda = (v) => v == null ? '—' : Number(v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const numero = (v) => Number(v || 0).toLocaleString('pt-BR');
const data = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v || '') ? v.split('-').reverse().join('/') : (v || '—');
const camposNota = {
  nota: (n) => n.NUMNOTA || '—',
  data: (n) => data(n.DATA_PEDIDO),
  cliente: (n) => `${n.CODPARC || '—'} - ${n.CLIENTE || 'Cliente sem nome'}`,
  destino: (n) => n.CIDADE || '—',
  transportadora: (n) => n.TRANSPORTADORA || '—',
  venda: (n) => moeda(n.VLRNOTA),
  peso: (n) => numero(n.PESO),
  volumes: (n) => numero(n.QTDVOL)
};
const simuladas = new Set(['regiao', 'sugerido', 'diferenca']);
const colunas = new Set([...Object.keys(camposNota), ...simuladas, 'rastreio', 'cte', 'cteAdicional', 'tde', 'tda', 'real']);
const numericas = new Set(['venda', 'peso', 'volumes', 'sugerido', 'tde', 'tda', 'real', 'diferenca']);

function lerColunas(query, permiteColuna = (coluna) => colunas.has(coluna)) {
  const selecao = query.filtrosColunas ?? {};
  if (typeof selecao !== 'object' || Array.isArray(selecao)) throw new Error('Filtro de coluna inválido.');
  const filtros = Object.entries(selecao);
  const ordem = query.ordemColuna;
  const opcoes = query.opcoesColuna;
  if (filtros.some(([coluna, valores]) => !permiteColuna(coluna) || !Array.isArray(valores) ||
    valores.some((valor) => typeof valor !== 'string')) ||
    (ordem && (!permiteColuna(ordem.coluna) || !['asc', 'desc'].includes(ordem.direcao))) ||
    (opcoes && !permiteColuna(opcoes))) {
    throw new Error('Filtro ou ordenação de coluna inválida.');
  }
  return { filtros: filtros.map(([coluna, valores]) => [coluna, new Set(valores)]), ordem, opcoes };
}

function valoresColuna(grupo, coluna, consolidar, valorTde, valorTda, valorReal, tiposAdicional) {
  if (Object.hasOwn(camposNota, coluna)) return grupo.notas.map(camposNota[coluna]).map(String);
  if (coluna === 'cte') return [grupo.cte ? String(grupo.cte.NUM_CTE || '—')
    : grupo.notas.some((nota) => nota.adicionais?.length) ? 'Somente CT-e adicional' : 'Sem CT-e emitido vinculado'];
  if (coluna === 'cteAdicional') return grupo.notas.flatMap((nota) => nota.adicionais?.length
    ? nota.adicionais.flatMap(tiposAdicional) : ['—']);
  if (coluna === 'real') return [moeda(valorReal(grupo))];
  if (coluna === 'tde') return [moeda(valorTde(grupo))];
  if (coluna === 'tda') return [moeda(valorTda(grupo))];
  const nota = consolidar(grupo);
  if (coluna === 'diferenca' && nota.grupoIncompleto) return ['CT-e com notas fora do período'];
  if (!nota.simulacoes.length) return ['—'];
  return nota.simulacoes.map((s) => {
    if (coluna === 'regiao') return s.regiao || 'Rota direta';
    if (coluna === 'sugerido') return s.erro ? 'Cálculo indisponível — revisar fórmula/rotas' : moeda(s.valor);
    return moeda(s.diferenca);
  });
}

function compararColuna(coluna, a, b) {
  if (numericas.has(coluna)) {
    const converter = (v) => Number(v.replace(/[^\d,-]/g, '').replace(',', '.')) || 0;
    return converter(a) - converter(b);
  }
  if (coluna === 'data') {
    const iso = (v) => v.split('/').reverse().join('-');
    return iso(a).localeCompare(iso(b));
  }
  return a.localeCompare(b, 'pt-BR', { numeric: true, sensitivity: 'base' });
}

module.exports = { lerColunas, valoresColuna, compararColuna, simuladas };
