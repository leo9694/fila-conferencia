const { randomUUID } = require('node:crypto');
const { setTimeout: esperar } = require('node:timers/promises');
const { chaveValida, podeConsultar, statusRastreioNota, entregaPropria, diaCuiaba, inicioJanelaRastreio } = require('./freteRastreamento');

const formatoHora = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Cuiaba', hour: '2-digit', hourCycle: 'h23' });
const contagemPorStatus = { ENTREGUE: 'entregues', EXPIRADO: 'expirados', NAO_GERADO: 'naoGerados', EM_ANDAMENTO: 'aguardando',
  EM_DEVOLUCAO: 'emDevolucao', DEVOLVIDO: 'devolvidos', AVARIA: 'avarias',
  FINALIZADO_AVARIA: 'finalizadosPorAvaria', ENCERRADO_SEM_ENTREGA: 'encerradosSemEntrega',
  ENTREGUE_COM_RESSALVA: 'entreguesComRessalva', INDENIZADO: 'indenizados', EM_CONFERENCIA: 'emConferencia',
  ENTREGA_NAO_RECEBIDA: 'entregasNaoRecebidas', FALTA_VOLUME: 'faltasDeVolume',
  AGUARDANDO_RASTREIO: 'aguardandoRastreio', SEM_CHAVE_NFE: 'semChave' };

function janelaAutomatica(instante) {
  const hora = formatoHora.format(instante);
  if (!['05', '12'].includes(hora)) return null;
  const fim = diaCuiaba(instante);
  const inicio = inicioJanelaRastreio(fim);
  return { horario: `${fim} ${hora}`, filtros: { inicio, fim, cliente: '', empresa: 0 } };
}

