import type { ReactNode } from 'react';
import { useEffect, useRef } from 'react';
import { X } from 'lucide-react';

export function Drawer({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return <dialog ref={ref} className="drawer" aria-label={title} onCancel={onClose}>
    <div className="drawer-title"><h2>{title}</h2><button type="button" className="icon-button" aria-label="Close details" onClick={onClose}><X size={21}/></button></div>
    <div className="drawer-body">{children}</div>
  </dialog>;
}
