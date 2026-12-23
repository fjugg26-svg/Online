// Servidor do modo online do Grau na Quebrada. Só precisa do Node.js (nada para instalar).
// Uso: deixe este arquivo ao lado do Grau_na_Quebrada.html e rode:  node servidor.js
'use strict';
const http = require('http'), fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto');

const PORTA = process.env.PORT || 3000;
const MAX = 100;      // jogadores ao mesmo tempo
const PERTO = 24;     // cada um recebe só os mais próximos, no mesmo mapa e sala
const JOGO = path.join(__dirname, 'Grau_na_Quebrada.html');
const jogadores = new Set();
let proximo = 1;

// motos .dff dos jogadores: ficam só na memória, as mais antigas saem quando enche
const motos = new Map();
const MOTO_MAX = 25e6, MOTOS_TOTAL = 150e6;
let usado = 0, enviando = 0;
const usar = id => { const d = motos.get(id); if (d) { motos.delete(id); motos.set(id, d); } return d; };

function guardarMoto(req, res) {
  if (enviando >= 4 || !jogadores.size) { res.writeHead(503); return res.end(); }
  if (+req.headers['content-length'] > MOTO_MAX) { res.writeHead(413); req.resume(); return res.end(); }
  const partes = []; let n = 0;
  enviando++;
  req.on('close', () => enviando--);
  req.on('data', p => { n += p.length; if (n > MOTO_MAX) req.destroy(); else partes.push(p); });
  req.on('end', () => {
    const dados = Buffer.concat(partes), id = crypto.createHash('sha256').update(dados).digest('hex').slice(0, 16);
    if (!usar(id)) { motos.set(id, dados); usado += dados.length; }
    for (const [velho, d] of motos) { if (usado <= MOTOS_TOTAL) break; motos.delete(velho); usado -= d.length; }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ id }));
  });
}

const servidor = http.createServer((req, res) => {
  const url = req.url.split('?')[0];
  res.setHeader('Access-Control-Allow-Origin', '*'); // o APK abre o jogo de outra origem
  if (req.method === 'OPTIONS') { res.writeHead(204, { 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'GET, POST' }); return res.end(); }
  if (url === '/moto' && req.method === 'POST') return guardarMoto(req, res);
  if (url.startsWith('/moto/')) {
    const d = usar(url.slice(6));
    res.writeHead(d ? 200 : 404, { 'Content-Type': 'application/octet-stream' });
    return res.end(d);
  }
  if (url !== '/' && url !== '/Grau_na_Quebrada.html') { res.writeHead(404); return res.end(); }
  fs.readFile(JOGO, (erro, dados) => {
    if (erro) { res.writeHead(500); return res.end('Coloque o Grau_na_Quebrada.html na mesma pasta do servidor.js'); }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(dados);
  });
});

// monta um quadro WebSocket (servidor -> jogador, sem máscara)
function quadro(op, dados) {
  const n = dados.length;
  const cab = n < 126 ? Buffer.from([0x80 | op, n]) : Buffer.from([0x80 | op, 126, n >> 8, n & 255]);
  return Buffer.concat([cab, dados]);
}

function receber(j, texto) {
  let d;
  try { d = JSON.parse(texto); } catch { return; }
  if (!d || typeof d !== 'object') return;
  const num = v => Number.isFinite(v) ? v : 0;
  j.sala = String(d.s || '').toUpperCase().slice(0, 8);
  j.estado = { id: j.id, n: String(d.n || 'Motoboy').slice(0, 12), m: num(d.m), x: num(d.x), y: num(d.y), z: num(d.z), h: num(d.h), l: num(d.l), w: num(d.w), p: num(d.p) };
  if (/^[0-9a-f]{16}$/.test(d.k) && Array.isArray(d.a)) { j.estado.k = d.k; j.estado.a = d.a.slice(0, 10).map(num); usar(d.k); }
  j.visto = Date.now();
}

servidor.on('upgrade', (req, socket) => {
  const chave = req.headers['sec-websocket-key'];
  socket.on('error', () => socket.destroy());
  if (!chave || jogadores.size >= MAX) return socket.destroy();
  const aceite = crypto.createHash('sha1').update(chave + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + aceite + '\r\n\r\n');
  socket.setNoDelay(true);
  const j = { id: 'j' + proximo++, socket, sala: '', estado: null, visto: Date.now() };
  jogadores.add(j);
  let buf = Buffer.alloc(0);
  socket.on('data', parte => {
    buf = Buffer.concat([buf, parte]);
    while (buf.length >= 2) {
      const fim = buf[0] & 0x80, op = buf[0] & 15, mascara = buf[1] & 0x80;
      let n = buf[1] & 127, i = 2;
      if (n === 126) { if (buf.length < 4) return; n = buf.readUInt16BE(2); i = 4; }
      // mensagem do jogo é pequena: qualquer coisa fora disso derruba a conexão
      if (!fim || !mascara || n === 127 || n > 1024) return socket.destroy();
      if (buf.length < i + 4 + n) return;
      const m = buf.subarray(i, i + 4), dados = Buffer.from(buf.subarray(i + 4, i + 4 + n));
      for (let k = 0; k < n; k++) dados[k] ^= m[k & 3];
      buf = buf.subarray(i + 4 + n);
      if (op === 1) receber(j, dados.toString());
      else if (op === 9) socket.write(quadro(10, dados));
      else if (op === 8) return socket.end(quadro(8, Buffer.alloc(0)));
    }
  });
  socket.on('close', () => jogadores.delete(j));
});

setInterval(() => {
  const agora = Date.now();
  for (const j of jogadores) if (agora - j.visto > 60000) { j.socket.destroy(); jogadores.delete(j); }
  const ativos = [...jogadores].filter(j => j.estado && agora - j.visto < 6000);
  for (const j of ativos) {
    if (j.socket.writableLength > 65536) continue; // conexão lenta: pula a vez
    const eu = j.estado, sala = ativos.filter(o => o.sala === j.sala);
    const lote = sala.filter(o => o !== j && o.estado.m === eu.m)
      .map(o => [(o.estado.x - eu.x) ** 2 + (o.estado.z - eu.z) ** 2, o.estado])
      .sort((a, b) => a[0] - b[0]).slice(0, PERTO).map(v => v[1]);
    j.socket.write(quadro(1, Buffer.from(JSON.stringify({ lote, total: sala.length }))));
  }
}, 100);

servidor.listen(PORTA, () => {
  console.log('Servidor ligado! Abra o jogo em:');
  console.log('  neste computador:  http://localhost:' + PORTA);
  for (const lista of Object.values(os.networkInterfaces()))
    for (const r of lista) if (r.family === 'IPv4' && !r.internal) console.log('  na mesma rede:     http://' + r.address + ':' + PORTA);
});
