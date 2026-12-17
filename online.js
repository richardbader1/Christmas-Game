'use strict';

(() => {
  const codePattern = /^[A-HJ-NP-Z2-9]{5}$/;
  const entry = new URLSearchParams(location.search);
  const phases = {lobby:'Waiting lobby',casting:'Casting',prep:'Preparation',pitch:'Movie pitches',vote:'Greenlight',summary:'Round results',winner:'Final results'};
  const option = (value,label,selected) => `<option value="${escape(value)}" ${String(value) === String(selected) ? 'selected' : ''}>${escape(label)}</option>`;
  const control = (label,action,style='',attributes='') => `<button type="button" class="btn ${style}" data-online="${action}" ${attributes}>${label}</button>`;
  const roomPath = code => '/api/rooms/' + encodeURIComponent(code);
  const fileMode = location.protocol === 'file:';
  let route = 'join';
  let code = '';
  let token = null;
  let actor = null;
  let screen = false;
  let state = null;
  let stateKey = '';
  let feedback = '';
  let connection = '';
  let error = false;
  let polling = false;
  let busy = false;
  let adding = false;
  let epoch = 0;
  let change = 0;
  let offset = 0;
  let formDrafts = new Map();
  let linkCode = '';

  function getSaved(key) {
    try { return localStorage.getItem('christmas.rooms.' + key); }
    catch { return null; }
  }
  function remember(key,value) {
    try { localStorage.setItem('christmas.rooms.' + key,value); }
    catch {}
  }
  function leaveUrl() {
    if (!fileMode && (new URLSearchParams(location.search).has('room') || new URLSearchParams(location.search).has('screen'))) {
      history.replaceState(null,'',location.pathname);
    }
  }
  const tokenFor = room => getSaved('token.' + room);
  const newToken = () => Array.from(crypto.getRandomValues(new Uint8Array(32)),byte => byte.toString(16).padStart(2,'0')).join('');
  const normalizedCode = value => value.trim().toUpperCase();
  const me = () => state?.players.find(player => player.id === state.self);
  const person = id => state.players.find(player => player.id === id);
  const playerLabel = id => escape(person(id)?.name ?? 'Departed player');
  const roomHost = () => Boolean(me()?.host);
  const roomProducer = () => Boolean(state?.self && state.self === state.producer);
  const inRoom = () => view === 'online' && route === 'room';
  const clockLeft = () => !state?.timer ? 0 : state.timer.deadline === null ? state.timer.left : Math.max(0,state.timer.deadline - Date.now() - offset);
  const privateDraftKey = () => `draft:${state.roundToken}:${state.self}`;
  const errorLine = () => `<p class="${error ? 'error' : 'muted'}" id="room-feedback" role="status" ${feedback ? '' : 'hidden'}>${escape(feedback)}</p>`;

  function status(message,failed=false) {
    feedback = message;
    error = failed;
    const element = document.getElementById('room-feedback');
    if (element) {
      element.textContent = message;
      element.className = failed ? 'error' : 'muted';
      element.hidden = !message;
    }
  }
  function disconnect(message) {
    connection = message;
    const node = document.getElementById('room-connection');
    if (node) {
      node.textContent = message;
      node.hidden = !message;
    }
  }
  function refreshMarkup() {
    const focused = document.activeElement;
    const form = focused?.form;
    const name = focused?.name;
    const kind = form?.dataset.roomForm;
    const track = kind && name && (focused.matches('input,textarea,select'));
    const selection = track && focused.selectionStart !== null && focused.selectionStart !== undefined
      ? [focused.selectionStart,focused.selectionEnd] : null;
    render(false);
    if (track) {
      const nextForm = [...app.querySelectorAll('[data-room-form]')].find(item => item.dataset.roomForm === kind);
      const next = nextForm?.elements.namedItem(name);
      next?.focus?.({preventScroll:true});
      if (selection) next?.setSelectionRange?.(...selection);
    }
  }
  async function api(path,{method='GET',data,credential=token} = {}) {
    const headers = {};
    if (credential) headers.Authorization = 'Bearer ' + credential;
    if (data !== undefined) headers['Content-Type'] = 'application/json';
    const response = await fetch(path,{method,headers,body:data === undefined ? undefined : JSON.stringify(data),signal:AbortSignal.timeout(8000)});
    const payload = await response.json();
    if (!response.ok) {
      const failure = new Error(payload.error ?? 'The room request failed.');
      failure.status = response.status;
      throw failure;
    }
    return payload;
  }
  function resetRoom() {
    epoch++;
    state = null;
    stateKey = '';
    actor = null;
    token = null;
    adding = false;
    screen = false;
    feedback = '';
    connection = '';
    formDrafts = new Map();
  }
  function showGate(destination,prefill='') {
    resetRoom();
    route = destination;
    linkCode = prefill;
    navigate('online');
  }
  function enter(roomCode,credential,publicScreen=false) {
    resetRoom();
    code = roomCode;
    token = credential;
    screen = publicScreen;
    route = 'room';
    if (!fileMode) history.replaceState(null,'',location.pathname + (screen ? '?screen=' : '?room=') + code);
    if (token && !screen) {
      remember('token.' + code,token);
      remember('last',code);
    }
    navigate('online');
    refresh(true);
  }
  async function refresh(force=false) {
    if (!inRoom() || (polling && !force)) return;
    const expectedEpoch = epoch;
    const expectedChange = change;
    const expectedActor = actor;
    polling = true;
    try {
      const params = new URLSearchParams(screen ? {screen:'1'} : actor ? {actor} : {});
      const latest = await api(roomPath(code) + '?' + params);
      if (expectedEpoch !== epoch || expectedChange !== change || expectedActor !== actor || !inRoom()) return;
      offset = latest.serverNow - Date.now();
      delete latest.serverNow;
      disconnect('');
      if (actor && !latest.device.some(seat => seat.id === actor)) actor = null;
      if (!actor && latest.device.length === 1) {
        actor = latest.device[0].id;
        return refresh(true);
      }
      const key = JSON.stringify(latest);
      if (key !== stateKey) {
        const phaseChanged = state && (state.phase !== latest.phase || state.roundToken !== latest.roundToken);
        if (phaseChanged) {
          formDrafts.delete(privateDraftKey());
          formDrafts.delete('replacement');
          formDrafts.delete('next');
          formDrafts.delete('ballot');
        }
        state = latest;
        stateKey = key;
        refreshMarkup();
      }
      paintClock();
    } catch (failure) {
      if (expectedEpoch !== epoch || !inRoom()) return;
      if ([401,403,404].includes(failure.status)) {
        const message = failure.message;
        if (token) {
          try { localStorage.removeItem('christmas.rooms.token.' + code); }
          catch {}
        }
        leaveUrl();
        showGate('join',code);
        status(message,true);
      } else {
        const message = 'Connection interrupted. Reconnecting…';
        disconnect(message);
        if (!state) render(false);
      }
    } finally { polling = false; }
  }
  async function sendAction(action,fields={}) {
    if (busy || !state?.self || state.self !== actor) return;
    busy = true;
    change++;
    try {
      await api(roomPath(code) + '/action',{method:'POST',data:{
        actor,action,phase:state.phase,round:state.round,roundToken:state.roundToken,presenter:state.current?.player,...fields
      }});
      status('');
      await refresh(true);
    } catch (failure) {
      await refresh(true);
      status(failure.message || 'Could not reach the room.',true);
    } finally { busy = false; }
  }
  function gateView() {
    if (fileMode) return section('Online rooms','Open this game from the room server to host or join.',`
      <div class="panel"><p>From the project folder, run <code>npm install</code> and <code>npm start</code>. Then open <code>http://localhost:3000</code>.</p>
      ${control('Host a room on this computer','open-local-server','primary')} ${btn('Home','home')}</div>`,'Connected multiplayer');
    const host = route === 'host';
    const recent = getSaved('last');
    const draft = formDrafts.get('entry') ?? {};
    return section(host ? 'Host Online Game' : 'Join Online Game',host ? 'Create a room and invite players from the lobby.' : 'Enter the five-character code from the Host.',
      `<div class="panel"><form data-room-form="entry"><div class="fields">
        ${host ? '' : `<label class="field">Room code<input name="code" value="${escape(draft.code ?? linkCode)}" required minlength="5" maxlength="5" autocapitalize="characters" autocomplete="off" spellcheck="false"></label>`}
        <label class="field">Display name<input name="name" value="${escape(draft.name ?? '')}" required maxlength="30" autocomplete="nickname"></label>
      </div>${errorLine()}<div class="actions room-applied"><button class="btn primary">${host ? 'Create room' : 'Join room'}</button>
      ${!host && codePattern.test(recent ?? '') && tokenFor(recent) ? control('Reconnect to ' + recent,'reconnect') : ''}${btn('Home','home')}</div></form></div>`,'Connected multiplayer');
  }
  function inviteView() {
    return `<div class="panel room-invite"><div><h2>Invite players</h2><div class="room-code">${state.code}</div>
      <label class="field">Invitation link<input id="room-invite-link" value="${escape(state.invitation)}" readonly></label>
      <div class="actions room-applied">${control('Copy code','copy-code')}${control('Copy invitation','copy-invite')}
      ${state.settings.sharedScreen ? `<a class="btn" href="${escape(state.screenUrl)}" target="_blank" rel="noopener">Open shared screen</a>` : ''}</div></div>
      <img class="room-qr" src="${roomPath(state.code)}/qr" alt="QR code for room ${state.code}"></div>`;
  }
  function roster() {
    return `<div class="panel"><h2>${state.phase === 'lobby' ? 'Participants' : 'Scoreboard'}</h2><ul class="room-roster">${state.players.map(player => {
      const role = player.id === state.producer ? 'Producer' : player.queued ? 'Joins next round' : '';
      const mark = [player.host ? 'Host' : '',role,player.connected ? 'Connected' : 'Disconnected',
        player.id !== state.producer && ['lobby','prep'].includes(state.phase) ? (player.ready ? 'Ready' : 'Not ready') : ''].filter(Boolean).join(' · ');
      return `<li class="${state.current?.player === player.id ? 'current' : ''}"><span>${escape(player.name)}<br><small class="muted">${mark}</small></span>
        ${state.phase === 'lobby' ? '' : `<span class="score">${player.score} ${player.score === 1 ? 'greenlight' : 'greenlights'}</span>`}
        ${roomHost() && !player.host ? control('Remove','remove','',`data-id="${player.id}" aria-label="Remove ${escape(player.name)}"`) : ''}</li>`;
    }).join('')}</ul></div>`;
  }
  function settingsView() {
    const saved = state.settings;
    if (!roomHost() || state.phase !== 'lobby') return `<div class="panel"><h2>Game settings</h2>
      <p>${escape(modes[saved.mode].name)} · ${titleCase(saved.content)} · ${saved.target} greenlights to win</p>
      <p class="muted">${saved.mode === 'speed' ? 30 : saved.prep}s prep · ${saved.pitch}s pitch · ${escape(rotations[saved.rotation])}${saved.maxRounds ? ` · ${saved.maxRounds} rounds max` : ''}</p>
      <p class="muted">${(saved.cardCounts ?? modes[saved.mode].counts).map((count,index) => `${count} ${types[index]}${count === 1 ? '' : 's'}`).join(' · ')}
        · ${{spoken:'Spoken pitches',optional:'Optional written notes',required:'Movie titles required'}[saved.written]}${saved.allowJoin ? ' · Late joins allowed' : ''}</p></div>`;
    const draft = formDrafts.get('settings') ?? {};
    const s = {...saved,...draft};
    const timeField = (key,label,min,max) => `<label class="field">${label}<input name="${key}" type="number" min="${min}" max="${max}" value="${escape(s[key])}" required></label>`;
    const select = (key,label,values) => `<label class="field">${label}<select name="${key}">${Object.entries(values).map(([value,caption]) => option(value,caption,s[key])).join('')}</select></label>`;
    const toggle = (key,label) => `<label class="check"><input type="checkbox" name="${key}" ${s[key] ? 'checked' : ''}> ${label}</label>`;
    const counts = saved.cardCounts ?? modes[saved.mode].counts;
    return `<form class="panel room-settings" data-room-form="settings"><h2>Game settings</h2><div class="settings-grid">
      ${select('mode','Game mode',Object.fromEntries(Object.entries(modes).map(([key,value]) => [key,value.name])))}
      ${select('content','Content',{standard:'Standard',family:'Family'})}
      ${select('rotation','Producer rotation',rotations)}
      ${select('written','Pitch format',{spoken:'Spoken',optional:'Written notes optional',required:'Movie title required'})}
      <label class="field">First Producer<select name="initialProducer">${option('','Random player',s.initialProducer ?? '')}${state.players.map(player => option(player.id,player.name,s.initialProducer)).join('')}</select></label>
      ${timeField('target','Greenlights to win',1,25)}
      ${timeField('prep','Preparation (seconds)',0,3600)}
      ${timeField('pitch','Presentation (seconds)',0,1800)}
      ${timeField('maxRounds','Round limit (0 for none)',0,100)}
      ${timeField('redraw','Redraws per writer',0,3)}
    </div><div class="settings-grid">${types.map((type,index) => `<label class="field">${titleCase(type)} cards
      <input type="number" name="${type}Count" min="1" max="3" value="${escape(draft[type+'Count'] ?? (saved.cardCounts ? counts[index] : ''))}" placeholder="${counts[index]} by mode"></label>`).join('')}</div>
    ${toggle('allowJoin','Allow new participants after the game starts')}${toggle('sharedScreen','Allow shared presentation screen')}
    <div class="actions"><button class="btn primary">Save settings</button></div></form>`;
  }
  function identity() {
    if (screen) return '<p class="room-badge">Shared screen</p>';
    if (!state.self) return `<div class="panel"><h2>Pass the device</h2><p>Choose who has the device before opening their view.</p>
      <div class="actions">${state.device.map(seat => control(escape(seat.name),'select','',`data-id="${seat.id}"`)).join('')}</div></div>`;
    const role = roomProducer() ? 'Producer' : state.phase === 'lobby' ? 'Participant' : me()?.queued ? 'Waiting for next round' : 'Screenwriter';
    return `<div class="panel room-session"><span><strong>${playerLabel(state.self)}</strong><br><small class="muted">${roomHost() ? 'Host · ' : ''}${role}</small></span>
      <div class="actions">${state.device.length > 1 ? control('Pass device','pass') : ''}
      ${state.phase === 'lobby' || (state.settings.allowJoin && state.phase !== 'winner') ? control('Add player on this device','add-seat') : ''}
      ${state.canTakeHost ? control('Take over as Host','take-host') : ''}</div></div>
      ${adding ? `<form class="panel" data-room-form="add-seat"><label class="field">Display name<input name="name" maxlength="30" required value="${escape(formDrafts.get('add-seat')?.name ?? '')}"></label>
      <div class="actions room-applied"><button class="btn primary">Add participant</button>${control('Cancel','cancel-add')}</div></form>` : ''}`;
  }
  function privatePanel() {
    const pitch = state.privatePitch;
    if (!pitch) return '';
    const draft = formDrafts.get(privateDraftKey()) ?? pitch;
    return `<div class="panel"><h2>Your cards</h2><div class="card-grid">${pitch.cards.map(card => cardView(card)).join('')}</div>
      ${state.phase === 'casting' && pitch.redraws < state.settings.redraw ? `<form data-room-form="redraw">
      <label class="field">Choose a deck<select name="type">${types.map(type => option(type,titleCase(type),formDrafts.get('redraw')?.type)).join('')}</select></label>
      <button class="btn room-applied">Redraw (${state.settings.redraw - pitch.redraws} left)</button></form>` : ''}
      ${state.phase === 'prep' && !state.paused ? `<form data-room-form="draft">
      ${state.settings.written === 'spoken' ? '' : `<div class="fields">
        <label class="field">Movie title<input name="title" maxlength="100" value="${escape(draft.title ?? '')}"></label>
        <label class="field">Synopsis (optional)<textarea name="synopsis" maxlength="500">${escape(draft.synopsis ?? '')}</textarea></label></div>`}
      <div class="actions room-applied">${state.settings.written === 'spoken' ? '' : '<button class="btn" name="ready" value="false">Save draft</button>'}
      <button class="btn primary" name="ready" value="${!pitch.ready}">${pitch.ready ? 'Mark as preparing' : 'Ready to pitch'}</button></div></form>` : ''}</div>`;
  }
  function clock() {
    if (!state.timer) return '';
    let controls = '';
    if (roomProducer() && !state.paused) {
      controls = `<div class="actions">
        ${control('Start timer','timer','primary','id="room-clock-toggle"')}${control('Reset timer','timer','','data-command="reset"')}${control('Skip timer','timer','','data-command="skip"')}
      </div>`;
    }
    return `<div class="timer" id="room-time" role="timer" aria-label="Time remaining">${timeText(clockLeft())}</div>${controls}`;
  }
  function paintClock() {
    if (!inRoom()) return;
    const clockText = document.getElementById('room-time');
    if (!clockText || !state?.timer) return;
    const time = clockLeft();
    const text = timeText(time);
    if (clockText.textContent !== text) clockText.textContent = text;
    const button = document.getElementById('room-clock-toggle');
    if (button) {
      const running = state.timer.deadline !== null && time > 0;
      button.dataset.command = running ? 'pause' : 'start';
      button.disabled = time === 0;
      button.textContent = running ? 'Pause timer' : time < state.timer.duration && time > 0 ? 'Resume timer' : state.phase === 'pitch' ? 'Start pitch timer' : 'Start timer';
    }
  }
  function publicPitch(pitch) {
    if (!pitch) return '';
    return `<h2>${pitch.title ? escape(pitch.title) : `${escape(pitch.name)}’s pitch`}</h2>
      ${pitch.title ? `<p class="muted">${escape(pitch.name)}</p>` : ''}
      ${pitch.synopsis ? `<p>${escape(pitch.synopsis)}</p>` : ''}
      <div class="card-grid">${pitch.cards.map(card => cardView(card)).join('')}</div>`;
  }
  function pausedPanel() {
    if (!state.paused) return '';
    const prompt = state.paused === 'producer' ? 'The Producer disconnected. The round is paused.' : 'The Host paused the game.';
    const candidates = state.replacements;
    return `<div class="panel"><h2>Game paused</h2><p>${prompt}</p>
      ${roomHost() && person(state.producer)?.connected ? control('Resume game','host-resume','primary') : ''}
      ${roomHost() && candidates.length ? `<form data-room-form="replacement"><p class="muted">A replacement starts this round again with fresh cards. Scores carry over.</p>
        <label class="field">Replacement Producer<select name="target" required><option value="">Select a player</option>
        ${candidates.map(id => option(id,person(id)?.name,formDrafts.get('replacement')?.target)).join('')}</select></label>
        <button class="btn room-applied">Replace Producer</button></form>` : ''}</div>`;
  }
  function roundActions() {
    if (screen || !state.self) return '';
    return roomHost() && state.phase !== 'lobby' ? `<div class="actions">
      ${!state.paused && !['summary','winner'].includes(state.phase) ? control('Pause game','host-pause') : ''}
      ${control('Return everyone to lobby','end')}</div>` : '';
  }
  function roundView() {
    const phase = state.phase;
    const produce = roomProducer() && !state.paused;
    if (phase === 'casting') return `<div class="panel"><h2>Check your casting cards</h2>
      <p>${playerLabel(state.producer)} will start the preparation countdown.</p>
      ${produce ? control('Start preparation','prep','primary') : ''}</div>${privatePanel()}`;
    if (phase === 'prep') return `<div class="panel"><h2>Prepare your movie</h2>${clock()}
      ${produce ? `<div class="actions room-applied">${control('Go to pitches →','pitches','primary')}</div>` : ''}
      ${state.twist ? '<p class="room-badge">Plot twist revealed</p>' : ''}</div>${privatePanel()}`;
    if (phase === 'pitch') return `<div class="panel"><div class="pitch-layout"><div><p class="eyebrow">Pitch ${state.order.indexOf(state.current?.player) + 1} of ${state.order.length}</p><p>${escape(state.current?.name)}</p>${clock()}</div>
      <div>${publicPitch(state.current)}</div></div>
      ${produce ? `<div class="actions pitch-next">${control('Advance pitch →','advance','primary')}</div>` : ''}</div>`;
    if (phase === 'vote') {
      const picked = formDrafts.get('ballot')?.target;
      return `<div class="panel"><h2>Greenlight a movie</h2><p>${playerLabel(state.producer)} will choose the winning pitch.</p>
        ${produce ? `<form data-room-form="ballot"><div class="choices">${state.ballot.map(pitch => `<div><label class="choice">
          <input type="radio" name="target" value="${pitch.player}" ${picked === pitch.player ? 'checked' : ''} required>
          <span>${escape(pitch.name)}${pitch.title ? ` · ${escape(pitch.title)}` : ''}</span></label>
          <details><summary>Review ${escape(pitch.name)}’s pitch</summary>${publicPitch(pitch)}</details></div>`).join('')}</div>
          ${state.ballot.length ? '<button class="btn primary">Greenlight pitch</button>' : '<p>No eligible pitches remain. The Host can return everyone to the lobby.</p>'}</form>` : ''}</div>`;
    }
    const next = state.settings.rotation === 'manual' ? '' : state.nextProducer;
    const mayAdvance = produce || (roomHost() && !person(state.producer)?.connected);
    const manual = state.settings.rotation === 'manual';
    return `<div class="panel">${phase === 'winner' ? `<h2>${state.winners.map(playerLabel).join(' &amp; ')} ${state.winners.length === 1 ? 'wins' : 'tie'}!</h2>` : ''}
      <p>${escape(state.award?.name)} earned the round’s greenlight.</p>${publicPitch(state.award)}
      ${phase === 'summary' && next ? `<p class="muted">Next Producer · ${playerLabel(next)}</p>` : ''}
      ${phase === 'summary' && manual && roomHost() ? `<form data-room-form="next"><label class="field">Next Producer<select name="target" required>
        <option value="">Select a player</option>${state.candidates.map(id => option(id,person(id)?.name,formDrafts.get('next')?.target)).join('')}</select></label>
        <button class="btn primary room-applied">Start next round</button></form>` : ''}
      ${phase === 'summary' && !manual && mayAdvance && next ? control('Next round →','next','primary') : ''}</div>`;
  }
  function markup() {
    if (route !== 'room') return gateView();
    if (!state) return section('Connecting to room ' + escape(code),'',`<p id="room-connection" role="status">${escape(connection || 'Contacting the room server…')}</p>${errorLine()}`,'Connected multiplayer');
    const lobby = state.phase === 'lobby';
    const acting = state.self || screen;
    const roomIdentity = identity();
    const lobbyActions = acting && !screen ? `<div class="actions">
      ${control(me()?.ready ? 'Mark as waiting' : 'Mark ready','lobby-ready')}
      ${roomHost() ? control('Start online game','start','primary',state.players.filter(player => player.connected).length < 3 ? 'disabled' : '') : ''}</div>` : '';
    const body = `
      <p class="room-connection" id="room-connection" role="status" ${connection ? '' : 'hidden'}>${escape(connection)}</p>
      ${errorLine()}${roomIdentity}${lobby && !screen ? inviteView() : ''}
      ${acting && !lobby ? pausedPanel() + roundView() : ''}
      ${roster()}${lobby ? settingsView() + lobbyActions : roundActions()}`;
    return section(phases[state.phase],lobby ? 'Room ' + state.code : `Room ${state.code} · Round ${state.round} · Producer ${playerLabel(state.producer)}`,body,'Connected multiplayer',true);
  }
  function readForm(form) {
    const data = Object.fromEntries(new FormData(form));
    for (const field of form.querySelectorAll('input[type=checkbox]')) data[field.name] = field.checked;
    return data;
  }
  async function joinFrom(form,dedicated = false) {
    if (busy) return;
    const data = readForm(form);
    const hosting = !dedicated && route === 'host';
    const room = dedicated ? code : normalizedCode(data.code ?? '');
    if (!hosting && !codePattern.test(room)) { status('Enter a valid five-character room code.',true); return; }
    const credential = dedicated ? token : hosting ? newToken() : tokenFor(room) ?? newToken();
    busy = true;
    try {
      const path = hosting ? '/api/rooms' : roomPath(room) + '/join';
      const result = await api(path,{method:'POST',credential,data:{name:data.name}});
      if (dedicated) {
        adding = false;
        actor = null;
        formDrafts.delete('add-seat');
        change++;
        status('Participant added. Pass the device to begin.');
        await refresh(true);
      } else enter(result.code,credential);
    } catch (failure) { status(failure.message,true); }
    finally { busy = false; }
  }
  async function copy(value) {
    try {
      if (navigator.clipboard && isSecureContext) await navigator.clipboard.writeText(value);
      else {
        const field = document.createElement('textarea');
        field.value = value;
        field.readOnly = true;
        field.style.position = 'fixed';
        field.style.opacity = '0';
        document.body.append(field);
        const previous = document.activeElement;
        field.select();
        const copied = document.execCommand('copy');
        field.remove();
        previous?.focus();
        if (!copied) throw Error('Clipboard unavailable');
      }
      status('Copied to clipboard.');
    } catch { status('Select the invitation link to copy it manually.',true); }
  }
  document.addEventListener('click',event => {
    const button = event.target.closest('[data-online]');
    if (!button) return;
    const action = button.dataset.online;
    if (action === 'host' || action === 'join') { showGate(action); return; }
    if (action === 'open-local-server') { location.assign('http://localhost:3000'); return; }
    if (action === 'reconnect') {
      const recent = getSaved('last');
      if (codePattern.test(recent ?? '') && tokenFor(recent)) enter(recent,tokenFor(recent));
      return;
    }
    if (!inRoom() || !state) return;
    if (action === 'select' || action === 'pass') {
      actor = action === 'select' ? button.dataset.id : null;
      state = {...state,self:null,privatePitch:null,ballot:[],candidates:[],replacements:[]};
      stateKey = '';
      formDrafts.clear();
      adding = false;
      render(false);
      refresh(true);
    } else if (action === 'add-seat' || action === 'cancel-add') {
      adding = action === 'add-seat';
      render(false);
      if (adding) app.querySelector('[data-room-form="add-seat"] input')?.focus();
    } else if (action === 'copy-code' || action === 'copy-invite') copy(action === 'copy-code' ? state.code : state.invitation);
    else if (action === 'remove') confirmAction('Remove participant?',`Remove ${playerLabel(button.dataset.id)} from the room?`,'Remove',() => sendAction(action,{target:button.dataset.id}));
    else if (action === 'end') confirmAction('Return to the lobby?','This clears this game’s scores and private pitches.','Return to lobby',() => sendAction(action));
    else if (action === 'timer') sendAction(action,{command:button.dataset.command});
    else if (action === 'lobby-ready') sendAction(action,{ready:!me()?.ready});
    else sendAction(action);
  });
  document.addEventListener('submit',event => {
    const form = event.target;
    const kind = form.dataset.roomForm;
    if (!kind) return;
    event.preventDefault();
    if (kind === 'entry' || kind === 'add-seat') { joinFrom(form,kind === 'add-seat'); return; }
    const fields = readForm(form);
    if (kind === 'settings') {
      const countValues = types.map(type => fields[type+'Count']);
      fields.cardCounts = countValues.every(value => value === '') ? null
        : countValues.map((value,index) => value === '' ? modes[fields.mode].counts[index] : Number(value));
      for (const name of ['target','prep','pitch','maxRounds','redraw']) fields[name] = Number(fields[name]);
      fields.initialProducer ||= null;
      sendAction(kind,{settings:fields});
    } else if (kind === 'draft') {
      sendAction(kind,{title:fields.title ?? '',synopsis:fields.synopsis ?? '',ready:event.submitter?.value === 'true'});
    } else if (kind === 'ballot') {
      confirmAction('Award a greenlight?',`Award one point to ${playerLabel(fields.target)}?`,'Award greenlight',() => sendAction('greenlight',fields));
    } else if (kind === 'replacement') {
      confirmAction('Replace the Producer?',`Appoint ${playerLabel(fields.target)} and deal this round again?`,'Replace Producer',() => sendAction('replace-producer',fields));
    } else sendAction(kind,fields);
  });
  document.addEventListener('input',event => {
    const form = event.target.form;
    const kind = form?.dataset.roomForm;
    if (kind) formDrafts.set(kind === 'draft' ? privateDraftKey() : kind,readForm(form));
  });
  window.ChristmasRooms = {markup,leaveUrl};
  if (!fileMode) {
    setInterval(refresh,850);
    setInterval(paintClock,150);
    const invite = normalizedCode(entry.get('room') ?? '');
    const shared = normalizedCode(entry.get('screen') ?? '');
    if (codePattern.test(shared)) enter(shared,null,true);
    else if (codePattern.test(invite)) {
      const saved = tokenFor(invite);
      if (saved) enter(invite,saved);
      else showGate('join',invite);
    }
  }
})();
