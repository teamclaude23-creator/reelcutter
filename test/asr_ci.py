"""CI test: runs the real app in headless Chrome, transcribes Arabic speech with Whisper,
builds captions, exports a reel, and writes a report (test-out/report.md)."""
import asyncio, json, os, subprocess, sys, time
from playwright.async_api import async_playwright

QUALITIES = sys.argv[1].split(',') if len(sys.argv) > 1 else ['fast']
OUT = os.path.abspath('test-out'); os.makedirs(OUT, exist_ok=True)
SAMPLES = [s for s in ['test/fatiha.mp4', 'test/fatiha_short.mp4', 'test/speech.mp4'] if os.path.exists(s)]
REF = {
  'fatiha.mp4': 'أعوذ بالله من الشيطان الرجيم بسم الله الرحمن الرحيم الحمد لله رب العالمين الرحمن الرحيم مالك يوم الدين إياك نعبد وإياك نستعين اهدنا الصراط المستقيم صراط الذين أنعمت عليهم غير المغضوب عليهم ولا الضالين',
  'fatiha_short.mp4': 'أعوذ بالله من الشيطان الرجيم بسم الله الرحمن الرحيم',
  'speech.mp4': open('test/speech.txt', encoding='utf-8').read() if os.path.exists('test/speech.txt') else '',
}

def norm(s):
  import re
  s = re.sub(r'[ً-ْٰـ]', '', s)          # tashkeel + tatweel
  s = re.sub('[إأآٱ]', 'ا', s).replace('ى', 'ي').replace('ة', 'ه')
  s = re.sub(r'[^\w\s]', ' ', s)
  return s.split()

def wer(ref, hyp):
  r, h = norm(ref), norm(hyp)
  d = list(range(len(h) + 1))
  for i in range(1, len(r) + 1):
    prev, d[0] = d[0], i
    for j in range(1, len(h) + 1):
      cur = min(d[j] + 1, d[j - 1] + 1, prev + (r[i - 1] != h[j - 1]))
      prev, d[j] = d[j], cur
  return d[len(h)] / max(1, len(r))

async def main():
  srv = subprocess.Popen(['./rc-linux'], env={**os.environ, 'REELCUTTER_OUT': OUT})
  time.sleep(1.5)
  report = ['# ASR test report', '']
  ok_all = True
  async with async_playwright() as p:
    b = await p.chromium.launch(channel='chrome', args=['--autoplay-policy=no-user-gesture-required', '--enable-unsafe-webgpu'])
    for q in QUALITIES:
      for sample in SAMPLES:
        pg = await b.new_page(viewport={'width': 1440, 'height': 900})
        logs = []
        pg.on('console', lambda m: logs.append(m.text)); pg.on('pageerror', lambda e: logs.append('PAGEERROR ' + str(e)))
        await pg.goto('http://127.0.0.1:47831/'); await pg.wait_for_timeout(1500)
        async with pg.expect_file_chooser() as fc:
          await pg.evaluate("document.querySelector('#msgNew') ? document.querySelector('#msgNew').click() : document.getElementById('fileVideo').click()")
        await (await fc.value).set_files(sample); await pg.wait_for_timeout(2000)
        dur = await pg.evaluate('RC.S.project.source.duration')
        await pg.evaluate("RC.setT(0)"); await pg.keyboard.press('i')
        await pg.evaluate(f"RC.setT({dur - 0.05})"); await pg.keyboard.press('o'); await pg.keyboard.press('Enter')
        await pg.wait_for_timeout(500)
        t0 = time.time()
        res = await pg.evaluate("""async (q) => {
          const r = RC.S.project.reels[RC.S.project.reels.length-1];
          RC.S.transcript = {words:[], ranges:[]}; window.__asrLog = [];
          let dev = '';
          await RC.transcribe(r.clips.map(c=>[c.in, c.out]), {quality:q, lang:'arabic'}, p => { if (p.device) dev = p.device; });
          RC.buildCaptions(r); RC.save();
          const caps = r.tracks.find(t=>t.kind==='caption');
          return { dev, log: window.__asrLog, words: RC.S.transcript.words, caps: caps ? caps.items.map(c=>({s:c.start, d:c.dur, t:c.text})) : [] };
        }""", q)
        el = time.time() - t0
        hyp = ' '.join(w['t'] for w in res['words'])
        name = os.path.basename(sample)
        e = wer(REF.get(name, ''), hyp) if REF.get(name) else None
        mono = all(res['words'][i]['s'] <= res['words'][i + 1]['s'] + 1e-6 for i in range(len(res['words']) - 1))
        report += [f'## {name} · quality={q} · device={res["dev"]} · {el:.0f}s', '',
                   f'- words: {len(res["words"])}, captions: {len(res["caps"])}, timestamps monotonic: {mono}',
                   f'- WER vs reference: {e:.1%}' if e is not None else '- (no reference)', '',
                   '**Transcript:** ' + hyp, '', '**Raw model output:** ' + json.dumps(res.get('log'), ensure_ascii=False)[:600], '', '**Word timings (first 12):** ' + ', '.join(f'{w["t"]}@{w["s"]:.2f}-{w["e"]:.2f}' for w in res['words'][:12]), '',
                   '**Captions (first 8):** ' + ' | '.join(f'[{c["s"]:.2f}+{c["d"]:.2f}] {c["t"]}' for c in res['caps'][:8]), '']
        if not res['words'] and name != 'speech.mp4': ok_all = False  # speech.mp4 is robotic TTS: informational only
        await pg.evaluate("RC.setT(1.5); RC.setMode('reel')"); await pg.wait_for_timeout(1200)
        await pg.screenshot(path=f'{OUT}/ui_{q}_{name}.png')
        # export the captioned reel
        await pg.click('#btnExport'); await pg.click('#xRes button[data-v="1080"]'); await pg.click('#xGo')
        for _ in range(600):
          d = await pg.evaluate('window.__exportDone||null')
          if d: break
          await pg.wait_for_timeout(1000)
        report += [f'- export: {d}', '']
        if not d or d.get('fail'): ok_all = False
        errs = [l for l in logs if 'PAGEERROR' in l or 'rror' in l]
        if errs: report += ['<details><summary>console errors</summary>', '', '```', *errs[-20:], '```', '</details>', '']
        await pg.close()
    await b.close()
  srv.terminate()
  open(f'{OUT}/report.md', 'w', encoding='utf-8').write('\n'.join(report))
  print('\n'.join(report))
  sys.exit(0 if ok_all else 1)

asyncio.run(main())
