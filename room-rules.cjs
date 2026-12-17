const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {runInNewContext} = require('node:vm');

// The standalone game and server run the same rule definitions. The marked
// sections contain no browser UI or storage code.
const html = readFileSync(join(__dirname, 'index.html'), 'utf8');
const source = ['DECKS','UTILITIES','RULES'].map(section => {
  const start = '// SHARED:' + section;
  const end = '// END SHARED:' + section;
  if (!html.includes(start) || !html.includes(end)) throw Error('Missing shared rules: ' + section);
  return html.split(start)[1].split(end)[0];
}).join('\n');

module.exports = runInNewContext(source + `
  ({seeds, types, modes, rotations, defaults, nameKey, integer, cardCounts,
    freshTimer, remaining, draw, newGame, prepareRound, rotationCandidates, rotationChoice, scoreRound, setHostPause})
`, {}, {filename:'index.html (shared rules)'});
