import os, sys, textwrap, wave
HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)  # the walkthrough/ folder
sys.path.insert(0, HERE)
from slides import SLIDES
from PIL import Image, ImageDraw, ImageFont
CAP=os.path.join(ROOT,"captures")
AUDIO=os.path.join(ROOT,"audio")
# Frames are scratch output: pass a directory as argv[1] (default walkthrough/frames, not committed).
OUT=os.path.abspath(sys.argv[1] if len(sys.argv)>1 else os.path.join(ROOT,"frames")); os.makedirs(OUT, exist_ok=True)
PAUSE=0.4  # seconds of silence after each clip
W,H=1280,720
F="/usr/share/fonts/truetype/dejavu/"
fb=ImageFont.truetype(F+"DejaVuSans-Bold.ttf",22); fr=ImageFont.truetype(F+"DejaVuSans.ttf",24)
ft=ImageFont.truetype(F+"DejaVuSans-Bold.ttf",50); ftr=ImageFont.truetype(F+"DejaVuSans.ttf",30)
BG=(23,32,51); ACC=(76,154,255)
durs=[]
for i,(img,sec,cap) in enumerate(SLIDES):
    c=Image.new("RGB",(W,H),BG); d=ImageDraw.Draw(c)
    if img:
        s=Image.open(f"{CAP}/{img}.jpg").convert("RGB")
        ah=H-170; sc=min(W/s.width, ah/s.height); s=s.resize((int(s.width*sc),int(s.height*sc)),Image.LANCZOS)
        c.paste(s,((W-s.width)//2,(ah-s.height)//2))
        d.rectangle([0,ah,W,H],fill=(15,22,36)); d.rectangle([0,ah,W,ah+4],fill=ACC)
        d.text((40,ah+16),sec.upper(),font=fb,fill=ACC)
        y=ah+50
        for line in textwrap.wrap(cap,95)[:4]:
            d.text((40,y),line,font=fr,fill=(240,244,250)); y+=30
    else:
        d.rectangle([0,0,12,H],fill=ACC)
        d.text((90,200),sec,font=ft,fill=(255,255,255))
        y=300
        for line in textwrap.wrap(cap,62):
            d.text((90,y),line,font=ftr,fill=(220,228,240)); y+=44
    c.save(f"{OUT}/{i:03d}.png")
    # Duration = narration clip length + a short pause (fall back to a word-count estimate if no clip yet)
    ap=os.path.join(AUDIO,f"{i:03d}.wav")
    if os.path.exists(ap):
        with wave.open(ap) as w: durs.append(round(w.getnframes()/w.getframerate()+PAUSE,3))
    else:
        durs.append(max(5.0, round(len(cap.split())/2.5+2.0,1)))
with open(f"{OUT}/list.txt","w") as f:
    for i,dd in enumerate(durs): f.write(f"file '{OUT}/{i:03d}.png'\nduration {dd}\n")
    f.write(f"file '{OUT}/{len(durs)-1:03d}.png'\n")
# Audio concat list: each clip followed by PAUSE of silence is produced by ffmpeg's apad (see README)
with open(f"{OUT}/audio.txt","w") as f:
    for i in range(len(durs)): f.write(f"file '{AUDIO}/{i:03d}.wav'\n")
# check wrapped lines fit
print(len(SLIDES),"slides", round(sum(durs)),"seconds")
for i,(img,sec,cap) in enumerate(SLIDES):
    if img and len(textwrap.wrap(cap,95))>4: print("TOO LONG",i,img)
