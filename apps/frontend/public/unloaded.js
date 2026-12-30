window.addEventListener('error', (event) => {
  const unloaded = document.getElementById('unloaded');
  const lost = event.target instanceof HTMLScriptElement;
  if (!unloaded || !(lost || event instanceof ErrorEvent)) return;
  const why = lost
    ? 'part of it did not reach this browser. Check your connection, then load it again.'
    : (event.error instanceof Error ? event.error.message : event.message);
  unloaded.querySelector('[role="status"]').textContent = `Koala could not load: ${why}`;
  if (unloaded.querySelector('button')) return;
  const again = document.createElement('button');
  again.type = 'button';
  again.textContent = 'Load again';
  again.style.cssText = 'padding: 4px 12px; border: 1px solid #475569; border-radius: 4px; background: none; color: #e2e8f0; font: inherit; cursor: pointer';
  again.addEventListener('click', () => window.location.reload());
  unloaded.append(again);
}, true);
