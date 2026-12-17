const {randomBytes, randomInt, randomUUID} = require('node:crypto');
const rules = require('./room-rules.cjs');

const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const seedCards = Object.values(rules.seeds).flat();
const setupDefaults = {
  mode:'classic', content:'standard', target:5, prep:300, pitch:90, rotation:'sequential',
  initialProducer:null, allowJoin:false, sharedScreen:true, written:'spoken',
  maxRounds:0, cardCounts:null, redraw:0
};

class RoomError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}
function check(condition, message, status) {
  if (!condition) throw new RoomError(message,status);
}
function displayName(value) {
  check(typeof value === 'string' && value.trim().length > 0 && value.trim().length <= 30,'Enter a display name of 1–30 characters.');
  return value.trim();
}
function shortText(value,max) {
  check(typeof value === 'string' && value.length <= max,'The pitch text is too long.');
  return value.trim();
}
function validateToken(token) {
  check(typeof token === 'string' && /^[a-f0-9]{64}$/.test(token),'This device has no valid room session.',401);
}
function availableCards(settings) {
  return seedCards.filter(card => settings.content === 'standard' || !card.mature);
}
function checkDecks(settings, count, cards) {
  const counts = rules.cardCounts(settings);
  for (const [index,type] of rules.types.entries()) {
    check(cards.filter(card => card.type === type).length >= counts[index] * (count - 1),
      `There are too few ${type} cards for these settings and this many players.`);
  }
}
function validateSettings(input, room) {
  check(input && typeof input === 'object' && !Array.isArray(input),'Invalid room settings.');
  const result = Object.fromEntries(Object.keys(setupDefaults).map(key => [key,input[key]]));
  check(Object.hasOwn(rules.modes,result.mode) && Object.hasOwn(rules.rotations,result.rotation)
    && ['family','standard'].includes(result.content) && ['spoken','optional','required'].includes(result.written)
    && [result.allowJoin,result.sharedScreen].every(value => typeof value === 'boolean')
    && rules.integer(result.target,1,25) && rules.integer(result.prep,0,3600) && rules.integer(result.pitch,0,1800)
    && rules.integer(result.maxRounds,0,100) && rules.integer(result.redraw,0,3)
    && (result.initialProducer === null || room.players.has(result.initialProducer))
    && (result.cardCounts === null || (Array.isArray(result.cardCounts) && result.cardCounts.length === 3
      && result.cardCounts.every(value => rules.integer(value,1,3)))), 'Check the room settings and try again.');
  check(result.mode !== 'twist' || rules.cardCounts(result)[1] >= 2,'Plot Twist needs at least two action cards.');
  return result;
}
const activeIds = room => [...room.players.keys()];
const currentProducer = room => room.seats[room.game?.producer] ?? null;
const currentPitch = room => room.game.pitches[room.game.cursor];
const pitchOwner = (room,pitch) => room.seats[pitch.player];
const playerPitch = (room,id) => room.game.pitches.find(pitch => pitchOwner(room,pitch) === id);
function nextCandidates(room) {
  return rules.rotationCandidates(activeIds(room),room.served,currentProducer(room));
}
function automaticNext(room) {
  const current = currentProducer(room);
  const order = [...new Set([...room.seats,...activeIds(room)])];
  return rules.rotationChoice(room.settings.rotation,order,nextCandidates(room),current,room.players.has(current));
}
function deal(room, producer, advance = false) {
  const seats = activeIds(room);
  check(seats.length >= 3,'At least three players are needed to deal.');
  check(seats.includes(producer),'Choose an active Producer.');
  const settings = {...rules.defaults,...room.settings,initialProducer:seats.indexOf(producer)};
  const cards = room.game?.cards ?? availableCards(settings);
  checkDecks(settings,seats.length,cards);
  const players = seats.map(id => room.players.get(id));
  if (!room.game) {
    room.game = rules.newGame(players.map(player => player.name),settings,cards);
  } else {
    const game = room.game;
    for (const type of rules.types) game.decks[type].discard.push(...game.pitches.flatMap(pitch => pitch.cards[type]));
    game.players = players.map(player => ({name:player.name,score:player.score}));
    game.producer = settings.initialProducer;
    if (advance) game.round++;
    rules.prepareRound(game);
  }
  room.seats = seats;
  room.roundToken = randomUUID();
  room.game.phase = 'casting';
  room.game.hostPause = null;
  room.pauseReason = null;
  room.upcoming = null;
  room.winners = [];
  const before = room.served.filter(id => room.players.has(id));
  room.served = before.length === seats.length && advance ? [] : before;
  if (!room.served.includes(producer)) room.served.push(producer);
  for (const pitch of room.game.pitches) Object.assign(pitch,{ready:false,title:'',synopsis:'',published:false});
}
function pause(room, reason, now) {
  if (!room.game || ['summary','winner'].includes(room.game.phase)) return;
  rules.setHostPause(room.game,true,now);
  room.pauseReason = reason;
}
function pitchView(room,pitch) {
  const game = room.game;
  const byId = new Map(game.cards.map(card => [card.id,card]));
  const ids = rules.types.flatMap(type => {
    const cards = pitch.cards[type];
    return type === 'action' && game.settings.mode === 'twist' && !game.twist ? cards.slice(0,-1) : cards;
  });
  return {player:pitchOwner(room,pitch),name:game.players[pitch.player].name,cards:ids.map(id => byId.get(id)),title:pitch.title,synopsis:pitch.synopsis,
    ready:pitch.ready,redraws:pitch.redraws};
}

