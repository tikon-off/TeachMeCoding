import { ExternalLink } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { SearchProvider, SearchSettings, WebSearchResponse } from '@remind-me-how-to-code/contracts'
import { api } from '@/lib/api'
import { formatNumber } from '@/i18n/format'
import { formatNotice, notice, type UiNotice } from '@/i18n/notice'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card'
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'

export function SearchSettingsForm({ active }: { active: boolean }) {
  const { t } = useTranslation('settings')
  const [settings, setSettings] = useState<SearchSettings | null>(null)
  const [provider, setProvider] = useState<SearchProvider>('brave')
  const [apiKey, setApiKey] = useState('')
  const [model, setModel] = useState('')
  const [region, setRegion] = useState<'global' | 'cn' | ''>('')
  const [busy, setBusy] = useState<'save' | 'toggle' | 'test' | 'remove' | null>(null)
  const [error, setError] = useState<Error | UiNotice | null>(null)
  const [result, setResult] = useState<WebSearchResponse | null>(null)
  const requested = useRef(false)
  const load = async () => {
    setError(null)
    try {
      const next = await api<SearchSettings>('/settings/search')
      setSettings(next); setProvider(next.provider)
      const selected = next.providers.find((entry) => entry.id === next.provider)
      setModel(selected?.model ?? ''); setRegion(selected?.region ?? '')
    } catch (error) { setError(error instanceof Error ? error : notice('settings', 'errors.loadSearch')) }
  }
  useEffect(() => {
    if (active && !requested.current) { requested.current = true; void load() }
  }, [active])

  const current = settings?.providers.find((entry) => entry.id === provider)
  const saved = settings?.providers.find((entry) => entry.id === settings.provider)
  const blocked = !!busy
  const dirty = !!settings && (provider !== settings.provider || !!apiKey.trim()
    || current?.model !== undefined && model !== current.model
    || current?.region !== undefined && region !== current.region)
  const write = async (action: 'save' | 'toggle', input: unknown) => {
    setBusy(action); setError(null); setResult(null)
    try {
      const next = await api<SearchSettings>('/settings/search', input)
      setSettings(next)
      if (action === 'save') {
        const selected = next.providers.find((entry) => entry.id === next.provider)
        setProvider(next.provider); setApiKey('')
        setModel(selected?.model ?? ''); setRegion(selected?.region ?? '')
      }
    } catch (error) { setError(error instanceof Error ? error : notice('settings', 'errors.saveSearch')) }
    finally { setBusy(null) }
  }
  const removeKey = async () => {
    setBusy('remove'); setError(null); setResult(null)
    try { setSettings(await api<SearchSettings>('/settings/search', { provider, apiKey: null })) }
    catch (error) { setError(error instanceof Error ? error : notice('settings', 'errors.saveSearch')) }
    finally { setBusy(null) }
  }
  const test = async () => {
    setBusy('test'); setError(null); setResult(null)
    try { setResult(await api<WebSearchResponse>('/settings/search/test', { query: 'Rust official documentation', count: 5 })) }
    catch (error) { setError(error instanceof Error ? error : notice('settings', 'errors.testSearch')) }
    finally { setBusy(null) }
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <h2 className="text-2xl font-semibold tracking-tight">{t('categories.search')}</h2>
        <p className="text-sm text-muted-foreground">{t('search.description')}</p>
      </div>
      {error && <Alert variant="destructive"><AlertDescription>{formatNotice(error)}
        {!settings && <Button variant="outline" size="sm" onClick={() => void load()}>{t('actions.retry')}</Button>}
      </AlertDescription></Alert>}
      {!settings ? !error && <div role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><Spinner /> {t('search.loading')}</div> : <>
        <Card>
          <CardContent className="flex items-center justify-between gap-4">
            <div className="flex flex-col gap-1.5">
              <label htmlFor="search-enabled" className="font-medium">{t('search.enable')}</label>
              <p className="text-sm text-muted-foreground">{t('search.disableDescription')}</p>
            </div>
            <Switch id="search-enabled" checked={settings.enabled} disabled={blocked}
              onCheckedChange={(enabled) => void write('toggle', { enabled })} />
          </CardContent>
        </Card>
        {settings.enabled && !saved?.ready && <Alert><AlertDescription>
          {t('search.needsCredentials')}
        </AlertDescription></Alert>}
        <Card>
          <CardHeader><CardTitle><h3>{t('search.configuration')}</h3></CardTitle></CardHeader>
          <CardContent>
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="search-provider">{t('search.provider')}</FieldLabel>
                <Select value={provider} disabled={!!busy} onValueChange={(value) => {
                  if (value && value !== provider) {
                    const selected = settings.providers.find((entry) => entry.id === value)
                    setProvider(value as SearchProvider); setApiKey(''); setResult(null); setError(null)
                    setModel(selected?.model ?? ''); setRegion(selected?.region ?? '')
                  }
                }}>
                  <SelectTrigger id="search-provider" className="w-full"><SelectValue>{current?.name}</SelectValue></SelectTrigger>
                  <SelectContent>{settings.providers.map((entry) => <SelectItem key={entry.id} value={entry.id}>{entry.name}</SelectItem>)}</SelectContent>
                </Select>
              </Field>
              {current?.authentication === 'api_key' && <Field>
                <div className="flex flex-wrap items-center gap-2">
                  <FieldLabel htmlFor="search-api-key">{t('search.apiKey')}</FieldLabel>
                  <Badge variant={current?.configured ? 'secondary' : 'outline'} className="font-normal text-muted-foreground">
                    {current?.configured === 'saved' ? t('search.savedCredentials') : t('search.missingCredentials')}
                  </Badge>
                  {current.configured === 'saved' && <Button variant="ghost" size="xs" disabled={blocked || dirty} onClick={() => void removeKey()}>
                    {busy === 'remove' && <Spinner />}{t('search.removeKey')}
                  </Button>}
                  {current.apiKeyUrl && <a href={current.apiKeyUrl} target="_blank" rel="noreferrer" className="ml-auto inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
                    {t('search.getApiKey')}<ExternalLink className="size-3" />
                  </a>}
                </div>
                <Input id="search-api-key" type="password" autoComplete="new-password" value={apiKey} disabled={blocked}
                  placeholder={current?.configured ? t('search.keepCredentials') : t('search.enterApiKey')}
                  onChange={(event) => { setApiKey(event.target.value); setResult(null) }} />
              </Field>}
              {current?.authentication === 'none' && <div><Badge variant="secondary" className="font-normal text-muted-foreground">{t('search.noApiKey')}</Badge></div>}
              {current?.model !== undefined && <Field>
                <FieldLabel htmlFor="search-model">{t('search.model')}</FieldLabel>
                <Input id="search-model" value={model} maxLength={100} disabled={blocked}
                  onChange={(event) => { setModel(event.target.value); setResult(null) }} />
              </Field>}
              {current?.region !== undefined && <Field>
                <FieldLabel htmlFor="search-region">{t('search.region')}</FieldLabel>
                <Select value={region} disabled={blocked} onValueChange={(value) => {
                  if (value === 'global' || value === 'cn') { setRegion(value); setResult(null) }
                }}>
                  <SelectTrigger id="search-region" className="w-full"><SelectValue>{region === 'cn' ? t('search.china') : t('search.global')}</SelectValue></SelectTrigger>
                  <SelectContent><SelectItem value="global">{t('search.global')}</SelectItem><SelectItem value="cn">{t('search.china')}</SelectItem></SelectContent>
                </Select>
              </Field>}
            </FieldGroup>
          </CardContent>
          <CardFooter className="flex-col items-start gap-3">
            <div className="flex flex-wrap gap-2">
              <Button disabled={blocked || !dirty || current?.model !== undefined && !model.trim()} onClick={() => void write('save', {
                provider, ...(current?.authentication === 'api_key' && apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
                ...(current?.model !== undefined ? { model: model.trim() } : {}),
                ...(current?.region !== undefined ? { region } : {}),
              })}>
                {busy === 'save' && <Spinner />}{t('search.save')}
              </Button>
              <Button variant="outline" disabled={blocked || dirty || !saved?.ready} onClick={() => void test()}>
                {busy === 'test' && <Spinner />}{t('search.test')}
              </Button>
            </div>
            {dirty && <p className="text-xs text-muted-foreground">{t('search.saveBeforeTest')}</p>}
          </CardFooter>
        </Card>
        {result && <Card role="status" aria-live="polite">
          <CardHeader>
            <CardTitle><h3>{t('search.testComplete')}</h3></CardTitle>
            <CardDescription>{settings.providers.find((entry) => entry.id === result.provider)?.name} · {result.answer ? t('search.answerSources', { count: result.results.length, formattedCount: formatNumber(result.results.length) }) : t('search.results', { count: result.results.length, formattedCount: formatNumber(result.results.length) })} · <span className="whitespace-nowrap">{t('search.duration', { duration: formatNumber(result.tookMs) })}</span></CardDescription>
          </CardHeader>
          <CardContent className="flex min-w-0 flex-col gap-4">
            {result.answer && <div className="min-w-0">
              <h4 className="mb-2 text-sm font-medium">{t('search.answer')}</h4>
              <p className="whitespace-pre-wrap break-words text-sm [overflow-wrap:anywhere]">{result.answer}</p>
            </div>}
            {!result.results.length && !result.answer && <p className="text-sm text-muted-foreground">{t('search.noResults')}</p>}
            {!!result.results.length && <>
              {result.answer && <h4 className="text-sm font-medium">{t('search.sources')}</h4>}
              <ol className="flex flex-col gap-4">{result.results.map((entry, index) => <li key={`${index}:${entry.url}`} className="min-w-0">
                <a href={/^https?:\/\//i.test(entry.url) ? entry.url : undefined} target="_blank" rel="noreferrer" className="inline-flex max-w-full items-start gap-1.5 font-medium underline underline-offset-4 break-words [overflow-wrap:anywhere]">
                  <span className="min-w-0">{entry.title}</span><ExternalLink className="mt-0.5 size-3 shrink-0" />
                </a>
                <p className="mt-1 break-all text-xs text-muted-foreground">{entry.url}</p>
                {entry.snippet && <p className="mt-1 line-clamp-2 break-words text-sm text-muted-foreground">{entry.snippet}</p>}
              </li>)}</ol>
            </>}
          </CardContent>
        </Card>}
      </>}
    </div>
  )
}
