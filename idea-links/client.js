// idea-links client half: intercept clicks on https://idea.local/open?file=…
// links in message text and route them to the plugin's same-origin host
// route, which opens the file in the IDE. The capture-phase listener runs
// before the GUI's own link handling, so no window, tab, or dialog appears;
// the link dips in opacity as the only acknowledgement.

window.__ModuleLoader__.load({
  id: '@local/idea-links',
  factory(require) {
    const IDEA_LINK = /^https:\/\/idea\.local\/open\b/;
    const OPEN_ROUTE = '/idea-links/open';
    // The GUI gives external links a globe glyph; hide it for idea-links
    // links only (the glyph element carries a linkIcon CSS-module class).
    const HIDE_GLYPH_CSS = 'a[href^="https://idea.local"] [class*="linkIcon"] { display: none; }';

    function apply(ctx) {
      const onClick = (event) => {
        const anchor = event.target instanceof Element ? event.target.closest('a') : null;
        if (anchor === null || !IDEA_LINK.test(anchor.href)) return;
        event.preventDefault();
        event.stopPropagation();
        anchor.style.opacity = '0.45';
        setTimeout(() => { anchor.style.opacity = ''; }, 200);
        const target = new URL(anchor.href);
        const file = target.searchParams.get('file');
        if (file === null) return;
        const line = target.searchParams.get('line');
        let url = OPEN_ROUTE + '?file=' + encodeURIComponent(file);
        if (line !== null && /^\d+$/.test(line)) url += '&line=' + line;
        fetch(url, { cache: 'no-store' }).catch(() => { /* the IDE opening is the feedback */ });
      };
      ctx.effect(() => {
        document.addEventListener('click', onClick, true);
        return () => document.removeEventListener('click', onClick, true);
      }, 'idea-links: link interception');
      ctx.effect(() => {
        const style = document.createElement('style');
        style.textContent = HIDE_GLYPH_CSS;
        document.head.appendChild(style);
        return () => style.remove();
      }, 'idea-links: hide link glyph');
    }

    return { inject: [], apply };
  },
});
