import { useEffect, useState } from 'react'
import { Cloud, FolderOpen, RefreshCw } from 'lucide-react'
import { Button } from './ui/button'
import { Field, FieldGroup, FieldLabel, FieldDescription } from './ui/field'
import { Frame, FrameHeader, FrameTitle, FramePanel } from './reui/frame'
import type { SyncStatus } from '../../../shared/sync'

const errorText = (error: unknown) => error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : String(error)

function ago(at: number | null) {
  if (!at) return '아직 없음'
  const seconds = Math.round((Date.now() - at) / 1000)
  if (seconds < 60) return '방금'
  if (seconds < 3600) return `${Math.round(seconds / 60)}분 전`
  return new Date(at).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

/** Settings → 동기화: keep books, positions, highlights, commentary and coach cards in step across Macs. */
export function SyncSettings() {
  const [status, setStatus] = useState<SyncStatus | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    void window.api.sync.status().then(setStatus).catch(() => {})
    return window.api.sync.onStatus(setStatus)
  }, [])
  const run = (action: () => Promise<SyncStatus>) => {
    setError('')
    void action().then(setStatus).catch(e => setError(errorText(e)))
  }
  if (!status) return null
  const inICloud = status.folder?.includes('/Library/Mobile Documents/com~apple~CloudDocs')
  const folderLabel = status.folder
    ? (inICloud ? `iCloud Drive/${status.folder.split('/com~apple~CloudDocs/')[1] ?? ''}` : status.folder)
    : null

  return <Frame className="settings-frame"><FrameHeader><FrameTitle>iCloud 동기화</FrameTitle></FrameHeader><FramePanel>
    <FieldGroup>
      <FieldDescription>
        여러 Mac에서 같은 책을 이어 읽을 수 있게 읽던 위치, 하이라이트, 주석, 코치 카드, 읽기 설정을 iCloud Drive 폴더로 맞춥니다.
        Apple 서버에 직접 접속하지 않고 iCloud Drive의 폴더만 사용하므로 각 Mac에서 같은 폴더를 켜 주세요.
      </FieldDescription>
      {!status.enabled
        ? <div className="flex flex-wrap gap-2">
            <Button onClick={() => run(window.api.sync.enableICloud)}><Cloud data-icon="inline-start" />iCloud Drive로 동기화 켜기</Button>
            <Button variant="outline" onClick={() => run(window.api.sync.chooseFolder)}><FolderOpen data-icon="inline-start" />다른 폴더 선택…</Button>
          </div>
        : <>
            <Field><FieldLabel>동기화 폴더</FieldLabel><p className="text-sm break-all">{folderLabel}</p></Field>
            <Field orientation="horizontal"><FieldLabel htmlFor="sync-copy-books">새로 넣는 EPUB을 동기화 폴더로 옮기기</FieldLabel>
              <input id="sync-copy-books" type="checkbox" checked={status.copyBooks} onChange={e => run(() => window.api.sync.setCopyBooks(e.target.checked))} /></Field>
            <FieldDescription>켜 두면 끌어다 놓거나 열기로 추가한 EPUB을 동기화 폴더의 Books로 옮기고(원본은 휴지통으로), 서재도 그 경로를 씁니다. 이미 서재에 있는 책은 Books의 사본을 쓰도록 바꾸고 원본은 그대로 둡니다. iCloud Drive 안에 있는 책은 옮기지 않습니다.</FieldDescription>
            <p role="status" className="text-xs text-muted-foreground">
              {status.state === 'syncing' ? '동기화 중…' : `마지막 동기화: ${ago(status.lastSyncedAt)}`}
              {' · '}이 Mac: {status.deviceName}
              {status.devices.length > 0 && ` · 다른 Mac: ${status.devices.map(device => device.name).join(', ')}`}
            </p>
            {status.error && <p role="alert" className="text-sm text-destructive">동기화 오류: {status.error}</p>}
            <div className="flex flex-wrap gap-2">
              <Button onClick={() => run(window.api.sync.syncNow)} disabled={status.state === 'syncing'}><RefreshCw data-icon="inline-start" />지금 동기화</Button>
              <Button variant="outline" onClick={() => run(window.api.sync.chooseFolder)}><FolderOpen data-icon="inline-start" />폴더 바꾸기…</Button>
              <Button variant="outline" onClick={() => run(window.api.sync.disable)}>끄기</Button>
            </div>
          </>}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </FieldGroup>
  </FramePanel></Frame>
}