function createRooms({now = Date.now, presence = 9000, grace = 30000, lifetime = 7200000, limit = 1000} = {}) {
  const rooms = new Map();
  const expired = new Map();
  function touch(room,token) {
    if (room.devices.has(token)) {
      room.devices.set(token,now());
      room.touched = now();
    }
  }
  function online(room,id) {
    const player = room.players.get(id);
    return Boolean(player && now() - room.devices.get(player.token) <= presence);
  }
  function sweep() {
    const time = now();
    for (const [code,room] of rooms) {
      if (time - room.touched > lifetime) {
        rooms.delete(code);
        expired.set(code,time);
      } else tick(room);
    }
    for (const [code,timeExpired] of expired) if (time - timeExpired > lifetime) expired.delete(code);
  }
  function tick(room) {
    if (!room.game || ['summary','winner'].includes(room.game.phase)) return;
    if (!online(room,currentProducer(room))) {
      if (room.pauseReason !== 'producer') pause(room,'producer',now());
      return;
    }
    const {game} = room;
    if (game.phase === 'prep' && game.settings.mode === 'twist' && !game.twist
        && game.timer.deadline !== null && rules.remaining(game.timer,now()) <= game.timer.duration / 2) game.twist = true;
  }
  function get(code) {
    sweep();
    const room = rooms.get(code);
    check(room,expired.has(code) ? 'This room has expired. Ask the Host for a new invitation.' : 'No room matches that code.',404);
    return room;
  }
  function add(room, token, name) {
    const existing = [...room.players.values()].find(player => rules.nameKey(player.name) === rules.nameKey(name));
    if (existing?.token === token) {
      touch(room,token);
      return existing;
    }
    check(!existing,'That display name is already taken.');
    check(room.players.size < 12,'This room already has 12 players.');
    if (room.game) checkDecks(room.settings,room.players.size + 1,room.game.cards);
    const player = {id:randomUUID(),token,name,ready:false,score:0};
    room.players.set(player.id,player);
    room.devices.set(token,now());
    room.touched = now();
    return player;
  }
  function create(token, name) {
    validateToken(token);
    name = displayName(name);
    sweep();
    check(rooms.size < limit,'Too many active rooms. Try again shortly.',503);
    let code;
    do {
      code = Array.from({length:5},() => alphabet[randomInt(alphabet.length)]).join('');
    } while (rooms.has(code) || expired.has(code));
    const room = {code,players:new Map(),devices:new Map(),settings:{...setupDefaults},host:null,
      seats:[],game:null,roundToken:null,served:[],touched:now(),pauseReason:null,upcoming:null,winners:[]};
    const player = add(room,token,name);
    room.host = player.id;
    rooms.set(code,room);
    return {room,player};
  }
  function join(code,token,name) {
    validateToken(token);
    const room = get(code);
    name = displayName(name);
    const ownSeat = [...room.players.values()].find(player => player.token === token && rules.nameKey(player.name) === rules.nameKey(name));
    check(ownSeat || !room.game || (room.settings.allowJoin && room.game.phase !== 'winner'),
      'This room is no longer accepting new players.',409);
    return {room,player:add(room,token,name)};
  }
  function snapshot(room, token, actor, screen = false) {
    if (screen) check(room.settings.sharedScreen,'The Host has disabled the shared screen.',403);
    else {
      validateToken(token);
      check(room.devices.has(token),'This device has not joined the room.',401);
      touch(room,token);
    }
    tick(room);
    const mine = screen ? [] : [...room.players.values()].filter(player => player.token === token);
    check(screen || mine.length > 0,'Your seats have been removed from this room.',403);
    const self = mine.find(player => player.id === actor);
    const game = room.game;
    const phase = game?.phase ?? 'lobby';
    const activePitch = phase === 'pitch' ? currentPitch(room) : null;
    const award = game?.award == null ? null : game.pitches.find(pitch => pitch.player === game.award);
    const producer = currentProducer(room);
    const host = room.players.get(room.host);
    const canTakeHost = !screen && !online(room,room.host) && now() - room.devices.get(host.token) >= Math.max(grace,presence);
    const players = [...room.players.values()].map(player => ({
      id:player.id,name:player.name,score:player.score,connected:online(room,player.id),host:player.id === room.host,
      queued:Boolean(game && !room.seats.includes(player.id)),
      ready:game ? Boolean(playerPitch(room,player.id)?.ready) : player.ready
    }));
    return {
      code:room.code,phase,settings:room.settings,players,producer,serverNow:now(),
      device:mine.map(({id,name}) => ({id,name})),self:self?.id ?? null,canTakeHost,
      round:game?.round ?? 0,roundToken:room.roundToken,paused:room.pauseReason,twist:game?.twist ?? false,
      timer:game?.timer ?? null,current:activePitch ? pitchView(room,activePitch) : null,
      order:game?.pitches.map(pitch => pitchOwner(room,pitch)) ?? [],
      privatePitch:self && ['casting','prep'].includes(phase) && playerPitch(room,self.id) ? pitchView(room,playerPitch(room,self.id)) : null,
      ballot:self?.id === producer && phase === 'vote' ? game.pitches.filter(pitch => pitch.published && room.players.has(pitchOwner(room,pitch))).map(pitch => pitchView(room,pitch)) : [],
      award:award ? pitchView(room,award) : null, winners:room.winners, nextProducer:room.upcoming,
      candidates:self?.id === room.host && phase === 'summary' ? nextCandidates(room) : [],
      replacements:self?.id === room.host && room.pauseReason === 'producer' ? players.filter(player => player.connected && player.id !== producer).map(player => player.id) : []
    };
  }
  function action(room, token, actor, request) {
    validateToken(token);
    const player = room.players.get(actor);
    check(player?.token === token,'Select a participant registered on this device.',403);
    touch(room,token);
    tick(room);
    const game = room.game;
    const phase = game?.phase ?? 'lobby';
    const host = actor === room.host;
    const producer = actor === currentProducer(room);
    const hostOnly = () => check(host,'Only the Host can do that.',403);
    const producerOnly = () => check(producer,'Only the current Producer can do that.',403);
    const at = (...allowed) => check(allowed.includes(phase),'That action is unavailable in this phase.',409);
    const unpaused = () => check(!room.pauseReason,'The game is paused.',409);
    const nm = request.action;
    if (!['take-host','remove','settings'].includes(nm)) {
      check(request.roundToken === room.roundToken && request.round === (game?.round ?? 0) && request.phase === phase
        && (phase !== 'pitch' || request.presenter === pitchOwner(room,currentPitch(room))),
        'The game advanced. Check the current screen and try again.',409);
    }
    switch (nm) {
      case 'settings':
        hostOnly();
        at('lobby');
        room.settings = validateSettings(request.settings,room);
        break;
      case 'lobby-ready':
        at('lobby');
        player.ready = request.ready === true;
        break;
      case 'start': {
        hostOnly();
        at('lobby');
        check([...room.players.keys()].filter(id => online(room,id)).length >= 3,'At least three connected players are needed.');
        const ids = activeIds(room).filter(id => online(room,id));
        check(room.settings.initialProducer === null || ids.includes(room.settings.initialProducer),'The selected first Producer needs to connect before starting.');
        deal(room,room.settings.initialProducer ?? ids[randomInt(ids.length)]);
        break;
      }
      case 'remove': {
        hostOnly();
        check(request.target !== room.host && room.players.has(request.target),'Choose another participant to remove.');
        room.players.delete(request.target);
        if (room.settings.initialProducer === request.target) room.settings.initialProducer = null;
        if (request.target === currentProducer(room)) pause(room,'producer',now());
        if (phase === 'summary' && room.upcoming === request.target) room.upcoming = automaticNext(room);
        break;
      }
      case 'take-host': {
        check(!online(room,room.host) && now() - room.devices.get(room.players.get(room.host).token) >= Math.max(grace,presence),
          'The Host’s reconnection window is still open.',409);
        room.host = actor;
        break;
      }
      case 'end':
        hostOnly();
        room.game = null;
        room.roundToken = null;
        room.seats = [];
        room.served = [];
        room.upcoming = null;
        room.pauseReason = null;
        room.winners = [];
        for (const seat of room.players.values()) { seat.score = 0; seat.ready = false; }
        break;
      case 'host-pause':
        hostOnly();
        at('casting','prep','pitch','vote');
        unpaused();
        pause(room,'host',now());
        break;
      case 'host-resume':
        hostOnly();
        at('casting','prep','pitch','vote');
        check(room.pauseReason && online(room,currentProducer(room)),'Wait for the Producer to reconnect or appoint a replacement.',409);
        rules.setHostPause(game,false,now());
        room.pauseReason = null;
        break;
      case 'replace-producer':
        hostOnly();
        check(room.pauseReason === 'producer' && request.target !== currentProducer(room) && online(room,request.target),
          'Choose a connected replacement Producer.');
        deal(room,request.target);
        break;
      case 'prep':
        producerOnly();
        at('casting');
        unpaused();
        game.phase = 'prep';
        game.timer = rules.freshTimer(room.settings.mode === 'speed' ? 30 : room.settings.prep);
        if (game.timer.duration > 0) game.timer.deadline = now() + game.timer.duration;
        break;
      case 'draft': {
        at('prep');
        unpaused();
        const pitch = playerPitch(room,actor);
        check(pitch,'Only screenwriters in this round can mark themselves ready.',403);
        const written = room.settings.written !== 'spoken';
        const title = written ? shortText(request.title,100) : '';
        const synopsis = written ? shortText(request.synopsis,500) : '';
        check(room.settings.written !== 'required' || request.ready !== true || title,'Enter a movie title before marking yourself ready.');
        Object.assign(pitch,{title,synopsis,ready:request.ready === true});
        break;
      }
      case 'redraw': {
        at('casting');
        unpaused();
        const pitch = playerPitch(room,actor);
        check(pitch && pitch.redraws < room.settings.redraw,'There are no redraws remaining.',403);
        check(rules.types.includes(request.type),'Choose a valid deck.');
        const deck = game.decks[request.type];
        const replacement = rules.draw(deck);
        check(replacement,'There are no spare cards in that deck.');
        deck.discard.push(pitch.cards[request.type][0]);
        pitch.cards[request.type][0] = replacement;
        pitch.redraws++;
        break;
      }
      case 'timer': {
        producerOnly();
        at('prep','pitch');
        unpaused();
        const timer = game.timer;
        const left = rules.remaining(timer,now());
        if (request.command === 'start' && timer.deadline === null && left > 0) timer.deadline = now() + left;
        else if (request.command === 'pause' && timer.deadline !== null) { timer.left = left; timer.deadline = null; }
        else if (request.command === 'reset') game.timer = rules.freshTimer(timer.duration / 1000);
        else if (request.command === 'skip') {
          timer.left = 0;
          timer.deadline = null;
          if (phase === 'prep' && room.settings.mode === 'twist') game.twist = true;
        } else throw new RoomError('That timer action is unavailable.',409);
        break;
      }
      case 'pitches':
        producerOnly();
        at('prep');
        unpaused();
        if (room.settings.written === 'required') check(game.pitches.every(pitch =>
          !room.players.has(pitchOwner(room,pitch)) || pitch.title), 'Every screenwriter needs to submit a title before pitches begin.');
        if (room.settings.mode === 'twist' && !game.twist) {
          game.twist = true;
          game.timer = rules.freshTimer(0);
        } else openPitch(room,0);
        break;
      case 'advance':
        producerOnly();
        at('pitch');
        unpaused();
        openPitch(room,game.cursor + 1);
        break;
      case 'greenlight': {
        producerOnly();
        at('vote');
        unpaused();
        const pitch = playerPitch(room,request.target);
        const winner = room.players.get(request.target);
        check(winner && pitch?.published,'Choose an eligible screenwriter.');
        rules.scoreRound(game,pitch.player);
        winner.score = game.players[pitch.player].score;
        const lastRound = room.settings.maxRounds && game.round >= room.settings.maxRounds;
        if (game.phase === 'winner' || lastRound) {
          game.phase = 'winner';
          const high = Math.max(...[...room.players.values()].map(seat => seat.score));
          room.winners = [...room.players.values()].filter(seat => seat.score === high).map(seat => seat.id);
        } else room.upcoming = automaticNext(room);
        break;
      }
      case 'next': {
        at('summary');
        const manual = room.settings.rotation === 'manual';
        if (manual || !online(room,currentProducer(room))) hostOnly();
        else producerOnly();
        const selection = manual ? request.target : room.upcoming;
        check(selection && (manual ? nextCandidates(room).includes(selection) : room.players.has(selection)), 'Choose an eligible next Producer.');
        deal(room,selection,true);
        break;
      }
      default: throw new RoomError('Unknown room action.');
    }
  }
  return {create,get,join,snapshot,action,sweep};
}

function openPitch(room, start) {
  const game = room.game;
  const index = game.pitches.findIndex((pitch,i) => i >= start && room.players.has(pitchOwner(room,pitch)));
  if (index < 0) {
    game.phase = 'vote';
    game.timer = null;
  } else {
    game.cursor = index;
    game.phase = 'pitch';
    game.timer = rules.freshTimer(room.settings.pitch);
    currentPitch(room).published = true;
  }
}

module.exports = {createRooms,RoomError};
