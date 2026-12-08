// Calendrier du navigateur, ouvert depuis un champ qui n'est pas un <input type="date">
// (champ « date » de l'éditeur à blocs).

let nativeDate = null;

/*
 * Ouvre le calendrier du navigateur à l'endroit `rect` (coordonnées de l'écran).
 * value / onPick au format AAAA-MM-JJ. Retourne false si le navigateur ne sait pas l'ouvrir.
 */
export function openCalendar({rect, value, onPick}) {
  if (!nativeDate) {
    nativeDate = document.createElement('input');
    nativeDate.type = 'date';
    nativeDate.className = 'date-native date-native-floating';
    nativeDate.tabIndex = -1;
    nativeDate.setAttribute('aria-hidden', 'true');
    document.body.append(nativeDate);
  }
  nativeDate.style.left = `${Math.round(rect.left)}px`;
  nativeDate.style.top = `${Math.round(rect.bottom)}px`;
  nativeDate.value = value || '';
  nativeDate.onchange = () => {
    if (nativeDate.value) onPick(nativeDate.value);
  };
  try {
    nativeDate.showPicker();
    return true;
  } catch {
    return false;
  }
}
