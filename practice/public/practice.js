(() => {
  const form = document.querySelector('form');
  const button = document.querySelector('button');
  const message = document.querySelector('#message');
  const sides = document.querySelector('dl');

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    // One note at a time. The button keeps the focus, which `disabled` would take away.
    if (button.ariaDisabled === 'true') return;
    button.ariaDisabled = 'true';
    sides.hidden = true;
    message.textContent = 'Waiting for the server. If Stoplight holds the request, continue it there.';
    const title = form.elements.title.value;
    try {
      const response = await fetch('/api/notes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title })
      });
      const reply = await response.json();
      if (response.ok) {
        document.querySelector('#sent').textContent = title;
        document.querySelector('#received').textContent = reply.title;
        sides.hidden = false;
        message.textContent = reply.title === title
          ? 'The title arrived unchanged.'
          : 'The title changed on its way to the server.';
      } else {
        message.textContent = `The server refused the note. ${reply.error} Choose Add note to try again.`;
      }
    } catch {
      message.textContent = 'The page got no usable reply. The practice page may be busy. Check your internet connection, or try again later.';
    }
    button.ariaDisabled = 'false';
  });
})();
