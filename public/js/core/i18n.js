import {COLOLIGHT_EFFECTS} from '/shared/cololight.js';
import {SUGGESTED_COLOURS, SUGGESTED_WHITES} from '/shared/colour.js';
import {AMBIANCES, COLOLIGHT_AMBIANCES, COLOUR_RULES, METHODS} from '/shared/music.js';
import en from '../i18n/en.js';

/*
 * Langue de l'interface : français (langue du code) ou anglais.
 *
 *   t('Texte en français', {nom: …})   → le texte dans la langue choisie ; {nom} est remplacé
 *   tHub(message)                      → un message venu du hub (toujours écrit en français)
 *   translatePage(root)                → textes et attributs (title, aria-label, placeholder)
 *                                        écrits en dur dans index.html
 *
 * Les traductions sont rangées par texte français dans i18n/en.js : une phrase absente reste en
 * français. Changer de langue recharge la page (réglages, roue crantée).
 */

export const LANGS = ['fr', 'en'];
const STORAGE_KEY = 'omnilight-lang';
const DICTS = {en};

function initialLang() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (LANGS.includes(saved)) return saved;
  } catch {}
  return (navigator.language || 'fr').toLowerCase().startsWith('fr') ? 'fr' : 'en';
}

export const lang = initialLang();
// Format des dates et des nombres (24 h dans les deux langues).
export const locale = lang === 'fr' ? 'fr-FR' : 'en-GB';
document.documentElement.lang = lang;

export function saveLang(value) {
  try {
    localStorage.setItem(STORAGE_KEY, value);
  } catch {}
}

const fill = (text, params) => (params
  ? text.replace(/\{(\w+)\}/g, (match, name) => (name in params ? String(params[name]) : match))
  : text);

export function t(text, params) {
  if (typeof text !== 'string') return text;
  const dict = DICTS[lang];
  return fill((dict && dict[text]) || text, params);
}

// Pluriel simple : tn('{n} lampe', '{n} lampes', n).
export function tn(one, many, n, params = {}) {
  return t(n > 1 ? many : one, {n, ...params});
}

/*
 * Messages du hub (erreurs, avertissements des programmes) : une traduction exacte, sinon un
 * modèle de i18n/en.js qui contient des {champs} (« {name} ne répond pas. »). Les morceaux
 * repris d'un modèle sont traduits à leur tour (« Réveil : Lampe est hors ligne… »).
 */
let patterns = null;

function compilePatterns(dict) {
  return Object.keys(dict)
    .filter(key => /\{\w+\}/.test(key))
    .map(key => {
      const names = [];
      const source = key.split(/(\{\w+\})/).map(part => {
        const field = part.match(/^\{(\w+)\}$/);
        if (field) {
          names.push(field[1]);
          return '([\\s\\S]+?)';
        }
        return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      }).join('');
      return {regex: new RegExp(`^${source}$`), names, text: dict[key], fixed: key.replace(/\{\w+\}/g, '').length};
    })
    // Les modèles les plus précis d'abord (le plus de texte fixe).
    .sort((a, b) => b.fixed - a.fixed);
}

export function tHub(message, depth = 0) {
  const dict = DICTS[lang];
  if (!dict || typeof message !== 'string') return message;
  if (dict[message]) return dict[message];
  if (depth > 2) return message;
  patterns ||= compilePatterns(dict);
  for (const {regex, names, text} of patterns) {
    const match = message.match(regex);
    if (!match) continue;
    const params = {};
    names.forEach((name, index) => { params[name] = tHub(match[index + 1], depth + 1); });
    return fill(text, params);
  }
  return message;
}

const ATTRIBUTES = ['title', 'aria-label', 'placeholder', 'alt'];

export function translatePage(root = document.body) {
  if (!DICTS[lang]) return;
  const walk = node => {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = node.nodeValue.trim();
      if (text && DICTS[lang][text]) node.nodeValue = node.nodeValue.replace(text, DICTS[lang][text]);
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE && node.nodeType !== Node.DOCUMENT_FRAGMENT_NODE) return;
    if (node.nodeType === Node.ELEMENT_NODE) {
      if (node.tagName === 'SCRIPT' || node.tagName === 'STYLE') return;
      for (const name of ATTRIBUTES) {
        const value = node.getAttribute(name);
        if (value && DICTS[lang][value]) node.setAttribute(name, DICTS[lang][value]);
      }
      if (node.tagName === 'TEMPLATE') walk(node.content);
    }
    for (const child of node.childNodes) walk(child);
  };
  walk(root);
  document.title = t(document.title);
}

/*
 * Catalogues communs au hub et à l'interface (shared/) : noms et descriptions traduits sur
 * place, pour l'interface seulement, avant que les écrans ne les lisent. `short` : le nom
 * court d'une suggestion de blanc (« chaud » pour « Blanc chaud »), sous sa pastille.
 */
function translateCatalogues() {
  for (const item of [...SUGGESTED_COLOURS, ...SUGGESTED_WHITES]) {
    item.short = t(item.name.replace(/^Blanc /, ''));
    item.name = t(item.name);
  }
  for (const item of [...AMBIANCES, ...COLOLIGHT_AMBIANCES, ...COLOLIGHT_EFFECTS, ...METHODS]) {
    for (const field of ['name', 'description', 'template', 'label']) {
      if (typeof item[field] === 'string') item[field] = t(item[field]);
    }
  }
  for (const rule of Object.values(COLOUR_RULES)) {
    if (Array.isArray(rule.roles)) rule.roles = rule.roles.map(role => t(role));
  }
}
translateCatalogues();

// Textes écrits en dur dans index.html : traduits dès le chargement, avant tout affichage.
translatePage();
