import { useId } from 'react'
import { useTranslation } from 'react-i18next'
import { useApp, useSpace } from '@/app/context'
import { Switch } from '@/components/ui/switch'
import { cn } from '@/lib/utils'

function SessionSwitch({ sessionId, setting, label, hint, name }: { sessionId?: string; setting: 'yolo' | 'autonomousCommands'; label: string; hint: string; name: string }) {
  const { session, persistence } = useApp()
  const space = useSpace()
  const id = useId()
  const target = sessionId ? space.sessions.find((candidate) => candidate.id === sessionId) : session
  const enabled = target?.settings?.[setting] ?? false
  return <label htmlFor={id} title={hint} className={cn(
    'inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 text-xs text-muted-foreground',
    enabled && 'text-foreground',
  )}>
    <Switch id={id} size="sm" checked={enabled}
      disabled={!target || !persistence.ready || persistence.busy || setting === 'yolo' && !enabled && persistence.requirementDraft !== null}
      onCheckedChange={(value) => persistence.setSessionSetting(setting, value, target?.id)} />
    {label}<span className="sr-only">{name}</span>
  </label>
}

export function YoloSwitch({ sessionId }: { sessionId?: string }) {
  const { t } = useTranslation('workbench')
  return <SessionSwitch sessionId={sessionId} setting="yolo" label="YOLO" hint={t('yolo.hint')} name={t('yolo.mode')} />
}

/** Lets this conversation's Agent run shell commands without asking first. Off by default. */
export function AutonomousSwitch() {
  const { t } = useTranslation('workbench')
  return <SessionSwitch setting="autonomousCommands" label={t('autonomous.label')} hint={t('autonomous.hint')} name="" />
}
