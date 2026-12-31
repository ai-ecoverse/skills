export class TranscriptStore {
  constructor(t0 = Date.now()) {
    this.t0 = t0;
    this._byItemId = new Map();
    this.entries = [];
  }

  now() {
    return Date.now() - this.t0;
  }

  _upsert(itemId, role) {
    let entry = this._byItemId.get(itemId);
    if (!entry) {
      entry = {
        role,
        text: '',
        t_start_ms: this.now(),
        t_end_ms: this.now(),
        item_id: itemId,
        final: false,
      };
      this._byItemId.set(itemId, entry);
      this.entries.push(entry);
    }
    return entry;
  }

  setUserTranscript(itemId, cumulativeText) {
    const entry = this._upsert(itemId, 'user');
    entry.text = cumulativeText;
    entry.t_end_ms = this.now();
    return entry;
  }

  markUserFinal(itemId) {
    const entry = this._byItemId.get(itemId);
    if (entry) entry.final = true;
  }

  hasItem(itemId) {
    return this._byItemId.has(itemId);
  }

  recordForcedMessage(itemId, text) {
    const entry = this._upsert(itemId, 'assistant');
    entry.text = typeof text === 'string' ? text : '';
    entry.final = true;
    entry.forced = true;
    entry.t_end_ms = this.now();
    return entry;
  }

  appendAssistantDelta(itemId, deltaText) {
    const entry = this._upsert(itemId, 'assistant');
    entry.text += deltaText;
    entry.t_end_ms = this.now();
    return entry;
  }

  markAssistantFinal(itemId, finalText) {
    const entry = this._upsert(itemId, 'assistant');
    if (typeof finalText === 'string' && finalText.length > entry.text.length) {
      entry.text = finalText;
    }
    entry.final = true;
    entry.t_end_ms = this.now();
    return this._maybeMergeContinuation(entry) || entry;
  }

  _maybeMergeContinuation(entry) {
    const idx = this.entries.indexOf(entry);
    if (idx <= 0) return null;
    let i = idx - 1;
    while (i >= 0 && this.entries[i].role === 'tool') i--;
    if (i < 0) return null;
    const prev = this.entries[i];
    if (prev === entry || prev.role !== 'assistant') return null;
    if (prev.item_id === entry.item_id) return null;
    if (!prev.final) return null;

    const prevText = prev.text.trim();
    const entryText = entry.text.trim();
    const isExactMatch = prevText === entryText;
    const isPrefixMatch =
      !isExactMatch &&
      !!prevText &&
      !!entryText &&
      (prevText.startsWith(entryText) || entryText.startsWith(prevText));
    if (!isExactMatch && !isPrefixMatch) return null;

    const survivorText = entry.text.length > prev.text.length ? entry.text : prev.text;

    this.entries.splice(idx, 1);
    this._byItemId.delete(entry.item_id);

    this._byItemId.set(entry.item_id, prev);
    prev.text = survivorText;
    prev.t_end_ms = Math.max(prev.t_end_ms, entry.t_end_ms);
    prev.merged_item_ids = prev.merged_item_ids || [prev.item_id];
    prev.merged_item_ids.push(entry.item_id);
    return prev;
  }

  logTool(name, query, extra) {
    const entry = Object.assign({ role: 'tool', name, query, t_ms: this.now() }, extra || {});
    this.entries.push(entry);
    return entry;
  }

  toJSON() {
    return this.entries.slice();
  }

  toMarkdown() {
    const displayEntries = [];
    for (const e of this.entries) {
      if (e.role === 'tool') {
        const prevDisplay = displayEntries[displayEntries.length - 1];
        if (prevDisplay && prevDisplay.role === 'assistant' && e.t_ms <= prevDisplay.t_end_ms) {
          displayEntries.splice(displayEntries.length - 1, 0, e);
          continue;
        }
      }
      displayEntries.push(e);
    }

    const lines = [];
    for (let i = 0; i < displayEntries.length; i++) {
      const e = displayEntries[i];
      if (e.role === 'tool') {
        const prev = displayEntries[i - 1];

        if (
          prev &&
          prev.role === 'tool' &&
          prev.name === e.name &&
          (prev.query || '') === (e.query || '')
        ) {
          continue;
        }
        lines.push(`[${fmt(e.t_ms)}] TOOL ${e.name}${e.query ? `: ${e.query}` : ''}`);
        continue;
      }
      const label = e.role === 'user' ? 'USER' : 'AGENT';

      const forcedNote = e.role === 'assistant' && e.forced ? ' (scripted)' : '';
      lines.push(`[${fmt(e.t_start_ms)}] ${label}${forcedNote}: ${e.text}`);
    }
    return lines.join('\n');
  }
}

function fmt(ms) {
  const totalSeconds = Math.max(0, Math.round(ms / 1000));
  const mm = String(Math.floor(totalSeconds / 60)).padStart(2, '0');
  const ss = String(totalSeconds % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}
