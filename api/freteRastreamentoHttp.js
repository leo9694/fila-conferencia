const https = require('node:https');

// Transporte direto validado no teste local: sem navegador, proxy, cookies ou retries.
function transporteSswDireto({ method, url, body, headers = {}, timeout = 15000, maxContentLength = 2_000_000 }) {
  return new Promise((resolve, reject) => {
    const destino = new URL(url);
    const permitido = destino.origin === 'https://ssw.inf.br' && !destino.username && !destino.password
      && ((method === 'POST' && destino.pathname === '/2/rastreamento_danfe') ||
        (method === 'GET' && destino.pathname === '/2/SSWDetalhado'));
    if (!permitido) return reject(new Error('SSW_DESTINO_INVALIDO'));
    let timer;
    const req = https.request(destino, { method, headers: { Accept: 'text/html', ...headers,
      ...(body && { 'Content-Length': Buffer.byteLength(body) }) } }, (res) => {
      const partes = [];
      let bytes = 0;
      res.on('data', (parte) => {
        bytes += parte.length;
        if (bytes > maxContentLength) { req.destroy(new Error('SSW_RESPOSTA_EXCESSIVA')); return; }
        partes.push(parte);
      });
      res.on('error', () => { clearTimeout(timer); reject(new Error('SSW_RESPOSTA_INTERROMPIDA')); });
      res.on('end', () => {
        clearTimeout(timer);
        resolve({ status: res.statusCode, data: Buffer.concat(partes).toString('utf8') });
      });
    });
    timer = setTimeout(() => req.destroy(new Error('SSW_TIMEOUT')), timeout);
    req.on('error', () => { clearTimeout(timer); reject(new Error('SSW_CONEXAO_INDISPONIVEL')); });
    req.end(body);
  });
}

module.exports = { transporteSswDireto };
