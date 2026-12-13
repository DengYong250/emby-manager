import { useEffect, useRef, useState } from 'react'
import { api, ApiError } from '../api'

export default function WebhookTest({ close }: { close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [attempt, retry] = useState(0)
  const [online, setOnline] = useState<boolean>()
  const [seconds, setSeconds] = useState(60)
  const [result, setResult] = useState('')
  const [received, setReceived] = useState(false)
  const [ready, setReady] = useState(false)

  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    const options = { signal, cache: 'no-store' as const }
    setOnline(undefined)
    setReceived(false)
    setReady(false)
    setSeconds(60)
    setResult('')
    void api<{ emby: boolean }>('/api/admin/me', options)
      .then(data => { if (!signal.aborted) setOnline(data.emby) })
      .catch(() => { if (!signal.aborted) setOnline(false) })

    const wait = new AbortController()
    let timer: number | undefined
    async function listen() {
      const endpoint = '/api/admin/webhook/test'
      const get = (query = '') => api<{ revision: string }>(endpoint + query, { ...options, signal: wait.signal })
      try {
        const baseline = await get()
        if (wait.signal.aborted) return
        setReady(true)
        const deadline = Date.now() + 60_000
        timer = window.setInterval(() => {
          const remaining = Math.ceil((deadline - Date.now()) / 1000)
          if (remaining <= 0) {
            wait.abort()
            setResult('60 秒内未收到测试通知。请检查完整 URL、密钥和 Emby 到面板的网络连接。')
          } else setSeconds(remaining)
        }, 500)
        while (!wait.signal.aborted) {
          const { revision } = await get('?since=' + encodeURIComponent(baseline.revision))
          if (revision !== baseline.revision && !wait.signal.aborted) {
            if (revision === '0') setResult('面板已重启，请重新验证。')
            else setReceived(true)
            return
          }
        }
      } catch (error) {
        if (!wait.signal.aborted) setResult(error instanceof ApiError ? error.message : '验证连接中断，请重试。')
      } finally {
        window.clearInterval(timer)
      }
    }
    void listen()
    return () => {
      controller.abort()
      wait.abort()
      window.clearInterval(timer)
    }
  }, [attempt])

  return (
    <dialog ref={dialog} className="modal webhook-test" aria-labelledby="webhook-test-title" onCancel={close}>
      <h2 id="webhook-test-title">验证 Webhook 连接</h2>
      <p>保持窗口打开，到 Emby 控制台的「通知」中打开这条 Webhook，点击「发送测试通知」。</p>
      <dl>
        <div><dt>面板 → Emby</dt><dd role="status">{online === undefined ? '正在检查…' : online ? 'API 连接正常' : '无法确认连接'}</dd></div>
        <div><dt>Emby → 面板</dt><dd>{received ? '已收到测试通知' : result ? '未验证' : ready ? `等待通知 · ${seconds} 秒` : '准备接收…'}</dd></div>
      </dl>
      {online === false && <p>请在「Emby 连接」中检查已保存的服务器地址和 API Key。</p>}
      {result && <div role="alert" className="alert alert-error">{result}</div>}
      {received && <div role="status" className="alert alert-ok">{online ? '双向连接正常。' : 'Webhook 已送达。'}测试通知不会写入观影记录。</div>}
      <div className="modal-actions">
        <button className="btn btn-ghost" type="button" onClick={close}>关闭</button>
        {(received || result) && <button className="btn btn-primary" type="button" onClick={() => retry(n => n + 1)}>重新验证</button>}
      </div>
    </dialog>
  )
}
