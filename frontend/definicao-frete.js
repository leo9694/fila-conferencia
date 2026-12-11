(function () {
  const $ = (id) => document.getElementById(`definicao-frete-${id}`);
  const form = $('form');
  const cabecalho = $('colunas');
  const linhas = $('linhas');
  const consultar = form.querySelector('button[type="submit"]');
  const atualizarRastreio = $('atualizar-rastreio');
  const botaoAgenda = $('agenda-botao');
  const dialogoAgenda = $('agenda-dialogo');
  const dialogo = $('dialogo');
  const moeda = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
  const numero = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 3 });
  const nomeTabela = (tabela) => `${tabela.codigo} - ${tabela.nome || 'Tabela de frete'}`;
  const valorSugestao = (sugestao) => sugestao.valor == null ? 'Indisponível' : moeda.format(sugestao.valor);
  let filtros;
  let requisicao;
  let requisicaoHistorico;
  let requisicaoRastreio;
  let notaEmDetalhes;
  let acessoAgenda;
  let consultaAcessoAgenda;
  let consultaAgenda;
  let pagina = 1;
  let temMais = false;
  let ordemColuna = null;
  let consultaOpcoes;
  const filtrosColunas = new Map();
  const opcoesColunas = new Map();
  const textosRastreio = { EXPIRADO: 'Expirado', NAO_GERADO: 'Não gerado', EM_ANDAMENTO: 'Em andamento', ENTREGUE: 'Entregue',
    EM_DEVOLUCAO: 'Em devolução', DEVOLVIDO: 'Devolvido', AVARIA: 'Avaria registrada',
    FINALIZADO_AVARIA: 'Finalizado por avaria', ENCERRADO_SEM_ENTREGA: 'Encerrado sem entrega',
    INDENIZADO: 'Indenizado', EM_CONFERENCIA: 'Em conferência no cliente',
    ENTREGA_NAO_RECEBIDA: 'Entrega não recebida', FALTA_VOLUME: 'Falta de volume',
    AGUARDANDO_RASTREIO: 'Aguardando rastreio', SEM_CHAVE_NFE: 'Sem chave de NF-e' };

  function preencherStatusRastreio(badge, status) {
    const codigo = Object.hasOwn(textosRastreio, status) ? status : null;
    badge.className = codigo ? `definicao-frete-rastreio is-${codigo.toLowerCase()}` : 'definicao-frete-rastreio';
    badge.textContent = textosRastreio[codigo] || 'Indisponível';
    badge.title = codigo === 'NAO_GERADO' ? 'Entrega própria' : '';
  }

  const urlAgenda = '/api/transporte/definicao-frete/rastreamento/agenda';
  const dataHoraAgenda = new Intl.DateTimeFormat('pt-BR', {
    dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Cuiaba'
  });
  const contagensAgenda = { entregues: 'Entregues', ignorados: 'Ignorados', expirados: 'Expirados',
    naoGerados: 'Não gerados', aguardando: 'Aguardando', emDevolucao: 'Em devolução',
    devolvidos: 'Devolvidos', avarias: 'Avarias registradas', finalizadosPorAvaria: 'Finalizados por avaria',
    encerradosSemEntrega: 'Encerrados sem entrega',
    indenizados: 'Indenizados', emConferencia: 'Em conferência no cliente',
    entregasNaoRecebidas: 'Entregas não recebidas', faltasDeVolume: 'Faltas de volume',
    aguardandoRastreio: 'Aguardando rastreio', semChave: 'Sem chave de NF-e' };
  const errosAgenda = {
    HTTP_403: 'Acesso bloqueado pela SSW (HTTP 403)',
    HTTP_429: 'Limite de consultas da SSW (HTTP 429)',
    INDISPONIVEL: 'SSW indisponível ou falha de conexão',
    FORMATO_ALTERADO: 'Resposta da SSW em formato não reconhecido',
    NAO_CORRELACIONADO: 'O rastreamento retornado não corresponde à nota',
    LISTAR_NOTAS: 'Falha ao listar as notas no Sankhya',
    LER_HISTORICO: 'Falha ao ler os rastreamentos salvos',
    ATUALIZAR_RASTREIO: 'Falha ao registrar a atualização de rastreamento'
  };

  function criarResumoAgenda(execucao) {
    const detalhes = document.createElement('details');
    const cabecalho = document.createElement('summary');
    const hora = document.createElement('time');
    hora.dateTime = execucao.iniciadoEm;
    hora.textContent = dataHoraAgenda.format(new Date(execucao.iniciadoEm));
    cabecalho.append(hora);
    const corpo = document.createElement('div');
    corpo.className = 'definicao-frete-agenda-resumo';
    const { contagens, erros = {}, erroExecucao } = execucao.resultado?.resumo || {};
    if (contagens) {
      const totais = { ...contagens };
      if (Object.hasOwn(contagens, 'entreguesComRessalva')) {
        totais.entregues = (contagens.entregues ?? 0) + contagens.entreguesComRessalva;
      }
      const lista = document.createElement('dl');
      for (const [campo, rotulo] of Object.entries(contagensAgenda)) {
        if (!Object.hasOwn(totais, campo)) continue;
        const termo = document.createElement('dt');
        termo.textContent = rotulo;
        const total = document.createElement('dd');
        total.textContent = numero.format(totais[campo]);
        lista.append(termo, total);
      }
      corpo.append(lista);
    } else {
      const aviso = document.createElement('p');
      aviso.textContent = execucao.estado === 'ATUALIZANDO' ? 'Atualização em andamento.' : 'Contagens indisponíveis para esta execução.';
      corpo.append(aviso);
    }
    const motivos = Object.entries(erros).map(([codigo, total]) => `${errosAgenda[codigo] || 'Falha de consulta'} (${numero.format(total)})`);
    if (erroExecucao) motivos.push(errosAgenda[erroExecucao] || 'Falha na execução');
    else if (execucao.estado === 'ERRO' && !motivos.length) motivos.push('Falha na execução');
    if (execucao.estado === 'INTERROMPIDO') motivos.push('Execução interrompida');
    if (execucao.resultado?.bloqueio && !motivos.length) motivos.push(errosAgenda[execucao.resultado.bloqueio] || 'Consulta bloqueada');
    if (execucao.resultado?.falhas && !motivos.length) motivos.push('Falhas de consulta sem detalhes registrados');
    if (motivos.length || contagens) {
      const errosTexto = document.createElement('p');
      errosTexto.textContent = motivos.length ? `Erros • ${motivos.join(' · ')}` : 'Sem erros registrados.';
      if (motivos.length) errosTexto.className = 'definicao-frete-agenda-erro';
      corpo.append(errosTexto);
    }
    detalhes.append(cabecalho, corpo);
    return detalhes;
  }

  async function verificarAcessoAgenda() {
    if (acessoAgenda !== undefined || consultaAcessoAgenda) return;
    const pedido = new AbortController();
    consultaAcessoAgenda = pedido;
    try {
      const resposta = await fetch(`${urlAgenda}?acesso=1`, { signal: pedido.signal });
      const autorizado = resposta.ok && (await resposta.json()).permitido === true;
      if (consultaAcessoAgenda !== pedido) return;
      if (resposta.ok || resposta.status === 403) acessoAgenda = autorizado;
      botaoAgenda.hidden = !autorizado;
    } catch {
      if (consultaAcessoAgenda === pedido) botaoAgenda.hidden = true;
    } finally {
      if (consultaAcessoAgenda === pedido) consultaAcessoAgenda = null;
    }
  }

  async function abrirAgenda() {
    if (!acessoAgenda || consultaAgenda) return;
    const pedido = new AbortController();
    consultaAgenda = pedido;
    const status = $('agenda-status');
    const corpo = $('agenda-linhas');
    corpo.replaceChildren();
    status.textContent = 'Carregando histórico…';
    if (!dialogoAgenda.open) dialogoAgenda.showModal();
    try {
      const resposta = await fetch(urlAgenda, { signal: pedido.signal });
      if (consultaAgenda !== pedido) return;
      if (resposta.status === 403) {
        acessoAgenda = false;
        botaoAgenda.hidden = true;
        throw new Error('Acesso restrito à Diretoria.');
      }
      if (!resposta.ok) throw new Error('Não foi possível carregar o histórico.');
      const { execucoes } = await resposta.json();
      if (consultaAgenda !== pedido) return;
      for (const execucao of execucoes) corpo.append(criarResumoAgenda(execucao));
      status.textContent = execucoes.length ? '' : 'Nenhuma execução automática registrada.';
    } catch (erro) {
      if (consultaAgenda === pedido) status.textContent = erro.message;
    } finally {
      if (consultaAgenda === pedido) consultaAgenda = null;
    }
  }

  function paginacao() {
    $('pagina').textContent = `Página ${pagina}`;
    $('anterior').disabled = Boolean(requisicao) || pagina === 1;
    $('proxima').disabled = Boolean(requisicao) || !temMais;
  }

  function limparGrade() {
    cabecalho.querySelectorAll('[data-tabela]').forEach((coluna) => coluna.remove());
    linhas.replaceChildren();
  }

  const filtrosDaGrade = () => Object.fromEntries(filtrosColunas);

  function fecharFiltrosColunas() {
    consultaOpcoes?.abort();
    consultaOpcoes = null;
    ConsultaTabela.fecharMenu();
  }

  async function solicitarGrade(parametros, signal) {
    const resposta = await fetch('/api/transporte/definicao-frete', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...filtros, ...parametros }), signal
    });
    const dados = await resposta.json();
    if (!resposta.ok) throw new Error(dados.erro || 'Não foi possível consultar as sugestões.');
    return dados;
  }

  function prepararFiltrosColunas() {
    $('limpar-colunas').hidden = !filtrosColunas.size;
    for (const th of cabecalho.querySelectorAll('th[data-coluna]')) {
      const coluna = th.dataset.coluna;
      const titulo = th.dataset.titulo ||= th.textContent.trim();
      const direcao = ordemColuna?.coluna === coluna ? ordemColuna.direcao : null;
      th.setAttribute('aria-sort', direcao === 'asc' ? 'ascending' : direcao === 'desc' ? 'descending' : 'none');
      const conteudo = document.createElement('div');
      conteudo.className = 'consulta-coluna-cabecalho';
      const nome = document.createElement('button');
      nome.type = 'button';
      nome.className = 'consulta-coluna-nome';
      nome.textContent = titulo + (direcao === 'asc' ? ' ↑' : direcao === 'desc' ? ' ↓' : '');
      const menu = document.createElement('button');
      menu.type = 'button';
      menu.className = 'consulta-coluna-filtro';
      menu.classList.toggle('ativo', filtrosColunas.has(coluna));
      menu.textContent = '☷';
      menu.setAttribute('aria-label', `Filtrar ou ordenar ${titulo}`);
      menu.setAttribute('aria-expanded', 'false');
      const ordenar = (sentido) => { ordemColuna = { coluna, direcao: sentido }; carregar(1); };
      nome.addEventListener('click', () => { if (!requisicao) ordenar(direcao === 'asc' ? 'desc' : 'asc'); });
      menu.addEventListener('click', async () => {
        if (requisicao || consultaOpcoes) return;
        const pedido = new AbortController();
        consultaOpcoes = pedido;
        menu.setAttribute('aria-busy', 'true');
        try {
          if (!opcoesColunas.has(coluna)) {
            const { valores } = await solicitarGrade({ opcoesColuna: coluna }, pedido.signal);
            if (pedido.signal.aborted) return;
            opcoesColunas.set(coluna, valores);
          }
          ConsultaTabela.abrirMenuColuna(menu, {
            titulo, numerica: coluna === 'nota' || th.classList.contains('analise-frete-numero'),
            valores: opcoesColunas.get(coluna),
            filtro: filtrosColunas.has(coluna) ? new Set(filtrosColunas.get(coluna)) : null,
            ordenar,
            filtrar: (valores) => {
              if (valores === null) filtrosColunas.delete(coluna);
              else filtrosColunas.set(coluna, [...valores]);
              carregar(1);
            },
            restaurarFoco: () => menu.focus()
          });
        } catch (erro) {
          if (!pedido.signal.aborted) $('status').textContent = erro.message;
        } finally {
          menu.removeAttribute('aria-busy');
          if (consultaOpcoes === pedido) consultaOpcoes = null;
        }
      });
      conteudo.append(nome, menu);
      th.replaceChildren(conteudo);
    }
  }

  function linkCte(cte, texto) {
    const link = document.createElement('a');
    link.href = `/api/transporte/analise-frete/ctes/${cte.chave}/visualizar`;
    link.target = '_blank';
    link.rel = 'noopener';
    link.textContent = texto;
    link.setAttribute('aria-label', `${texto} · Abrir CT-e em nova aba`);
    return link;
  }

  function preencherFreteReal(celula, nota) {
    const valor = nota.freteReal == null ? 'Indisponível' : moeda.format(nota.freteReal);
    const documentos = nota.documentosCte || [];
    celula.className = 'definicao-frete-historico-cte';
    if (!documentos.length) {
      celula.textContent = valor;
    } else if (documentos.length === 1) {
      celula.append(linkCte(documentos[0], valor));
    } else {
      const detalhes = document.createElement('details');
      const resumo = document.createElement('summary');
      resumo.textContent = `${valor} (${documentos.length} CT-es)`;
      detalhes.append(resumo, ...documentos.map((cte, indice) => linkCte(cte, `CT-e ${cte.numero || indice + 1}`)));
      celula.append(detalhes);
    }
  }

  function mostrarTransportadora(nota) {
    const transportadora = $('transportadora-carga');
    const temCarga = Number(nota.ORDEMCARGA) > 0;
    transportadora.hidden = false;
    transportadora.textContent = temCarga
      ? `Transportadora da carga · ${nota.TRANSPORTADORA_CARGA || 'Indisponível'}`
      : `Transportadora da nota · ${nota.TRANSPORTADORA_NOTA || 'Não selecionada'}`;
  }

  function montarSelecaoTransportadora(celula, nota, tabela, opcoes, pedido) {
    const seletor = document.createElement('select');
    seletor.setAttribute('aria-label', `Transportadora para ${nomeTabela(tabela)}`);
    seletor.append(new Option('Selecione', ''));
    for (const opcao of opcoes) {
      seletor.append(new Option(`${opcao.TRANSPORTADORA} (${opcao.CODPARC})`, opcao.CODPARC));
    }
    const botao = document.createElement('button');
    botao.type = 'button';
    botao.textContent = 'Aplicar';
    botao.title = 'Aplicar na nota e no cadastro do parceiro';
    botao.disabled = true;
    seletor.addEventListener('change', () => { botao.disabled = !seletor.value; });
    botao.addEventListener('click', async () => {
      const status = $('transportadora-status');
      const controles = [...$('sugestoes-linhas').querySelectorAll('button, select')];
      controles.forEach((controle) => { controle.disabled = true; });
      status.hidden = false;
      status.textContent = 'Salvando transportadora…';
      try {
        const resposta = await fetch(`/api/transporte/definicao-frete/${nota.NUNOTA}/transportadora`, {
          method: 'PUT', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ tabela: tabela.codigo, transportadora: seletor.value })
        });
        const resultado = await resposta.json();
        if (!resposta.ok) throw new Error(resultado.erro || 'Não foi possível salvar a transportadora.');
        nota.TRANSPORTADORA_NOTA = resultado.nome;
        if (requisicaoHistorico === pedido && dialogo.open) {
          mostrarTransportadora(nota);
          status.textContent = resultado.preferencialAtualizada
            ? 'Transportadora atualizada na nota e no cadastro do parceiro.'
            : 'Transportadora atualizada na nota. A preferência do parceiro não foi salva. Tente aplicar novamente.';
        }
      } catch (erro) {
        if (requisicaoHistorico === pedido && dialogo.open) status.textContent = erro.message;
      } finally {
        controles.forEach((controle) => {
          controle.disabled = controle.tagName === 'BUTTON' && !controle.previousElementSibling.value;
        });
      }
    });
    const controles = document.createElement('div');
    controles.className = 'definicao-frete-controles-transportadora';
    controles.append(seletor, botao);
    celula.append(controles);
  }

  async function abrirDetalhes(nota, campos, sugestoes, colunas, transportadoras) {
    requisicaoHistorico?.abort();
    notaEmDetalhes = nota;
    const pedido = new AbortController();
    requisicaoHistorico = pedido;
    $('titulo').textContent = `Nota ${campos[0] === '—' ? nota.NUNOTA : campos[0]}`;
    $('cliente').textContent = campos[1];
    mostrarTransportadora(nota);
    const editavel = ['A', 'P'].includes(nota.STATUSNOTA) && !(Number(nota.ORDEMCARGA) > 0);
    $('acao-transportadora').hidden = !editavel;
    $('transportadora-status').hidden = true;
    const listaSugestoes = $('sugestoes-linhas');
    listaSugestoes.replaceChildren();
    for (const tabela of colunas) {
      const sugestao = sugestoes.get(String(tabela.codigo));
      if (!sugestao) continue;
      const linha = listaSugestoes.insertRow();
      for (const texto of [nomeTabela(tabela), sugestao.regiao || '—', valorSugestao(sugestao)]) {
        linha.insertCell().textContent = texto;
      }
      if (editavel) {
        const celula = linha.insertCell();
        celula.className = 'definicao-frete-selecao-transportadora';
        const opcoes = transportadoras.filter((opcao) => Number(opcao.NUCFR) === Number(tabela.codigo));
        if (sugestao.valor != null && opcoes.length) montarSelecaoTransportadora(celula, nota, tabela, opcoes, pedido);
        else celula.textContent = '—';
      }
    }
    $('sugestoes-grade').hidden = !listaSugestoes.rows.length;
    $('sugestoes-vazio').hidden = Boolean(listaSugestoes.rows.length);
    const [, , faturamento, destino, venda, peso, volumes] = campos;
    $('resumo').replaceChildren(...[
      ['Data', nota.DATA_NOTA], ['Faturamento', faturamento], ['Destino', destino], ['Valor da venda', venda],
      ['Peso (kg)', peso], ['Volumes', volumes],
      ['Ordem de carga', Number(nota.ORDEMCARGA) > 0 ? nota.ORDEMCARGA : '—']
    ].map(([rotulo, valor]) => {
      const campo = document.createElement('div');
      const termo = document.createElement('dt');
      const descricao = document.createElement('dd');
      termo.textContent = rotulo;
      descricao.textContent = valor || '—';
      campo.append(termo, descricao);
      return campo;
    }));
    const status = $('historico-status');
    const grade = $('historico-grade');
    const colunasHistorico = $('historico-colunas');
    const registros = $('historico-linhas');
    colunasHistorico.querySelectorAll('[data-tabela]').forEach((coluna) => coluna.remove());
    registros.replaceChildren();
    grade.hidden = true;
    status.textContent = 'Consultando histórico…';
    dialogo.showModal();

    try {
      const resposta = await fetch(`/api/transporte/definicao-frete/${nota.NUNOTA}/historico`, { signal: pedido.signal });
      const dados = await resposta.json();
      if (!resposta.ok) throw new Error(dados.erro || 'Não foi possível consultar o histórico do cliente.');
      if (requisicaoHistorico !== pedido || !dialogo.open) return;
      const tabelas = new Map(dados.pedidos.flatMap((anterior) =>
        (anterior.sugestoes || []).map((sugestao) => [String(sugestao.codigo), sugestao])));
      const codigos = [...tabelas.keys()].sort((a, b) => Number(a) - Number(b));
      for (const codigo of codigos) {
        const th = document.createElement('th');
        th.scope = 'col';
        th.dataset.tabela = codigo;
        th.textContent = nomeTabela(tabelas.get(codigo));
        colunasHistorico.append(th);
      }
      for (const anterior of dados.pedidos) {
        const linha = registros.insertRow();
        const valor = anterior.VLRNOTA == null ? '—' : moeda.format(anterior.VLRNOTA);
        for (const texto of [Number(anterior.NUMNOTA) > 0 ? anterior.NUMNOTA : anterior.NUNOTA,
          anterior.DATA_NOTA, anterior.TRANSPORTADORA, valor]) {
          linha.insertCell().textContent = texto || '—';
        }
        preencherFreteReal(linha.insertCell(), anterior);
        linha.insertCell().textContent = anterior.valorTde == null ? '—' : moeda.format(anterior.valorTde);
        linha.insertCell().textContent = anterior.valorTda == null ? '—' : moeda.format(anterior.valorTda);
        const sugestoesAnteriores = new Map((anterior.sugestoes || []).map((sugestao) => [String(sugestao.codigo), sugestao]));
        for (const codigo of codigos) {
          const sugestao = sugestoesAnteriores.get(codigo);
          const celula = linha.insertCell();
          celula.className = 'definicao-frete-historico-sugestao';
          celula.textContent = sugestao ? valorSugestao(sugestao) : '—';
        }
      }
      grade.hidden = !dados.pedidos.length;
      status.textContent = grade.hidden ? 'Nenhum pedido anterior encontrado.' : '';
    } catch (erro) {
      if (requisicaoHistorico === pedido && dialogo.open) status.textContent = erro.message;
    }
  }

  function renderizar(dados) {
    limparGrade();
    for (const tabela of dados.colunas) {
      const th = document.createElement('th');
      th.scope = 'col';
      th.dataset.tabela = tabela.codigo;
      th.dataset.coluna = `tabela:${tabela.codigo}`;
      th.textContent = nomeTabela(tabela);
      th.className = 'analise-frete-numero';
      cabecalho.append(th);
    }
    const fragmento = document.createDocumentFragment();
    for (const nota of dados.linhas) {
      const tr = fragmento.appendChild(document.createElement('tr'));
      const campos = [
        Number(nota.NUMNOTA) > 0 ? nota.NUMNOTA : '—',
        [nota.CODPARC, nota.CLIENTE].filter(Boolean).join(' - '),
        nota.DATA_FATURAMENTO || '—',
        [nota.CIDADE, nota.UF].filter(Boolean).join(' / '),
        nota.VLRNOTA == null ? '—' : moeda.format(nota.VLRNOTA),
        nota.PESO == null ? '—' : numero.format(nota.PESO),
        nota.QTDVOL == null ? '—' : numero.format(nota.QTDVOL)
      ];
      tr.className = 'analise-frete-nota-detalhavel';
      const sugestoes = new Map(nota.sugestoes.map((sugestao) => [String(sugestao.codigo), sugestao]));
      tr.addEventListener('click', () => abrirDetalhes(nota, campos, sugestoes, dados.colunas, dados.transportadoras || []));
      campos.forEach((valor, indice) => {
        if (indice === 1) {
          const badge = document.createElement('span');
          badge.dataset.rastreioNota = nota.NUNOTA;
          preencherStatusRastreio(badge, nota.rastreamento);
          tr.insertCell().append(badge);
        }
        const td = tr.insertCell();
        td.textContent = valor || '—';
        if (indice >= 4) td.className = 'analise-frete-numero';
        if (indice === 0) {
          const identificacao = document.createElement('span');
          identificacao.className = 'definicao-frete-nota-identificacao';
          const botao = document.createElement('button');
          botao.type = 'button';
          botao.className = 'definicao-frete-nota-botao';
          botao.textContent = valor;
          botao.setAttribute('aria-label', `Ver detalhes da nota ${valor === '—' ? nota.NUNOTA : valor}`);
          botao.setAttribute('aria-haspopup', 'dialog');
          identificacao.append(botao);
          td.replaceChildren(identificacao);
          if (Number(nota.ORDEMCARGA) > 0) {
            const icone = document.createElement('span');
            icone.className = 'definicao-frete-ordem';
            icone.title = `Ordem de carga ${nota.ORDEMCARGA}`;
            icone.setAttribute('role', 'img');
            icone.setAttribute('aria-label', icone.title);
            icone.innerHTML = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M1 4h14v13H1zM15 8h4l4 4v5h-8"/><circle cx="5.5" cy="18" r="2.5" fill="white"/><circle cx="18.5" cy="18" r="2.5" fill="white"/></svg>';
            identificacao.append(icone);
          }
          const confirmada = nota.STATUSNOTA === 'L';
          const status = document.createElement('span');
          status.className = `definicao-frete-confirmacao ${confirmada ? 'is-confirmada' : ''}`;
          status.title = confirmada ? 'Nota confirmada' : 'Nota não confirmada';
          status.setAttribute('role', 'img');
          status.setAttribute('aria-label', status.title);
          status.innerHTML = `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="${confirmada ? 'm8 12 3 3 5-6' : 'M12 7v5l3 2'}"/></svg>`;
          identificacao.append(status);
        }
      });
      for (const tabela of dados.colunas) {
        const sugestao = sugestoes.get(String(tabela.codigo));
        const td = tr.insertCell();
        td.className = 'analise-frete-numero definicao-frete-sugestao';
        td.textContent = sugestao ? valorSugestao(sugestao) : '—';
        if (sugestao?.regiao) td.title = sugestao.regiao;
      }
    }
    linhas.append(fragmento);
    prepararFiltrosColunas();
    pagina = dados.pagina;
    temMais = dados.temMais;
    $('status').textContent = dados.total
      ? `${dados.total.toLocaleString('pt-BR')} ${dados.total === 1 ? 'nota encontrada' : 'notas encontradas'}`
      : 'Nenhuma nota encontrada para os filtros.';
  }

  async function carregar(destino) {
    if (!filtros || requisicao) return;
    fecharFiltrosColunas();
    const pedido = new AbortController();
    requisicao = pedido;
    consultar.disabled = true;
    paginacao();
    $('status').textContent = 'Consultando sugestões…';
    linhas.setAttribute('aria-busy', 'true');
    try {
      const dados = await solicitarGrade({ pagina: destino, filtrosColunas: filtrosDaGrade(), ordemColuna }, pedido.signal);
      if (requisicao === pedido) renderizar(dados);
    } catch (erro) {
      if (requisicao === pedido) $('status').textContent = erro.message;
    } finally {
      if (requisicao === pedido) {
        requisicao = null;
        consultar.disabled = false;
        linhas.removeAttribute('aria-busy');
        paginacao();
      }
    }
  }

  async function atualizarRastreamento() {
    if (requisicaoRastreio || !form.reportValidity()) return;
    const pedido = new AbortController();
    const aplicados = Object.fromEntries(new FormData(form));
    const consultaAnterior = filtros;
    const mesmosFiltros = JSON.stringify(filtros) === JSON.stringify(aplicados);
    requisicaoRastreio = pedido;
    atualizarRastreio.disabled = true;
    const status = $('rastreio-status');
    status.hidden = false;
    status.textContent = 'Iniciando atualização de rastreamento…';
    const url = '/api/transporte/definicao-frete/rastreamento';
    async function solicitar(endereco, opcoes) {
      const resposta = await fetch(endereco, { ...opcoes, signal: pedido.signal });
      const dados = await resposta.json();
      if (!resposta.ok) throw new Error(dados.erro || 'Não foi possível atualizar o rastreamento.');
      return dados;
    }
    try {
      let lote = await solicitar(url, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...aplicados, ...(mesmosFiltros && { filtrosColunas: filtrosDaGrade() }) }) });
      while (lote.estado === 'ATUALIZANDO') {
        if (lote.total != null) status.textContent = `Rastreamento: ${lote.processadas} de ${lote.total} notas verificadas.`;
        await new Promise((resolver) => setTimeout(resolver, 2000));
        if (pedido.signal.aborted) return;
        lote = await solicitar(`${url}/${lote.id}`);
      }
      const mensagens = {
        BLOQUEADO: 'A SSW limitou as consultas. Os resultados obtidos foram salvos.',
        OCUPADO: 'Já existe outra atualização de rastreamento em andamento.',
        ERRO: 'A atualização foi interrompida. Os resultados obtidos foram salvos.',
        INTERROMPIDO: 'A atualização de rastreamento foi interrompida.'
      };
      status.textContent = mensagens[lote.estado] || `Rastreamento atualizado. ${lote.processadas} notas verificadas.`
        + (lote.falhas ? ` ${lote.falhas} consultas com falha.` : '');
      if (requisicaoRastreio === pedido && !requisicao) {
        opcoesColunas.delete('rastreio');
        if (filtros === consultaAnterior && !mesmosFiltros) {
          filtros = aplicados;
          filtrosColunas.clear();
          opcoesColunas.clear();
          ordemColuna = null;
          pagina = 1;
        }
        carregar(pagina);
      }
    } catch (erro) {
      if (!pedido.signal.aborted) status.textContent = erro.message;
    } finally {
      if (requisicaoRastreio === pedido) {
        requisicaoRastreio = null;
        atualizarRastreio.disabled = false;
      }
    }
  }

  atualizarRastreio.addEventListener('click', atualizarRastreamento);
  botaoAgenda.addEventListener('click', abrirAgenda);
  dialogoAgenda.addEventListener('close', () => {
    consultaAgenda?.abort();
    consultaAgenda = null;
  });
  $('rastreio-nota').addEventListener('click', () => {
    const nota = notaEmDetalhes;
    if (!nota || !dialogo.open) return;
    const id = Number(nota.NUNOTA);
    if (!Number.isSafeInteger(id) || id <= 0) return;
    window.analiseFreteController.abrirRastreioSalvo({
      ...nota, CIDADE: [nota.CIDADE, nota.UF].filter(Boolean).join(' / '),
      TRANSPORTADORA: nota.TRANSPORTADORA_CARGA || nota.TRANSPORTADORA_NOTA
    }, ({ statusRastreio }) => {
      if (!Object.hasOwn(textosRastreio, statusRastreio)) return;
      nota.rastreamento = statusRastreio;
      opcoesColunas.delete('rastreio');
      const badge = linhas.querySelector(`[data-rastreio-nota="${id}"]`);
      if (badge) preencherStatusRastreio(badge, statusRastreio);
    });
  });
  form.addEventListener('submit', (evento) => {
    evento.preventDefault();
    if (requisicao) return;
    filtros = Object.fromEntries(new FormData(form));
    filtrosColunas.clear();
    opcoesColunas.clear();
    ordemColuna = null;
    pagina = 1;
    temMais = false;
    limparGrade();
    carregar(1);
  });
  $('limpar-colunas').addEventListener('click', () => {
    if (requisicao) return;
    filtrosColunas.clear();
    carregar(1);
  });
  $('anterior').addEventListener('click', () => carregar(pagina - 1));
  $('proxima').addEventListener('click', () => carregar(pagina + 1));
  dialogo.addEventListener('close', () => {
    if (!dialogo.open) {
      notaEmDetalhes = null;
      requisicaoHistorico?.abort();
      requisicaoHistorico = null;
    }
  });

  window.definicaoFreteController = {
    preparar(inicio, fim) {
      if (!form.elements.dataInicial.value) form.elements.dataInicial.value = inicio;
      if (!form.elements.dataFinal.value) form.elements.dataFinal.value = fim;
      verificarAcessoAgenda();
    },
    limparSessao() {
      fecharFiltrosColunas();
      filtrosColunas.clear();
      opcoesColunas.clear();
      ordemColuna = null;
      $('limpar-colunas').hidden = true;
      notaEmDetalhes = null;
      consultaAcessoAgenda?.abort();
      consultaAcessoAgenda = null;
      acessoAgenda = undefined;
      botaoAgenda.hidden = true;
      consultaAgenda?.abort();
      consultaAgenda = null;
      if (dialogoAgenda.open) dialogoAgenda.close();
      $('agenda-linhas').replaceChildren();
      requisicao?.abort();
      requisicaoHistorico?.abort();
      requisicaoRastreio?.abort();
      requisicaoRastreio = null;
      atualizarRastreio.disabled = false;
      $('rastreio-status').hidden = true;
      requisicaoHistorico = null;
      if (dialogo.open) dialogo.close();
      requisicao = null;
      filtros = null;
      pagina = 1;
      temMais = false;
      form.reset();
      consultar.disabled = false;
      linhas.removeAttribute('aria-busy');
      limparGrade();
      paginacao();
      $('status').textContent = 'Informe os filtros e clique em Consultar.';
    }
  };
}());
