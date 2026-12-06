"""Drives the real app inside the Android emulator WebView over raw CDP."""
import asyncio, json, sys, base64, urllib.request
import websockets

class CDP:
  def __init__(self, ws): self.ws, self.n, self.logs = ws, 0, []
  async def call(self, method, params=None, timeout=900):
    self.n += 1; mid = self.n
    await self.ws.send(json.dumps({'id': mid, 'method': method, 'params': params or {}}))
    async def wait():
      while True:
        m = json.loads(await self.ws.recv())
        if m.get('method') == 'Runtime.consoleAPICalled':
          self.logs.append(' '.join(str(a.get('value', a.get('description', ''))) for a in m['params']['args']))
        elif m.get('method') == 'Runtime.exceptionThrown':
          self.logs.append('PAGEERROR ' + json.dumps(m['params']['exceptionDetails'], ensure_ascii=False)[:400])
        elif m.get('id') == mid: return m
    return await asyncio.wait_for(wait(), timeout)
  async def ev(self, expr, timeout=900):
    r = await self.call('Runtime.evaluate', {'expression': expr, 'awaitPromise': True, 'returnByValue': True}, timeout)
    res = r.get('result', {})
    if 'exceptionDetails' in res: return 'EXC ' + json.dumps(res['exceptionDetails'], ensure_ascii=False)[:500]
    return res.get('result', {}).get('value')
  async def shot(self, path):
    r = await self.call('Page.captureScreenshot', {'format': 'png'})
    open(path, 'wb').write(base64.b64decode(r['result']['data']))

async def main():
  ok = True
  targets = json.load(urllib.request.urlopen('http://127.0.0.1:9222/json'))
  t = next(x for x in targets if x.get('type') == 'page')
  async with websockets.connect(t['webSocketDebuggerUrl'], max_size=2**27) as ws:
    c = CDP(ws); await c.call('Runtime.enable'); await c.call('Page.enable')
    info = await c.ev("""(async () => JSON.stringify({
      url: location.href, booted: !!window.RC, isolated: self.crossOriginIsolated, webcodecs: typeof VideoEncoder,
      webgpu: !!navigator.gpu, fonts: window.RC ? RC.S.fonts.length : -1, ua: navigator.userAgent,
      avc: await VideoEncoder.isConfigSupported({codec:'avc1.640028', width:1080, height:1920, bitrate:8e6}).then(r=>r.supported).catch(e=>String(e)),
      aac: await AudioEncoder.isConfigSupported({codec:'mp4a.40.2', sampleRate:48000, numberOfChannels:2, bitrate:128000}).then(r=>r.supported).catch(e=>String(e)),
    }))()""")
    print('INFO', info)
    if '"booted":true' not in str(info): ok = False
    await c.shot('test-out/android_boot.png')
    r = await c.ev("""(async () => {
      const blob = await (await fetch('http://127.0.0.1:8000/fatiha_short.mp4')).blob();
      const file = new File([blob], 'episode.mp4', {type:'video/mp4'});
      const i = document.getElementById('fileVideo'); const dt = new DataTransfer(); dt.items.add(file); i.files = dt.files;
      i.onchange = () => {}; // replace picker callback; call the app directly
      document.getElementById('msgNew') && 0;
      await (window.RC.newProjectFromFile ? RC.newProjectFromFile(file) : Promise.reject('no api'));
      await new Promise(r=>setTimeout(r, 1500));
      const S = RC.S; S.mark = {in:0, out:Math.min(10, S.project.source.duration-0.1)}; document.getElementById('btnAddReel').click();
      await new Promise(r=>setTimeout(r, 500)); RC.setMode('reel'); await new Promise(r=>setTimeout(r, 1500));
      return JSON.stringify({reels: S.project.reels.length, dur: S.project.source.duration});
    })()""")
    print('PROJECT', r)
    await c.shot('test-out/android_reel.png')
    await c.ev("""document.getElementById('btnExport').click(); new Promise(r=>setTimeout(r,500)).then(()=>{document.querySelector('#xRes button[data-v="720"]').click(); document.getElementById('xGo').click(); return 1})""")
    d = None
    for _ in range(400):
      d = await c.ev('JSON.stringify(window.__exportDone||null)')
      if d and d != 'null': break
      await asyncio.sleep(1)
    print('EXPORT', d, await c.ev('JSON.stringify(window.__lastExports||null)'))
    if not d or '"ok":1' not in d: ok = False
    await c.shot('test-out/android_export.png')
    await c.ev("document.getElementById('modalClose').click(); 1")
    try:
      cap = await c.ev("""(async () => {
        const r = RC.S.project.reels[0]; window.__asrLog = [];
        await RC.transcribe(r.clips.map(c=>[c.in,c.out]), {quality:'fast', lang:'arabic'}, ()=>{});
        RC.buildCaptions(r); RC.save(); RC.refreshAll(); RC.setT(3);
        return RC.S.transcript.words.map(w=>w.t).join(' ');
      })()""", timeout=1200)
      print('CAPTIONS', cap)
      await asyncio.sleep(2); await c.shot('test-out/android_captions.png')
    except Exception as e:
      print('CAPTIONS-ERROR', repr(e))
    print('ERRORS', [l for l in c.logs if 'PAGEERROR' in l or 'rror' in l][-20:])
  sys.exit(0 if ok else 1)
asyncio.run(main())
