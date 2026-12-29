// jsdom has no matchMedia.
window.matchMedia ||= () => ({ matches: false });
