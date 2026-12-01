# Reporte de inventario con el formato de SPOS (datos ficticios). Uso: python3 spos_pdf.py datos.json salida.pdf
# datos.json: {"fecha": "07/12/2026", "sucursal": "CL0099   CENTRO", "cats": [["1","MEDICAMENTOS",[["100990","CEFALMIN COMPRIMIDOS X20",24],...]], ...]}
import sys, json
from reportlab.lib.pagesizes import letter
from reportlab.pdfgen import canvas
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
d = json.load(open(sys.argv[1])); out = sys.argv[2]
pdfmetrics.registerFont(TTFont('V', '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf'))
pdfmetrics.registerFont(TTFont('VB', '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf'))
W, H = letter; X0, XC, XN, X1 = 52, 126, 508, 580; RH = 14.8
c = canvas.Canvas(out, pagesize=letter); Y = lambda top: H - top
c.setFont('VB', 9.5); c.drawCentredString(W / 2, Y(31), 'Farmacia de Ejemplo S.A.')
c.setFont('V', 7.6)
c.drawString(36, Y(53), 'REPORTE : INVENTARIO'); c.drawRightString(603, Y(53), d['fecha'])
c.drawRightString(603, Y(69), '2.84.1.78')
c.drawString(36, Y(85), 'SUCURSAL ' + d['sucursal']); c.drawRightString(603, Y(85), 'PAGINA :   1     de    1')
top = 104
for n, name, rows in d['cats']:
    c.setFont('VB', 7.8); c.drawString(36, Y(top), n); c.drawString(78, Y(top), name)
    c.setLineWidth(0.8); c.line(36, Y(top + 5), 580, Y(top + 5))
    t0 = top + 10; h = RH * (len(rows) + 1)
    c.setLineWidth(0.8); c.rect(X0, Y(t0 + h), X1 - X0, h)
    c.setDash(1, 2); c.setLineWidth(0.5); c.line(XC, Y(t0), XC, Y(t0 + h)); c.line(XN, Y(t0), XN, Y(t0 + h)); c.setDash()
    c.setFont('VB', 7.6); y = t0 + RH - 4.3
    c.drawCentredString((X0 + XC) / 2, Y(y), 'Código'); c.drawCentredString((XC + XN) / 2, Y(y), 'Nombre'); c.drawCentredString((XN + X1) / 2, Y(y), 'Cantidad')
    c.setLineWidth(0.8); c.line(X0, Y(t0 + RH), X1, Y(t0 + RH))
    c.setFont('V', 7.2)
    for k, (cod, nom, q) in enumerate(rows):
        y = t0 + RH * (k + 2) - 4.3
        c.drawString(X0 + 3, Y(y), cod); c.drawString(XC + 6, Y(y), nom); c.drawRightString(X1 - 4, Y(y), str(q))
        if k < len(rows) - 1: c.setLineWidth(0.4); c.line(X0, Y(t0 + RH * (k + 2)), X1, Y(t0 + RH * (k + 2)))
    top = t0 + h + 22
c.setFont('V', 6.6); c.drawString(56, Y(759), '* Productos Fuera de Catalogo')
c.setFont('V', 7.2); c.drawCentredString(W / 2, Y(772), 'INFORMACIÓN CONFIDENCIAL')
c.save()
