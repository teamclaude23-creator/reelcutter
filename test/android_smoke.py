"""Drives the real app inside the Android emulator WebView over CDP."""
import asyncio, json, sys
from playwright.async_api import async_playwright
async def main():
  ok = True
  async with async_playwright() as p:
    b = await p.chromium.connect_over_cdp('http://127.0.0.1:9222')
    pg = b.contexts[0].pages[0]
    logs = []; pg.on('console', lambda m: logs.append(m.text)); pg.on('pageerror', lambda e: logs.append('PAGEERROR ' + str(e)))
    info = await pg.evaluate("""async () => ({
      url: location.href, booted: !!window.RC, host: window.RC && RC.S && (await new Promise(r=>setTimeout(r,500)), document.title),
      isolated: self.crossOriginIsolated, webcodecs: typeof VideoEncoder, webgpu: !!navigator.gpu,
      fonts: window.RC ? RC.S.fonts.length : -1, ua: navigator.userAgent,
      avc: await VideoEncoder.isConfigSupported({codec:'avc1.640028', width:1080, height:1920, bitrate:8e6}).then(r=>r.supported).catch(e=>String(e)),
      aac: await AudioEncoder.isConfigSupported({codec:'mp4a.40.2', sampleRate:48000, numberOfChannels:2, bitrate:128000}).then(r=>r.supported).catch(e=>String(e)),
    })""")
    print('INFO', json.dumps(info, ensure_ascii=False))
    if not info['booted']: ok = False
    await pg.screenshot(path='test-out/android_boot.png')
    # load a test episode through the network (adb reverse) and run the full flow
    res = await pg.evaluate("""async () => {
      const blob = await (await fetch('http://127.0.0.1:8000/fatiha_short.mp4')).blob();
      const file = new File([blob], 'episode.mp4', {type:'video/mp4'});
      await new Promise(r => { const i = document.getElementById('fileVideo'); const dt = new DataTransfer(); dt.items.add(file); i.files = dt.files; r(); });
      document.getElementById('msgNew')?.click();   // opens chooser; we bypass it below
      return 'ok';
    }""")
    # bypass native chooser: call internal API directly
    r = await pg.evaluate("""async () => {
      const blob = await (await fetch('http://127.0.0.1:8000/fatiha_short.mp4')).blob();
      const file = new File([blob], 'episode.mp4', {type:'video/mp4'});
      const i = document.getElementById('fileVideo'); const dt = new DataTransfer(); dt.items.add(file); i.files = dt.files; i.dispatchEvent(new Event('change'));
      await new Promise(r=>setTimeout(r, 3000));
      const S = RC.S; if (!S.project) return 'no project';
      S.mark = {in:0, out:Math.min(10, S.project.source.duration-0.1)}; document.getElementById('btnAddReel').click();
      await new Promise(r=>setTimeout(r, 500));
      RC.setMode('reel'); await new Promise(r=>setTimeout(r, 1500));
      return {reels: S.project.reels.length, dur: S.project.source.duration};
    }""")
    print('PROJECT', r)
    await pg.screenshot(path='test-out/android_reel.png')
    # export 720p via the Android MediaStore bridge
    await pg.evaluate("document.getElementById('btnExport').click()"); await pg.wait_for_timeout(500)
    await pg.evaluate("document.querySelector('#xRes button[data-v=\"720\"]').click(); document.getElementById('xGo').click()")
    for _ in range(300):
      d = await pg.evaluate('window.__exportDone||null')
      if d: break
      await pg.wait_for_timeout(1000)
    print('EXPORT', d, await pg.evaluate('JSON.stringify(window.__lastExports||null)'))
    if not d or d.get('fail') or not d.get('ok'): ok = False
    await pg.screenshot(path='test-out/android_export.png')
    await pg.evaluate("document.getElementById('modalClose').click()")
    # captions with the fast model (network download inside the emulator)
    try:
      c = await asyncio.wait_for(pg.evaluate("""async () => {
        const r = RC.S.project.reels[0]; window.__asrLog = [];
        await RC.transcribe(r.clips.map(c=>[c.in,c.out]), {quality:'fast', lang:'arabic'}, ()=>{});
        RC.buildCaptions(r); RC.save(); RC.refreshAll();
        return RC.S.transcript.words.map(w=>w.t).join(' ');
      }"""), timeout=900)
      print('CAPTIONS', c)
      await pg.evaluate("RC.setT(3)"); await pg.wait_for_timeout(1500)
      await pg.screenshot(path='test-out/android_captions.png')
    except Exception as e:
      print('CAPTIONS-ERROR', e)
    errs = [l for l in logs if 'PAGEERROR' in l or 'Uncaught' in l]
    print('ERRORS', errs[-20:])
  sys.exit(0 if ok else 1)
asyncio.run(main())
