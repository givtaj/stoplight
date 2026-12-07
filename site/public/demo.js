(() => {
  const panel = document.querySelector('[data-inspector]');
  if (!panel) return;

  const get = name => panel.querySelector('[data-' + name + ']');
  const actions = get('actions');
  const title = get('title');
  const stateText = get('state-text');
  const edit = get('edit');
  const send = get('continue');
  const reset = get('reset');
  const result = get('result');
  const announcement = get('announcement');

  let edited = false;
  let continued = false;
  const sampleTitle = () => edited ? 'Green light' : 'Red light';

  function showHeldRequest() {
    title.textContent = JSON.stringify(sampleTitle());
    edit.textContent = edited ? 'Restore red title' : 'Use green title';
    send.textContent = edited ? 'Continue edited' : 'Continue unchanged';
  }

  edit.addEventListener('click', () => {
    if (continued) return;
    edited = !edited;
    showHeldRequest();
    announcement.textContent = 'Request still held. Sample title is now ' + sampleTitle() + '.';
  });

  send.addEventListener('click', () => {
    if (continued) return;
    continued = true;
    panel.classList.add('rq-continued');
    stateText.textContent = 'Continued';
    actions.hidden = true;
    reset.hidden = false;
    result.textContent = JSON.stringify({ title: sampleTitle() });
    get('receipt-heading').focus({ preventScroll: true });
    announcement.textContent = 'Request continued. The simulated app received the title ' + sampleTitle() + '.';
  });

  reset.addEventListener('click', () => {
    continued = false;
    edited = false;
    showHeldRequest();
    panel.classList.remove('rq-continued');
    stateText.textContent = 'Held';
    result.textContent = 'Waiting for you to continue.';
    actions.hidden = false;
    reset.hidden = true;
    edit.focus({ preventScroll: true });
    announcement.textContent = 'Demo reset. One sample request with the title Red light is held.';
  });

  actions.hidden = false;
})();
