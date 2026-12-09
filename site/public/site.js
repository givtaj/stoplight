(() => {
  // Chrome extensions install only on a computer. On phones and tablets, offer to copy the link instead.
  const button = document.querySelector('[data-copy-link]');
  const status = document.querySelector('[data-copy-status]');
  if (!button || !status || !navigator.clipboard) return;
  if (!window.matchMedia('(hover: none) and (pointer: coarse)').matches) return;

  button.hidden = false;
  button.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(location.origin + location.pathname);
      status.textContent = 'Link copied. Open it on your computer to install.';
    } catch {
      status.textContent = 'Could not copy. The address is ' + location.host + '.';
    }
  });
})();
