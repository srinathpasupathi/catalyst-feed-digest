'use strict';
const API = `${location.pathname.replace(/\/+$/, '')}/api`;
const $ = (id) => document.getElementById(id);
let key = sessionStorage.getItem('digest-key');

async function api(path) {
  const response = await fetch(API + path, { headers: { 'x-digest-key': key } });
  // Catalyst can answer 429 before the function runs. That is not our JSON.
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(data.message || 'The server is busy. Please try again.'), { status: response.status });
  return data;
}

async function show(day) {
  try {
    const { html } = await api(`/digests/${day}`);
    if ($('day').value !== day) return; // another day was chosen meanwhile
    // The frame is sandboxed: no scripts, no forms, no access to this page.
    $('digest').srcdoc = html;
    $('digest').hidden = false;
    $('notice').textContent = '';
  } catch (err) {
    $('notice').textContent = err.message;
  }
}

function feedLine({ name, enabled, lastReadAt, problem, failures }) {
  const item = document.createElement('li');
  const read = lastReadAt ? `last read ${new Date(lastReadAt).toLocaleString()}` : 'not read yet';
  item.textContent = `${name || 'Without a name'}: ${enabled ? read : 'switched off'}${problem ? `, problem: ${problem} (${failures} in a row)` : ''}`;
  return item;
}

async function start() {
  $('notice').textContent = '';
  let digests;
  let feeds;
  try {
    // A key with other characters in it cannot be a header, and is wrong anyway.
    if (key && !/^[\w-]+$/.test(key)) throw Object.assign(new Error('Wrong or missing key'), { status: 401 });
    if (key) [{ digests }, { feeds }] = await Promise.all([api('/digests'), api('/feeds')]);
  } catch (err) {
    if (err.status === 401) sessionStorage.removeItem('digest-key');
    $('key-form').hidden = false;
    $('notice').textContent = err.message;
    return;
  }
  $('key-form').hidden = Boolean(key);
  if (!key) return;
  sessionStorage.setItem('digest-key', key);
  $('forget').hidden = false;
  $('app').hidden = false;
  $('feeds').replaceChildren(...feeds.map(feedLine));
  $('choose').hidden = !digests.length;
  if (!digests.length) {
    $('notice').textContent = 'There is no digest yet.';
    return;
  }
  $('day').replaceChildren(...digests.map((d) => new Option(`${d.day} (${d.items} ${d.items === 1 ? 'item' : 'items'})`, d.day)));
  await show(digests[0].day);
}

$('day').addEventListener('change', (event) => show(event.target.value));
$('forget').addEventListener('click', () => {
  sessionStorage.removeItem('digest-key');
  location.reload();
});
$('key-form').addEventListener('submit', (event) => {
  event.preventDefault();
  key = new FormData(event.currentTarget).get('key').trim();
  start();
});
start();
