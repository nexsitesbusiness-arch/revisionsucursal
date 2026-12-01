# Genera un mini-rack FICTICIO para probar el "Mapa del rack" (no usa datos reales):
#   python3 servidor/tests/mapa_escena.py CARPETA [semilla] [dificil|normal] [ar]   ('ar': casi sin giro, para la prueba del modo AR)
# Crea: mapa.jpg (foto de lejos), f000.jpg… (cuadros de un video pasando de cerca) y verdad.json (cuántas cajas hay).
# Escena simulada: mini-rack de 2 repisas, 50 x 30 cm, a 9 px/mm (EAN ~3,5 px por barra en el video).
import random, json, sys, math
from PIL import Image, ImageDraw, ImageFont, ImageFilter
OUT=sys.argv[1]; random.seed(int(sys.argv[2]) if len(sys.argv)>2 else 11); DIFICIL=len(sys.argv)>3 and sys.argv[3]=='dificil'; SIN_GIRO='ar' in sys.argv[3:]
PX=9  # px por mm
L=["0001101","0011001","0010011","0111101","0100011","0110001","0101111","0111011","0110111","0001011"]
G=["0100111","0110011","0011011","0100001","0011101","0111001","0000101","0010001","0001001","0010111"]
R=["1110010","1100110","1101100","1000010","1011100","1001110","1010000","1000100","1001000","1110100"]
P=["LLLLLL","LLGLGG","LLGGLG","LLGGGL","LGLLGG","LGGLLG","LGGGLL","LGLGLG","LGLGGL","LGGLGL"]
def ean(c):
    d=[int(x) for x in c]; s="101"
    for i,x in enumerate(d[1:7]): s+=(L if P[d[0]][i]=="L" else G)[x]
    s+="01010"
    for x in d[7:]: s+=R[x]
    return s+"101"
F="/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"
PROD={ # nombre, ean, color, forma
 'CEF':('CEFALMIN','7800038041210',(200,40,40),'circ'), 'NAP':('NAPROXENO','7800007176394',(30,90,170),'tri'),
 'ATO':('ATORVASTATINA','7801234500037',(40,140,90),'sq'), 'LOS':('LOSARTAN','7801234500044',(150,60,160),'circ'),
 'PAR':('PARACETAMOL','7801234500099',(230,140,20),'tri'), 'OME':('OMEPRAZOL','7801234500112',(20,150,160),'sq'),
 'VIT':('VITAMINA C','7801234500136',(240,190,30),'circ')}
def caja(k):
    nom,code,col,forma=PROD[k]; W,H=60*PX,45*PX
    im=Image.new('RGB',(W,H),(248,248,244)); d=ImageDraw.Draw(im)
    d.rectangle([0,0,W,int(H*0.28)],fill=col)
    d.text((14,10),nom,fill='white',font=ImageFont.truetype(F,int(7*PX/1.6)))
    d.text((14,int(H*0.30)),'500 mg · 20 comp',fill=(60,60,60),font=ImageFont.truetype(F,int(3.2*PX)))
    cx,cy,r=int(W*0.18),int(H*0.68),int(8*PX)
    if forma=='circ': d.ellipse([cx-r,cy-r,cx+r,cy+r],fill=col)
    elif forma=='tri': d.polygon([(cx,cy-r),(cx-r,cy+r),(cx+r,cy+r)],fill=col)
    else: d.rectangle([cx-r,cy-r,cx+r,cy+r],fill=col)
    bits=ean(code); mod=37.29/95*PX; x0=W-95*mod-4*PX; y0=H*0.47; h=17*PX
    d.rectangle([x0-3.5*PX,y0-2*PX,x0+95*mod+3.5*PX,y0+h+2*PX],fill='white')
    for i,b in enumerate(bits):
        if b=='1': d.rectangle([x0+i*mod,y0,x0+(i+1)*mod-0.01,y0+h],fill='black')
    d.rectangle([0,0,W-1,H-1],outline=(150,150,150),width=3)
    return im
