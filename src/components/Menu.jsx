import { useEffect, useRef, useState } from 'preact/hooks';

/** Button with a dropdown. Items: `{ label, hint?, danger?, onSelect }` or `null` for a divider. */
export function Menu({ label, buttonClass, items, children }) {
  const [open, setOpen] = useState(false);
  const [above, setAbove] = useState(false);
  const root = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    root.current.querySelector('[role="menuitem"]')?.focus();
    const onPointer = (event) => { if (!root.current.contains(event.target)) setOpen(false); };
    document.addEventListener('pointerdown', onPointer);
    return () => document.removeEventListener('pointerdown', onPointer);
  }, [open]);

  const close = () => {
    setOpen(false);
    root.current.querySelector('button').focus();
  };
  const onKeyDown = (event) => {
    if (!open) return;
    if (event.key === 'Escape') {
      event.stopPropagation();
      close();
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const options = [...root.current.querySelectorAll('[role="menuitem"]')];
      const step = event.key === 'ArrowDown' ? 1 : -1;
      options[(options.indexOf(document.activeElement) + step + options.length) % options.length].focus();
    }
  };
  const toggle = () => {
    const roomBelow = window.innerHeight - root.current.getBoundingClientRect().bottom;
    setAbove(roomBelow < items.length * 40 + 24);
    setOpen(!open);
  };
  return (
    <div class="menu" ref={root} onKeyDown={onKeyDown}>
      <button type="button" class={buttonClass} aria-label={label} title={label} aria-haspopup="menu" aria-expanded={open} onClick={toggle}>
        {children}
      </button>
      {open && (
        <div class={`menu-list${above ? ' menu-list-above' : ''}`} role="menu">
          {items.map((item, index) => (item ? (
            <button key={item.label} type="button" role="menuitem" class={item.danger ? 'danger' : ''} onClick={() => { close(); item.onSelect(); }}>
              {item.label}
            </button>
          ) : <hr key={index} />))}
        </div>
      )}
    </div>
  );
}
