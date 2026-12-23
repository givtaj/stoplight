(() => {
  const form = document.querySelector('form');

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const title = form.elements.title.value;
    const response = await fetch('/api/notes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title })
    });
    const reply = await response.json();
    document.querySelector('#sent').textContent = title;
    document.querySelector('#received').textContent = reply.title;
    document.querySelector('dl').hidden = false;
  });
})();