function criarRastreamentoLote({ store, consultar, listar, habilitado, agora = () => new Date(), pausa = esperar }) {
  const trabalhos = new Map();
  let ativo = null;
  let ultimoHorario = null;
  let pausadoAte = 0;
  let timer = null;
  let encerrando = false;

  async function executar(lote, filtros, horario, diaReferencia) {
    try {
      const adquirido = await store.comLote(async () => {
        if (horario) {
          const novo = await store.marcarHorario(horario, filtros);
          ultimoHorario = horario;
          if (!novo) { lote.estado = 'CONCLUIDO'; return true; }
        }
        try {
          await processar(lote, filtros, horario, diaReferencia);
        } catch {
          lote.estado = 'ERRO';
          if (lote.resumo) lote.resumo.erroExecucao = lote.etapa;
        } finally {
          if (horario) await store.finalizarHorario(horario, lote);
        }
        return true;
      });
      if (!adquirido) lote.estado = 'OCUPADO';
    } catch {
      lote.estado = 'ERRO';
    } finally {
      if (horario && ultimoHorario === horario) {
        console.info(`Rastreamento automático (${horario}): ${lote.estado}, ${lote.processadas} notas, ${lote.falhas} falhas.`);
      }
      ativo = null;
    }
  }

  async function processar(lote, filtros, horario, diaReferencia) {
    const resumo = lote.resumo;
    if (resumo) lote.etapa = 'LISTAR_NOTAS';
    const notas = await listar(filtros);
    lote.total = notas.length;
    const porChave = new Map();
    for (const nota of notas) {
      const propria = entregaPropria(nota);
      if (propria || !chaveValida(nota.CHAVE_RASTREIO)) {
        lote.processadas++;
        if (resumo) {
          const categoria = propria ? 'naoGerados' : 'semChave';
          resumo.contagens[categoria] = (resumo.contagens[categoria] || 0) + 1;
        }
        continue;
      }
      const chaves = porChave.get(nota.CHAVE_RASTREIO) || [];
      chaves.push(nota);
      porChave.set(nota.CHAVE_RASTREIO, chaves);
    }
    if (resumo) lote.etapa = 'LER_HISTORICO';
    const salvos = await store.lerRegistros([...porChave.keys()], { somenteControle: true });
    const fila = [...porChave];
    if (horario) {
      const ultimaConsulta = (chave) => Date.parse(salvos.get(chave)?.ultimaConsultaEm) || 0;
      fila.sort(([a], [b]) => ultimaConsulta(a) - ultimaConsulta(b));
    }
    for (const [chave, registros] of fila) {
      if (encerrando) { lote.estado = 'INTERROMPIDO'; return; }
      const dataNota = registros[0].DATA_RASTREIO;
      const salvo = salvos.get(chave);
      if (!podeConsultar(salvo, agora(), dataNota)) {
        lote.processadas += registros.length;
        if (resumo) resumo.contagens.ignorados += registros.length;
        continue;
      }
      if (lote.consultadas) await pausa(1500);
      if (encerrando) { lote.estado = 'INTERROMPIDO'; return; }
      if (resumo) lote.etapa = 'ATUALIZAR_RASTREIO';
      const r = await consultar(chave, dataNota, diaReferencia);
      const resultado = r?.resultadoUltimaConsulta;
      lote.processadas += registros.length;
      if (!resultado || (r.ultimaConsultaEm && r.ultimaConsultaEm === salvo?.ultimaConsultaEm)) {
        if (resumo) resumo.contagens.ignorados += registros.length;
        continue;
      }
      lote.consultadas++;
      const falhou = !['OK', 'SEM_RASTREIO'].includes(resultado);
      if (falhou) lote.falhas++;
      if (resumo) {
        const categoria = falhou ? 'aguardando' : contagemPorStatus[statusRastreioNota(registros[0], r)];
        resumo.contagens[categoria] = (resumo.contagens[categoria] || 0) + registros.length;
        if (falhou) resumo.erros[resultado] = (resumo.erros[resultado] || 0) + 1;
      }
      if (['HTTP_403', 'HTTP_429'].includes(resultado)) {
        lote.estado = 'BLOQUEADO';
        lote.bloqueio = resultado;
        pausadoAte = agora().getTime() + 15 * 60_000;
        return;
      }
    }
    lote.estado = 'CONCLUIDO';
  }

  function iniciar(filtros, horario) {
    if (!habilitado) throw Object.assign(new Error('A atualização em lote requer PostgreSQL e rastreamento habilitados.'), { statusCode: 503 });
    if (ativo || agora().getTime() < pausadoAte) {
      throw Object.assign(new Error(ativo ? 'Já existe uma atualização de rastreamento em andamento.'
        : 'A SSW limitou as consultas. Aguarde antes de atualizar novamente.'), { statusCode: 409 });
    }
    const lote = { id: randomUUID(), estado: 'ATUALIZANDO', total: null, processadas: 0, consultadas: 0, falhas: 0 };
    if (horario) {
      lote.resumo = { contagens: { entregues: 0, ignorados: 0, expirados: 0, naoGerados: 0, aguardando: 0 }, erros: {} };
    }
    ativo = lote;
    trabalhos.set(lote.id, lote);
    if (trabalhos.size > 20) trabalhos.delete(trabalhos.keys().next().value);
    void executar(lote, filtros, horario, diaCuiaba(agora()));
    return { ...lote };
  }

  function verificarHorario() {
    if (!habilitado || ativo || agora().getTime() < pausadoAte) return;
    const janela = janelaAutomatica(agora());
    if (janela && janela.horario !== ultimoHorario) iniciar(janela.filtros, janela.horario);
  }

  return {
    habilitado, iniciar, verificarHorario, consultarTrabalho: (id) => trabalhos.get(id),
    iniciarAgenda() {
      if (!habilitado || timer) return;
      encerrando = false;
      timer = setInterval(verificarHorario, 30_000).unref();
      verificarHorario();
    },
    pararAgenda() { encerrando = true; clearInterval(timer); timer = null; }
  };
}

module.exports = { criarRastreamentoLote, janelaAutomatica };
