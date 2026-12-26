// Board Tab — Review Window
// One window for every tool: say what will happen, show progress, then list results to tick before anything changes.

const _el = (id) => document.getElementById(id);
let _running = null; // AbortController of the work in progress

/**
 * Show one step of a tool.
 * onApply(tickedItems, { signal, progress }) may return the next step to show; without one the window closes.
 * @param {{ title: string, hint: string, applyLabel?: string, onApply?: Function, closeLabel?: string,
 *           items?: { title: string, detail: string, url: string, checked?: boolean }[] }} step
 */
export function openReview({ title, hint, items = [], applyLabel, onApply, closeLabel = onApply ? 'Cancel' : 'Close' }) {
  closeReview();
  _el('review-title').textContent = title;
  _el('review-hint').textContent = hint;
  _el('review-list').replaceChildren(...items.map(_buildRow));
  _el('review-list').classList.toggle('hidden', !items.length);

  const boxes = [..._el('review-list').querySelectorAll('input')];
  const applyBtn = _el('btn-review-apply');
  const allBtn = _el('btn-review-all');
  applyBtn.textContent = applyLabel || '';
  applyBtn.classList.toggle('hidden', !onApply);
  allBtn.classList.toggle('hidden', !items.length);
  _el('btn-review-close').textContent = closeLabel;

  const update = () => {
    applyBtn.disabled = boxes.length > 0 && !boxes.some(b => b.checked);
    allBtn.textContent = boxes.every(b => b.checked) ? 'Deselect All' : 'Select All';
  };
  update();
  _el('review-list').onchange = update;
  allBtn.onclick = () => {
    const on = !boxes.every(b => b.checked);
    boxes.forEach(b => { b.checked = on; });
    update();
  };

  applyBtn.onclick = async () => {
    applyBtn.disabled = true;
    const run = _running = new AbortController();
    const progress = (text) => { if (!run.signal.aborted) _el('review-hint').textContent = text; };
    let next;
    try {
      next = await onApply(items.filter((_, i) => boxes[i].checked), { signal: run.signal, progress });
    } catch (err) {
      next = { title, hint: `Something went wrong: ${err.message}` };
    }
    if (run.signal.aborted) return; // closed meanwhile, maybe with another tool open now
    if (next) openReview(next);
    else closeReview();
  };

  _el('review-modal').classList.remove('hidden');
  _el('review-modal').firstElementChild.focus();
}

export function closeReview() {
  _running?.abort();
  _running = null;
  _el('review-modal').classList.add('hidden');
}

function _buildRow({ title, detail, url, checked = false }) {
  const row = document.createElement('label');
  row.className = 'stash-tab-row';
  const box = document.createElement('input');
  box.type = 'checkbox';
  box.className = 'stash-tab-check';
  box.checked = checked;

  const info = document.createElement('div');
  info.className = 'stash-tab-info';
  const titleEl = document.createElement('div');
  titleEl.className = 'stash-tab-title';
  titleEl.textContent = title;
  const detailEl = document.createElement('div');
  detailEl.className = 'stash-tab-url';
  detailEl.textContent = detail;
  detailEl.title = url;
  info.append(titleEl, detailEl);

  const link = document.createElement('a');
  link.className = 'review-open';
  link.href = url;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.textContent = 'Open';
  link.setAttribute('aria-label', `Open ${title}`);

  row.append(box, info, link);
  return row;
}
