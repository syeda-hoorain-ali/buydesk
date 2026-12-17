import os, sys, textwrap
sys.path.insert(0, os.path.dirname(__file__))
from slides import SLIDES
from PIL import Image, ImageDraw, ImageFont
CAP="/mnt/project-files/buydesk-walkthrough/captures"
OUT="/home/user/wt/frames"; os.makedirs(OUT, exist_ok=True)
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
    durs.append(max(5.0, round(len(cap.split())/2.5+2.0,1)))
with open(f"{OUT}/list.txt","w") as f:
    for i,dd in enumerate(durs): f.write(f"file '{OUT}/{i:03d}.png'\nduration {dd}\n")
    f.write(f"file '{OUT}/{len(durs)-1:03d}.png'\n")
# check wrapped lines fit
print(len(SLIDES),"slides", round(sum(durs)),"seconds")
for i,(img,sec,cap) in enumerate(SLIDES):
    if img and len(textwrap.wrap(cap,95))>4: print("TOO LONG",i,img)
