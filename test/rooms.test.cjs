const assert = require('node:assert/strict');
const {test} = require('node:test');
const {createRooms} = require('../rooms.cjs');

function fixture() {
  let time = 100000;
  const rooms = createRooms({now:() => time, presence:5000, grace:10000, lifetime:60000});
  const tokens = ['a','b','c','d'].map(char => char.repeat(64));
  const host = rooms.create(tokens[0],'Alex');
  const room = host.room;
  const ids = [host.player.id];
  ids.push(rooms.join(room.code,tokens[1],'Blake').player.id);
  ids.push(rooms.join(room.code,tokens[2],'Casey').player.id);
  const state = (seat, actor = ids[seat]) => rooms.snapshot(room,tokens[seat],actor);
  function action(seat, name, fields = {}, actor = ids[seat]) {
    const view = state(seat,actor);
    return rooms.action(room,tokens[seat],actor,{
      action:name,phase:view.phase,round:view.round,roundToken:view.roundToken,presenter:view.current?.player,...fields
    });
  }
  function start(extra = {}) {
    action(0,'settings',{settings:{...state(0).settings,initialProducer:ids[0],...extra}});
    action(0,'start');
  }
  return {rooms,room,tokens,ids,state,action,start,advance:ms => {time += ms;}};
}

test('room codes are unique, names are unique, and a shared device can own multiple seats', () => {
  const {rooms,room,tokens,state,ids} = fixture();
  const next = rooms.create(tokens[0],'Elsewhere').room;
  assert.notEqual(room.code,next.code);
  assert.match(room.code,/^[A-HJ-NP-Z2-9]{5}$/);
  assert.throws(() => rooms.join(room.code,tokens[3],'  aLeX '),/taken/);
  const same = rooms.join(room.code,tokens[0],'Alex').player;
  assert.equal(ids[0],same.id);
  const additional = rooms.join(room.code,tokens[0],'Drew').player;
  assert.equal(state(0).device.length,2);
  assert.equal(state(0,additional.id).self,additional.id);
  assert.equal(state(1,additional.id).self,null);
  assert.throws(() => rooms.snapshot(room,tokens[3],ids[2]),/not joined/);
});

test('round state has private cards, shared deadlines, authorized scoring and Producer rotation', () => {
  const {rooms,room,tokens,ids,state,action,start,advance} = fixture();
  assert.throws(() => action(1,'start'),/Host/);
  start({written:'optional'});
  assert.equal(state(0).privatePitch,null);
  assert.equal(state(1).privatePitch.cards.length,3);
  assert.equal(rooms.snapshot(room,null,null,true).privatePitch,null);
  assert.equal(state(1,ids[2]).privatePitch,null);
  assert.throws(() => action(1,'prep'),/Producer/);
  action(0,'prep');
  assert.equal(state(0).timer.deadline,state(2).timer.deadline);
  action(1,'draft',{title:'Secret title',synopsis:'Secret notes',ready:true});
  assert.equal(state(1).privatePitch.title,'Secret title');
  assert.equal(state(0).players.find(player => player.id === ids[1]).ready,true);
  assert.ok(!JSON.stringify(state(0)).includes('Secret title'));
  assert.ok(!JSON.stringify(rooms.snapshot(room,null,null,true)).includes('Secret notes'));
  advance(1000);
  action(0,'pitches');
  assert.equal(state(2).current.title,'Secret title');
  assert.equal(rooms.snapshot(room,null,null,true).current.title,'Secret title');
  const old = state(0);
  action(0,'timer',{command:'start'});
  assert.equal(state(1).timer.deadline,state(2).timer.deadline);
  action(0,'advance');
  assert.throws(() => rooms.action(room,tokens[0],ids[0],{
    action:'advance',round:old.round,roundToken:old.roundToken,phase:old.phase,presenter:old.current.player
  }),/advanced/);
  action(0,'advance');
  assert.throws(() => action(1,'greenlight',{target:ids[2]}),/Producer/);
  assert.throws(() => action(0,'greenlight',{target:ids[0]}),/eligible/);
  action(0,'greenlight',{target:ids[1]});
  assert.throws(() => action(0,'greenlight',{target:ids[1]}),/phase/);
  assert.equal(state(2).players.find(player => player.id === ids[1]).score,1);
  assert.equal(state(1).nextProducer,ids[1]);
  action(0,'next');
  assert.equal(state(0).producer,ids[1]);
  assert.equal(state(1).privatePitch,null);
  assert.equal(state(0).privatePitch.cards.length,3);
  assert.equal(state(0).players.find(player => player.host).id,ids[0]);
});

