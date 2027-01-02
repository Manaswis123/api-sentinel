import { useEffect, useId, type ReactNode } from 'react'

type ModalProps = {
  title: string
  eyebrow: string
  onClose: () => void
  children: ReactNode
}

export function Modal({ title, eyebrow, onClose, children }: ModalProps) {
  const titleId = useId()

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [onClose])

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <section className="modal" role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <button type="button" className="close" aria-label="Close" onClick={onClose}>
          ×
        </button>
        <span className="eyebrow">{eyebrow}</span>
        <h2 id={titleId}>{title}</h2>
        {children}
      </section>
    </div>
  )
}
