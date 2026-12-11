const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { setImmediate: aguardar } = require('node:timers/promises');

const fonte = fs.readFileSync(path.join(__dirname, '../frontend/definicao-frete.js'), 'utf8');

function montar(permissao) {
  const elementos = new Map();
  const chamadas = [];
  function criar(tag) {
    const eventos = {};
    return {
      tag, hidden: true, open: false, children: [], elements: { dataInicial: {}, dataFinal: {} },
      addEventListener(nome, fn) { eventos[nome] = fn; },
      click() { return eventos.click?.(); },
      querySelector: () => criar(),
      replaceChildren() { this.children = []; },
      showModal() { this.open = true; },
      append(...filhos) { this.children.push(...filhos); }
    };
  }
  const elemento = (id) => {
    if (!elementos.has(id)) elementos.set(id, criar());
    return elementos.get(id);
  };
  const window = {};
  vm.runInNewContext(fonte, { window, AbortController, document: { getElementById: (id) => elemento(id), createElement: criar },
    fetch: async (url) => {
      chamadas.push(url);
      if (url.endsWith('?acesso=1')) return { ok: permissao, status: permissao ? 200 : 403, json: async () => ({ permitido: permissao }) };
      return { ok: true, json: async () => ({ execucoes: [{
        iniciadoEm: '2026-12-08T09:00:00Z', estado: 'BLOQUEADO', resultado: { resumo: {
          contagens: { entregues: 1, entreguesComRessalva: 2, ignorados: 2, expirados: 0, naoGerados: 1, aguardando: 3 },
          erros: { HTTP_429: 1 }
        } }
      }] }) };
    }
  });
  return { controller: window.definicaoFreteController, elemento: (id) => elemento(`definicao-frete-${id}`), chamadas };
}

test('oculta a engrenagem para usuários sem autorização da Diretoria', async () => {
  const { controller, elemento, chamadas } = montar(false);
  controller.preparar('2026-12-04', '2026-12-08');
  await aguardar();
  assert.equal(elemento('agenda-botao').hidden, true);
  await elemento('agenda-botao').click();
  assert.equal(chamadas.length, 1);
});

test('a engrenagem autorizada abre o log automático com os resultados do lote', async () => {
  const { controller, elemento, chamadas } = montar(true);
  controller.preparar('2026-12-04', '2026-12-08');
  await aguardar();
  assert.equal(elemento('agenda-botao').hidden, false);
  await elemento('agenda-botao').click();
  assert.equal(chamadas.length, 2);
  assert.equal(elemento('agenda-dialogo').open, true);
  const [linha] = elemento('agenda-linhas').children;
  assert.equal(linha.tag, 'details');
  assert.equal(linha.open, false);
  const [cabecalho, corpo] = linha.children;
  assert.equal(cabecalho.tag, 'summary');
  assert.match(cabecalho.children[0].textContent, /08\/12\/2026.*05:00/);
  const [contagens, erro] = corpo.children;
  assert.deepEqual(contagens.children.map((campo) => campo.textContent),
    ['Entregues', '3', 'Ignorados', '2', 'Expirados', '0', 'Não gerados', '1', 'Aguardando', '3']);
  assert.match(erro.textContent, /Limite de consultas da SSW \(HTTP 429\)/);
});
