export function createUiRender(ctx) {
  const { el, state } = ctx;

  function setSpeaking(who) {
    if (el.speakingIndicator.dataset.micWarning || el.speakingIndicator.dataset.streamWarning)
      return;
    const el2 = el.speakingIndicator;
    el2.classList.remove(
      'sprinkle-status-light--informative',
      'sprinkle-status-light--positive',
      'sprinkle-status-light--notice'
    );
    if (who === 'user') {
      el2.textContent = 'You are speaking';
      el2.classList.add('sprinkle-status-light--positive');
    } else if (who === 'agent') {
      el2.textContent = 'Agent is speaking';
      el2.classList.add('sprinkle-status-light--informative');
    } else {
      el2.textContent = 'Listening';
      el2.classList.add('sprinkle-status-light--notice');
    }
  }

  function _syncWarningIndicator() {
    const el2 = el.speakingIndicator;
    const micActive = !!el2.dataset.micWarning;
    const streamActive = !!el2.dataset.streamWarning;
    if (micActive || streamActive) {
      el2.classList.add('sprinkle-status-light--negative');
      el2.classList.remove(
        'sprinkle-status-light--informative',
        'sprinkle-status-light--positive',
        'sprinkle-status-light--notice'
      );

      el2.textContent = micActive
        ? 'Mic stalled — recovering…'
        : 'Connection stalled — recovering…';
    } else {
      el2.classList.remove('sprinkle-status-light--negative');
    }
  }

  function setMicWarning(active) {
    const el2 = el.speakingIndicator;
    if (active) el2.dataset.micWarning = '1';
    else delete el2.dataset.micWarning;
    _syncWarningIndicator();

    if (!active && !el2.dataset.micWarning && !el2.dataset.streamWarning) setSpeaking('idle');
  }

  function setStreamWarning(active) {
    const el2 = el.speakingIndicator;
    if (active) el2.dataset.streamWarning = '1';
    else delete el2.dataset.streamWarning;
    _syncWarningIndicator();
    if (!active && !el2.dataset.micWarning && !el2.dataset.streamWarning) setSpeaking('idle');
  }

  function addChip(label, detail, isError) {
    const chip = document.createElement('span');
    chip.className = `sprinkle-badge sprinkle-badge--subtle sprinkle-badge--${isError ? 'negative' : 'informative'}`;
    chip.textContent = detail ? `${label}: ${detail}` : label;
    el.chipRow.appendChild(chip);
    while (el.chipRow.children.length > 8) el.chipRow.removeChild(el.chipRow.firstChild);
  }

  function renderTranscript() {
    renderTranscriptInto(el.transcript);
  }

  function renderTranscriptInto(container) {
    container.innerHTML = '';
    for (const entry of state.transcript.toJSON()) {
      const row = document.createElement('div');
      if (entry.role === 'tool') {
        row.className = 'im-transcript-entry im-transcript-entry--tool';
        row.innerHTML = `<span class="im-ts">${fmtMs(entry.t_ms)}</span>TOOL ${escapeHtml(entry.name)}${entry.query ? `: ${escapeHtml(entry.query)}` : ''}`;
      } else {
        row.className = `im-transcript-entry im-transcript-entry--${entry.role}`;
        const who = entry.role === 'user' ? 'You' : 'Agent';
        row.innerHTML = `<span class="im-ts">${fmtMs(entry.t_start_ms)}</span><span class="im-who">${who}:</span> ${escapeHtml(entry.text)}`;
      }
      container.appendChild(row);
    }
    container.scrollTop = container.scrollHeight;
  }

  function fmtMs(ms) {
    const totalSeconds = Math.max(0, Math.round(ms / 1000));
    const mm = String(Math.floor(totalSeconds / 60)).padStart(2, '0');
    const ss = String(totalSeconds % 60).padStart(2, '0');
    return `${mm}:${ss}`;
  }

  function escapeHtml(s) {
    return String(s).replace(
      /[&<>"']/g,
      (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
    );
  }

  return {
    setSpeaking,
    setMicWarning,
    setStreamWarning,
    addChip,
    renderTranscript,
    renderTranscriptInto,
    fmtMs,
    escapeHtml,
  };
}
