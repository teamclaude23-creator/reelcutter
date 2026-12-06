import re,os
D='/home/claude/rc/node_modules/lucide-static/icons'
names="play pause skip-back skip-forward scissors trash-2 undo-2 redo-2 zoom-in zoom-out magnet type image music captions download folder-open layout-template plus film list-video copy clapperboard x maximize-2 arrow-left-to-line arrow-right-to-line file-video pencil".split()
syms=[]
for n in names:
    s=open(f'{D}/{n}.svg').read()
    inner=re.search(r'>\s*(.*)</svg>',s,re.S).group(1).strip()
    syms.append(f'<symbol id="i-{n}" viewBox="0 0 24 24">{inner}</symbol>')
sprite='<svg width="0" height="0" style="position:absolute" aria-hidden="true"><!-- icons: lucide (ISC) -->'+''.join(syms)+'</svg>'
p='/home/claude/app/web/index.html'; h=open(p).read()
h=re.sub(r'<!--ICONS-->|<svg width="0" height="0" style="position:absolute".*?</svg>(?=\n<header)',sprite,h,count=1,flags=re.S)
open(p,'w').write(h)