W,H=560*PX,300*PX
img=Image.new('RGB',(W,H),(205,200,190)); d=ImageDraw.Draw(img)
for _ in range(9000):  # textura de pared (manchas leves)
    x,y=random.randrange(W),random.randrange(H); r=random.randint(2,9); c=random.randint(185,215); d.ellipse([x-r,y-r,x+r,y+r],fill=(c,c-4,c-12))
REP=[['CEF']*8, ['NAP']*2+['LOS']*4+['PAR']*1+['OME']*1] if DIFICIL else [['CEF']*5+['NAP']*3, ['ATO']*2+['LOS']*3+['PAR']*2+['OME']*1, ]
truth={}; cajas=[]
for f,fila in enumerate(REP):
    base=int((f*150+128)*PX)  # piso de la repisa
    d.rectangle([0,base,W,base+int(12*PX)],fill=(70,70,78))  # borde de repisa
    x=int(12*PX); prev=None
    for k in fila:
        b=caja(k).rotate(random.uniform(-1.5,1.5),expand=True,fillcolor=(205,200,190))
        y=base-b.height
        img.paste(b,(x,y)); cajas.append({'k':k,'x':x+b.width/2,'y':y+b.height/2}); truth[k]=truth.get(k,0)+1
        if k!=prev:  # etiqueta de precio bajo el primer producto de cada grupo
            d.rectangle([x+20,base+int(2*PX),x+int(32*PX),base+int(10*PX)],fill='white')
            d.text((x+40,base+int(2.5*PX)),PROD[k][0][:8]+' $'+str(random.randint(9,49))+'90',fill='black',font=ImageFont.truetype(F,int(4*PX)))
        prev=k; x+=b.width+int(random.uniform(3,6)*PX)
img.save(f'{OUT}/escena.png')
# Foto de lejos: todo el rack, más chica, algo borrosa y con leve perspectiva.
marco=Image.new('RGB',(W+600,H+400),(120,115,110)); marco.paste(img,(300,200))  # la foto incluye algo de entorno
ov=marco.resize((2000,int(2000*marco.height/marco.width)),Image.LANCZOS).filter(ImageFilter.GaussianBlur(1.0))
ov=ov.transform(ov.size,Image.PERSPECTIVE,(1.0,0.06,-30, -0.03,1.0,20, 0.00004,0.00002) if DIFICIL else (1.0,0.02,-10, -0.01,1.0,8, 0.00001,0.000005),fillcolor=(120,115,110))
if DIFICIL:
    from PIL import ImageEnhance
    ov=ImageEnhance.Brightness(ov).enhance(0.8); ov=ImageEnhance.Contrast(ov).enhance(0.85)
ov.save(f'{OUT}/mapa.jpg',quality=88)
# Video de cerca: cuadros 1280x720 recorriendo cada repisa (izq→der, luego der→izq).
FW,FH=1280,720; frames=[]
for f in range(2):
    cy=int((f*150+128)*PX - 22.5*PX)
    xs=list(range(0,W-FW,45)); xs = xs if f==0 else xs[::-1]
    for i,x0 in enumerate(xs):
        frames.append((x0+random.randint(-6,6), cy-FH//2+random.randint(-10,10)+int(18*math.sin(i/7))))
    if f==0:  # bajar a la siguiente repisa
        for t in range(1,12): frames.append((xs[-1], cy-FH//2+int(t*150*PX/12)))
for i,(x0,y0) in enumerate(frames):
    fr=img.crop((x0,y0,x0+FW,y0+FH)).rotate(random.uniform(-0.3,0.3) if SIN_GIRO else random.uniform(-2,2),fillcolor=(205,200,190))
    fr=fr.filter(ImageFilter.GaussianBlur(0.5))
    fr.save(f'{OUT}/f{i:03d}.jpg',quality=85)
json.dump({'truth':truth,'cajas':cajas,'frames':len(frames),'escala_mapa':2000/(W+600),'origenes':frames,'px_por_m':PX*1000,'alto_escena':H},open(f'{OUT}/verdad.json','w'))
print('cajas',truth,'cuadros',len(frames))
