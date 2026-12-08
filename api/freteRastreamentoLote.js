const { randomUUID } = require('node:crypto');
const { setTimeout: esperar } = require('node:timers/promises');
const { chaveValida, podeConsultar, diaCuiaba } = require('./freteRastreamento');

const formatoHora = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Cuiaba', hour: '2-digit', hourCycle: 'h23' });

function janelaAutomatica(instante) {
  const hora = formatoHora.format(instante);
  if (!['05', '12'].includes(hora)) return null;
  const fim = diaCuiaba(instante);
  const inicio = new Date(Date.parse(fim) - 4 * 86_400_000).toISOString().slice(0, 10);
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
          const novo = await store.marcarHorario(horario);
          ultimoHorario = horario;
          if (!novo) { lote.estado = 'CONCLUIDO'; return true; }
        }
        const notas = await listar(filtros);
        lote.total = notas.length;
        const porChave = new Map();
        for (const nota of notas) {
          if (!chaveValida(nota.CHAVE_RASTREIO)) { lote.processadas++; continue; }
          const chaves = porChave.get(nota.CHAVE_RASTREIO) || [];
          chaves.push(nota);
          porChave.set(nota.CHAVE_RASTREIO, chaves);
        }
        const salvos = await store.lerRegistros([...porChave.keys()], { somenteControle: true });
        for (const [chave, registros] of porChave) {
          if (encerrando) { lote.estado = 'INTERROMPIDO'; return true; }
          if (podeConsultar(salvos.get(chave), agora())) {
            if (lote.consultadas) await pausa(1500);
            if (encerrando) { lote.estado = 'INTERROMPIDO'; return true; }
            const r = await consultar(chave, registros[0].DATA_RASTREIO, diaReferencia);
            lote.consultadas++;
            const resultado = r?.resultadoUltimaConsulta;
            if (resultado && !['OK', 'SEM_RASTREIO'].includes(resultado)) lote.falhas++;
            if (['HTTP_403', 'HTTP_429'].includes(resultado)) {
              lote.processadas += registros.length;
              lote.estado = 'BLOQUEADO';
              pausadoAte = agora().getTime() + 15 * 60_000;
              return true;
            }
          }
          lote.processadas += registros.length;
        }
        lote.estado = 'CONCLUIDO';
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

  function iniciar(filtros, horario) {
    if (!habilitado) throw Object.assign(new Error('A atualização em lote requer PostgreSQL e rastreamento habilitados.'), { statusCode: 503 });
    if (ativo || agora().getTime() < pausadoAte) {
      throw Object.assign(new Error(ativo ? 'Já existe uma atualização de rastreamento em andamento.'
        : 'A SSW limitou as consultas. Aguarde antes de atualizar novamente.'), { statusCode: 409 });
    }
    const lote = { id: randomUUID(), estado: 'ATUALIZANDO', total: null, processadas: 0, consultadas: 0, falhas: 0 };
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
