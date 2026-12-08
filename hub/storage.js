import fs from 'node:fs';
import path from 'node:path';

/*
 * Fichiers de data/ : lecture, écriture atomique et mise à niveau.
 *
 * Chaque fichier porte un numéro de version : { "version": 2, ... }. Au chargement, les
 * fichiers des versions précédentes sont mis à niveau une fois, puis réenregistrés.
 * Un fichier sans numéro (avant la v0.6) vaut la version 0.
 *
 * migrations : tableau de fonctions, migrations[n] passe de la version n à n + 1.
 */

/*
 * Un fichier illisible (tronqué, abîmé) est mis de côté sous un autre nom avant de repartir
 * de zéro : sans cela, le prochain enregistrement l'écraserait et son contenu serait perdu.
 */
export function readJson(filePath) {
  let text;
  try {
    text = fs.readFileSync(filePath, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') console.error(`${path.basename(filePath)} unreadable, ignored: ${error.message}`);
    return undefined;
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    const aside = `${filePath}.unreadable-${new Date().toISOString().replace(/[:.]/g, '-')}`;
    try {
      fs.renameSync(filePath, aside);
      console.error(`${path.basename(filePath)} unreadable (${error.message}): set aside as ${path.basename(aside)}.`);
    } catch (renameError) {
      console.error(`${path.basename(filePath)} unreadable (${error.message}) and could not be set aside: ${renameError.message}`);
    }
    return undefined;
  }
}

// Écriture atomique : un fichier temporaire, puis renommage.
// compact : sans indentation (gros fichiers, comme les créations des Cololight).
export function writeJson(filePath, data, {compact = false} = {}) {
  fs.mkdirSync(path.dirname(filePath), {recursive: true});
  const temporary = `${filePath}.tmp`;
  fs.writeFileSync(temporary, compact ? JSON.stringify(data) : JSON.stringify(data, null, 2));
  fs.renameSync(temporary, filePath);
}

export function loadVersioned(filePath, migrations, empty) {
  const saved = readJson(filePath);
  if (saved === undefined) return {version: migrations.length, ...empty};
  let data = saved;
  let version = Number.isInteger(saved?.version) ? saved.version : 0;
  if (version > migrations.length) {
    console.error(`${path.basename(filePath)} comes from a newer version of the app: read as is.`);
    return data;
  }
  const from = version;
  while (version < migrations.length) {
    data = {...migrations[version](data), version: version + 1};
    version += 1;
  }
  if (from !== version) {
    writeJson(filePath, data);
    console.log(`${path.basename(filePath)} upgraded (version ${from} → ${version}).`);
  }
  return data;
}
