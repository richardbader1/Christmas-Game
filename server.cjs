const {createServer} = require('node:http');
const {readFile} = require('node:fs/promises');
const {join} = require('node:path');
const {networkInterfaces} = require('node:os');
const qr = require('qrcode-generator');
const {createRooms,RoomError} = require('./rooms.cjs');

const files = new Map([
  ['/', ['index.html','text/html; charset=utf-8']],
  ['/index.html', ['index.html','text/html; charset=utf-8']],
  ['/online.js', ['online.js','text/javascript; charset=utf-8']]
]);
function origin(value) {
  const url = new URL(value);
  if (!['http:','https:'].includes(url.protocol) || url.username || url.password) throw Error('A valid HTTP or HTTPS origin is required.');
  return url.origin;
}
function invitationOrigin(host) {
  const url = new URL('http://' + host);
  if (['localhost','127.0.0.1','[::1]'].includes(url.hostname)) {
    const lan = Object.values(networkInterfaces()).flat().find(address =>
      address.family === 'IPv4' && !address.internal && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(address.address));
    if (lan) url.hostname = lan.address;
  }
  return origin(url.href);
}
function send(response,status,body,type = 'application/json; charset=utf-8') {
  response.writeHead(status,{'Content-Type':type,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
  response.end(type.startsWith('application/json') ? JSON.stringify(body) : body);
}
async function body(request) {
  if (!request.headers['content-type']?.startsWith('application/json')) throw new RoomError('Send a JSON request.',415);
  if (Number(request.headers['content-length']) > 12000) throw new RoomError('Request is too large.',413);
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 12000) throw new RoomError('Request is too large.',413);
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch {}
  throw new RoomError('Invalid JSON request.');
}
function createApp({publicOrigin, rooms = createRooms()} = {}) {
  const configuredOrigin = publicOrigin ? origin(publicOrigin) : null;
  const server = createServer(async (request,response) => {
    try {
      const url = new URL(request.url,'http://localhost');
      const method = request.method;
      if (method === 'GET' && files.has(url.pathname)) {
        const [file,type] = files.get(url.pathname);
        send(response,200,await readFile(join(__dirname,file)),type);
        return;
      }
      const token = request.headers.authorization?.match(/^Bearer ([a-f0-9]{64})$/)?.[1];
      const codeRoute = url.pathname.match(/^\/api\/rooms\/([A-HJ-NP-Z2-9]{5})(?:\/(join|action|qr))?$/);
      if (method === 'POST' && url.pathname === '/api/rooms') {
        const input = await body(request);
        const {room,player} = rooms.create(token,input.name);
        send(response,201,{code:room.code,actor:player.id});
        return;
      }
      if (!codeRoute) throw new RoomError('This page or room route was not found.',404);
      const [,code,route] = codeRoute;
      if (method === 'POST' && route === 'join') {
        const input = await body(request);
        const {player} = rooms.join(code,token,input.name);
        send(response,200,{code,actor:player.id});
        return;
      }
      const room = rooms.get(code);
      if (method === 'POST' && route === 'action') {
        const input = await body(request);
        rooms.action(room,token,input.actor,input);
        send(response,200,{ok:true});
        return;
      }
      const base = configuredOrigin ?? invitationOrigin(request.headers.host);
      const invitation = new URL('/?room=' + code,base).href;
      if (method === 'GET' && route === 'qr') {
        const image = qr(0,'M');
        image.addData(invitation);
        image.make();
        send(response,200,image.createSvgTag(4,16),'image/svg+xml; charset=utf-8');
      } else if (method === 'GET' && !route) {
        const state = rooms.snapshot(room,token,url.searchParams.get('actor'),url.searchParams.get('screen') === '1');
        send(response,200,{...state,invitation,screenUrl:new URL('/?screen=' + code,base).href});
      } else throw new RoomError('This room route does not support that action.',404);
    } catch (error) {
      if (!(error instanceof RoomError)) console.error(error);
      if (!response.headersSent && !response.destroyed) {
        send(response,error.status ?? 500,{error:error instanceof RoomError ? error.message : 'The room server could not complete that request.'});
      }
    }
  });
  const timer = setInterval(() => rooms.sweep(),1000);
  timer.unref();
  server.once('close',() => clearInterval(timer));
  return server;
}

if (require.main === module) {
  const port = Number(process.env.PORT ?? 3000);
  const host = process.env.HOST ?? '0.0.0.0';
  const rooms = createRooms({
    grace:Number(process.env.HOST_GRACE_SECONDS ?? 30) * 1000,
    lifetime:Number(process.env.ROOM_TTL_MINUTES ?? 120) * 60000
  });
  createApp({publicOrigin:process.env.PUBLIC_ORIGIN,rooms}).listen(port,host,() => {
    console.log(`Christmas Movie Pitch is listening on ${host}:${port}`);
  });
}
module.exports = {createApp};
