const paths = {
  bolt: 'M13 2 4.5 13h6L10 22l9.5-12h-6L13 2Z',
  call: 'M3 10h4l8-5v14l-8-5H3z M8 15l1.5 5h3 M18 9c2 1.5 2 4 0 6 M20 6c4 3.5 4 8.5 0 12',
  pet: 'M12 20S3 14.4 3 8.9C3 4.8 8.8 3 12 7.4 15.2 3 21 4.8 21 8.9 21 14.4 12 20 12 20Z',
  feed: 'M3 10h18l-2.1 7H5.1L3 10Z M8 6h.01 M12 4h.01 M16 6h.01 M3 20h18',
  play: 'M20.5 10.4c0 5.4-6.5 10.6-11.8 9.1a6.9 6.9 0 1 1 7.9-10.4c1.3 2-1.1 5.6-3.4 5.8-1.4.1-2.1-1.6-1.3-2.7 M17 4l4-2 M20 8l2-1',
  show: 'M12 3v6 M12 15v6 M3 12h6 M15 12h6 M6 6l3 3 M15 15l3 3 M18 6l-3 3 M9 15l-3 3',
  leave: 'M3 12h18 M15 6l6 6-6 6 M6 6H3 M6 18H3',
  sound: 'M3 9h4l5-5v16l-5-5H3z M16 8a6 6 0 0 1 0 8 M19 5a10 10 0 0 1 0 14',
  muted: 'M3 9h4l5-5v16l-5-5H3z M16 10l5 5 M21 10l-5 5',
  full: 'M4 9V4h5 M15 4h5v5 M20 15v5h-5 M9 20H4v-5',
  exit: 'M9 4v5H4 M20 9h-5V4 M15 20v-5h5 M4 15h5v5',
  settings: 'M4 7h16 M4 17h16 M9 4v6 M15 14v6',
  calm: 'M12 12m-3 0a3 3 0 1 1 6 0a3 3 0 1 1-6 0 M12 2v3 M12 19v3 M2 12h3 M19 12h3 M5 5l2 2 M17 17l2 2 M5 19l2-2 M17 7l2-2',
  low: 'M5 16a4 4 0 1 1 1.6-7.7 5.5 5.5 0 0 1 10.7 1.1A3.4 3.4 0 1 1 18 16Z M6 20h10',
  storm: 'M4.5 14a4 4 0 1 1 2.1-7.5 5.5 5.5 0 0 1 10.7 1.1A3.4 3.4 0 1 1 19 14h-1 M12 12l-3 5h5l-3 5',
  close: 'M6 6l12 12 M18 6 6 18',
  info: 'M12 22A10 10 0 1 1 12 2a10 10 0 0 1 0 20Z M12 11v5 M12 7h.01',
  cat: 'M4 12V4l5 4h6l5-4v8c0 4.1-3.4 7.5-8 7.5S4 16.1 4 12Z M8.5 12h.01 M15.5 12h.01 M11 15h2',
};
export type IconName = keyof typeof paths;
export function Icon({ name, size = 20 }: { name: IconName; size?: number }) {
  return <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor"
    strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name]} /></svg>;
}
