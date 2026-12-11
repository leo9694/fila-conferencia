const { createHash } = require('node:crypto');

const hashChave = (chave) => createHash('sha256').update(chave).digest('hex');

const criarTabela = `CREATE TABLE IF NOT EXISTS public.frete_rastreamento (
  ambiente text NOT NULL,
  chave_hash text NOT NULL,
  registro jsonb NOT NULL CHECK (
    COALESCE(registro->>'status' IN ('PENDENTE','ENTREGUE'), false)
  ),
  PRIMARY KEY (ambiente, chave_hash)
)`;

const selecionar = `SELECT registro FROM public.frete_rastreamento
  WHERE ambiente=$1 AND chave_hash=$2`;

const inserir = `INSERT INTO public.frete_rastreamento (ambiente, chave_hash, registro)
  VALUES ($1, $2, $3::jsonb) ON CONFLICT (ambiente, chave_hash)`;

function criarFreteRastreamentoPostgres({ pool, ambiente, legado }) {
  async function transacao(executar) {
    const cliente = await pool.connect();
    try {
      await cliente.query('BEGIN');
      const resultado = await executar(cliente);
      await cliente.query('COMMIT');
      return resultado;
    } catch (erro) {
      await cliente.query('ROLLBACK').catch(() => {});
      throw erro;
    } finally {
      cliente.release();
    }
  }

  async function migrar() {
    const { fretes } = await legado.ler();
    const registros = Object.entries(fretes).filter(([chave]) => /^\d{44}$/.test(chave)).map(([chave, estado]) => {
      const { consultando, consultaId, consultaAte, ...registro } = estado;
      return { chave_hash: hashChave(chave), registro };
    });
    return transacao(async (cliente) => {
      await cliente.query("SELECT pg_advisory_xact_lock(hashtextextended('fila:frete-rastreamento:migracao', 0))");
      await cliente.query(criarTabela);
      await cliente.query(`CREATE TABLE IF NOT EXISTS public.frete_rastreamento_agenda (
        ambiente text PRIMARY KEY, ultimo_horario text NOT NULL
      )`);
      await cliente.query(`CREATE TABLE IF NOT EXISTS public.frete_rastreamento_agenda_log (
        ambiente text NOT NULL, horario text NOT NULL,
        periodo_inicio date NOT NULL, periodo_fim date NOT NULL,
        iniciado_em timestamptz NOT NULL DEFAULT now(), finalizado_em timestamptz,
        estado text NOT NULL DEFAULT 'ATUALIZANDO', resultado jsonb,
        PRIMARY KEY (ambiente, horario)
      )`);
      if (!registros.length) return { importados: 0 };
      const resultado = await cliente.query(`INSERT INTO public.frete_rastreamento (ambiente, chave_hash, registro)
        SELECT $1, chave_hash, registro FROM jsonb_to_recordset($2::jsonb) AS dados(chave_hash text, registro jsonb)
        ON CONFLICT (ambiente, chave_hash) DO NOTHING`, [ambiente, JSON.stringify(registros)]);
      return { importados: resultado.rowCount };
    });
  }

  async function lerRegistro(chave) {
    const { rows } = await pool.query(selecionar, [ambiente, hashChave(chave)]);
    return rows[0]?.registro;
  }

  async function lerRegistros(chaves, { somenteControle = false, somenteStatus = false } = {}) {
    if (!chaves.length) return new Map();
    const porHash = new Map(chaves.map((chave) => [hashChave(chave), chave]));
    let campos = 'registro';
    if (somenteControle) campos = `jsonb_build_object('status', registro->'status',
      'expiradoEm', registro->'expiradoEm', 'diaReferenciaExpiracao', registro->'diaReferenciaExpiracao',
      'ultimaConsultaEm', registro->'ultimaConsultaEm',
      'consultaAte', registro->'consultaAte')`;
    if (somenteStatus) campos = `jsonb_build_object('status', registro->'status',
      'expiradoEm', registro->'expiradoEm', 'diaReferenciaExpiracao', registro->'diaReferenciaExpiracao',
      'ultimaConsultaEm', registro->'ultimaConsultaEm', 'ultimaOcorrencia', registro->'ultimaOcorrencia',
      'ocorrencias', CASE WHEN jsonb_typeof(registro->'ocorrencias')='array' THEN (
        SELECT jsonb_agg(jsonb_build_object('titulo', evento->'titulo', 'dataHora', evento->'dataHora',
          'descricao', left(evento->>'descricao', 240), 'confirmada', evento->'confirmada') ORDER BY posicao)
        FROM jsonb_array_elements(registro->'ocorrencias') WITH ORDINALITY AS historico(evento, posicao)
      ) END)`;
    const { rows } = await pool.query(`SELECT chave_hash, ${campos} AS registro FROM public.frete_rastreamento
      WHERE ambiente=$1 AND chave_hash=ANY($2::text[])`, [ambiente, [...porHash.keys()]]);
    return new Map(rows.map(({ chave_hash, registro }) => [porHash.get(chave_hash), registro]));
  }

  async function marcarHorario(horario, { inicio, fim }) {
    return transacao(async (cliente) => {
      const r = await cliente.query(`INSERT INTO public.frete_rastreamento_agenda AS agenda (ambiente,ultimo_horario)
        VALUES ($1,$2) ON CONFLICT (ambiente) DO UPDATE SET ultimo_horario=EXCLUDED.ultimo_horario
        WHERE agenda.ultimo_horario < EXCLUDED.ultimo_horario`, [ambiente, horario]);
      if (!r.rowCount) return false;
      // O lote já detém o lock deste ambiente. Uma execução anterior aberta foi interrompida.
      await cliente.query(`UPDATE public.frete_rastreamento_agenda_log
        SET estado='INTERROMPIDO', finalizado_em=now()
        WHERE ambiente=$1 AND finalizado_em IS NULL`, [ambiente]);
      await cliente.query(`INSERT INTO public.frete_rastreamento_agenda_log (ambiente, horario, periodo_inicio, periodo_fim)
        VALUES ($1,$2,$3,$4)`, [ambiente, horario, inicio, fim]);
      return true;
    });
  }

  async function finalizarHorario(horario, { estado, total, processadas, consultadas, falhas, bloqueio, resumo }) {
    await pool.query(`UPDATE public.frete_rastreamento_agenda_log SET estado=$3, finalizado_em=now(), resultado=$4::jsonb
      WHERE ambiente=$1 AND horario=$2 AND finalizado_em IS NULL`, [ambiente, horario, estado,
      { total, processadas, consultadas, falhas, bloqueio, resumo }]);
  }

  async function listarHistoricoAgenda() {
    const { rows } = await pool.query(`SELECT horario, periodo_inicio::text AS "inicio", periodo_fim::text AS "fim",
        iniciado_em AS "iniciadoEm", finalizado_em AS "finalizadoEm", estado, resultado
      FROM public.frete_rastreamento_agenda_log WHERE ambiente=$1
      ORDER BY horario DESC LIMIT 60`, [ambiente]);
    return rows;
  }

  async function comLote(executar) {
    const cliente = await pool.connect();
    const argumentos = [`fila:frete:lote:${ambiente}`];
    let adquirido = false;
    try {
      const { rows } = await cliente.query('SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS adquirido', argumentos);
      adquirido = rows[0].adquirido;
      return adquirido ? await executar() : false;
    } finally {
      try {
        if (adquirido) await cliente.query('SELECT pg_advisory_unlock(hashtextextended($1, 0))', argumentos);
        cliente.release();
      } catch (erro) {
        cliente.release(erro);
      }
    }
  }

  async function alterarRegistro(chave, atualizar) {
    const hash = hashChave(chave);
    return transacao(async (cliente) => {
      await cliente.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`fila:frete:${ambiente}:${hash}`]);
      const { rows } = await cliente.query(selecionar, [ambiente, hash]);
      const novo = atualizar(rows[0]?.registro);
      if (novo !== undefined) {
        await cliente.query(`${inserir} DO UPDATE SET registro=EXCLUDED.registro`, [ambiente, hash, novo]);
      }
      return novo;
    });
  }

  return { lerRegistro, lerRegistros, alterarRegistro, migrar, marcarHorario, finalizarHorario, listarHistoricoAgenda,
    comLote, fechar: () => pool.end() };
}

module.exports = { criarFreteRastreamentoPostgres };
