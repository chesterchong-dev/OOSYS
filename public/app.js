// Small helpers. Every page also works without this file.
document.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-copy]');
  if (b) {
    const input = document.getElementById(b.dataset.copy);
    input.select();
    try { await navigator.clipboard.writeText(input.value); } catch { document.execCommand('copy'); }
    b.textContent = 'Copied';
    setTimeout(() => { b.textContent = 'Copy'; }, 2000);
  }
  for (const d of document.querySelectorAll('details.ask[open]')) if (!d.contains(e.target)) d.open = false;
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') for (const d of document.querySelectorAll('details.ask[open]')) { d.open = false; d.querySelector('summary').focus(); } });
// A second press must not send the form twice.
document.addEventListener('submit', (e) => {
  const form = e.target;
  if (form.dataset.sent) { e.preventDefault(); return; }
  form.dataset.sent = '1';
  setTimeout(() => form.querySelectorAll('button').forEach((b) => { b.disabled = true; }), 0);
});
addEventListener('pageshow', (e) => { if (e.persisted) location.reload(); });

// The plan in one sentence, while the owner fills in the case.
const form = document.querySelector('[data-case]');
if (form) {
  const out = form.querySelector('[data-summary]'), get = (n) => form.elements[n].value.trim();
  const day = (v) => new Date(`${v}T00:00:00Z`).toLocaleDateString('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' });
  const show = () => {
    const amount = Number(get('amount').replace(/^rm\s*/i, '').replace(/,/g, '')), first = get('first_on'), last = get('last_on');
    const ready = amount > 0 && /^\d{4}-/.test(first);
    out.hidden = !ready;
    if (ready) out.textContent = `${get('tenant_name') || 'The tenant'} pays RM ${amount.toLocaleString('en-MY', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${form.elements.period.selectedOptions[0].textContent.toLowerCase()}, starting ${day(first)}${last ? ` until ${day(last)}` : ', until you end it'}.`;
  };
  form.addEventListener('input', show);
  show();
}
