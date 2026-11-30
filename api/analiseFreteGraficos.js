const centavos = (valor) => valor != null && valor !== '' && Number.isFinite(Number(valor))
  ? Math.round(Number(valor) * 100) : null;

function resumirCtes(grupos, obterTaxas) {
  const resumo = { faturado: 0, totalCtes: 0, notasSemCte: 0, fretesSemValor: 0, frete: 0,
    tde: { valor: 0, quantidade: 0, conhecidos: 0 }, tda: { valor: 0, quantidade: 0, conhecidos: 0 },
    incidencia: { ambas: 0, somenteTde: 0, somenteTda: 0, semTaxas: 0, indisponivel: 0 },
    composicao: { frete: 0, tde: 0, tda: 0, outros: 0, ctes: 0 }, transportadoras: [] };
  const ctes = new Set();
  const vendas = new Set();
  const vendasPorTransportadora = new Map();
  const semCte = new Set();
  const transportadoras = new Map();
  for (const grupo of grupos) {
    const c = grupo.cte;
    if (!c) { for (const nota of grupo.notas) semCte.add(nota.NUNOTA); continue; }
    if (ctes.has(c.CHAVEACESSO)) continue;
    ctes.add(c.CHAVEACESSO);
    resumo.totalCtes++;
    const nome = String(c.TRANSPORTADORA_CTE || 'Transportadora do CT-e não informada');
    if (!transportadoras.has(nome)) {
      transportadoras.set(nome, { nome, faturado: 0, ctes: 0, frete: 0, fretesSemValor: 0,
        tde: { valor: 0, quantidade: 0, conhecidos: 0 }, tda: { valor: 0, quantidade: 0, conhecidos: 0 } });
      vendasPorTransportadora.set(nome, new Set());
    }
    const transportadora = transportadoras.get(nome);
    const vendasDoEmissor = vendasPorTransportadora.get(nome);
    for (const nota of grupo.notas) {
      if (Number(nota.CODTIPOPER) !== 35 || nota.NUNOTA == null) continue;
      const id = String(nota.NUNOTA);
      const valor = centavos(nota.VLRNOTA);
      if (valor == null) continue;
      if (!vendas.has(id)) {
        vendas.add(id);
        resumo.faturado += valor;
      }
      if (!vendasDoEmissor.has(id)) {
        vendasDoEmissor.add(id);
        transportadora.faturado += valor;
      }
    }
    transportadora.ctes++;
    const frete = centavos(c.FRETE_CTE_TOTAL);
    if (frete != null) { resumo.frete += frete; transportadora.frete += frete; }
    else { resumo.fretesSemValor++; transportadora.fretesSemValor++; }
    const taxas = obterTaxas(grupo) || {};
    const conhecidas = { tde: taxas.tdeDisponivel === true, tda: taxas.tdaDisponivel === true };
    const valores = { tde: conhecidas.tde ? Math.max(0, centavos(taxas.tde) || 0) : 0,
      tda: conhecidas.tda ? Math.max(0, centavos(taxas.tda) || 0) : 0 };
    for (const tipo of ['tde', 'tda']) {
      for (const destino of [resumo, transportadora]) {
        destino[tipo].conhecidos += Number(conhecidas[tipo]);
        destino[tipo].valor += valores[tipo];
        destino[tipo].quantidade += Number(valores[tipo] > 0);
      }
    }
    const categoria = !conhecidas.tde || !conhecidas.tda ? 'indisponivel'
      : valores.tde > 0 && valores.tda > 0 ? 'ambas' : valores.tde > 0 ? 'somenteTde'
        : valores.tda > 0 ? 'somenteTda' : 'semTaxas';
    resumo.incidencia[categoria]++;
    if (conhecidas.tde && conhecidas.tda && frete != null && frete >= valores.tde + valores.tda) {
      resumo.composicao.frete += frete;
      resumo.composicao.tde += valores.tde;
      resumo.composicao.tda += valores.tda;
      resumo.composicao.outros += frete - valores.tde - valores.tda;
      resumo.composicao.ctes++;
    }
  }
  resumo.notasSemCte = semCte.size;
  resumo.transportadoras = [...transportadoras.values()].sort((a, b) =>
    (b.tde.valor + b.tda.valor) - (a.tde.valor + a.tda.valor) || a.nome.localeCompare(b.nome, 'pt-BR'));
  const converter = (objeto) => {
    objeto.faturado /= 100;
    objeto.frete /= 100;
    objeto.tde.valor /= 100;
    objeto.tda.valor /= 100;
  };
  converter(resumo);
  resumo.transportadoras.forEach(converter);
  for (const campo of ['frete', 'tde', 'tda', 'outros']) resumo.composicao[campo] /= 100;
  return resumo;
}

module.exports = { resumirCtes };
