const https = require('node:https');
const endpointSsw = 'https://ssw.inf.br/api/trackingdanfe';

// A consulta usa somente o endpoint oficial, sem redirects ou retries.
function transporteSswDireto({ method, url, body, headers = {}, timeout = 15000, maxContentLength = 2_000_000 }) {
  return new Promise((resolve, reject) => {
    if (method !== 'POST' || url !== endpointSsw) return reject(new Error('SSW_DESTINO_INVALIDO'));
    let timer;
    const req = https.request(endpointSsw, { method, headers: { Accept: 'application/json', ...headers,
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

module.exports = { endpointSsw, transporteSswDireto };
