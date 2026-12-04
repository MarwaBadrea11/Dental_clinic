/**
 * TX-05 placeholder — Admin-Super panel.
 * Full implementation comes in a later TX-05 step.
 * Only reachable by users with role === 'adminSuper'.
 */
import { useTranslation } from 'react-i18next'
import { ShieldCheck } from 'lucide-react'

export default function AdminSuperPage() {
  const { t } = useTranslation()

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        height: '100vh',
        gap: '1rem',
        textAlign: 'center',
        padding: '2rem',
        color: 'var(--color-on-surface)',
      }}
    >
      <ShieldCheck size={56} style={{ color: 'var(--color-primary)' }} />
      <h1 style={{ fontSize: '1.5rem', fontWeight: 700, margin: 0 }}>
        {t('adminSuper.title', 'Admin-Super Panel')}
      </h1>
      <p style={{ fontSize: '1rem', color: 'var(--color-on-surface-variant)', maxWidth: 420, margin: 0 }}>
        {t('adminSuper.comingSoon', 'Full platform management panel — coming in the next release.')}
      </p>
    </div>
  )
}
