"""Windows: talks to the running ReelCutter.exe server with Edge, creates reels, exports (H.264/AAC via WebView2's engine)."""
import asyncio, json, os, sys
from playwright.async_api import async_playwright
async def main():
  async with async_playwright() as p:
    b = await p.chromium.launch(channel='msedge', args=['--autoplay-policy=no-user-gesture-required'])
    pg = await b.new_page(viewport={'width': 1440, 'height': 900}); errs = []
    pg.on('pageerror', lambda e: errs.append(str(e)))
    await pg.goto('http://127.0.0.1:47831/'); await pg.wait_for_timeout(1500)
    print('HOST', await pg.evaluate('RC.S && JSON.stringify({fonts: RC.S.fonts.length, isolated: crossOriginIsolated})'))
    async with pg.expect_file_chooser() as fc: await pg.click('#msgNew')
    await (await fc.value).set_files('test/fatiha_short.mp4'); await pg.wait_for_timeout(2000)
    await pg.evaluate("RC.S.mark={in:0,out:6}"); await pg.click('#btnAddReel'); await pg.wait_for_timeout(300)
    await pg.evaluate("RC.S.mark={in:6,out:12}"); await pg.click('#btnAddReel'); await pg.wait_for_timeout(300)
    await pg.click('#btnExport'); await pg.click('#xRes button[data-v="2160"]'); await pg.click('#xGo')
    for _ in range(600):
      d = await pg.evaluate('window.__exportDone||null')
      if d: break
      await pg.wait_for_timeout(1000)
    print('EXPORT', d, await pg.evaluate('JSON.stringify(window.__lastExports)'))
    print('ERRORS', errs)
    await b.close()
    sys.exit(0 if d and d['ok'] == 2 else 1)
asyncio.run(main())
