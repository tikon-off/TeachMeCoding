import { useTranslation } from 'react-i18next'

/** A file whose latest text is not on disk keeps this mark in its tab and in the tree until it is saved or the learner decides. */
export function SaveIssueDot({ issue }: { issue?: 'failed' | 'conflict' }) {
  const { t } = useTranslation('workbench')
  if (!issue) return null
  const label = t(issue === 'conflict' ? 'ide.changedOnDisk' : 'ide.saveFailed')
  return <span role="img" aria-label={label} title={label} data-save-issue={issue} className="size-1.5 shrink-0 rounded-full bg-destructive" />
}