test('Producer disconnection pauses the timer and reconnecting preserves the seat and countdown', () => {
  const {rooms,room,tokens,ids,state,action,start,advance} = fixture();
  start();
  action(0,'prep');
  advance(5100);
  state(1);
  const paused = state(2);
  assert.equal(paused.paused,'producer');
  assert.equal(paused.timer.deadline,null);
  const left = paused.timer.left;
  const reconnect = rooms.join(room.code,tokens[0],'Alex');
  assert.equal(reconnect.player.id,ids[0]);
  action(0,'host-resume');
  assert.equal(state(1).paused,null);
  assert.equal(state(1).timer.deadline - state(1).serverNow,left);
});

test('connected participant can assume Host after grace and appoint a replacement Producer', () => {
  const {ids,state,action,start,advance} = fixture();
  start();
  advance(7000);
  state(1);
  assert.throws(() => action(1,'take-host'),/window/);
  advance(3100);
  const before = state(1);
  assert.equal(before.canTakeHost,true);
  action(1,'take-host');
  action(1,'replace-producer',{target:ids[1]});
  assert.equal(state(1).producer,ids[1]);
  assert.equal(state(1).paused,null);
  assert.equal(state(1).round,1);
  assert.notEqual(state(1).roundToken,before.roundToken);
  assert.equal(state(1).phase,'casting');
});

test('late joiners wait for the next deal, and the Host can disallow joins or shared screens', () => {
  const {rooms,room,tokens,ids,state,action,start} = fixture();
  start({allowJoin:true,sharedScreen:false});
  const late = rooms.join(room.code,tokens[3],'Drew').player.id;
  assert.equal(state(3,late).privatePitch,null);
  assert.equal(state(3,late).players.find(player => player.id === late).queued,true);
  assert.throws(() => rooms.snapshot(room,null,null,true),/disabled/);
  action(0,'prep');
  action(0,'pitches');
  action(0,'advance');
  action(0,'advance');
  action(0,'greenlight',{target:ids[1]});
  action(0,'next');
  assert.equal(state(3,late).privatePitch.cards.length,3);
});

test('Plot Twist hides the extra action until halfway through the server countdown', () => {
  const {room,ids,state,action,start,advance} = fixture();
  start({mode:'twist',prep:8,cardCounts:[2,2,2],redraw:1});
  assert.equal(state(1).privatePitch.cards.filter(card => card.type === 'action').length,1);
  action(1,'redraw',{type:'actor'});
  assert.equal(state(1).privatePitch.redraws,1);
  const actorCards = state(1).privatePitch.cards.filter(card => card.type === 'actor');
  assert.equal(new Set(actorCards.map(card => card.id)).size,2);
  action(0,'prep');
  advance(4000);
  assert.equal(state(1).privatePitch.cards.filter(card => card.type === 'action').length,2);
  assert.equal(state(1).producer,ids[0]);
});

test('closed and expired rooms give clear errors', () => {
  const {rooms,room,tokens,start,advance} = fixture();
  start();
  assert.throws(() => rooms.join(room.code,tokens[3],'Drew'),/no longer accepting/);
  advance(61000);
  assert.throws(() => rooms.get(room.code),/expired/);
  assert.throws(() => rooms.get('ABCDE'),/No room/);
});
