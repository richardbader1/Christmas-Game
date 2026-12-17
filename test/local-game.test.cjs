const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {test} = require('node:test');
const vm = require('node:vm');

const html = readFileSync(join(__dirname, '../index.html'), 'utf8');
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
const context = vm.createContext({
  document: {
    querySelector: selector => selector === '#app' ? {} : null,
    body: {classList: {toggle() {}}},
    addEventListener() {}
  },
  localStorage: {getItem: () => null},
  setInterval() {}
});
vm.runInContext(script + '\nglobalThis.rules = {defaults, eligible, newGame, nextRound, scoreRound, eligibleProducers, validSave, migrateSave, freshTimer, setHostPause};',context);
const {defaults, eligible, newGame, nextRound, scoreRound, eligibleProducers, validSave, migrateSave, freshTimer, setHostPause} = context.rules;
const players = ['Alex','Blake','Casey','Drew'];

function start(rotation, overrides = {}) {
  const settings = {...defaults, target:25, rotation, host:1, initialProducer:2, ...overrides};
  return newGame(players, settings, eligible(settings));
}

function finishRound(game) {
  game.phase = 'vote';
  scoreRound(game, game.pitches[0].player);
  assert.equal(validSave(game), true);
}

test('sequential rotation loops in seating order while the Host keeps their role', () => {
  const game = start('sequential');
  for (const producer of [2,3,0,1,2]) {
    assert.equal(game.producer, producer);
    assert.equal(game.settings.host, 1);
    assert.deepEqual(Array.from(game.pitches, pitch => pitch.player), players.map((_,i) => i).filter(i => i !== producer));
    finishRound(game);
    assert.equal(game.upcomingProducer, (producer + 1) % players.length);
    assert.equal(nextRound(game), true);
  }
});

test('random rotation gives everyone a turn and preserves the preview through a save', () => {
  let game = start('random');
  const order = [];
  for (let round = 0; round < 12; round++) {
    order.push(game.producer);
    finishRound(game);
    const preview = game.upcomingProducer;
    game = JSON.parse(JSON.stringify(game));
    assert.equal(validSave(game), true);
    assert.equal(nextRound(game), true);
    assert.equal(game.producer, preview);
  }
  for (let index = 0; index < order.length; index += players.length) {
    assert.equal(new Set(order.slice(index, index + players.length)).size, players.length);
    if (index > 0) assert.notEqual(order[index - 1], order[index]);
  }
});

test('fixed rotation keeps the chosen Producer through multiple rounds', () => {
  const game = start('fixed');
  for (let i = 0; i < 6; i++) {
    finishRound(game);
    assert.equal(game.upcomingProducer, 2);
    assert.equal(nextRound(game, 0), true);
    assert.equal(game.producer, 2);
  }
});

test('manual rotation rejects repeat selections until every player has produced', () => {
  const game = start('manual');
  assert.equal(nextRound(game, 3), false);
  for (const selected of [3,1,0,2]) {
    finishRound(game);
    assert.equal(game.upcomingProducer, null);
    assert.ok(eligibleProducers(game).includes(selected));
    assert.equal(nextRound(game), false);
    assert.equal(nextRound(game, game.producer), false);
    assert.equal(nextRound(game, selected), true);
    assert.equal(game.producer, selected);
    assert.equal(validSave(game), true);
  }
});

test('greenlights can only score once and exclude the current Producer', () => {
  const game = start('sequential', {target:1});
  const writer = game.pitches[0].player;
  game.phase = 'vote';
  scoreRound(game, game.producer);
  assert.equal(game.award, null);
  scoreRound(game, writer);
  scoreRound(game, writer);
  assert.equal(game.phase, 'winner');
  assert.equal(game.players[writer].score, 1);
  assert.equal(nextRound(game), false);
});

test('the Host can pause during a countdown and resume the same remaining time', () => {
  const game = start('sequential');
  game.phase = 'prep';
  game.timer = freshTimer(defaults.prep);
  game.timer.deadline = 310000;
  setHostPause(game, true, 100000);
  assert.equal(game.timer.left, 210000);
  assert.equal(game.timer.deadline, null);
  assert.equal(validSave(game), true);
  setHostPause(game, false, 200000);
  assert.equal(game.timer.deadline, 410000);
  assert.equal(game.hostPause, null);
  game.timer = null;
  game.phase = 'reveal';
  setHostPause(game, true);
  setHostPause(game, false);
  assert.equal(game.phase, 'handoff');
});

test('an older save retains its score, round, and clockwise rotation', () => {
  const game = start('sequential');
  finishRound(game);
  assert.equal(nextRound(game), true);
  finishRound(game);
  const {rotation, host, initialProducer, ...settings} = game.settings;
  const {producerHistory, upcomingProducer, hostPause, ...saved} = game;
  const restored = migrateSave({...saved, version:1, settings});
  assert.equal(validSave(restored), true);
  assert.equal(restored.settings.host, 0);
  assert.equal(restored.players[0].score, 2);
  assert.equal(restored.round, 2);
  assert.equal(restored.upcomingProducer, 0);
  assert.deepEqual(Array.from(restored.producerHistory), [2,3]);
  restored.producerHistory = [3,3];
  assert.equal(validSave(restored), false);
});
