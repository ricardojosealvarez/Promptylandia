(function exposeImportActions(root, factory) {
  const api = factory();

  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.PromptylandiaImportActions = api;
})(typeof window !== 'undefined' ? window : globalThis, () => {
  const REQUIRED_COLUMNS = Object.freeze([
    'ACCION',
    'CATEGORIA',
    'SUBCATEGORIA',
    'IA',
    'NOMBRE',
    'NOMBRE_ANTIGUO',
    'NOMBRE_NUEVO',
    'PROMPT',
  ]);

  const normalizeKey = (value) => String(value || '').trim().normalize('NFC').toLowerCase();
  const MULTIPLE_IA = 'MULTIPLES';

  const getNotedIas = (notes) => {
    const notedIas = String(notes || '').match(/\b(?:CHATGPT|CLAUDE|GEMINI|GROK|NOTEBOOKLM|PERPLEXITY)\b/gi) || [];
    return [...new Set(notedIas.map((ia) => ia.toUpperCase()))];
  };

  const expandPromptIas = (prompt) => {
    if (String(prompt.ia || '').trim().toUpperCase() !== MULTIPLE_IA) return [{...prompt, ia: String(prompt.ia).trim().toUpperCase()}];
    const ias = getNotedIas(prompt.notas);
    if (!ias.length) throw new Error('Para “Multiples”, NOTAS debe especificar las IAs aplicables');
    return ias.map((ia) => ({...prompt, ia}));
  };

  const expandLegacyPrompt = (prompt) => {
    const notedIas = getNotedIas(prompt.notas);
    if (notedIas.length) return notedIas.map((ia) => ({...prompt, ia}));
    if (/^imágenes\s*\/\s*vídeo$/i.test(prompt.categoria)) {
      return ['CHATGPT', 'GEMINI'].map((ia) => ({...prompt, ia}));
    }
    const defaultIas = ['CHATGPT', 'CLAUDE', 'GEMINI', 'GROK', 'NOTEBOOKLM', 'PERPLEXITY'];
    return defaultIas.map((ia) => ({...prompt, ia}));
  };

  const parsePremium = (value) => {
    const normalized = String(value || '').trim().toUpperCase();
    if (['SI', 'SÍ', 'YES', 'TRUE', '1'].includes(normalized)) return true;
    if (!normalized || ['NO', 'FALSE', '0'].includes(normalized)) return false;
    throw new Error('PREMIUM debe ser SI o NO');
  };

  const getColumnMap = (row) => {
    const columnMap = {};
    Object.keys(row || {}).forEach((column) => {
      columnMap[column.trim().toUpperCase()] = column;
    });
    return columnMap;
  };

  const getMissingColumns = (columnMap) =>
    REQUIRED_COLUMNS.filter((column) => !columnMap[column]);

  const BAJA_COLUMNS = Object.freeze(['NOMBRE', 'PROMPT']);
  const getMissingBajaColumns = (columnMap) =>
    BAJA_COLUMNS.filter((column) => !columnMap[column]);

  const getBajaKey = (row, columnMap) => [
    row[columnMap.NOMBRE], row[columnMap.PROMPT], row[columnMap.CATEGORIA],
    row[columnMap.SUBCATEGORIA], row[columnMap.IA], row[columnMap.HASH_SHA1_PROMPT],
  ].map(normalizeKey).join('||');

  const createBajaPlan = (rows, existingPrompts, columnMap = getColumnMap(rows[0])) => {
    const deletes = [];
    const skipped = [];
    const errors = [];
    const usedIds = new Set();
    rows.forEach((row, index) => {
      const rowNumber = index + 2;
      const name = String(row[columnMap.NOMBRE] || '').trim();
      const promptText = String(row[columnMap.PROMPT] || '').trim();
      const category = String(row[columnMap.CATEGORIA] || '').trim();
      const hash = String(row[columnMap.HASH_SHA1_PROMPT] || '').trim().toLowerCase();
      if (!name && !promptText && !hash) {
        errors.push(`Fila ${rowNumber}: faltan NOMBRE, PROMPT y HASH_SHA1_PROMPT`);
        return;
      }
      const matches = existingPrompts.filter((candidate) => {
        if (hash && String(candidate.hash_sha1_prompt || '').toLowerCase() === hash) return true;
        const sameName = normalizeKey(candidate.nombre) === normalizeKey(name);
        const samePrompt = normalizeKey(candidate.prompt) === normalizeKey(promptText);
        const sameCategory = !category || normalizeKey(candidate.categoria) === normalizeKey(category);
        return sameName && samePrompt && sameCategory;
      });
      if (matches.length === 0) {
        errors.push(`Fila ${rowNumber}: no existe el prompt "${name || '(sin nombre)'}"`);
        return;
      }
      if (matches.length > 1) {
        errors.push(`Fila ${rowNumber}: hay varios prompts coincidentes para "${name || '(sin nombre)'}"`);
        return;
      }
      if (usedIds.has(matches[0].id)) {
        skipped.push(`Fila ${rowNumber}: "${name}" ya está incluida para baja`);
        return;
      }
      usedIds.add(matches[0].id);
      deletes.push({id: matches[0].id, rowNumber, name});
    });
    return {deletes, skipped, errors};
  };

  const getPromptData = (row, columnMap, name) => ({
    categoria: String(row[columnMap.CATEGORIA] || '').trim(),
    subcategoria: String(row[columnMap.SUBCATEGORIA] || '').trim(),
    ia: String(row[columnMap.IA] || '').trim().toUpperCase(),
    nombre: name,
    prompt: String(row[columnMap.PROMPT] || '').trim(),
    notas: columnMap.NOTAS ? String(row[columnMap.NOTAS] || '').trim() : '',
    premium: columnMap.PREMIUM ? parsePremium(row[columnMap.PREMIUM]) : false,
    ...(columnMap.CONTRIBUIDOR
      ? {contribuidor: String(row[columnMap.CONTRIBUIDOR] || '').trim()}
      : {}),
  });

  const hasEmptyRequiredValue = (prompt) =>
    !prompt.categoria || !prompt.subcategoria || !prompt.ia || !prompt.nombre || !prompt.prompt;

  /** Construye operaciones de alta y actualización sin modificar datos. */
  const createImportPlan = (rows, existingPrompts, columnMap = getColumnMap(rows[0])) => {
    const inserts = [];
    const updates = [];
    const skipped = [];
    const errors = [];
    const promptsByName = new Map();
    const idsByKey = new Map();
    const updatedIds = new Set();

    existingPrompts.forEach((prompt) => {
      const nameKey = normalizeKey(prompt.nombre);
      const promptKey = `${nameKey}||${normalizeKey(prompt.categoria)}`;
      const matches = promptsByName.get(nameKey) || [];
      matches.push(prompt);
      promptsByName.set(nameKey, matches);
      idsByKey.set(promptKey, prompt.id);
    });

    rows.forEach((row, index) => {
      const rowNumber = index + 2;
      const action = String(row[columnMap.ACCION] || '').trim().toUpperCase();

      if (!['ALTA', 'ACTUALIZACION'].includes(action)) {
        errors.push(`Fila ${rowNumber}: ACCION debe ser ALTA o ACTUALIZACION`);
        return;
      }

      try {
        if (action === 'ALTA') {
          const name = String(row[columnMap.NOMBRE] || '').trim();
          const prompt = getPromptData(row, columnMap, name);
          if (hasEmptyRequiredValue(prompt)) {
            errors.push(`Fila ${rowNumber}: campos obligatorios vacíos para ALTA`);
            return;
          }

          const promptKey = `${normalizeKey(prompt.nombre)}||${normalizeKey(prompt.categoria)}`;
          if (idsByKey.has(promptKey)) {
            skipped.push(`Fila ${rowNumber}: "${prompt.nombre}" / ${prompt.categoria}`);
            return;
          }

          idsByKey.set(promptKey, null);
          inserts.push(...expandPromptIas(prompt));
          return;
        }

        const oldName = String(row[columnMap.NOMBRE_ANTIGUO] || '').trim();
        const newName = String(row[columnMap.NOMBRE_NUEVO] || '').trim() || oldName;
        if (!oldName) {
          errors.push(`Fila ${rowNumber}: NOMBRE_ANTIGUO está vacío`);
          return;
        }

        const nameMatches = promptsByName.get(normalizeKey(oldName)) || [];
        if (nameMatches.length === 0) {
          errors.push(`Fila ${rowNumber}: no existe el prompt "${oldName}"`);
          return;
        }
        const logicalMatches = new Map();
        nameMatches.forEach((candidate) => {
          const key = [candidate.categoria,candidate.subcategoria,candidate.prompt].map(normalizeKey).join('||');
          if (!logicalMatches.has(key)) logicalMatches.set(key, candidate);
        });
        const matches = [...logicalMatches.values()];
        if (matches.length > 1) {
          errors.push(`Fila ${rowNumber}: hay varios prompts llamados "${oldName}"`);
          return;
        }

        const target = matches[0];
        if (updatedIds.has(target.id)) {
          errors.push(`Fila ${rowNumber}: el prompt "${oldName}" ya se actualiza en otra fila`);
          return;
        }

        const prompt = getPromptData(row, columnMap, newName);
        if (hasEmptyRequiredValue(prompt)) {
          errors.push(`Fila ${rowNumber}: campos obligatorios vacíos para ACTUALIZACION`);
          return;
        }

        const oldKey = `${normalizeKey(target.nombre)}||${normalizeKey(target.categoria)}`;
        const newKey = `${normalizeKey(prompt.nombre)}||${normalizeKey(prompt.categoria)}`;
        const conflictingId = idsByKey.get(newKey);
        if (conflictingId !== undefined && conflictingId !== target.id) {
          errors.push(`Fila ${rowNumber}: ya existe "${prompt.nombre}" / ${prompt.categoria}`);
          return;
        }

        idsByKey.delete(oldKey);
        idsByKey.set(newKey, target.id);
        updatedIds.add(target.id);
        const expandedPrompts = expandPromptIas(prompt);
        const siblings = existingPrompts.filter((candidate) =>
          normalizeKey(candidate.nombre) === normalizeKey(target.nombre) &&
          normalizeKey(candidate.categoria) === normalizeKey(target.categoria) &&
          normalizeKey(candidate.subcategoria) === normalizeKey(target.subcategoria) &&
          normalizeKey(candidate.prompt) === normalizeKey(target.prompt));
        const siblingByIa = new Map(siblings.map((candidate) => [String(candidate.ia || '').toUpperCase(), candidate.id]));
        const retainedIds = expandedPrompts
          .map((candidate) => siblingByIa.get(candidate.ia))
          .filter((id) => id !== undefined);
        const addedPrompts = expandedPrompts.filter((candidate) => !siblingByIa.has(candidate.ia));
        updates.push({
          id: target.id,
          rowNumber,
          oldName,
          prompt: {...prompt, ia: retainedIds.length ? expandedPrompts.find(candidate=>siblingByIa.get(candidate.ia)===target.id)?.ia || expandedPrompts[0].ia : expandedPrompts[0].ia},
          retainedUpdates: expandedPrompts.filter((candidate) => siblingByIa.has(candidate.ia)).map((candidate) => ({id:siblingByIa.get(candidate.ia),prompt:candidate})),
          additionalPrompts: addedPrompts,
          removeIds: siblings.filter((candidate) => !expandedPrompts.some(expanded => expanded.ia===String(candidate.ia||'').toUpperCase())).map(candidate=>candidate.id),
          targetIas: expandedPrompts.map((candidate) => candidate.ia),
        });
      } catch (error) {
        errors.push(`Fila ${rowNumber}: ${error.message}`);
      }
    });

    return {inserts, updates, skipped, errors};
  };

  return Object.freeze({BAJA_COLUMNS, REQUIRED_COLUMNS, createBajaPlan, createImportPlan, expandLegacyPrompt, getColumnMap, getMissingBajaColumns, getMissingColumns});
});
