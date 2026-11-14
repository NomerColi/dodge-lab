// Small line icons (24 x 24, drawn with currentColor) used in place of emojis,
// and the Dodge Lab mark: a test subject (the ring) and a shot that just misses it.
const svg = (body: string, cls = "") =>
  `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

export const icons = {
  // a gear: eight teeth around a hub
  gear: svg(`<path d="M19.1 9.8 L21.9 10.3 L21.9 13.7 L19.1 14.2 L18.5 15.5 L20.2 17.8 L17.8 20.2 L15.5 18.5 L14.2 19.1 L13.7 21.9 L10.3 21.9 L9.8 19.1 L8.5 18.5 L6.2 20.2 L3.8 17.8 L5.5 15.5 L4.9 14.2 L2.1 13.7 L2.1 10.3 L4.9 9.8 L5.5 8.5 L3.8 6.2 L6.2 3.8 L8.5 5.5 L9.8 4.9 L10.3 2.1 L13.7 2.1 L14.2 4.9 L15.5 5.5 L17.8 3.8 L20.2 6.2 L18.5 8.5Z"/><circle cx="12" cy="12" r="3"/>`),
  lock: svg(`<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>`),
  unlock: svg(`<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 7.5-1.9"/>`),
  sound: svg(`<path d="M4 9.5h3.5L12 6v12l-4.5-3.5H4z"/><path d="M15.5 9a4 4 0 0 1 0 6"/><path d="M18 6.5a7.5 7.5 0 0 1 0 11"/>`),
  muted: svg(`<path d="M4 9.5h3.5L12 6v12l-4.5-3.5H4z"/><path d="M16 9.5l5 5M21 9.5l-5 5"/>`),
  pause: svg(`<path d="M9 6v12M15 6v12" stroke-width="2.6"/>`),
  // the AI: a square robot head with an antenna
  ai: svg(`<rect x="5" y="8" width="14" height="11" rx="2.5"/><path d="M12 8V4.5"/><circle cx="12" cy="3.5" r="1"/><path d="M9.5 13h.01M14.5 13h.01" stroke-width="2.6"/>`, "ico"),
  // a person
  you: svg(`<circle cx="12" cy="8" r="3.5"/><path d="M5 20a7 7 0 0 1 14 0"/>`, "ico"),
};

// the mark: a mint ring (the robot's hitbox) and a white shot that just misses it (also public/favicon.svg)
export const LOGO = `<svg aria-hidden="true" viewBox="0 0 64 64">
  <rect width="64" height="64" rx="15" fill="#17302b"/>
  <circle cx="26" cy="38" r="13" fill="none" stroke="#3ddbb1" stroke-width="5"/>
  <circle cx="26" cy="38" r="4" fill="#3ddbb1"/>
  <path d="M27 9 L55 37 M55 37 H46 M55 37 V28" fill="none" stroke="#ffffff" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>
</svg>`;
