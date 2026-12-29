// Turn a cua-s1 plan into playwright-cli lines. Nothing here touches a tab.

function shQuote(value) {
  if (/^[A-Za-z0-9_./:@%+=,-]*$/.test(value)) return value === '' ? "''" : value;
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function fillValue(plan, decision) {
  if (decision.entityIndex === null) throw new Error(`fill ${decision.token} has no entity`);
  const entity = plan.entities[decision.entityIndex];
  if (!entity) throw new Error(`fill ${decision.token} points past the entity list`);
  return entity.value;
}

function refCommand(plan, action, tab) {
  const alike = plan.decisions.filter((d) => d.role === action.role && d.label === action.label);
  const nth = alike.findIndex((d) => d.token === action.token) + 1;
  const which = alike.length > 1 ? ` --nth ${nth}/${alike.length}` : '';
  const field = `${shQuote(action.role)} ${shQuote(action.label)}`;
  return `playwright-cli snapshot --tab=${tab} | cua-s1 ref${which} -- ${field}`;
}

function planToPlaywrightLines(plan, tabId) {
  const tab = shQuote(tabId);
  return plan.actions
    .filter((action) => ['fill', 'check', 'click'].includes(action.action))
    .map((action) => {
      const value = action.action === 'fill' ? ` ${shQuote(fillValue(plan, action))}` : '';
      const run = `playwright-cli ${action.action} --tab=${tab} -- "$ref"${value}`;
      return `ref=$(${refCommand(plan, action, tab)}) && ${run}`;
    });
}

function formatPlan(plan) {
  const lines = [
    `title: ${plan.title || '(none)'}`,
    `min-confidence: ${plan.minConfidence}`,
    `allow-submit: ${plan.allowSubmit ? 'yes' : 'no'}`,
  ];
  for (const decision of plan.decisions) {
    const where = `${decision.token} ${decision.role} ${JSON.stringify(decision.label)}`;
    if (decision.action === 'fill') {
      const entity = plan.entities[decision.entityIndex ?? -1];
      const shown = entity ? `${entity.label}: ${entity.value}` : 'missing entity';
      lines.push(`fill ${where} <- ${shown}  p=${decision.probability.toFixed(2)}`);
    } else {
      lines.push(`${decision.action} ${where}  p=${decision.probability.toFixed(2)}`);
    }
  }
  if (plan.actions.length === 0) lines.push('(no action above the confidence bar)');
  return `${lines.join('\n')}\n`;
}

function parsePrintedPlan(text) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new Error(`plan is not JSON: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!parsed || typeof parsed !== 'object') throw new Error('plan JSON must be an object');
  if (!['actions', 'decisions', 'entities'].every((name) => Array.isArray(parsed[name]))) {
    throw new Error('plan JSON needs actions, decisions and entities arrays');
  }
  return parsed;
}

function flattenDecision(raw) {
  const element = raw.element || {};
  return {
    token: raw.token || element.token || '',
    role: raw.role || element.role || '',
    label: raw.label || element.label || '',
    action: raw.action,
    probability: raw.probability,
    entityIndex: raw.entityIndex ?? null,
  };
}

module.exports = {
  planToPlaywrightLines,
  formatPlan,
  parsePrintedPlan,
  flattenDecision,
};
