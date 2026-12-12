(() => {
  const panel = document.querySelector('#demo');
  const get = name => panel.querySelector('[data-' + name + ']');
  const input = panel.querySelector('input');
  const original = 'Red light';
  const example = 'Green light';
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let delivery;

  function updateDraft() {
    get('draft').textContent = JSON.stringify(input.value);
    const changed = input.value !== original;
    get('preset').textContent = changed ? 'Restore original' : 'Use Green light';
    get('edited').disabled = !changed || !input.value.trim();
  }

  function reset(event) {
    clearTimeout(delivery);
    panel.dataset.phase = 'held';
    delete panel.dataset.version;
    input.value = example;
    updateDraft();
    get('state').textContent = 'Held';
    get('result').textContent = 'Waiting…';
    get('controls').hidden = false;
    get('summary').hidden = true;
    get('receipt').textContent = '';
    get('announcement').textContent = 'Request held again. Red light is the original. Green light is the editable draft.';
    // A replay tap should leave the diagram visible above the phone keyboard.
    if (event.detail && matchMedia('(pointer: coarse)').matches) {
      get('reset').focus({ preventScroll: true });
    } else {
      input.focus({ preventScroll: true });
      input.select();
    }
    panel.dispatchEvent(new Event('signal'));
  }

  function send(version) {
    if (panel.dataset.phase !== 'held') return;
    const edited = version === 'edited';
    const title = edited ? input.value : original;
    const choice = edited ? 'edited' : 'unchanged';
    const duration = reduced.matches ? 0 : 850;

    panel.dataset.version = version;
    panel.dataset.phase = 'sending';
    get('controls').hidden = true;
    get('summary').hidden = false;
    get('replay').hidden = true;
    get('state').textContent = 'Sending';
    get('receipt').textContent = 'Sending ' + choice + ' · “' + title + '”';
    get('receipt').focus({ preventScroll: true });
    get('result').textContent = 'Incoming…';
    panel.dispatchEvent(new CustomEvent('signal', { detail: duration }));

    function arrive() {
      panel.dataset.phase = 'received';
      get('state').textContent = 'Sent';
      get('result').textContent = title;
      get('receipt').textContent = 'Sent ' + choice + ' · The app received “' + title + '”';
      get('announcement').textContent = get('receipt').textContent;
      get('replay').hidden = false;
      panel.dispatchEvent(new Event('signal'));
    }
    if (duration) delivery = setTimeout(arrive, duration);
    else arrive();
  }

  input.addEventListener('input', updateDraft);
  get('preset').addEventListener('click', () => {
    input.value = input.value === original ? example : original;
    updateDraft();
    get('announcement').textContent = 'Draft title set to ' + input.value + '. Request still held.';
  });
  get('original').addEventListener('click', () => send('original'));
  get('edited').addEventListener('click', () => send('edited'));
  get('reset').addEventListener('click', reset);
  get('replay').addEventListener('click', reset);
  input.value = example;
  updateDraft();
  get('reset').hidden = false;
  get('controls').hidden = false;
})();
