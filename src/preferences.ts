export type Preferences = { lang: 'ru' | 'en'; intense: boolean; sound: boolean };
const prefix = 'thundercat.';

export function readPreferences(storage: Pick<Storage, 'getItem'> | undefined, reducedMotion: boolean): Preferences {
  const read = (key: keyof Preferences) => {
    try { return storage?.getItem(prefix + key); } catch { return null; }
  };
  const intensity = read('intense');
  return {
    lang: read('lang') === 'en' ? 'en' : 'ru',
    intense: intensity === 'yes' || (intensity !== 'no' && !reducedMotion),
    sound: read('sound') === 'yes',
  };
}

export function savePreference(storage: Pick<Storage, 'setItem'> | undefined, key: keyof Preferences, value: string) {
  try { storage?.setItem(prefix + key, value); } catch { /* Storage is optional. */ }
}
