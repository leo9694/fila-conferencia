(function () {
  const moeda = (v) => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  const numero = (v) => Number(v || 0).toLocaleString('pt-BR');
  const percentual = (v, total) => `${(total > 0 ? v / total * 100 : 0).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`;
  const pesoFrete = (dados) => dados.faturado > 0 && dados.fretesSemValor === 0
    ? dados.frete / dados.faturado * 100 : null;
  const formatarPesoFrete = (valor) => valor == null ? '—'
    : valor.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + '%';
  const cores = { tde: '#087f6d', tda: '#df9438', ambas: '#5379b3', sem: '#b7ccc6', desconhecido: '#d8dee4' };
  let dialogo;
  let corpo;
  let requisicao;
  const criar = (tag, classe, texto) => {
    const el = document.createElement(tag);
    if (classe) el.className = classe;
    if (texto != null) el.textContent = texto;
    return el;
  };
  function cartao(titulo) {
    const secao = criar('section', 'frete-graficos-cartao');
    secao.append(criar('h3', '', titulo));
    return secao;
  }
  function barra(nome, valor, maximo, cor, formatar = moeda) {
    const linha = criar('div', 'frete-graficos-barra');
    const rotulo = criar('div', 'frete-graficos-barra-rotulo');
    rotulo.append(criar('span', '', nome), criar('strong', '', formatar(valor)));
    const trilho = criar('div', 'frete-graficos-trilho');
    const medida = criar('div');
    medida.style.width = `${Math.max(0, Math.min(100, maximo > 0 ? valor / maximo * 100 : 0))}%`;
    medida.style.background = cor;
    trilho.append(medida);
    linha.title = `${nome}: ${formatar(valor)}`;
    linha.append(rotulo, trilho);
    return linha;
  }
  function pizzaFinanceira(fatias, total) {
    const layout = criar('div', 'frete-graficos-pizza-layout');
    const pizza = criar('div', 'frete-graficos-pizza');
    const legenda = criar('ul', 'frete-graficos-pizza-legenda');
    legenda.tabIndex = 0;
    legenda.setAttribute('aria-label', 'Detalhes das fatias');
    let acumulado = 0;
    const faixas = [];
    for (const fatia of fatias) {
      const proporcao = fatia.valor / total * 100;
      if (proporcao > 0) {
        faixas.push(`${fatia.cor} ${acumulado}% ${acumulado + proporcao}%`);
        acumulado += proporcao;
      }
      const item = criar('li');
      const ponto = criar('i');
      ponto.style.background = fatia.cor;
      const dados = criar('div');
      dados.append(criar('span', '', fatia.nome), criar('strong', '', `${moeda(fatia.valor)} · ${formatarPesoFrete(proporcao)}`));
      if (fatia.detalhe) dados.append(criar('small', '', fatia.detalhe));
      item.append(ponto, dados);
      legenda.append(item);
    }
    pizza.style.background = `conic-gradient(${faixas.join(', ')})`;
    pizza.setAttribute('aria-hidden', 'true');
    layout.append(pizza, legenda);
    return layout;
  }

  function graficosFinanceiros(r) {
    const grade = criar('div', 'frete-graficos-grade frete-graficos-financeiro');
    const faturamento = cartao('Faturamento e custo de frete');
    const total = pesoFrete(r);
    faturamento.append(criar('p', 'frete-graficos-ajuda', `${moeda(r.faturado)} faturados nas notas com CT-e`));
    if (total == null || r.frete < 0) {
      faturamento.append(criar('p', 'frete-graficos-vazio', 'Percentual geral indisponível para esta seleção.'));
    } else if (r.frete > r.faturado) {
      faturamento.append(criar('p', 'frete-graficos-vazio',
        `O frete de ${moeda(r.frete)} ultrapassou o faturamento e representa ${formatarPesoFrete(total)} do total faturado.`));
    } else {
      faturamento.append(pizzaFinanceira([
        { nome: 'Custo total do frete', valor: r.frete, cor: cores.tde },
        { nome: 'Faturamento após descontar o frete', valor: Math.round((r.faturado - r.frete) * 100) / 100, cor: cores.sem }
      ], r.faturado));
    }

    const transportadoras = cartao('Custo por transportadora');
    transportadoras.append(criar('p', 'frete-graficos-ajuda', `${moeda(r.frete)} de frete total, dividido por transportadora`));
    const emissores = r.transportadoras.filter(t => t.frete > 0).sort((a, b) => b.frete - a.frete);
    if (r.fretesSemValor || r.transportadoras.some(t => t.frete < 0) || !emissores.length) {
      transportadoras.append(criar('p', 'frete-graficos-vazio', 'Distribuição do custo total indisponível para esta seleção.'));
    } else {
      const paleta = [cores.tde, cores.ambas, cores.tda, '#7854ad', '#bf5478', '#277f9e', '#9c613e'];
      const fatias = emissores.map((t, i) => {
        const taxa = pesoFrete(t);
        return { nome: t.nome, valor: t.frete, cor: paleta[i % paleta.length],
          detalhe: taxa == null ? 'Percentual sobre o faturamento indisponível'
            : `${formatarPesoFrete(taxa)} sobre ${moeda(t.faturado)} faturados` };
      });
      transportadoras.append(pizzaFinanceira(fatias, r.frete));
    }
    grade.append(faturamento, transportadoras);
    return grade;
  }
  function renderizar(r) {
    corpo.replaceChildren();
    if (!r.totalCtes) {
      corpo.append(criar('p', 'frete-graficos-vazio', 'Nenhum CT-e nos filtros atuais.'));
      return;
    }
    const indicadores = criar('div', 'frete-graficos-indicadores');
    for (const [titulo, valor, detalhe, tipo] of [
      ['Total faturado', moeda(r.faturado), 'Notas de venda com CT-e', ''],
      ['CT-es analisados', numero(r.totalCtes), r.notasSemCte ? `${numero(r.notasSemCte)} notas sem CT-e` : '', ''],
      ['Frete total', r.fretesSemValor < r.totalCtes ? moeda(r.frete) : '—',
        r.fretesSemValor ? `${numero(r.fretesSemValor)} sem valor de frete`
          : pesoFrete(r) == null ? '' : `${formatarPesoFrete(pesoFrete(r))} do faturamento`, ''],
      ...['tde', 'tda'].map((tipo) => {
        const taxa = r[tipo];
        const detalhe = taxa.conhecidos
          ? taxa.quantidade ? `${numero(taxa.quantidade)} CT-es · média ${moeda(taxa.valor / taxa.quantidade)}` : 'Sem cobranças identificadas'
          : 'Dados indisponíveis';
        return [`Total ${tipo.toUpperCase()}`, taxa.conhecidos ? moeda(taxa.valor) : '—', detalhe, `is-${tipo}`];
      })
    ]) {
      const item = criar('div', `frete-graficos-indicador ${tipo}`);
      item.append(criar('span', '', titulo), criar('strong', '', valor));
      if (detalhe) item.append(criar('small', '', detalhe));
      indicadores.append(item);
    }
    corpo.append(indicadores);
    corpo.append(graficosFinanceiros(r));
    const grade = criar('div', 'frete-graficos-grade');
    const incidencia = cartao('Frequência das taxas');
    const itens = [
      ['Somente TDE', r.incidencia.somenteTde, cores.tde], ['Somente TDA', r.incidencia.somenteTda, cores.tda],
      ['TDE e TDA', r.incidencia.ambas, cores.ambas], ['Sem TDE/TDA', r.incidencia.semTaxas, cores.sem],
      ['Dados indisponíveis', r.incidencia.indisponivel, cores.desconhecido]
    ];
    let acumulado = 0;
    const faixas = itens.map(([, valor, cor]) => {
      const inicio = acumulado; acumulado += valor / r.totalCtes * 100;
      return `${cor} ${inicio}% ${acumulado}%`;
    });
    const distribuicao = criar('div', 'frete-graficos-distribuicao');
    const donut = criar('div', 'frete-graficos-donut');
    donut.style.background = `conic-gradient(${faixas.join(',')})`;
    donut.setAttribute('role', 'img');
    donut.setAttribute('aria-label', itens.map(([nome, valor]) => `${nome}: ${numero(valor)} CT-es`).join('; '));
    const centro = criar('div'); centro.append(criar('strong', '', numero(r.totalCtes)), criar('small', '', 'CT-es'));
    donut.append(centro);
    const legenda = criar('div', 'frete-graficos-legenda');
    for (const [nome, valor, cor] of itens) {
      const item = criar('div');
      const ponto = criar('i'); ponto.style.background = cor;
      item.append(ponto, criar('span', '', nome), criar('strong', '', `${numero(valor)} · ${percentual(valor, r.totalCtes)}`));
      item.title = `${nome}: ${numero(valor)} CT-es`; legenda.append(item);
    }
    distribuicao.append(donut, legenda); incidencia.append(distribuicao);
    const composicao = cartao('Participação no frete');
    if (r.composicao.ctes && r.composicao.frete > 0) {
      composicao.append(criar('p', 'frete-graficos-ajuda', `${numero(r.composicao.ctes)} CT-es na base de cálculo`));
      const trilho = criar('div', 'frete-graficos-composicao');
      const legendaComposicao = criar('div', 'frete-graficos-legenda');
      for (const [nome, valor, cor] of [['TDE', r.composicao.tde, cores.tde], ['TDA', r.composicao.tda, cores.tda], ['Demais componentes', r.composicao.outros, cores.sem]]) {
        const segmento = criar('span'); segmento.style.width = `${valor / r.composicao.frete * 100}%`;
        segmento.style.background = cor; segmento.title = `${nome}: ${moeda(valor)} · ${percentual(valor, r.composicao.frete)}`;
        trilho.append(segmento);
        const item = criar('div');
        const ponto = criar('i'); ponto.style.background = cor;
        item.append(ponto, criar('span', '', nome), criar('strong', '', `${moeda(valor)} · ${percentual(valor, r.composicao.frete)}`));
        legendaComposicao.append(item);
      }
      composicao.append(trilho, legendaComposicao);
    } else composicao.append(criar('p', 'frete-graficos-vazio', 'Composição do frete indisponível.'));
    grade.append(incidencia, composicao);
    corpo.append(grade);
    const ranking = criar('section', 'frete-graficos-cartao');
    const topoRanking = criar('header', 'frete-graficos-cartao-topo');
    topoRanking.append(criar('h3', '', 'Taxas por transportadora'));
    const botoes = criar('div', 'frete-graficos-alternar');
    const grafico = criar('div', 'frete-graficos-ranking');
    const valor = criar('button', '', 'Valores (R$)'); valor.type = 'button';
    const quantidade = criar('button', '', 'Quantidade'); quantidade.type = 'button';
    const desenhar = (porQuantidade) => {
      valor.setAttribute('aria-pressed', String(!porQuantidade)); quantidade.setAttribute('aria-pressed', String(porQuantidade));
      const campo = porQuantidade ? 'quantidade' : 'valor';
      const lista = [...r.transportadoras].sort((a, b) => (b.tde[campo] + b.tda[campo]) - (a.tde[campo] + a.tda[campo])).slice(0, 8);
      const maximo = Math.max(0, ...lista.flatMap(t => [t.tde[campo], t.tda[campo]]));
      grafico.replaceChildren();
      for (const t of lista) {
        const item = criar('div', 'frete-graficos-ranking-item'); item.append(criar('h4', '', t.nome));
        for (const tipo of ['tde', 'tda']) {
          const formatar = t[tipo].conhecidos ? (porQuantidade ? numero : moeda) : () => '—';
          item.append(barra(tipo.toUpperCase(), t[tipo][campo], maximo, cores[tipo], formatar));
        }
        grafico.append(item);
      }
    };
    valor.addEventListener('click', () => desenhar(false)); quantidade.addEventListener('click', () => desenhar(true));
    botoes.append(valor, quantidade);
    topoRanking.append(botoes);
    ranking.append(topoRanking, grafico);
    desenhar(false);
    corpo.append(ranking);
    const detalhe = cartao('Resumo por transportadora');
    const scroll = criar('div', 'frete-graficos-tabela-wrap');
    scroll.tabIndex = 0;
    scroll.setAttribute('role', 'region');
    scroll.setAttribute('aria-label', 'Resumo por transportadora');
    const tabela = criar('table'); const head = criar('thead'); const linha = criar('tr');
    for (const titulo of ['Transportadora', 'Valor faturado', 'CT-es', 'Frete', 'Frete / faturamento', 'TDE', 'TDA']) {
      const th = criar('th', '', titulo); th.scope = 'col'; linha.append(th);
    }
    head.append(linha); tabela.append(head); const body = criar('tbody');
    for (const t of r.transportadoras) {
      const tr = criar('tr');
      const emissor = criar('th', '', t.nome); emissor.scope = 'row';
      tr.append(emissor, criar('td', '', moeda(t.faturado)), criar('td', '', numero(t.ctes)),
        criar('td', '', t.fretesSemValor < t.ctes ? moeda(t.frete) : '—'),
        criar('td', '', formatarPesoFrete(pesoFrete(t))));
      for (const taxa of [t.tde, t.tda]) {
        const celula = criar('td');
        celula.append(criar('strong', '', taxa.conhecidos ? moeda(taxa.valor) : '—'));
        celula.append(criar('small', '', taxa.conhecidos
          ? `${numero(taxa.quantidade)}/${numero(taxa.conhecidos)} · ${percentual(taxa.quantidade, taxa.conhecidos)}`
          : 'Indisponível'));
        tr.append(celula);
      }
      body.append(tr);
    }
    tabela.append(body); scroll.append(tabela); detalhe.append(scroll); corpo.append(detalhe);
    const leitura = criar('details', 'frete-graficos-leitura');
    leitura.append(criar('summary', '', 'Como ler os dados'),
      criar('p', '', 'No primeiro gráfico, o faturamento é dividido entre o frete e o valor restante. No segundo, cada fatia representa a parcela do frete total cobrada pela transportadora. O percentual sobre o faturamento de cada uma aparece abaixo do valor da fatia.'),
      criar('p', '', 'O faturamento soma as notas de venda da seleção com CT-e. Uma nota conta uma vez no total e uma vez por transportadora vinculada, por isso a soma das linhas pode superar o total.'),
      criar('p', '', `XMLs disponíveis: TDE ${numero(r.tde.conhecidos)}/${numero(r.totalCtes)} · TDA ${numero(r.tda.conhecidos)}/${numero(r.totalCtes)}. Os percentuais da tabela usam os XMLs disponíveis para cada taxa.`),
      criar('p', '', 'Cada CT-e conta uma vez pelo frete integral, mesmo se incluir notas fora dos filtros. TDE e TDA fazem parte do frete. A composição considera CT-es com as duas taxas conhecidas e compatíveis com o valor do frete. O gráfico de transportadoras mostra até oito emissores por métrica.'));
    corpo.append(leitura);
  }
  function fechar() { requisicao?.abort(); if (dialogo?.open) dialogo.close(); }
  async function abrir(parametros) {
    requisicao?.abort(); const atual = new AbortController(); requisicao = atual;
    if (!dialogo) {
      dialogo = criar('dialog', 'frete-graficos-dialogo'); dialogo.setAttribute('aria-labelledby', 'frete-graficos-titulo');
      const topo = criar('header');
      const titulo = criar('h2', '', 'Análise dos CT-es'); titulo.id = 'frete-graficos-titulo';
      const sair = criar('button', '', 'Fechar'); sair.type = 'button'; sair.addEventListener('click', fechar);
      topo.append(titulo, sair); corpo = criar('div', 'frete-graficos-corpo');
      dialogo.append(topo, corpo); document.body.append(dialogo);
      dialogo.addEventListener('close', () => requisicao?.abort());
    }
    const carregando = criar('p', 'frete-graficos-vazio', 'Carregando gráficos…');
    carregando.setAttribute('role', 'status');
    corpo.replaceChildren(carregando);
    if (!dialogo.open) dialogo.showModal();
    try {
      const resposta = await fetch('/api/transporte/analise-frete/graficos', { method: 'POST',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(parametros), signal: atual.signal });
      const dados = await resposta.json();
      if (!resposta.ok) throw new Error(dados.erro || 'Não foi possível gerar os gráficos. Consulte novamente os dados.');
      if (!atual.signal.aborted && requisicao === atual) renderizar(dados.graficos);
    } catch (erro) {
      if (!atual.signal.aborted && requisicao === atual) {
        const aviso = criar('p', 'frete-graficos-vazio', erro.message);
        aviso.setAttribute('role', 'alert');
        corpo.replaceChildren(aviso);
      }
    }
  }
  window.AnaliseFreteGraficos = { abrir, fechar };
}());
