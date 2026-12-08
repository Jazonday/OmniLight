import {t, tHub} from './i18n.js';
// Appels à l'API du hub. En cas d'erreur, le message du hub (en français) est repris tel quel.

export async function request(method, url, body) {
  const response = await fetch(url, {
    method,
    headers: body ? {'Content-Type': 'application/json'} : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(data.error ? tHub(data.error) : t('le hub a répondu {status}', {status: response.status}));
  }
  return response.status === 204 ? null : response.json();
}
