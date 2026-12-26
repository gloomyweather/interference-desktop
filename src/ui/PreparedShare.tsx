import { Download, Share } from 'lucide-react'
import { useLayoutEffect, useRef, useState } from 'react'
import type { OutputOptions } from '../editor/output'
import { canShare, download, shareFile } from '../platform/export'

const errors = {
  unsupported: 'This file cannot be shared here. Change the settings or use Save as Copy.',
  blocked: 'Sharing was blocked. Check permissions or use Save as Copy.',
  failed: 'Could not share the image. Try again or use Save as Copy.',
}

export function PreparedShare({ file, options, back, close }: {
  file: File
  options: OutputOptions
  back: () => void
  close: () => void
}) {
  const confirm = useRef<HTMLButtonElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  const message = useRef<HTMLDivElement>(null)
  const [supported] = useState(() => canShare(file))
  const [error, setError] = useState(supported ? '' : errors.unsupported)
  const [busy, setBusy] = useState(false)

  useLayoutEffect(() => {
    if (busy) cancel.current?.focus()
    else if (error) message.current?.focus()
    else confirm.current?.focus()
  }, [busy, error])

  async function share() {
    // Use this fresh click. A long render may have consumed the original activation.
    setBusy(true)
    const result = await shareFile(file)
    if (result === 'opened' || result === 'cancelled') close()
    else {
      setBusy(false)
      setError(errors[result])
    }
  }

  async function save() {
    setBusy(true)
    try {
      await download(file)
      close()
    } catch {
      setBusy(false)
      setError(window.desktop ? 'Could not save the copy. Try another location.' :
        'Could not download the copy. Check browser permissions and try again.')
    }
  }

  return <>
    <div className="output-body">
      <bdi tabIndex={0} title={file.name}>{file.name}</bdi>
      <dl>
        <dt>Format</dt><dd>{options.format}</dd>
        <dt>Dimensions</dt><dd>{options.width} × {options.height} px</dd>
        {options.format === 'JPEG' && <><dt>Quality</dt><dd>{options.quality}%</dd></>}
        <dt>File size</dt><dd>{file.size.toLocaleString('en-US')} bytes</dd>
      </dl>
      {busy && <div role="status">Opening system share sheet…</div>}
      {error && <div ref={message} tabIndex={0} role="alert">{error}</div>}
      <button disabled={busy} onClick={back}>Change settings</button>
    </div>
    <footer>
      <button ref={cancel} onClick={close}>Cancel</button>
      <button disabled={busy} className={supported ? undefined : 'export'} onClick={save}>
        <Download />Save as Copy
      </button>
      {supported && <button disabled={busy} ref={confirm} className="export" onClick={share}><Share />Share</button>}
    </footer>
  </>
}
