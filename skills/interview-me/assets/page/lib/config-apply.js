export function createConfigApply(ctx) {
  const {
    DEFAULT_VOICE_PREVIEW_LINE,
    firstSentenceOf,
    clampSessionMinutes,
    withTimeout,
    el,
    uiState,
    onKbModeChange,
    safeDiag,
    getSessionLengthMs,
    setSessionLengthMs,
  } = ctx;

  async function readConfigFile() {
    const parsed = await withTimeout(slicc.readConfig(), 5000, 'readConfig');
    if (!parsed || typeof parsed !== 'object')
      throw new Error('config.json did not contain a JSON object');
    return parsed;
  }

  async function loadConfig() {
    try {
      const parsed = await readConfigFile();
      safeDiag('config-loaded', { keys: Object.keys(parsed) });
      return parsed;
    } catch (err) {
      safeDiag('config-load-fallback', { message: err.message });
      return {};
    }
  }

  function updateVoicePreviewDefault(brief) {
    if (el.voicePreviewText.value.trim()) return;
    el.voicePreviewText.value = firstSentenceOf(brief) || DEFAULT_VOICE_PREVIEW_LINE;
  }

  function applyStaticConfigFields(config) {
    if (typeof config.brief === 'string') el.brief.value = config.brief;
    updateVoicePreviewDefault(config.brief);
    el.webSearch.checked = config.webSearch === undefined ? true : !!config.webSearch;
    el.xSearch.checked = config.xSearch === undefined ? true : !!config.xSearch;
    if (Array.isArray(config.webAllowedDomains))
      el.webDomains.value = config.webAllowedDomains.join(', ');
    if (Array.isArray(config.xAllowedHandles))
      el.xHandles.value = config.xAllowedHandles.join(', ');
    el.kbMode.value = config.kbMode === 'local' ? 'local' : 'collection';
    if (typeof config.kbPath === 'string' && config.kbPath) el.kbPath.value = config.kbPath;

    if (config.sessionMinutes !== undefined) {
      const clamped = clampSessionMinutes(config.sessionMinutes);
      if (clamped === null) {
        safeDiag('session-minutes-invalid', { value: config.sessionMinutes });
      } else {
        setSessionLengthMs(clamped * 60 * 1000);
        safeDiag('session-minutes-applied', { minutes: clamped });
      }
    }
    updateSetupIntro();
  }

  function updateSetupIntro() {
    el.setupIntro.textContent =
      'A spoken interview with Grok, grounded in your documents and live search.';
  }

  function applyVoiceSelection(config) {
    if (config.voice && Array.from(el.voice.options).some((o) => o.value === config.voice)) {
      el.voice.value = config.voice;
    }
  }
  function applyCollectionSelection(config) {
    if (
      config.kbMode !== 'local' &&
      config.collectionId &&
      Array.from(el.collectionSelect.options).some((o) => o.value === config.collectionId)
    ) {
      el.collectionSelect.value = config.collectionId;
    }
  }

  function applyConfig(config) {
    applyStaticConfigFields(config);
    onKbModeChange();
    applyVoiceSelection(config);
    applyCollectionSelection(config);
  }

  async function applyConfigPush() {
    try {
      const config = await readConfigFile();
      applyConfig(config);
      const chars = typeof config.brief === 'string' ? config.brief.length : 0;
      const minutes = getSessionLengthMs() / 60000;
      el.setupStatus.textContent = `Config updated from CLI — briefing ${chars} chars, session ${minutes} min.`;
      safeDiag('config-push-applied', { briefChars: chars, sessionMinutes: minutes });
    } catch (err) {
      el.setupStatus.textContent = `Config update from CLI failed: ${err.message}`;
      safeDiag('config-push-failed', { message: err.message });
    }
  }

  const TAB_LIST = [el.tabInterview, el.tabAdvanced];
  const TAB_PANEL_FOR = {
    [el.tabInterview.id]: el.panelInterview,
    [el.tabAdvanced.id]: el.panelAdvanced,
  };

  function selectTab(tab) {
    for (const t of TAB_LIST) {
      const selected = t === tab;
      t.setAttribute('aria-selected', String(selected));
      t.tabIndex = selected ? 0 : -1;

      TAB_PANEL_FOR[t.id].style.display = selected ? '' : 'none';
    }
    uiState.update({ tab: tab === el.tabAdvanced ? 'advanced' : 'interview' });
  }

  function wireTabs() {
    for (const tab of TAB_LIST) {
      tab.addEventListener('click', () => selectTab(tab));
      tab.addEventListener('keydown', (e) => {
        const idx = TAB_LIST.indexOf(tab);
        let nextIdx = null;
        if (e.key === 'ArrowRight') nextIdx = (idx + 1) % TAB_LIST.length;
        else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + TAB_LIST.length) % TAB_LIST.length;
        else if (e.key === 'Home') nextIdx = 0;
        else if (e.key === 'End') nextIdx = TAB_LIST.length - 1;
        if (nextIdx !== null) {
          e.preventDefault();
          TAB_LIST[nextIdx].focus();
          selectTab(TAB_LIST[nextIdx]);
        }
      });
    }
  }

  return {
    readConfigFile,
    loadConfig,
    applyStaticConfigFields,
    updateSetupIntro,
    applyVoiceSelection,
    applyCollectionSelection,
    applyConfig,
    applyConfigPush,
    selectTab,
    wireTabs,
  };
}
