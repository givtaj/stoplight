(() => {
  const button = document.querySelector('[data-copy-link]');
  const status = document.querySelector('[data-copy-status]');
  const address = document.querySelector('[data-copy-address]');
  const touch = matchMedia('(hover: none) and (pointer: coarse)');
  const link = document.querySelector('link[rel="canonical"]').href;

  function sync() {
    button.hidden = !touch.matches;
    address.hidden = true;
    status.textContent = '';
  }
  sync();
  touch.addEventListener('change', sync);
  button.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(link);
      address.hidden = true;
      status.textContent = 'Link copied. Open it on your computer to install.';
    } catch {
      status.textContent = 'Select and copy the link for your computer.';
      address.value = link;
      address.hidden = false;
      address.focus();
      address.select();
    }
  });
})();
